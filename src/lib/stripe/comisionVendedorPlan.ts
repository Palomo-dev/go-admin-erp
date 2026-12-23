/**
 * SG-38 §2.5 — comisión del vendedor por la factura pagada de un PLAN.
 *
 * Mismo contrato de `seller_commissions` que los extras (`comisionVendedorExtra`):
 * - Plan normal → `commission_type = 'plan'` con `sellers.commission_rate`.
 * - Enterprise a medida (`plans.is_custom_enterprise`) → `'enterprise'` con
 *   `sellers.enterprise_commission_rate`. Las dos tasas no se mezclan.
 * - Sin tasa → `rate_used` y `amount` NULL («por definir con Juan»); una tasa
 *   de 0 sí es una tasa y da comisión 0.
 * - Factura en 0 (año gratis, prueba) → no hay comisión de plan.
 * - Un cargo = una comisión: `source_type = 'stripe_invoice'` + id de la factura.
 *
 * La factura puede llegar ANTES de que exista la fila local de `subscriptions`
 * (Stripe no garantiza el orden): entonces organización y plan salen de la
 * metadata que el servidor puso en la suscripción al crear el Checkout.
 * Solo servidor (service_role).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { insertarComision, montoComision, tasaVendedor, type ResultadoComision } from './comisionVendedorExtra';

export interface FacturaDePlan {
  invoiceId: string;
  eventId: string;
  stripeSubscriptionId: string;
  /** Cobrado, sin impuestos, en unidades de la moneda. */
  baseAmount: number;
  currency: string;
  /** Metadata de la suscripción de Stripe (`organizationId`, `planCode`, `billingPeriod`). */
  metadata: Record<string, string> | null;
}

const dos = (n: number) => Math.round(n * 100) / 100;

type PlanDeComision = { is_custom_enterprise?: boolean | null };

/** Fila de `seller_commissions` de un plan (pura). */
export function filaComisionPlan(
  f: FacturaDePlan,
  o: { sellerId: string; organizationId: number; enterprise: boolean; billingPeriod: string | null },
  tasa: number | null,
): Record<string, unknown> {
  return {
    seller_id: o.sellerId,
    organization_id: o.organizationId,
    subscription_id: f.stripeSubscriptionId,
    stripe_invoice_id: f.invoiceId,
    stripe_event_id: f.eventId,
    status: 'pending',
    billing_period: o.billingPeriod,
    commission_type: o.enterprise ? 'enterprise' : 'plan',
    extra_type: null,
    base_amount: dos(f.baseAmount),
    refunded_amount: 0,
    rate_used: tasa,
    amount: montoComision(f.baseAmount, 0, tasa),
    currency: f.currency.toLowerCase(),
    source_type: 'stripe_invoice',
    source_id: f.invoiceId,
    notes: tasa == null ? 'Tasa por definir con Juan' : null,
  };
}

/** Lanza si falla una lectura: el webhook responde 500 y Stripe reintenta (es idempotente). */
export async function registrarComisionPlan(sb: SupabaseClient, f: FacturaDePlan): Promise<ResultadoComision | 'sin_organizacion'> {
  if (!(f.baseAmount > 0)) return 'sin_cobro';

  const { data: sub, error: errSub } = await sb
    .from('subscriptions')
    .select('organization_id, billing_period, plans(is_custom_enterprise)')
    .eq('stripe_subscription_id', f.stripeSubscriptionId)
    .maybeSingle();
  if (errSub) throw new Error(`Comisión de plan (suscripción): ${errSub.message}`);
  const local = sub as { organization_id: number; billing_period: string | null; plans: PlanDeComision | PlanDeComision[] | null } | null;

  const deMetadata = Number.parseInt(f.metadata?.organizationId ?? '', 10);
  const organizationId = local?.organization_id ?? (Number.isInteger(deMetadata) && deMetadata > 0 ? deMetadata : null);
  if (!organizationId) return 'sin_organizacion';

  // El plan de ESTA suscripción de Stripe lo dice su metadata; la fila local ya puede apuntar a otro.
  let plan: PlanDeComision | null = null;
  if (f.metadata?.planCode) {
    const { data, error } = await sb.from('plans').select('is_custom_enterprise').eq('code', f.metadata.planCode).maybeSingle();
    if (error) throw new Error(`Comisión de plan (plan): ${error.message}`);
    plan = data as PlanDeComision | null;
  }
  if (!plan) plan = (Array.isArray(local?.plans) ? local?.plans[0] : local?.plans) ?? null;
  const enterprise = plan?.is_custom_enterprise === true;

  const { data: ref, error: errRef } = await sb
    .from('seller_referrals')
    .select('seller_id')
    .eq('organization_id', organizationId)
    .not('seller_id', 'is', null)
    .order('referred_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (errRef) throw new Error(`Comisión de plan (referido): ${errRef.message}`);
  const sellerId = (ref as { seller_id?: string | null } | null)?.seller_id;
  if (!sellerId) return 'sin_vendedor';

  const tasa = await tasaVendedor(sb, sellerId, enterprise ? 'enterprise_commission_rate' : 'commission_rate');
  return insertarComision(
    sb,
    filaComisionPlan(f, { sellerId, organizationId, enterprise, billingPeriod: f.metadata?.billingPeriod ?? local?.billing_period ?? null }, tasa),
  );
}
