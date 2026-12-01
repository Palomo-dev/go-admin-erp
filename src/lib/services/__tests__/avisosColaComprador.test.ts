/**
 * Cola de correos al comprador: lo que encola la base al cambiar el estado del pedido o del envío
 * (en camino, novedad, entregado, listo) y los reintentos ante «demasiados envíos». Idempotente:
 * una fila reclamada no la toma otra corrida, el proveedor recibe la llave del aviso y un reintento
 * manda el MISMO correo con la MISMA llave.
 */
jest.mock('@/lib/services/orderStatusEmailService', () => ({
  armarCorreoAviso: jest.fn(),
  enviarAvisoEstado: jest.fn(),
  pedidoParaCorreo: jest.fn(),
}));
jest.mock('@/lib/services/avisosClienteService', () => ({
  ESPERAS_REINTENTO_MIN: [1, 2, 5, 15, 60],
  leerAjustesAvisos: jest.fn(async () => ({
    disponible: true,
    guardados: false,
    ajustes: { momentos: { en_camino: { email: true, whatsapp: true }, entregado: { email: true, whatsapp: false }, listo: { email: false, whatsapp: true } }, nombreVisible: null, responderA: null, whatsapp: null },
  })),
}));
jest.mock('@/lib/services/logistica/avisosEnvioService', () => ({ datosEnvioParaAviso: jest.fn(async () => ({ conductor: 'Carlos' })) }));

import type { SupabaseClient } from '@supabase/supabase-js';
import { armarCorreoAviso, enviarAvisoEstado, pedidoParaCorreo } from '@/lib/services/orderStatusEmailService';
import { avisoVigente, procesarColaAvisosComprador, siguienteIntento } from '../avisosColaComprador';

const AHORA = new Date('2026-11-30T15:00:00Z');
const ARMADO = {
  remitente: { nombreOrg: 'Tienda', nombreVisible: null, responderA: null, correoTienda: 'hola@tienda.co' },
  mensaje: { to: 'laura@ejemplo.com', subject: 'Tu pedido WO-1 va en camino', html: '<p>x</p>', text: 'x' },
};

interface Fila {
  id: string;
  organization_id: number;
  web_order_id: string;
  moment: string;
  channel: string;
  status: string;
  attempts: number;
  payload: unknown;
  idempotency_key: string | null;
  shipment_id: string | null;
  next_retry_at: string | null;
}

/** Base falsa: la tabla de avisos en memoria con select/update/delete encadenables. */
function dbFalsa(filas: Fila[], extra: { notificaciones?: unknown[] } = {}) {
  const notificaciones = extra.notificaciones ?? [];
  const from = (tabla: string) => {
    const filtros: Array<(f: Record<string, unknown>) => boolean> = [];
    let cambios: Record<string, unknown> | null = null;
    let borrar = false;
    const q: Record<string, unknown> = {};
    const aplicar = () => {
      const lista = filas.filter((f) => filtros.every((fn) => fn(f as unknown as Record<string, unknown>)));
      if (borrar) {
        for (const f of lista) filas.splice(filas.indexOf(f), 1);
        return lista;
      }
      if (cambios) for (const f of lista) Object.assign(f, cambios);
      return lista.map((f) => ({ ...f }));
    };
    q.select = () => q;
    q.eq = (c: string, v: unknown) => (filtros.push((f) => f[c] === v), q);
    q.in = (c: string, vs: unknown[]) => (filtros.push((f) => vs.includes(f[c])), q);
    q.lte = (c: string, v: string) => (filtros.push((f) => String(f[c]) <= v), q);
    q.order = () => q;
    q.limit = () => q;
    q.update = (c: Record<string, unknown>) => ((cambios = c), q);
    q.delete = () => ((borrar = true), q);
    q.insert = async (x: unknown) => {
      if (tabla === 'notifications') notificaciones.push(...(Array.isArray(x) ? x : [x]));
      return { error: null };
    };
    q.maybeSingle = async () => ({ data: tabla === 'organizations' ? { name: 'Tienda' } : tabla === 'shipments' ? { status: 'failed_attempt' } : null, error: null });
    q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
      Promise.resolve({ data: tabla === 'web_order_notices' ? aplicar() : [], error: null }).then(ok, ko);
    return q;
  };
  const rpc = jest.fn(async () => ({ data: [{ user_id: 'u-admin' }], error: null }));
  return { db: { from, rpc } as unknown as SupabaseClient, notificaciones };
}

