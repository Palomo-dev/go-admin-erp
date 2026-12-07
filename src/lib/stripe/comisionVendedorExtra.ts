/**
 * SG-38 §2.5 — comisión del vendedor sobre EXTRAS pagados, con el contrato de
 * columnas de `propuestas/sellers/2_APLICAR_comisiones_vendedores.sql`
 * (commission_type, extra_type, base_amount, refunded_amount, rate_used,
 * currency, source_type, source_id; amount NULL = «por definir con Juan»).
 *
 * Esa migración está PROPUESTA, no aplicada: mientras las columnas no existan,
 * el insert falla por columna desconocida y aquí se registra en el log y se
 * sigue (nunca rompe el webhook ni el cobro). Al aplicarla empieza a escribir
 * sin cambiar código.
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

const SIN_COLUMNA = /42703|PGRST204|column .* does not exist|Could not find the .* column/i;

export type ResultadoComision = 'creada' | 'ya_existe' | 'sin_vendedor' | 'sin_migracion' | 'error';

export async function tasaVendedor(sb: SupabaseClient, sellerId: string): Promise<number | null> {
  const { data } = await sb.from('sellers').select('commission_rate').eq('id', sellerId).maybeSingle();
  const v = (data as { commission_rate?: number | string | null } | null)?.commission_rate;
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function registrarComisionExtra(sb: SupabaseClient, c: Omit<CargoExtra, 'sellerId'> & { sellerId: string | null }): Promise<ResultadoComision> {
  try {
    if (!c.sellerId) return 'sin_vendedor';
    if (!(c.baseAmount > 0)) return 'error';
    const tasa = await tasaVendedor(sb, c.sellerId);
    const { error } = await sb.from('seller_commissions').insert(filaComisionExtra({ ...c, sellerId: c.sellerId }, tasa));
    if (!error) return 'creada';
    const texto = `${error.code ?? ''} ${error.message ?? ''}`;
    if (error.code === '23505') return 'ya_existe';
    if (SIN_COLUMNA.test(texto)) {
      console.warn(`[comisión 2.5] Migración de comisiones de vendedores sin aplicar; no se registró la del cargo ${c.sourceType}:${c.sourceId}`);
      return 'sin_migracion';
    }
    console.error('[comisión 2.5] No se registró la comisión del extra:', c.sourceId, error.message);
    return 'error';
  } catch (err) {
    console.error('[comisión 2.5]', err instanceof Error ? err.message : err);
    return 'error';
  }
}

/**
 * Reembolso de un cargo: guarda lo reembolsado (proporcional a la base sin
 * IVA) y recalcula el monto. Solo toca comisiones de extra aún no pagadas.
 */
export async function aplicarReembolsoComision(
  sb: SupabaseClient,
  sourceType: FuenteCargo,
  sourceId: string,
  reembolsadoBruto: number,
  cobradoBruto: number,
): Promise<boolean> {
  try {
    const { data, error } = await sb
      .from('seller_commissions')
      .select('id, base_amount, rate_used, status')
      .eq('source_type', sourceType)
      .eq('source_id', sourceId)
      .maybeSingle();
    if (error || !data) return false;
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
    return !e2;
  } catch {
    return false;
  }
}
