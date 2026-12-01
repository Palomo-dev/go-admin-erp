/**
 * Fecha estimada de entrega contada DESDE EL DESPACHO (2026-11-28, t574u). Caso real: comercios que
 * despachan varios días después de confirmar avisaban «En reparto» con la fecha de la confirmación,
 * ya vencida; la guía decía «Impreso hoy» y parecía que llegaba hoy; el historial decía solo la hora.
 * Todo en America/Bogota (UTC-5).
 */
jest.mock('@/lib/services/crm/email/resendClient', () => ({ getMasterResend: jest.fn(), getMasterResendKey: jest.fn(() => null), getResendClient: jest.fn() }));
jest.mock('@/lib/services/crm/email/domainsService', () => ({ resolveSender: jest.fn() }));
jest.mock('@/lib/website/urlPublicaOrg.server', () => ({ hostPublicoOrg: jest.fn() }));
jest.mock('@/lib/hooks/useOrganization', () => ({ getOrganizationId: jest.fn(() => 1) }));
jest.mock('@/lib/services/organizationTimezoneService', () => ({ getOrganizationTimezone: jest.fn(async () => 'America/Bogota') }));

import es from '../../../../messages/es.json';
import {
  FABRICA_ENTREGA_COMERCIO,
  fechaEntregaAlDespachar,
  normalizarAjustesTiempos,
  tiemposDeFabrica,
  type AjustesTiemposPedidos,
} from '@/lib/pos/pedidosWeb/tiemposPedidos';
import { fechaPuestaAMano, planFechaEstimada, type EntradaPlanFecha } from '../fechaEstimadaDespacho';
import { fechaInicialHoja } from '../fechaEstimadaApi';
import { datosRotuloDeEnvio, rotulosParaImprimir, textosRotulo, type EnvioParaRotulo, type TraducirRotulo } from '../rotuloEnvio';
import { estimacionEnZona, formatAproxEnZona } from '@/lib/utils/dateDisplay';
import { textoAviso, textoEstimacionCorto } from '@/lib/pos/pedidosWeb/avisosCliente';
import { entregaAproxDelEnvio } from '@/lib/services/logistica/avisosEnvioService';
import { armarCorreoEstado } from '@/lib/services/orderStatusEmailService';

const TZ = 'America/Bogota';
/** Confirmado el lunes 30-nov-2026 10:00 en Bogotá. */
const CONFIRMADO = new Date('2026-11-30T15:00:00Z');
/** Despachado el jueves 10-dic-2026 14:00 en Bogotá (10 días después). */
const DESPACHO = new Date('2026-12-10T19:00:00Z');

const ajustes = (raw: unknown): AjustesTiemposPedidos => normalizarAjustesTiempos(raw);

describe('valores de fábrica (confirmación)', () => {
  test('comercio entrega en 15 días, para todas las organizaciones', () => {
    expect(FABRICA_ENTREGA_COMERCIO).toEqual({ valor: 15, unidad: 'dias' });
    expect(tiemposDeFabrica('comercio').domicilio.entrega).toEqual({ valor: 15, unidad: 'dias' });
    expect(tiemposDeFabrica('comercio').transportadora.entrega).toEqual({ valor: 15, unidad: 'dias' });
    expect(tiemposDeFabrica('restaurante').domicilio.entrega).toEqual({ valor: 30, unidad: 'minutos' });
  });
});

describe('fechaEntregaAlDespachar', () => {
  test('despacho varios días después: se cuenta desde el despacho, no desde la confirmación', () => {
    const r = fechaEntregaAlDespachar({ ajustes: null, sedeId: 1, deliveryType: 'delivery_own', vertical: 'comercio', despacho: DESPACHO });
    expect(r).toEqual({ estimadoAt: new Date('2026-12-25T19:00:00Z'), origen: 'fabrica' });
    // La de la confirmación (30-nov + 1 + 15) ya habría quedado atrás frente a esta.
    expect(r!.estimadoAt.getTime()).toBeGreaterThan(CONFIRMADO.getTime() + 16 * 86_400_000);
  });

  test('manda el tiempo del panel: sede → general; la tarifa solo sin tiempo guardado', () => {
    const a = ajustes({ por_tipo: { domicilio: { entrega: { valor: 3, unidad: 'dias' } } }, por_sede: { '7': { domicilio: { entrega: { valor: 2, unidad: 'dias' } } } } });
    expect(fechaEntregaAlDespachar({ ajustes: a, sedeId: 7, deliveryType: 'delivery_own', vertical: 'comercio', despacho: DESPACHO, diasTransitoTarifa: 8 })).toEqual({
      estimadoAt: new Date('2026-12-12T19:00:00Z'),
      origen: 'configuracion',
    });
    expect(fechaEntregaAlDespachar({ ajustes: a, sedeId: 9, deliveryType: 'delivery_own', vertical: 'comercio', despacho: DESPACHO })!.estimadoAt).toEqual(new Date('2026-12-13T19:00:00Z'));
    expect(fechaEntregaAlDespachar({ ajustes: null, sedeId: 9, deliveryType: 'delivery_third_party', vertical: 'comercio', despacho: DESPACHO, diasTransitoTarifa: 4 })).toEqual({
      estimadoAt: new Date('2026-12-14T19:00:00Z'),
      origen: 'tarifa',
    });
  });

  test('restaurante en minutos; recoger en tienda no promete entrega', () => {
    expect(fechaEntregaAlDespachar({ ajustes: null, sedeId: null, deliveryType: 'delivery_own', vertical: 'restaurante', despacho: DESPACHO })!.estimadoAt).toEqual(new Date('2026-12-10T19:30:00Z'));
    expect(fechaEntregaAlDespachar({ ajustes: null, sedeId: null, deliveryType: 'pickup', vertical: 'comercio', despacho: DESPACHO })).toBeNull();
  });

  test('pedido programado: si su fecha es posterior manda la programada; si es anterior, la cuenta', () => {
    const base = { ajustes: ajustes({ por_tipo: { domicilio: { entrega: { valor: 2, unidad: 'dias' } } } }), sedeId: null, deliveryType: 'delivery_own', vertical: 'comercio' as const, despacho: DESPACHO };
    expect(fechaEntregaAlDespachar({ ...base, programadoPara: '2026-12-20T15:00:00Z' })).toEqual({ estimadoAt: new Date('2026-12-20T15:00:00Z'), origen: 'programado' });
    expect(fechaEntregaAlDespachar({ ...base, programadoPara: '2026-12-05T15:00:00Z' })).toEqual({ estimadoAt: new Date('2026-12-12T19:00:00Z'), origen: 'configuracion' });
  });
});