const fila = (cambios: Partial<Fila> = {}): Fila => ({
  id: 'n1',
  organization_id: 7,
  web_order_id: 'wo-1',
  moment: 'en_camino',
  channel: 'email',
  status: 'queued',
  attempts: 0,
  payload: null,
  idempotency_key: 'aviso:wo-1:en_camino:email',
  shipment_id: null,
  next_retry_at: '2026-11-30T14:59:00.000Z',
  ...cambios,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0 as unknown as NodeJS.Timeout; }) as unknown as typeof setTimeout);
  (pedidoParaCorreo as jest.Mock).mockResolvedValue({ id: 'wo-1', order_number: 'WO-1', status: 'in_delivery', customer_email: 'laura@ejemplo.com' });
  (armarCorreoAviso as jest.Mock).mockResolvedValue(ARMADO);
});
afterEach(() => jest.restoreAllMocks());

describe('reglas puras', () => {
  it('un aviso encolado solo sale si el pedido (o el envío) sigue en ese estado', () => {
    expect(avisoVigente('en_camino', 'in_delivery', null)).toBe(true);
    expect(avisoVigente('en_camino', 'delivered', null)).toBe(false);
    expect(avisoVigente('listo', 'ready', null)).toBe(true);
    expect(avisoVigente('entregado', 'delivered', null)).toBe(true);
    expect(avisoVigente('novedad', 'in_delivery', 'failed_attempt')).toBe(true);
    expect(avisoVigente('novedad', 'in_delivery', 'out_for_delivery')).toBe(false);
  });

  it('esperas de 1, 2, 5, 15 y 60 minutos; al quinto reintento fallido, se agota', () => {
    const min = (s: ReturnType<typeof siguienteIntento>) => ('proximo' in s ? (Date.parse(s.proximo) - AHORA.getTime()) / 60_000 : null);
    expect(min(siguienteIntento(true, 0, AHORA))).toBe(1);
    expect(min(siguienteIntento(false, 0, AHORA))).toBe(2);
    expect(min(siguienteIntento(false, 1, AHORA))).toBe(5);
    expect(min(siguienteIntento(false, 2, AHORA))).toBe(15);
    expect(min(siguienteIntento(false, 3, AHORA))).toBe(60);
    expect(siguienteIntento(false, 4, AHORA)).toEqual({ estado: 'failed', attempts: 5 });
  });
});

