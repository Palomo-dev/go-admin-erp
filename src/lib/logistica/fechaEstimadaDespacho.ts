/**
 * Fecha estimada de entrega AL DESPACHAR (2026-11-28, pedido de Juan, t574u). Módulo puro: decide
 * qué escribir en `shipments.expected_delivery_date` (día) y en `web_orders.estimated_delivery_at`
 * (instante) cuando se asigna domiciliario o el envío / pedido pasa a «En reparto». Lo usa la ruta
 * `/api/logistica/envios/fecha-estimada` (servidor); aquí no hay Supabase.
 *
 * Por qué: la fecha se calculaba solo al confirmar (confirmación + alistar + entrega). Un comercio
 * que despacha días después avisaba al cliente una fecha ya vencida. Ahora, al despachar:
 *
 * - Se cuenta desde el despacho con el tiempo de entrega del panel Configuración › Ventas ›
 *   Pedidos online › Tiempos por defecto (`fechaEntregaAlDespachar`), para todas las
 *   organizaciones, sin valores por organización.
 * - Envío y pedido quedan con LA MISMA fecha (aviso, seguimiento, guía y envío iguales).
 * - Fecha puesta a mano en la hoja «Asignar» (`manual`): manda esa; pasar luego a «En reparto» no
 *   la recalcula (solo copia el día al pedido si no coincide). Queda en
 *   `shipments.metadata.fecha_estimada.origen = 'manual'`.
 * - Pedido programado (`scheduled_at`) posterior a la cuenta: manda el programado (la mayor).
 * - Nunca toca envíos cerrados (entregado, cancelado, devuelto) ni pedidos cerrados: el cambio es
 *   hacia adelante; lo ya despachado no se reescribe.
 * - Sin cálculo posible (recoger en tienda) pero con el envío sin fecha: se copia la del pedido
 *   (un envío creado antes de que el pedido tuviera sus tiempos no queda en null).
 */
import { toPlainDate, wallTimeToInstant } from '@/lib/utils/dateCore';
import { formatTimeInTz } from '@/lib/utils/dateDisplay';
import type { FechaDespacho } from '@/lib/pos/pedidosWeb/tiemposPedidos';

export type MomentoFechaEstimada = 'asignar' | 'despacho';

/** Estados del envío que ya no se tocan. */
export const ENVIO_CERRADO: ReadonlySet<string> = new Set(['delivered', 'cancelled', 'returned']);
/** Estados del pedido web que ya no se tocan. */
export const PEDIDO_CERRADO: ReadonlySet<string> = new Set(['delivered', 'cancelled', 'rejected', 'expired', 'refunded']);

export interface EnvioParaFecha {
  status: string | null;
  expected_delivery_date: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface PedidoParaFecha {
  status: string | null;
  estimated_delivery_at: string | null;
}

export interface MarcaFechaEstimada {
  origen: 'manual' | FechaDespacho['origen'] | 'pedido';
  momento: MomentoFechaEstimada;
  fecha: string;
  at: string;
}

export interface PlanFechaEstimada {
  envio: { expected_delivery_date: string; fecha_estimada: MarcaFechaEstimada } | null;
  pedido: { estimated_delivery_at: string } | null;
}

export interface EntradaPlanFecha {
  momento: MomentoFechaEstimada;
  /** La hoja «Asignar» mandó una fecha cambiada a mano (ya quedó en el envío por la RPC). */
  manual: boolean;
  envio: EnvioParaFecha;
  pedido: PedidoParaFecha | null;
  /** `fechaEntregaAlDespachar` (null = no aplica, p. ej. recoger en tienda). */
  calculo: FechaDespacho | null;
  zona: string;
  ahora: Date;
}

function esDia(v: unknown): v is string {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
}

/** `shipments.metadata.fecha_estimada.origen === 'manual'`. */
export function fechaPuestaAMano(metadata: Record<string, unknown> | null | undefined): boolean {
  const m = metadata?.fecha_estimada;
  return !!m && typeof m === 'object' && (m as { origen?: unknown }).origen === 'manual';
}

/**
 * Instante para el pedido a partir de un DÍA: ese día a la hora de la cuenta (o la de ahora), en la
 * zona de la organización. Así el pedido y el envío caen el mismo día calendario.
 */
export function instanteDelDia(dia: string, zona: string, referencia: Date): Date {
  return wallTimeToInstant(dia, formatTimeInTz(referencia, zona) || '12:00', zona);
}

export function planFechaEstimada(e: EntradaPlanFecha): PlanFechaEstimada | null {
  if (e.envio.status && ENVIO_CERRADO.has(e.envio.status)) return null;
  const pedidoAbierto = !!e.pedido && !(e.pedido.status && PEDIDO_CERRADO.has(e.pedido.status));
  const at = e.ahora.toISOString();
  const diaEnvio = esDia(e.envio.expected_delivery_date) ? e.envio.expected_delivery_date : null;
  const referencia = e.calculo?.estimadoAt ?? e.ahora;

  // Fecha a mano: la de la hoja (ya escrita por la RPC) o la que se dejó a mano al asignar.
  const aMano = (e.momento === 'asignar' && e.manual) || (e.momento === 'despacho' && fechaPuestaAMano(e.envio.metadata));
  if (aMano && diaEnvio) {
    const pedidoDia = e.pedido?.estimated_delivery_at ? toPlainDate(new Date(e.pedido.estimated_delivery_at), e.zona) : null;
    return {
      envio: e.momento === 'asignar' ? { expected_delivery_date: diaEnvio, fecha_estimada: { origen: 'manual', momento: e.momento, fecha: diaEnvio, at } } : null,
      pedido: pedidoAbierto && pedidoDia !== diaEnvio ? { estimated_delivery_at: instanteDelDia(diaEnvio, e.zona, referencia).toISOString() } : null,
    };
  }

  if (e.calculo) {
    const dia = toPlainDate(e.calculo.estimadoAt, e.zona);
    return {
      envio: { expected_delivery_date: dia, fecha_estimada: { origen: e.calculo.origen, momento: e.momento, fecha: dia, at } },
      pedido: pedidoAbierto ? { estimated_delivery_at: e.calculo.estimadoAt.toISOString() } : null,
    };
  }

  // Sin cuenta: solo que el envío no quede sin fecha si el pedido ya la tiene.
  if (!diaEnvio && e.pedido?.estimated_delivery_at) {
    const dia = toPlainDate(new Date(e.pedido.estimated_delivery_at), e.zona);
    if (dia) return { envio: { expected_delivery_date: dia, fecha_estimada: { origen: 'pedido', momento: e.momento, fecha: dia, at } }, pedido: null };
  }
  return null;
}
