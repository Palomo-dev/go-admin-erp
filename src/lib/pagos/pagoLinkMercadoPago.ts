/**
 * «Mercado Pago con link»: la tienda conecta el link que creó en Mercado Pago, el comprador escribe
 * el valor y paga, y el pedido se confirma solo si no hay dudas o lo verifica una persona aquí.
 * Convive con «Mercado Pago con credenciales» (`mp_checkout`): si la tienda tiene los dos, el link
 * sale cuando el pago con credenciales es rechazado; si solo tiene el link, sale desde el principio.
 *
 * Reglas puras (sin red, base ni React). Las del link son las mismas de la tienda
 * (goadmin-websites, `lib/payments/pagoLinkReglas.ts`): si cambian, cambian en los dos.
 */

/** Código del conector, del método de pago y de `web_orders.payment_method`. */
export const METODO_PAGO_LINK = 'mp_link';

export function esMetodoPagoLink(codigo: string | null | undefined): boolean {
  return (codigo ?? '').trim().toLowerCase() === METODO_PAGO_LINK;
}

const DOMINIOS_LINK = /^(?:[a-z0-9-]+\.)*(?:mercadopago\.com(?:\.[a-z]{2})?|mercadopago\.cl|mpago\.la|mpago\.li)$/i;

/** El link si es `https` y de Mercado Pago; si no, null (la tienda no lo ofrecería). */
export function linkMercadoPago(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const texto = valor.trim();
  if (!texto || texto.length > 300) return null;
  try {
    const url = new URL(texto);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!DOMINIOS_LINK.test(url.hostname) || url.pathname.replace(/\/+$/, '') === '') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** «#197 075-770» → «197075770». Sin 6 a 20 dígitos: null. */
export function numeroOperacion(valor: unknown): string | null {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null;
  const limpio = String(valor).replace(/[\s#.\-]/g, '');
  return /^\d{6,20}$/.test(limpio) ? limpio : null;
}

/** El Access Token termina en el id de la cuenta dueña. Sin ese formato: null. */
export function cuentaDeToken(token: string | null | undefined): string | null {
  const m = /-(\d{5,20})$/.exec((token ?? '').trim());
  return m ? m[1] : null;
}

/** Lo que se lee de un pago del API de Mercado Pago. */
export interface PagoMercadoPago {
  id?: number | string | null;
  status?: string | null;
  transaction_amount?: number | string | null;
  currency_id?: string | null;
  external_reference?: string | null;
  date_approved?: string | null;
  date_created?: string | null;
  collector_id?: number | string | null;
  collector?: { id?: number | string | null } | null;
  payment_method_id?: string | null;
}

/** Pago que ve quien verifica. Nunca lleva datos del pagador. */
export interface PagoParaVerificar {
  operacion: string;
  monto: number;
  fecha: string | null;
  medio: string | null;
  /** `exacto` y `sobra` completan el pedido; `falta` queda como abono; `usado` y `no_aprobado` no se eligen. */
  calce: 'exacto' | 'falta' | 'sobra' | 'usado' | 'no_aprobado';
  /** Pedido que ya usó este pago (solo si es de la misma organización). */
  usadoEn: string | null;
}

const TOLERANCIA = 0.5;

/** ¿Es de esta cuenta, en la moneda de la organización y sin referencia? Una referencia lo ata a otro cobro con credenciales. */
export function puedeSerDelLink(pago: PagoMercadoPago, cuenta: string | null, moneda: string | null): boolean {
  if (numeroOperacion(pago.id) === null) return false;
  if (pago.currency_id && moneda && pago.currency_id !== moneda) return false;
  const cuentaPago = pago.collector_id ?? pago.collector?.id ?? null;
  if (cuenta && cuentaPago != null && String(cuentaPago) !== cuenta) return false;
  return !(pago.external_reference ?? '').trim();
}

export function pagoParaVerificar(
  pago: PagoMercadoPago,
  saldo: number,
  uso: { usado: boolean; pedido: string | null },
): PagoParaVerificar {
  const monto = Number(pago.transaction_amount) || 0;
  const diferencia = monto - saldo;
  return {
    operacion: numeroOperacion(pago.id) ?? '',
    monto,
    fecha: pago.date_approved ?? pago.date_created ?? null,
    medio: (pago.payment_method_id ?? '').trim() || null,
    calce: uso.usado
      ? 'usado'
      : pago.status !== 'approved'
        ? 'no_aprobado'
        : Math.abs(diferencia) < TOLERANCIA ? 'exacto' : diferencia < 0 ? 'falta' : 'sobra',
    usadoEn: uso.usado ? uso.pedido : null,
  };
}

export function sePuedeElegir(p: Pick<PagoParaVerificar, 'calce'>): boolean {
  return p.calce !== 'usado' && p.calce !== 'no_aprobado';
}

const ORDEN: Record<PagoParaVerificar['calce'], number> = { exacto: 0, sobra: 1, falta: 2, usado: 3, no_aprobado: 4 };

/** Primero los que calzan exacto; dentro de cada grupo, el más reciente. */
export function ordenarParaVerificar(pagos: readonly PagoParaVerificar[]): PagoParaVerificar[] {
  return [...pagos].sort((a, b) => ORDEN[a.calce] - ORDEN[b.calce] || Date.parse(b.fecha ?? '') - Date.parse(a.fecha ?? '') || 0);
}

/** El que se propone marcado: solo si hay UN pago exacto. Con dos iguales, decide la persona. */
export function pagoPropuesto(pagos: readonly PagoParaVerificar[]): string | null {
  const exactos = pagos.filter((p) => p.calce === 'exacto');
  return exactos.length === 1 ? exactos[0].operacion : null;
}

/** Cómo queda el pedido con un pago por `monto`. */
export function resultadoDelPago(monto: number, saldo: number): { completo: boolean; falta: number; sobra: number } {
  const diferencia = Math.round((monto - saldo) * 100) / 100;
  const completo = diferencia > -TOLERANCIA || diferencia === -TOLERANCIA;
  return { completo, falta: completo ? 0 : -diferencia, sobra: diferencia >= TOLERANCIA ? diferencia : 0 };
}

export interface RespuestaPagosLink {
  total: number;
  abonado: number;
  saldo: number;
  /** Hay Access Token de la cuenta: se pudo preguntar a Mercado Pago. */
  conToken: boolean;
  /** Mercado Pago no respondió o rechazó el token (con `conToken`). */
  sinRespuesta: boolean;
  pagos: PagoParaVerificar[];
}