describe('procesarColaAvisosComprador', () => {
  it('manda el aviso encolado UNA vez, con la llave de idempotencia del aviso', async () => {
    (enviarAvisoEstado as jest.Mock).mockResolvedValue({ ok: true, id: 'msg-1' });
    const filas = [fila()];
    const { db } = dbFalsa(filas);
    const r = await procesarColaAvisosComprador(db, AHORA);
    expect(r.enviadas).toBe(1);
    expect(enviarAvisoEstado).toHaveBeenCalledTimes(1);
    expect((enviarAvisoEstado as jest.Mock).mock.calls[0][4]).toEqual({ orderId: 'wo-1', estado: 'en_camino', idempotencia: 'aviso:wo-1:en_camino:email' });
    expect(filas[0]).toMatchObject({ status: 'sent', provider_message_id: 'msg-1', payload: null, next_retry_at: null });
    // Una segunda corrida ya no la ve.
    await procesarColaAvisosComprador(db, AHORA);
    expect(enviarAvisoEstado).toHaveBeenCalledTimes(1);
  });

  it('si el pedido ya avanzó (entregado), el «en camino» encolado no sale y se borra', async () => {
    (pedidoParaCorreo as jest.Mock).mockResolvedValue({ id: 'wo-1', order_number: 'WO-1', status: 'delivered', customer_email: 'laura@ejemplo.com' });
    const filas = [fila()];
    const { db } = dbFalsa(filas);
    const r = await procesarColaAvisosComprador(db, AHORA);
    expect(r.omitidas).toBe(1);
    expect(enviarAvisoEstado).not.toHaveBeenCalled();
    expect(filas).toHaveLength(0);
  });

  it('si la tienda apagó ese aviso por correo, no sale', async () => {
    (pedidoParaCorreo as jest.Mock).mockResolvedValue({ id: 'wo-1', order_number: 'WO-1', status: 'ready', customer_email: 'laura@ejemplo.com' });
    const filas = [fila({ moment: 'listo', idempotency_key: 'aviso:wo-1:listo:email' })];
    const { db } = dbFalsa(filas);
    await procesarColaAvisosComprador(db, AHORA);
    expect(enviarAvisoEstado).not.toHaveBeenCalled();
  });

  it('«demasiados envíos»: queda Reintentando con el correo armado y la espera de 1 minuto', async () => {
    (enviarAvisoEstado as jest.Mock).mockResolvedValue({ ok: false, error: 'rate_limit_exceeded', transitorio: true });
    const filas = [fila()];
    const { db } = dbFalsa(filas);
    const r = await procesarColaAvisosComprador(db, AHORA);
    expect(r.reintentando).toBe(1);
    expect(filas[0]).toMatchObject({ status: 'retrying', attempts: 0, detail: 'rate_limit_exceeded', next_retry_at: '2026-11-30T15:01:00.000Z' });
    expect((filas[0].payload as { idempotencia: string }).idempotencia).toBe('aviso:wo-1:en_camino:email');
  });

  it('un reintento manda el MISMO correo guardado con la MISMA llave, sin volver a armarlo', async () => {
    (enviarAvisoEstado as jest.Mock).mockResolvedValue({ ok: true, id: 'msg-2' });
    const filas = [fila({ status: 'retrying', attempts: 1, payload: { ...ARMADO, idempotencia: 'aviso:wo-1:en_camino:email' } })];
    const { db } = dbFalsa(filas);
    await procesarColaAvisosComprador(db, AHORA);
    expect(armarCorreoAviso).not.toHaveBeenCalled();
    expect((enviarAvisoEstado as jest.Mock).mock.calls[0][3]).toEqual(ARMADO.mensaje);
    expect((enviarAvisoEstado as jest.Mock).mock.calls[0][4].idempotencia).toBe('aviso:wo-1:en_camino:email');
    expect(filas[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('al agotar los 5 reintentos: «No salió» y aviso en la campana', async () => {
    (enviarAvisoEstado as jest.Mock).mockResolvedValue({ ok: false, error: 'rate_limit_exceeded', transitorio: true });
    const filas = [fila({ status: 'retrying', attempts: 4, payload: { ...ARMADO, idempotencia: 'aviso:wo-1:en_camino:email' } })];
    const notificaciones: unknown[] = [];
    const { db } = dbFalsa(filas, { notificaciones });
    const r = await procesarColaAvisosComprador(db, AHORA);
    expect(r.agotadas).toBe(1);
    expect(filas[0]).toMatchObject({ status: 'failed', detail: 'agotado', attempts: 5, payload: null, next_retry_at: null });
    expect(notificaciones).toHaveLength(1);
    expect(notificaciones[0]).toMatchObject({ organization_id: 7, recipient_user_id: 'u-admin', channel: 'app' });
    expect((notificaciones[0] as { payload: { link: string } }).payload.link).toBe('/app/pos/pedidos-online/wo-1');
  });

  it('una fila que ya reclamó otra corrida no se envía', async () => {
    (enviarAvisoEstado as jest.Mock).mockResolvedValue({ ok: true, id: 'msg-1' });
    const filas = [fila()];
    const { db } = dbFalsa(filas);
    // Otra corrida la reclamó entre la lectura y el reclamo: cambió `next_retry_at`.
    const original = db.from.bind(db);
    let primera = true;
    (db as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const q = original(t) as unknown as Record<string, unknown>;
      if (t === 'web_order_notices' && primera) {
        primera = false;
        const then = q.then as (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise<unknown>;
        q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
          then((r: unknown) => {
            filas[0].next_retry_at = '2026-11-30T15:10:00.000Z';
            return r;
          }, ko).then(ok, ko);
      }
      return q;
    };
    const r = await procesarColaAvisosComprador(db, AHORA);
    expect(r.revisadas).toBe(0);
    expect(enviarAvisoEstado).not.toHaveBeenCalled();
  });
});
