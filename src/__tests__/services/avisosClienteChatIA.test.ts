/**
 * Avisos al cliente (correo y WhatsApp) para el chat de atención, el Laboratorio y el GO Assistant
 * (`avisosClienteChat.ts`). Sin red ni base: Supabase falso. Nada se escribe.
 */
import {
  MOMENTOS_POR_DEFECTO as DEFECTO_CHAT,
  normalizarMomentos as normalizarChat,
  adjuntarAvisos,
  armarAvisosChat,
  cargarAvisosChat,
  contarAvisos,
  lineaAvisosPedido,
  resumenAvisosInterno,
  textoAvisosCliente,
  type FilaAvisoRegistrado,
} from '../../../supabase/functions/_shared/ai-chat/avisosClienteChat';
import { MOMENTOS_POR_DEFECTO, normalizarMomentos } from '@/lib/pos/pedidosWeb/avisosCliente';

type Op = [string, unknown[]];
function falso(datos: Record<string, unknown[]>, errores: Record<string, unknown> = {}) {
  const llamadas: Array<{ tabla: string; ops: Op[] }> = [];
  return {
    llamadas,
    from(tabla: string) {
      const reg = { tabla, ops: [] as Op[] };
      llamadas.push(reg);
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'in', 'order', 'limit', 'gte', 'range']) {
        q[op] = (...a: unknown[]) => {
          reg.ops.push([op, a]);
          return q;
        };
      }
      const filas = () => {
        let f = (datos[tabla] ?? []) as Array<Record<string, unknown>>;
        for (const [op, a] of reg.ops) {
          if (op === 'eq') f = f.filter((x) => !(String(a[0]) in x) || x[String(a[0])] === a[1]);
          if (op === 'in') f = f.filter((x) => (a[1] as unknown[]).includes(x[String(a[0])]));
          if (op === 'range') f = f.slice(a[0] as number, (a[1] as number) + 1);
        }
        return f;
      };
      q.maybeSingle = async () => ({ data: errores[tabla] ? null : filas()[0] ?? null, error: errores[tabla] ?? null });
      q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
        Promise.resolve({ data: errores[tabla] ? null : filas(), error: errores[tabla] ?? null }).then(ok, ko);
      return q;
    },
  };
}

const filas = (n: number, f: FilaAvisoRegistrado) => Array.from({ length: n }, () => ({ organization_id: 333, ...f }));
/** El patrón real de hoy (29-nov): correo confirmado/listo sale; WhatsApp falla con NO_CHANNEL. */
const AVISOS_HOY = [
  ...filas(3, { moment: 'confirmado', channel: 'email', status: 'sent' }),
  ...filas(5, { moment: 'listo', channel: 'email', status: 'sent' }),
  ...filas(1, { moment: 'listo', channel: 'email', status: 'failed', detail: 'rate_limit_exceeded' }),
  ...filas(3, { moment: 'confirmado', channel: 'whatsapp', status: 'failed', detail: 'NO_CHANNEL' }),
  ...filas(2, { moment: 'en_camino', channel: 'whatsapp', status: 'failed', detail: 'NO_CHANNEL' }),
  ...filas(1, { moment: 'listo', channel: 'whatsapp', status: 'no_data', detail: 'sin_telefono' }),
];

describe('copia de avisosCliente.ts', () => {
  test('MOMENTOS_POR_DEFECTO y normalizarMomentos idénticos al original del ERP', () => {
    expect(DEFECTO_CHAT).toEqual(MOMENTOS_POR_DEFECTO);
    const crudo = { en_camino: { email: true }, desconocido: { email: true }, listo: 'x' };
    expect(normalizarChat(crudo)).toEqual(normalizarMomentos(crudo));
    expect(normalizarChat(null)).toEqual(normalizarMomentos(null));
  });
});