describe('planFechaEstimada (envío y pedido iguales)', () => {
  const calculo = { estimadoAt: new Date('2026-12-25T19:00:00Z'), origen: 'fabrica' as const };
  const entrada = (p: Partial<EntradaPlanFecha> = {}): EntradaPlanFecha => ({
    momento: 'despacho',
    manual: false,
    envio: { status: 'out_for_delivery', expected_delivery_date: '2026-12-16', metadata: {} },
    pedido: { status: 'in_delivery', estimated_delivery_at: '2026-12-16T15:00:00Z' },
    calculo,
    zona: TZ,
    ahora: DESPACHO,
    ...p,
  });

  test('despacho: el envío queda con el día y el pedido con el instante de la cuenta', () => {
    const plan = planFechaEstimada(entrada());
    expect(plan?.envio).toEqual({ expected_delivery_date: '2026-12-25', fecha_estimada: { origen: 'fabrica', momento: 'despacho', fecha: '2026-12-25', at: DESPACHO.toISOString() } });
    expect(plan?.pedido).toEqual({ estimated_delivery_at: '2026-12-25T19:00:00.000Z' });
  });

  test('envío sin expected_delivery_date (creado antes de los tiempos): ya no queda null', () => {
    expect(planFechaEstimada(entrada({ envio: { status: 'assigned', expected_delivery_date: null } }))?.envio?.expected_delivery_date).toBe('2026-12-25');
    // Sin cuenta posible: se copia la del pedido.
    const soloCopia = planFechaEstimada(entrada({ envio: { status: 'pending', expected_delivery_date: null }, calculo: null }));
    expect(soloCopia).toEqual({
      envio: { expected_delivery_date: '2026-12-16', fecha_estimada: { origen: 'pedido', momento: 'despacho', fecha: '2026-12-16', at: DESPACHO.toISOString() } },
      pedido: null,
    });
  });

  test('fecha puesta a mano en «Asignar»: manda, va al pedido y no se recalcula al salir', () => {
    const asignar = planFechaEstimada(entrada({ momento: 'asignar', manual: true, envio: { status: 'assigned', expected_delivery_date: '2026-12-12' } }));
    expect(asignar?.envio?.fecha_estimada.origen).toBe('manual');
    expect(asignar?.envio?.expected_delivery_date).toBe('2026-12-12');
    expect(asignar?.pedido?.estimated_delivery_at.startsWith('2026-12-12')).toBe(true);
    expect(fechaPuestaAMano({ fecha_estimada: asignar!.envio!.fecha_estimada as unknown as Record<string, unknown> })).toBe(true);

    const salir = planFechaEstimada(
      entrada({ envio: { status: 'out_for_delivery', expected_delivery_date: '2026-12-12', metadata: { fecha_estimada: { origen: 'manual' } } }, pedido: { status: 'in_delivery', estimated_delivery_at: '2026-12-12T19:00:00Z' } }),
    );
    expect(salir).toEqual({ envio: null, pedido: null });
  });

  test('hacia adelante: nunca toca envíos ni pedidos cerrados', () => {
    expect(planFechaEstimada(entrada({ envio: { status: 'delivered', expected_delivery_date: '2026-12-01' } }))).toBeNull();
    expect(planFechaEstimada(entrada({ pedido: { status: 'delivered', estimated_delivery_at: null } }))?.pedido).toBeNull();
  });

  test('hoja «Asignar»: valor inicial = el día de la cuenta (el más lejano si difieren)', () => {
    expect(fechaInicialHoja({ a: '2026-12-25', b: '2026-12-20', c: null }, ['a', 'b', 'c'])).toBe('2026-12-25');
    expect(fechaInicialHoja({}, ['a'])).toBe('');
  });
});

