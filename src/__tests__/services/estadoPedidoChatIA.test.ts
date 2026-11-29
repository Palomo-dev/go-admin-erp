/**
 * Estado del pedido en el chat de atención y en GO Assistant (estadoPedidoChat.ts).
 *
 * Origen del arreglo (t583): el chat decía CANCELADO a pedidos pagados y en camino porque miraba
 * `cancelled_at` antes que `status`. Manda el `status` vigente; el pago va en una línea aparte.
 */
import {
  ESTADOS_VIVOS,
  MARCA_REVISAR,
  cobroEnPuerta,
  enlaceConsultaGuia,
  etiquetaEstadoPedido,
  formatearPedidoChat,
  lineaEnvioPedido,
  lineaFechaEstimada,
  lineaPagoPedido,
  resolverEstadoPedido,
  type ContextoEstadoChat,
  type EnvioEstadoChat,
  type PedidoEstadoChat,
} from '../../../supabase/functions/_shared/ai-chat/estadoPedidoChat';
import { cobroEnPuerta as cobroOriginal } from '@/lib/contraentrega/reglaContraentrega';

// 29-nov-2026 10:00 en Bogotá.
const AHORA = new Date('2026-11-29T15:00:00Z');
const ctx: ContextoEstadoChat = {
  zona: 'America/Bogota',
  ahora: AHORA,
  dominio: 'tienda.example.com',
  nombresMetodos: { mp: 'Mercado Pago', cash: 'Pago contra entrega' },
  tiempos: null,
  audiencia: 'comprador',
};
const base: PedidoEstadoChat = {
  order_number: 'HP-0001',
  status: 'confirmed',
  payment_status: 'paid',
  payment_method: 'mp',
  total: 59900,
  delivery_type: 'delivery_own',
  created_at: '2026-11-27T20:00:00Z',
};
const envio = (e: Partial<EnvioEstadoChat> = {}): EnvioEstadoChat => ({ shipment_number: 'DEL-HP-0001', status: 'pending', ...e });

describe('estado vigente: manda status, no cancelled_at', () => {
  test.each([
    ['confirmed', 'CONFIRMADO / EN PREPARACIÓN'],
    ['preparing', 'CONFIRMADO / EN PREPARACIÓN'],
    ['in_delivery', 'EN CAMINO'],
    ['ready', 'LISTO'],
    ['delivered', 'ENTREGADO'],
  ])('%s + paid + cancelled_at lleno → %s (nunca CANCELADO)', (status, esperado) => {
    const r = resolverEstadoPedido({ ...base, status, cancelled_at: '2026-11-28T00:00:00Z' }, null, ctx);
    expect(r.estado).toBe(esperado);
    expect(r.estado).not.toMatch(/CANCELADO/);
    expect(r.revisar).toBe(false);
  });

  test('expired + cancelled_at → EXPIRADO', () => {
    expect(etiquetaEstadoPedido('expired', 'failed')).toBe('EXPIRADO (el pago no se completó)');
    expect(resolverEstadoPedido({ ...base, status: 'expired', payment_status: 'failed', cancelled_at: '2026-11-28T00:00:00Z' }, null, ctx).estado).toMatch(/^EXPIRADO/);
  });

  test('cerrados: cancelado, rechazado, reembolsado', () => {
    expect(etiquetaEstadoPedido('cancelled', 'failed')).toBe('CANCELADO');
    expect(etiquetaEstadoPedido('rejected', 'pending')).toBe('RECHAZADO');
    expect(etiquetaEstadoPedido('refunded', 'refunded')).toBe('REEMBOLSADO');
  });

  test('pendiente: pagado sin confirmar y pendiente de pago', () => {
    expect(etiquetaEstadoPedido('pending', 'paid')).toBe('PAGADO, PENDIENTE DE CONFIRMACIÓN');
    expect(etiquetaEstadoPedido('pending', 'pending')).toBe('PENDIENTE DE PAGO');
  });

  test('un estado desconocido nunca sale crudo', () => {
    expect(etiquetaEstadoPedido('on_hold_x', 'paid')).toBe('EN PROCESO');
    expect(etiquetaEstadoPedido(null, null)).toBe('EN PROCESO');
  });

  test('cancelado + pagado: los dos datos y la marca REVISAR CON ASESOR', () => {
    const t = formatearPedidoChat({ ...base, status: 'cancelled', payment_status: 'paid' }, ctx);
    expect(t).toContain(`ESTADO: CANCELADO | ${MARCA_REVISAR}`);
    expect(t).toContain('PAGO: pagado');
  });

  test('cancelado + fallido: cancelado, sin marca', () => {
    const t = formatearPedidoChat({ ...base, status: 'cancelled', payment_status: 'failed' }, ctx);
    expect(t).toContain('ESTADO: CANCELADO\n');
    expect(t).not.toContain(MARCA_REVISAR);
  });

  test('los estados vivos son los de web_orders_status_check', () => {
    expect([...ESTADOS_VIVOS].sort()).toEqual(['confirmed', 'delivered', 'in_delivery', 'pending', 'preparing', 'ready']);
  });
});

