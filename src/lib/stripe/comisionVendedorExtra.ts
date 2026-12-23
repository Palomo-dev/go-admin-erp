/**
 * SG-38 §2.5 — comisión del vendedor sobre EXTRAS pagados, con el contrato de
 * columnas de `seller_commissions` (commission_type, extra_type, base_amount,
 * refunded_amount, rate_used, currency, source_type, source_id; amount NULL =
 * «por definir con Juan»). La de los planes está en `comisionVendedorPlan`.
 *
 * - Un cargo = una comisión: `source_type` + `source_id` (índice único).
 *   Complementos mensuales → `stripe_invoice` (cada factura pagada).
 *   Pagos únicos (créditos, minutos, facturas) → `stripe_payment_intent`:
 *   no tienen `stripe_invoice_id`, y el reembolso (`charge.refunded`) trae el
 *   payment_intent.
 * - Base = lo cobrado neto de IVA de ese cargo; neta = base − reembolsos.
 * - Tasa = `sellers.commission_rate`. Sin tasa → `rate_used` y `amount` NULL.
 * - Sin vendedor ligado a la org (`seller_referrals`) → no hay comisión.
 * Solo servidor (service_role).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TipoCargoExtra } from './clienteStripeOrg';

export type FuenteCargo = 'stripe_invoice' | 'stripe_payment_intent';

export interface CargoExtra {
  organizationId: number;
  sellerId: string;
  extraType: TipoCargoExtra;
  /** Cobrado (sin IVA), en unidades de la moneda (US$ o pesos). */
  baseAmount: number;
  currency: string;
  sourceType: FuenteCargo;
  sourceId: string;
  stripeSubscriptionId?: string | null;
  stripeInvoiceId?: string | null;
  stripeEventId?: string | null;
}

const dos = (n: number) => Math.round(n * 100) / 100;

/** Monto de la comisión; null si no hay tasa («por definir con Juan»). */
export function montoComision(base: number, reembolsado: number, tasa: number | null): number | null {
  if (tasa == null || !Number.isFinite(tasa)) return null;
  return dos((Math.max(0, base - Math.max(0, reembolsado)) * tasa) / 100);
}

/** Fila de `seller_commissions` según el contrato (puro). */
export function filaComisionExtra(c: CargoExtra, tasa: number | null): Record<string, unknown> {
  return {
    seller_id: c.sellerId,
    organization_id: c.organizationId,
    subscription_id: c.stripeSubscriptionId ?? null,
    stripe_invoice_id: c.stripeInvoiceId ?? null,
    stripe_event_id: c.stripeEventId ?? null,
    status: 'pending',
    commission_type: 'extra',
    extra_type: c.extraType,
    base_amount: dos(c.baseAmount),
    refunded_amount: 0,
    rate_used: tasa,
    amount: montoComision(c.baseAmount, 0, tasa),
    currency: c.currency.toLowerCase(),
    source_type: c.sourceType,
    source_id: c.sourceId,
    notes: tasa == null ? 'Tasa por definir con Juan' : null,
  };
}

export type ResultadoComision = 'creada' | 'ya_existe' | 'sin_vendedor' | 'sin_cobro';

export type ColumnaTasa = 'commission_rate' | 'enterprise_commission_rate';

/**
 * Tasa del vendedor; null = sin definir. Un fallo de lectura LANZA: tomarlo por
 * «sin tasa» dejaría la comisión en blanco para siempre.
 */
export async function tasaVendedor(sb: SupabaseClient, sellerId: string, columna: ColumnaTasa = 'commission_rate'): Promise<number | null> {
  const { data, error } = await sb.from('sellers').select(columna).eq('id', sellerId).maybeSingle();
  if (error) throw new Error(`Tasa del vendedor: ${error.message}`);
  const v = (data as Partial<Record<ColumnaTasa, number | string | null>> | null)?.[columna];
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Inserta la comisión. Repetida (23505: misma factura o mismo cargo) → `ya_existe`; otro error lanza. */
export async function insertarComision(sb: SupabaseClient, fila: Record<string, unknown>): Promise<'creada' | 'ya_existe'> {
  const { error } = await sb.from('seller_commissions').insert(fila);
  if (!error) return 'creada';
  if (error.code === '23505') return 'ya_existe';
  throw new Error(`No se registró la comisión de ${String(fila.source_id)}: ${error.message}`);
}

/**
 * Comisión de un extra. Lanza si la base falla: el webhook responde 500, Stripe
 * reintenta y, como cada cargo solo admite una comisión, no se duplica.
 */
export async function registrarComisionExtra(sb: SupabaseClient, c: Omit<CargoExtra, 'sellerId'> & { sellerId: string | null }): Promise<ResultadoComision> {
  if (!c.sellerId) return 'sin_vendedor';
  if (!(c.baseAmount > 0)) return 'sin_cobro';
  const tasa = await tasaVendedor(sb, c.sellerId);
  return insertarComision(sb, filaComisionExtra({ ...c, sellerId: c.sellerId }, tasa));
}

/**
 * Reembolso de un cargo: guarda lo reembolsado (proporcional a la base sin
 * IVA) y recalcula el monto. Vale para planes y extras. Una comisión ya pagada
 * al vendedor no se toca (se avisa). Lanza si la base falla; repetirlo da lo
 * mismo porque Stripe manda el total reembolsado, no el incremento.
 */
export async function aplicarReembolsoComision(
  sb: SupabaseClient,
  sourceType: FuenteCargo,
  sourceId: string,
  reembolsadoBruto: number,
  cobradoBruto: number,
): Promise<boolean> {
  const { data, error } = await sb
    .from('seller_commissions')
    .select('id, base_amount, rate_used, status')
    .eq('source_type', sourceType)
    .eq('source_id', sourceId)
    .maybeSingle();
  if (error) throw new Error(`Reembolso de comisión (lectura): ${error.message}`);
  if (!data) return false;
  const fila = data as { id: string; base_amount: number | null; rate_used: number | null; status: string };
  if (fila.status === 'paid') {
    console.warn('[comisión 2.5] Reembolso sobre una comisión ya pagada; revisar a mano:', sourceId);
    return false;
  }
  const base = Number(fila.base_amount ?? 0);
  const proporcion = cobradoBruto > 0 ? Math.min(1, Math.max(0, reembolsadoBruto / cobradoBruto)) : 0;
  const reembolsado = dos(base * proporcion);
  const tasa = fila.rate_used == null ? null : Number(fila.rate_used);
  const { error: e2 } = await sb
    .from('seller_commissions')
    .update({ refunded_amount: reembolsado, amount: montoComision(base, reembolsado, tasa) })
    .eq('id', fila.id);
  if (e2) throw new Error(`Reembolso de comisión (escritura): ${e2.message}`);
  return true;
}