describe('aviso «En reparto» (WhatsApp y correo)', () => {
  test('usa la fecha del envío recalculada; otro día → día y mes completos', () => {
    const e = entregaAproxDelEnvio('2026-12-25', '2026-12-04T15:00:00Z', TZ, DESPACHO);
    expect(e).toMatchObject({ relativo: null, fechaLarga: 'viernes 25 de diciembre', hora: '' });
    const t = textoAviso('en_camino', { cliente: 'Ana', numero: 'WO-358-1', negocio: 'Hogar', entregaAprox: e, zonaHoraria: 'hora de Bogota' });
    expect(t).toContain('Llega el viernes 25 de diciembre.');
    expect(t).not.toMatch(/4 dic|hoy alrededor/);
    expect(textoEstimacionCorto(e)).toBe('viernes 25 de diciembre');
    const c = armarCorreoEstado({ estado: 'in_delivery', numeroPedido: 'WO-358-1', nombreCliente: 'Ana', nombreNegocio: 'Hogar', urlSeguimiento: null, listoAprox: null, entregaAprox: textoEstimacionCorto(e) });
    // Plantilla única (Figma C5, 2026-11-25): en camino la fila se llama «Llega aprox.».
    expect(c.text).toContain('Llega aprox.: viernes 25 de diciembre');
  });

  test('mismo día que el pedido: conserva la hora del pedido; hoy dice «hoy alrededor de…»', () => {
    const e = entregaAproxDelEnvio('2026-12-10', '2026-12-10T21:30:00Z', TZ, DESPACHO);
    expect(e).toMatchObject({ relativo: 'hoy', hora: '16:30' });
    expect(textoAviso('en_camino', { cliente: 'Ana', numero: 'WO-1', negocio: 'H', entregaAprox: e, zonaHoraria: 'hora de Bogota' })).toContain('Llega hoy alrededor de las 16:30 (hora de Bogota).');
    expect(entregaAproxDelEnvio(null, null, TZ, DESPACHO)).toBeNull();
  });
});

describe('guía impresa', () => {
  type Arbol = { [k: string]: string | Arbol };
  const mensajes = (es as unknown as { logistica: { rotulo: Arbol } }).logistica.rotulo;
  const t: TraducirRotulo = (clave, valores = {}) => {
    const m = clave.split('.').reduce<string | Arbol>((n, k) => (n as Arbol)[k], mensajes);
    if (typeof m !== 'string') throw new Error(`Falta ${clave}`);
    return m.replace(/\{(\w+)\}/g, (_, k: string) => String(valores[k] ?? `{${k}}`));
  };
  const envio = (p: Partial<EnvioParaRotulo>): EnvioParaRotulo => ({
    id: 'e1',
    shipment_number: 'DEL-WO-358-1',
    source_type: 'web_order',
    fulfillment_mode: 'own',
    metadata: { web_order_number: 'WO-358-1' },
    ...p,
  });
  const pie = (p: Partial<EnvioParaRotulo>) =>
    rotulosParaImprimir(
      [datosRotuloDeEnvio(envio(p), { formatearMonto: (m) => `$ ${m}`, formatearFecha: () => '10 dic 2026, 14:00', ahora: DESPACHO.toISOString() })],
      1,
    ).map((d) => textosRotulo(d, t, (kg) => String(kg)))[0].footer;

  test('sin despachar: no sale la hora de impresión; sale la entrega estimada con su etiqueta', () => {
    const f = pie({ dispatched_at: null, expected_delivery_date: '2026-12-25' });
    expect(f).toBe('Entrega estimada vie 25 dic · Pedido web WO-358-1');
    expect(f).not.toMatch(/Impreso/);
  });

  test('despachado: el despacho con su etiqueta y, aparte, la entrega estimada', () => {
    expect(pie({ dispatched_at: '2026-12-10T19:00:00Z', expected_delivery_date: '2026-12-25' })).toBe('Entrega estimada vie 25 dic · Despachado 10 dic 2026, 14:00 · Pedido web WO-358-1');
    expect(pie({ dispatched_at: null, expected_delivery_date: null })).toBe('Pedido web WO-358-1');
  });
});

describe('historial del pedido («Entregado · aprox …»)', () => {
  test('hoy: solo la hora; otro día: día y mes', () => {
    expect(formatAproxEnZona('2026-12-10T21:30:00Z', TZ, DESPACHO)).toBe('16:30');
    expect(formatAproxEnZona('2026-12-25T19:00:00Z', TZ, DESPACHO)).toBe('vie 25 dic, 14:00');
    expect(formatAproxEnZona('2026-12-11T19:00:00Z', TZ, DESPACHO)).toBe('vie 11 dic, 14:00');
    expect(formatAproxEnZona(null, TZ, DESPACHO)).toBe('');
    expect(estimacionEnZona('2026-12-25T19:00:00Z', TZ, DESPACHO)?.fechaLarga).toBe('viernes 25 de diciembre');
  });
});