describe('línea de pago', () => {
  test('pagado con el nombre visible del medio y el descuento', () => {
    expect(lineaPagoPedido({ ...base, discount_total: 30000 }, ctx)).toBe('pagado · Mercado Pago · descuento aplicado $30.000');
  });

  test('contraentrega en camino con anticipo pagado: pago parcial y saldo al recibir (cobroEnPuerta)', () => {
    const p = { ...base, status: 'in_delivery', payment_status: 'partial', payment_method: 'cash', total: 120000, advance_amount: 55000, advance_status: 'paid' };
    expect(lineaPagoPedido(p, ctx)).toBe('pago parcial · Pago contra entrega · anticipo $55.000 pagado · saldo a pagar al recibir $65.000');
  });

  test('anticipo pendiente o vencido no descuenta del saldo', () => {
    const p = { ...base, status: 'pending', payment_status: 'pending', payment_method: 'cash', total: 120000, advance_amount: 55000 };
    expect(lineaPagoPedido({ ...p, advance_status: 'pending' }, ctx)).toContain('anticipo $55.000 pendiente · saldo a pagar al recibir $120.000');
    expect(lineaPagoPedido({ ...p, advance_status: 'expired' }, ctx)).toContain('anticipo $55.000 vencido');
  });

  test('contraentrega sin anticipo: se paga al recibir', () => {
    expect(lineaPagoPedido({ ...base, payment_status: 'pending', payment_method: 'cash', total: 80000 }, ctx)).toBe('pendiente · Pago contra entrega · se paga al recibir $80.000');
  });

  test('la copia de cobroEnPuerta da lo mismo que la original', () => {
    const casos: Array<[number | string | null, { monto: number | string | null; estado: string | null }]> = [
      [120000, { monto: 55000, estado: 'paid' }],
      [120000, { monto: 55000, estado: 'pending' }],
      ['99999.995', { monto: '0.01', estado: 'paid' }],
      [null, { monto: 10, estado: 'paid' }],
      [1000, { monto: 5000, estado: 'paid' }],
    ];
    for (const [t, a] of casos) expect(cobroEnPuerta(t, a)).toBe(cobroOriginal(t, a));
  });
});

describe('envío y guía', () => {
  test('sin envío: «Aún sin guía»', () => {
    expect(lineaEnvioPedido(null, ctx)).toBe('Aún sin guía');
  });

  test('con guía: estado en palabras y enlace público de seguimiento; nunca el TRK interno', () => {
    const l = lineaEnvioPedido(envio({ status: 'pending', tracking_number: 'TRKMX162CEODPOR' }), ctx);
    expect(l).toBe('guía DEL-HP-0001 · estado del envío: Preparando · seguimiento: https://tienda.example.com/consultar-pedido?guia=DEL-HP-0001');
    expect(l).not.toContain('TRK');
  });

  test('en reparto con domiciliario propio: solo su nombre de pila al comprador', () => {
    const e = envio({ status: 'out_for_delivery', driver_name: 'carlos andrés pérez' });
    expect(lineaEnvioPedido(e, ctx)).toContain('estado del envío: En camino · lo lleva Carlos');
    expect(lineaEnvioPedido(e, { ...ctx, audiencia: 'interno' })).toContain('lo lleva carlos andrés pérez');
  });

  test('transportadora con número y enlace (plantilla), entregado, novedad y devuelto', () => {
    const t = lineaEnvioPedido(envio({ status: 'in_transit', carrier_name: 'Servientrega', tracking_number: '240012345678', carrier_tracking_url_template: 'https://s.example.com/r?g={tracking_number}' }), ctx);
    expect(t).toContain('transportadora Servientrega (número 240012345678) · enlace de la transportadora: https://s.example.com/r?g=240012345678');
    expect(lineaEnvioPedido(envio({ status: 'delivered', delivered_at: '2026-11-28T04:30:00Z' }), ctx)).toContain('Entregado · entregado el 27 de noviembre de 2026');
    expect(lineaEnvioPedido(envio({ status: 'failed_attempt', exception_reason: 'No había nadie', failed_attempts: 1 }), ctx)).toContain('No se pudo entregar · novedad: No había nadie (1 intento fallido)');
    expect(lineaEnvioPedido(envio({ status: 'returned' }), ctx)).toContain('estado del envío: Devuelto');
  });

  test('un enlace externo que no es http(s) no se pinta', () => {
    expect(lineaEnvioPedido(envio({ carrier_name: 'X', external_tracking_url: 'javascript:alert(1)' }), ctx)).not.toContain('javascript');
  });

  test('sin dominio no hay enlace de seguimiento', () => {
    expect(enlaceConsultaGuia(null, 'DEL-1')).toBeNull();
    expect(lineaEnvioPedido(envio(), { ...ctx, dominio: null })).not.toContain('seguimiento');
  });
});

