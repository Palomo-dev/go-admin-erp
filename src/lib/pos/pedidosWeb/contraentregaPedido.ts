/**
 * Pedido web contraentrega y su anticipo (Figma «05 POS y ventas» 3014:194407, pantallas 04–07).
 * Puro (sin React ni Supabase): lo prueba __tests__/contraentregaPedido.test.ts.
 *
 * Un pedido es contraentrega si NO es de pasarela (`pedidoEsDePasarela`, la misma regla del cobro
 * en caja), su método es efectivo o contraentrega (o no tiene método: la tienda lo trata como
 * efectivo) y va a domicilio, propio o con transportadora. Lo que se cobra en la puerta es
 * `cobroEnPuerta` (total − anticipo PAGADO), del módulo compartido con la tienda.
 */
import { cobroEnPuerta } from '@/lib/contraentrega/reglaContraentrega';
import { pedidoEsDePasarela } from '@/lib/pos/pedidosWeb/metodosCaja';

export const METODOS_CONTRAENTREGA: ReadonlySet<string> = new Set([
  '', 'cash', 'efectivo', 'cash_on_delivery', 'contraentrega', 'contra_entrega',
]);

export interface PedidoContraentrega {
  status?: string | null;
  total?: number | string | null;
  delivery_type?: string | null;
  payment_status?: string | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  advance_amount?: number | string | null;
  advance_status?: string | null;
  advance_due_at?: string | null;
}

export type EstadoAnticipo = 'sin_anticipo' | 'pendiente' | 'pagado' | 'vencido';

/** Estados en que el pedido ya no sale a la calle (o ya llegó). */
const CERRADOS: ReadonlySet<string> = new Set(['delivered', 'cancelled', 'rejected', 'refunded', 'expired']);

export function esPedidoContraentrega(o: PedidoContraentrega): boolean {
  if (o.delivery_type !== 'delivery_own' && o.delivery_type !== 'delivery_third_party') return false;
  if (pedidoEsDePasarela(o)) return false;
  return METODOS_CONTRAENTREGA.has((o.payment_method ?? '').trim().toLowerCase());
}

/** ¿Tiene anticipo? (monto > 0, cualquier estado). */
export function tieneAnticipo(o: PedidoContraentrega): boolean {
  return (Number(o.advance_amount) || 0) > 0;
}

export function estadoAnticipo(o: PedidoContraentrega): EstadoAnticipo {
  if (!tieneAnticipo(o)) return 'sin_anticipo';
  if (o.advance_status === 'paid') return 'pagado';
  if (o.advance_status === 'expired' || o.status === 'expired') return 'vencido';
  return 'pendiente';
}

/** Lo que cobra el domiciliario o la transportadora: total − anticipo pagado. */
export function cobrarAlEntregar(o: PedidoContraentrega): number {
  return cobroEnPuerta(o.total, { monto: o.advance_amount, estado: o.advance_status });
}

/**
 * Holgura (en la moneda del pedido) con la que el anticipo pagado se considera el 100 % del total:
 * la misma regla de la base (`advance_amount >= total − 0,5`, SG-40).
 */
export const HOLGURA_ANTICIPO_TOTAL = 0.5;

/**
 * SG-40 (Contador DIAN 2026-12-07): ¿el anticipo PAGADO cubre el total del pedido? Pasa cuando la
 * sede pide un anticipo fijo mayor que el pedido y la tienda lo limita al total (`montoAnticipo`):
 * el cliente pagó el 100 % por adelantado y en la puerta no se cobra nada.
 *
 * Operativamente el pedido está PAGADO (no «Contraentrega · Cobrar $0»), pero contablemente el
 * dinero sigue en 2805 hasta la entrega: el ingreso, la factura y el cruce 2805 → 1305 van al
 * marcar entregado, nunca al pagar.
 */
export function anticipoCubreTotal(o: PedidoContraentrega): boolean {
  if (!esPedidoContraentrega(o) || estadoAnticipo(o) !== 'pagado') return false;
  const total = Number(o.total) || 0;
  const anticipo = Number(o.advance_amount) || 0;
  return total > 0 && anticipo >= total - HOLGURA_ANTICIPO_TOTAL;
}

/**
 * ¿Se muestra como «Pagado» (con la pasarela del anticipo)? Contraentrega pagada al 100 % con el
 * anticipo, sin devolución y aún viva (abierta o entregada). Cancelados, vencidos y reembolsados
 * conservan su propia celda.
 */
export function pagadoPorAnticipo(o: PedidoContraentrega): boolean {
  if (o.payment_status === 'refunded') return false;
  if (['cancelled', 'rejected', 'refunded', 'expired'].includes(o.status ?? '')) return false;
  return anticipoCubreTotal(o);
}

/**
 * Estado de pago con el que se CONFIRMA el pedido. Pagado al 100 % con el anticipo se confirma
 * como contraentrega con anticipo (venta sin factura ni pago nuevo: `partial`), aunque la base ya
 * lo haya marcado `paid`: si se confirmara como pagado se crearía la factura y un pago duplicado al
 * confirmar, y el ingreso quedaría antes de la entrega.
 */
export function estadoPagoParaConfirmar<T extends PedidoContraentrega>(o: T): T['payment_status'] {
  return anticipoCubreTotal(o) ? 'partial' : o.payment_status;
}

/** Minutos que faltan para que venza el anticipo (redondeo hacia arriba; nunca negativo). `null` sin hora. */
export function minutosParaVencer(dueAt: string | null | undefined, ahora: Date): number | null {
  const t = Date.parse(dueAt ?? '');
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.ceil((t - ahora.getTime()) / 60_000));
}