describe('armarAvisosChat + textoAvisosCliente', () => {
  test('sin fila de ajustes → los de fábrica (en_camino: correo y WhatsApp)', () => {
    const a = armarAvisosChat({ moments: null, guardados: false, whatsappActivo: true });
    expect(a.momentos.en_camino).toEqual({ correo: true, whatsapp: 'si' });
    expect(a.momentos.recibido).toEqual({ correo: true, whatsapp: 'no' });
  });

  test('fila guardada → manda la fila', () => {
    const a = armarAvisosChat({ moments: { en_camino: { email: true, whatsapp: false } }, guardados: true, whatsappActivo: true });
    expect(a.momentos.en_camino).toEqual({ correo: true, whatsapp: 'no' });
    expect(textoAvisosCliente(a)).toContain('- Cuando sale a domicilio (en camino): le llega un correo.');
  });

  test('WhatsApp encendido sin canal activo → NO se promete ni se cuenta el motivo', () => {
    const a = armarAvisosChat({ moments: null, guardados: false, whatsappActivo: false, conteos: contarAvisos(AVISOS_HOY) });
    expect(a.momentos.confirmado.whatsapp).toBe('sin_canal');
    const t = textoAvisosCliente(a, { dominio: 'tienda.example.com' });
    expect(t).toContain('- Por WhatsApp: hoy no se envían avisos automáticos (no los prometas ni expliques por qué).');
    expect(t).toContain('llegan solo al correo que el cliente dejó');
    expect(t).not.toMatch(/canal|GoAdmin|configura/i);
    expect(t).toContain('- Por correo: cuando lo confirmamos y cuando está listo (alistado).');
    expect(t).toContain('- Cuando sale a domicilio (en camino): hoy no se envía aviso automático; el cliente puede seguirlo con su número de pedido o de guía en https://tienda.example.com/consultar-pedido.');
    // Configurado pero sin envíos recientes: no se promete.
    expect(t).toContain('(no lo prometas): cuando recibimos el pedido, cuando sale a domicilio (en camino), cuando se entrega y si no podemos atenderlo.');
    expect(resumenAvisosInterno(a).find((m) => m.momento === 'en_camino')).toEqual({ momento: 'en_camino', correo: 'configurado, sin envíos recientes', whatsapp: 'configurado pero sin canal conectado' });
  });

  test('con canal activo → sí se promete el WhatsApp al salir', () => {
    const a = armarAvisosChat({ moments: null, guardados: false, whatsappActivo: true });
    const t = textoAvisosCliente(a);
    expect(t).toContain('- Por WhatsApp: cuando lo confirmamos, cuando está listo (alistado), cuando sale a domicilio (en camino) y si no podemos atenderlo.');
    expect(t).toContain('- Cuando sale a domicilio (en camino): le llega un correo y un WhatsApp.');
    expect(t).not.toContain('sin canal conectado');
  });

  test('canal activo pero todo el WhatsApp reciente falló → no se promete', () => {
    const conteos = contarAvisos(filas(4, { moment: 'listo', channel: 'whatsapp', status: 'failed', detail: 'NO_PHONE' }));
    const t = textoAvisosCliente(armarAvisosChat({ moments: null, guardados: false, whatsappActivo: true, conteos }));
    expect(t).toContain('- Por WhatsApp: hoy no se envían avisos automáticos');
    expect(t).not.toContain('Por WhatsApp: cuando');
  });

  test('todo apagado → lo dice', () => {
    const off = Object.fromEntries(['recibido', 'confirmado', 'listo', 'en_camino', 'entregado', 'rechazado'].map((m) => [m, { email: false, whatsapp: false }]));
    const t = textoAvisosCliente(armarAvisosChat({ moments: off, guardados: true, whatsappActivo: true }));
    expect(t).toContain('- Por correo: hoy no se envían avisos automáticos.');
    expect(t).toContain('- Por WhatsApp: hoy no se envían avisos automáticos');
  });

  test('contarAvisos refleja NO_CHANNEL, sin datos y motivos; nunca guarda destinatarios', () => {
    const c = contarAvisos(AVISOS_HOY);
    expect(c.email).toMatchObject({ enviados: 8, fallidos: 1, sinDatos: 0, motivos: { rate_limit_exceeded: 1 } });
    expect(c.whatsapp).toMatchObject({ enviados: 0, fallidos: 5, sinDatos: 1, motivos: { NO_CHANNEL: 5, sin_telefono: 1 } });
    expect(JSON.stringify(c)).not.toMatch(/@|\+57/);
  });
});