describe('fecha estimada', () => {
  test('futura: la del pedido, en la zona de la organización', () => {
    // 2026-12-04T01:34Z = 3 de diciembre 8:34 p. m. en Bogotá.
    expect(lineaFechaEstimada({ ...base, estimated_delivery_at: '2026-12-04T01:34:00Z' }, null, ctx)).toMatch(/^Llega el jueves 3 de diciembre hacia las 8:34/);
  });

  test('futura: el día del envío (date) si el pedido no trae hora', () => {
    expect(lineaFechaEstimada({ ...base, status: 'in_delivery' }, envio({ status: 'out_for_delivery', expected_delivery_date: '2026-12-08' }), ctx)).toBe('Llega el martes 8 de diciembre');
  });

  test('pasada: no se presenta como futura y se ofrece un asesor', () => {
    const l = lineaFechaEstimada({ ...base, estimated_delivery_at: '2026-11-20T15:00:00Z' }, null, ctx);
    expect(l).toBe('la fecha estimada era el 20 de noviembre de 2026 y ya pasó; no la presentes como futura y ofrece un asesor');
  });

  test('nula: rango de los tiempos configurados, o no se promete nada', () => {
    const tiempos = { domicilio: { alistar: '2 días', entrega: '10 días' } };
    expect(lineaFechaEstimada(base, null, { ...ctx, tiempos })).toBe('sin fecha guardada; normalmente 2 días de alistado + 10 días de entrega (aproximado)');
    expect(lineaFechaEstimada(base, null, ctx)).toBe('sin fecha estimada guardada; no prometas una fecha');
  });

  test('en estados finales no hay fecha estimada', () => {
    expect(lineaFechaEstimada({ ...base, status: 'delivered', estimated_delivery_at: '2026-12-04T01:34:00Z' }, null, ctx)).toBeNull();
    expect(lineaFechaEstimada({ ...base, status: 'cancelled' }, null, ctx)).toBeNull();
  });

  test('23:30 en Bogotá no salta de día (compra y fecha estimada)', () => {
    const t = formatearPedidoChat({ ...base, created_at: '2026-11-28T04:30:00Z', estimated_delivery_at: '2026-12-02T04:30:00Z' }, ctx);
    expect(t).toContain('Fecha de compra: 27 de noviembre de 2026');
    expect(t).toContain('Llega el martes 1 de diciembre hacia las 11:30');
  });
});

describe('bloque completo (lo que lee la IA)', () => {
  test('EGO-0100 confirmado, pagado, con cancelled_at viejo y guía pendiente', () => {
    const t = formatearPedidoChat({
      ...base,
      order_number: 'EGO-0100',
      cancelled_at: '2026-11-27T00:00:00Z',
      estimated_delivery_at: '2026-12-04T01:34:00Z',
      envio: envio({ shipment_number: 'DEL-EGO-0100', status: 'pending', tracking_number: 'TRKMX162CEODPOR' }),
    }, ctx);
    expect(t.split('\n')[0]).toBe('- Pedido EGO-0100 | $59.900 | domicilio | Fecha de compra: 27 de noviembre de 2026');
    expect(t).toContain('  ESTADO: CONFIRMADO / EN PREPARACIÓN\n');
    expect(t).toContain('  PAGO: pagado · Mercado Pago\n');
    expect(t).toContain('  ENVÍO: guía DEL-EGO-0100 · estado del envío: Preparando · seguimiento: https://tienda.example.com/consultar-pedido?guia=DEL-EGO-0100\n');
    expect(t).toMatch(/ {2}ENTREGA ESTIMADA: Llega el jueves 3 de diciembre/);
    expect(t).not.toMatch(/CANCELADO|TRK/);
  });
});
