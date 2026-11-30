/**
 * Aviso automático una sola vez por momento y canal (sincronización envío ↔ pedido, 2026-11-24):
 * si Pedidos online ya avisó «listo» y luego Logística marca «Listo para salir» (o al revés), el
 * cliente no recibe el aviso dos veces. «Reenviar» (sin `unaVez`) sí repite.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { avisarClientePedido, type PedidoParaAviso } from '../avisosClienteService';

jest.mock('@/lib/services/organizationTimezoneService', () => ({ getOrganizationTimezone: jest.fn(async () => 'America/Bogota') }));

type Tablas = Record<string, unknown>;

function crearDb(tablas: Tablas) {
  const inserts: Array<{ tabla: string; fila: Record<string, unknown> }> = [];
  const from = jest.fn((tabla: string) => {
    const r = { data: tablas[tabla] ?? null, error: null };
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) b[m] = () => b;
    b.maybeSingle = async () => ({ data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: null });
    b.insert = async (fila: Record<string, unknown>) => {
      inserts.push({ tabla, fila });
      return { error: null };
    };
    b.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve(r).then(ok, ko);
    return b;
  });
  return { db: { from } as unknown as SupabaseClient, inserts };
}

const pedido: PedidoParaAviso = {
  id: '00000000-0000-0000-0000-000000000001',
  organization_id: 1,
  branch_id: null,
  order_number: 'WO-1',
  status: 'ready',
  customer_id: null,
  customer_email: 'cliente@example.com',
  customer_name: 'Laura',
  customer_phone: null,
  estimated_ready_at: null,
  estimated_delivery_at: null,
  cancellation_reason: null,
  total: 1000,
  payment_status: 'paid',
  delivery_type: 'delivery_own',
};

const ajustes = { moments: { listo: { email: true, whatsapp: false } }, sender_name: null, reply_to_email: null, whatsapp_number: null };

const ARMADO = {
  remitente: { nombreOrg: 'Tienda', nombreVisible: null, responderA: null, correoTienda: 'hola@tienda.co' },
  mensaje: { to: 'cliente@example.com', subject: 'Tu pedido WO-1 está listo', html: '<p>x</p>', text: 'x' },
};

function contexto(unaVez: boolean, resultado: { ok: boolean; id?: string; error?: string; transitorio?: boolean } = { ok: true, id: 'msg' }) {
  const enviarCorreo = jest.fn(async (_armado: unknown, _llave: string) => resultado);
  const armarCorreo = jest.fn(async () => ARMADO);
  return { enviarCorreo, armarCorreo, ctx: { negocio: 'Tienda', url: null, unaVez, armarCorreo, enviarCorreo, estadoConAvisoLegado: () => true } };
}

describe('aviso automático una sola vez', () => {
  it('si «listo» ya salió por correo, no se repite', async () => {
    const { db, inserts } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [{ channel: 'email' }] });
    const { enviarCorreo, ctx } = contexto(true);
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo).not.toHaveBeenCalled();
    expect(r.email).toBe('ya_enviado');
    expect(inserts).toHaveLength(0);
  });

  it('si no había salido, sale y queda registrado', async () => {
    const { db, inserts } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [] });
    const { enviarCorreo, ctx } = contexto(true);
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo).toHaveBeenCalledTimes(1);
    expect(r.email).toBe('sent');
    expect(inserts.map((i) => i.fila.moment)).toEqual(['listo']);
  });

  it('«Reenviar» (sin unaVez) repite aunque ya haya salido', async () => {
    const { db } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [{ channel: 'email' }] });
    const { enviarCorreo, ctx } = contexto(false);
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo).toHaveBeenCalledTimes(1);
    expect(r.email).toBe('sent');
  });

  it('el automático lleva la llave «aviso:<pedido>:<momento>:email» (la misma de la cola de Logística)', async () => {
    const { db, inserts } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [] });
    const { enviarCorreo, ctx } = contexto(true);
    await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo.mock.calls[0][1]).toBe(`aviso:${pedido.id}:listo:email`);
    expect(inserts[0].fila.idempotency_key).toBe(`aviso:${pedido.id}:listo:email`);
  });

  it('«Reenviar» lleva una llave propia: no la bloquea el automático', async () => {
    const { db } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [] });
    const { enviarCorreo, ctx } = contexto(false);
    await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo.mock.calls[0][1]).toMatch(/^aviso:00000000-0000-0000-0000-000000000001:listo:email:\d+$/);
  });

  it('ante «demasiados envíos» queda Reintentando con el correo armado y la próxima espera de 1 minuto', async () => {
    const { db, inserts } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [] });
    const { ctx } = contexto(true, { ok: false, error: 'rate_limit_exceeded', transitorio: true });
    const antes = Date.now();
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(r.email).toBe('retrying');
    const fila = inserts[0].fila;
    expect(fila.status).toBe('retrying');
    expect(fila.attempts).toBe(0);
    expect(fila.detail).toBe('rate_limit_exceeded');
    expect((fila.payload as { idempotencia: string }).idempotencia).toBe(`aviso:${pedido.id}:listo:email`);
    expect((fila.payload as typeof ARMADO).mensaje.subject).toBe(ARMADO.mensaje.subject);
    const espera = Date.parse(String(fila.next_retry_at)) - antes;
    expect(espera).toBeGreaterThanOrEqual(59_000);
    expect(espera).toBeLessThan(65_000);
  });

  it('un error que no es transitorio queda Fallido sin reintento', async () => {
    const { db, inserts } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [] });
    const { ctx } = contexto(true, { ok: false, error: 'validation_error', transitorio: false });
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(r.email).toBe('failed');
    expect(inserts[0].fila.status).toBe('failed');
    expect(inserts[0].fila).not.toHaveProperty('next_retry_at');
  });

  it('un aviso Reintentando cuenta como «ya avisado»: el automático no manda otro', async () => {
    const { db } = crearDb({ web_order_notice_settings: ajustes, web_order_notices: [{ channel: 'email' }] });
    const { enviarCorreo, ctx } = contexto(true);
    const r = await avisarClientePedido(db, 1, pedido, ctx);
    expect(enviarCorreo).not.toHaveBeenCalled();
    expect(r.email).toBe('ya_enviado');
  });
});