describe('cargarAvisosChat', () => {
  test('lee ajustes, canal whatsapp activo y conteos de 30 días, SIEMPRE por organization_id', async () => {
    const sb = falso({
      web_order_notice_settings: [],
      channels: [{ organization_id: 333, type: 'website', status: 'active' }],
      web_order_notices: AVISOS_HOY,
    });
    const a = await cargarAvisosChat(sb, 333, { ahora: new Date('2026-11-29T12:00:00Z') });
    expect(a?.guardados).toBe(false);
    expect(a?.whatsappActivo).toBe(false);
    expect(a?.conteos?.whatsapp.motivos.NO_CHANNEL).toBe(5);
    for (const t of ['web_order_notice_settings', 'channels', 'web_order_notices']) {
      expect(sb.llamadas.find((l) => l.tabla === t)?.ops).toContainEqual(['eq', ['organization_id', 333]]);
    }
    const canal = sb.llamadas.find((l) => l.tabla === 'channels');
    expect(canal?.ops).toContainEqual(['eq', ['type', 'whatsapp']]);
    expect(canal?.ops).toContainEqual(['eq', ['status', 'active']]);
    const avisos = sb.llamadas.find((l) => l.tabla === 'web_order_notices');
    expect(avisos?.ops).toContainEqual(['gte', ['created_at', '2026-10-30T12:00:00.000Z']]);
    // Solo columnas de conteo: nunca el destinatario.
    expect(String(avisos?.ops.find((o) => o[0] === 'select')?.[1][0])).not.toContain('recipient');
  });

  test('pagina de a 1000 filas (max-rows de PostgREST)', async () => {
    const muchas = filas(1500, { moment: 'listo', channel: 'email', status: 'sent' });
    const sb = falso({ web_order_notice_settings: [], channels: [], web_order_notices: muchas });
    const a = await cargarAvisosChat(sb, 333);
    expect(a?.conteos?.email.enviados).toBe(1500);
    expect(a?.conteos?.truncado).toBe(false);
    expect(sb.llamadas.filter((l) => l.tabla === 'web_order_notices')).toHaveLength(2);
  });

  test('fila guardada y canal activo', async () => {
    const sb = falso({
      web_order_notice_settings: [{ organization_id: 9, moments: { en_camino: { email: true, whatsapp: true } } }],
      channels: [{ organization_id: 9, type: 'whatsapp', status: 'active' }],
      web_order_notices: [],
    });
    const a = await cargarAvisosChat(sb, 9);
    expect(a?.guardados).toBe(true);
    expect(a?.momentos.en_camino).toEqual({ correo: true, whatsapp: 'si' });
  });

  test('tabla de ajustes ausente → de fábrica; canal ilegible → null', async () => {
    const sb = falso({ channels: [], web_order_notices: [] }, { web_order_notice_settings: { code: '42P01', message: 'relation does not exist' } });
    expect((await cargarAvisosChat(sb, 1))?.momentos.en_camino).toEqual({ correo: true, whatsapp: 'sin_canal' });
    const espia = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const roto = falso({ web_order_notice_settings: [], web_order_notices: [] }, { channels: { message: 'boom' } });
    expect(await cargarAvisosChat(roto, 1)).toBeNull();
    espia.mockRestore();
  });
});

describe('avisos de UN pedido', () => {
  test('adjuntarAvisos: una consulta por organization_id, sin destinatario', async () => {
    const sb = falso({
      web_order_notices: [
        { organization_id: 7, web_order_id: 'a', moment: 'confirmado', channel: 'email', status: 'sent', recipient: 'x@y.com' },
        { organization_id: 7, web_order_id: 'a', moment: 'confirmado', channel: 'whatsapp', status: 'failed', detail: 'NO_CHANNEL', recipient: '+573001112233' },
      ],
    });
    const [p] = await adjuntarAvisos(sb, 7, [{ id: 'a', customer_email: 'x@y.com' }]);
    const reg = sb.llamadas[0];
    expect(reg.ops).toContainEqual(['eq', ['organization_id', 7]]);
    expect(String(reg.ops.find((o) => o[0] === 'select')?.[1][0])).not.toContain('recipient');
    const linea = lineaAvisosPedido(p);
    // Al cliente no se le cuenta que falta el canal; al equipo sí.
    expect(linea).toBe('  AVISOS DE ESTE PEDIDO: correo «confirmado» enviado\n');
    expect(lineaAvisosPedido(p, { audiencia: 'interno' })).toBe('  AVISOS DE ESTE PEDIDO: correo «confirmado» enviado; WhatsApp «confirmado» no salió (la tienda no tiene un canal de WhatsApp conectado)\n');
    expect(linea).not.toMatch(/x@y|3001112233/);
  });

  test('pedido sin correo → no promete correo; sin teléfono → lo dice', () => {
    const t = lineaAvisosPedido({ customer_email: null, avisos: [{ moment: 'listo', channel: 'whatsapp', status: 'no_data', detail: 'sin_telefono' }, { moment: 'listo', channel: 'email', status: 'no_data', detail: 'sin_correo' }] });
    expect(t).toContain('WhatsApp «listo» no salió (el pedido no tiene teléfono)');
    expect(t).toContain('correo «listo» no salió (el pedido no tiene correo)');
    expect(t).toContain('El pedido no tiene correo: no recibe avisos por correo.');
  });

  test('sin avisos leídos → sin línea; leídos y vacíos → «ninguno registrado»', () => {
    expect(lineaAvisosPedido({})).toBe('');
    expect(lineaAvisosPedido({ avisos: [], customer_email: 'a@b.co' })).toBe('  AVISOS DE ESTE PEDIDO: ninguno registrado\n');
  });
});