/**
 * «Por cobrar al entregar»: lo que está en la calle de los pedidos contraentrega cargados
 * (no entregados ni cerrados, sin pagar del todo y con el anticipo, si lo piden, ya pagado).
 */
export function porCobrarAlEntregar(pedidos: readonly PedidoContraentrega[]): { monto: number; pedidos: number } {
  let monto = 0;
  let n = 0;
  for (const o of pedidos) {
    const valor = porCobrarEnPuerta(o);
    if (valor <= 0) continue;
    monto += valor;
    n += 1;
  }
  return { monto: Math.round(monto * 100) / 100, pedidos: n };
}

/**
 * Lo que este pedido tiene «Por cobrar en puerta» (0 si nada): contraentrega aún en la calle, sin
 * pagar del todo y con el anticipo, si lo piden, ya pagado. Es la regla de `porCobrarAlEntregar`
 * pedido a pedido (filtro «Estado del pago» de Pedidos online).
 */
export function porCobrarEnPuerta(o: PedidoContraentrega): number {
  if (!esPedidoContraentrega(o)) return 0;
  if (CERRADOS.has(o.status ?? '') || o.payment_status === 'paid') return 0;
  if (estadoAnticipo(o) === 'pendiente' || estadoAnticipo(o) === 'vencido') return 0;
  return Math.max(0, cobrarAlEntregar(o));
}

/** ¿Se puede confirmar? Con anticipo pendiente, no: «Falta el anticipo». */
export function bloqueoConfirmarPorAnticipo(o: PedidoContraentrega): 'FALTA_ANTICIPO' | null {
  return estadoAnticipo(o) === 'pendiente' && o.status === 'pending' ? 'FALTA_ANTICIPO' : null;
}

/**
 * ¿El saldo se cobra al ENTREGAR? Contraentrega con anticipo (las condiciones de la sede lo
 * pidieron, pagado o no): lo cobra el domiciliario o la transportadora (Cuadres), o «Cobrar» si el
 * cliente paga en la tienda. Confirmar el pedido nunca lo cobra en caja. Un pedido en efectivo sin
 * anticipo sigue como siempre (su «Marcar como pagado» al confirmar cobra en la caja).
 */
export function seCobraAlEntregar(o: PedidoContraentrega): boolean {
  return esPedidoContraentrega(o) && (tieneAnticipo(o) || (o.advance_status ?? null) !== null);
}

/**
 * Confirmación automática por anticipo pagado (pedido del dueño, 2026-11-24): «cuando el anticipo
 * aparezca pagado, se pone confirmado el pedido». La llama `/api/web-orders/[id]/auto-confirm`
 * cuando la tienda ve la transición del anticipo a pagado.
 *
 * - `confirmar`: contraentrega con el anticipo pagado, pago parcial (falta lo de la puerta, o el
 *   anticipo cubrió el 100 %: SG-40) y aún «Pendiente» → se confirma con la misma regla que el
 *   botón «Confirmar pedido».
 * - `ya_confirmado`: el mismo pedido ya avanzó (lo confirmó una persona, o un reintento): nada.
 * - `anticipo_vencido` (2026-11-25, base 20261125121000): el anticipo llegó con el pedido VENCIDO y
 *   la base no lo pudo reactivar (sin stock o más de 24 h): «Anticipo pagado · vencido». No se
 *   confirma; se avisa al cliente que lo estamos revisando y decide una persona.
 * - `no_aplica`: cualquier otro pedido (sin anticipo, anticipo sin pagar, de pasarela, cerrado…).
 */
export type DecisionConfirmacionAnticipo = 'confirmar' | 'ya_confirmado' | 'anticipo_vencido' | 'no_aplica';

const AVANZADOS: ReadonlySet<string> = new Set(['confirmed', 'preparing', 'ready', 'in_delivery', 'delivered']);

export function confirmacionPorAnticipo(o: PedidoContraentrega): DecisionConfirmacionAnticipo {
  // SG-40: pagado al 100 % con el anticipo puede llegar ya `paid` (la base lo marca así cuando el
  // pedido avanzó): se decide igual que el parcial, nunca como un pago completo de pasarela.
  if (!esPedidoContraentrega(o) || estadoAnticipo(o) !== 'pagado' || estadoPagoParaConfirmar(o) !== 'partial') {
    return 'no_aplica';
  }
  if (o.status === 'pending') return 'confirmar';
  if (o.status === 'expired') return 'anticipo_vencido';
  return AVANZADOS.has(o.status ?? '') ? 'ya_confirmado' : 'no_aplica';
}

/** Anticipo de un pedido en el cuadre del domiciliario (Figma 3014:194407 › 07). */
export interface AnticipoEnCuadre {
  numero: string;
  monto: number;
  pasarela: string | null;
}

/**
 * Anticipos YA PAGADOS de los pedidos de un cuadre: se ven aparte («Ya pagado en línea») para que
 * nadie los cobre dos veces. «Esperado» sigue siendo solo `cod_amount` (total − anticipo).
 */
export function anticiposDelCuadre(
  pedidos: readonly { order_number: string; advance_amount?: number | string | null; advance_status?: string | null; advance_gateway?: string | null }[],
): { total: number; items: AnticipoEnCuadre[] } {
  const items: AnticipoEnCuadre[] = [];
  for (const p of pedidos) {
    const monto = Number(p.advance_amount) || 0;
    if (p.advance_status !== 'paid' || monto <= 0) continue;
    items.push({ numero: p.order_number, monto: Math.round(monto * 100) / 100, pasarela: p.advance_gateway ?? null });
  }
  items.sort((a, b) => a.numero.localeCompare(b.numero));
  return { total: Math.round(items.reduce((s, i) => s + i.monto, 0) * 100) / 100, items };
}
