/**
 * SG-38 §2.1 — ciclo de vida de los complementos mensuales (usuarios,
 * sucursales, número) en `subscription_addons`, a partir de SU suscripción de
 * Stripe (aparte de la del plan).
 *
 * Antes el webhook solo activaba la fila al pagar: una suscripción cancelada o
 * impaga dejaba el cupo extra activo para siempre y el periodo no se renovaba.
 *
 * Los cupos (`fn_cupo_plan`, `fn_cupo_plan_telefono`) suman las filas `active`,
 * así que aquí se decide si el extra cuenta. Todo lanza si la base falla: el
 * webhook responde 500, Stripe reintenta y repetir da el mismo resultado.
 * Solo servidor (service_role).
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { periodoSuscripcionISO } from './periodoSuscripcion';

export type EstadoComplemento = 'pending' | 'active' | 'canceled';

/**
 * Estado local según Stripe. `past_due` conserva el extra mientras Stripe
 * reintenta el cobro (igual que el plan); `unpaid` y `canceled` lo quitan.
 */
export function estadoComplemento(statusStripe: string): EstadoComplemento {
  if (statusStripe === 'active' || statusStripe === 'trialing' || statusStripe === 'past_due') return 'active';
  if (statusStripe === 'incomplete') return 'pending';
  return 'canceled';
}

function cambiosDesdeStripe(suscripcion: Stripe.Subscription, borrada: boolean) {
  const status = borrada ? 'canceled' : estadoComplemento(suscripcion.status);
  const { inicio, fin } = periodoSuscripcionISO(suscripcion);
  const ahora = new Date().toISOString();
  return {
    status,
    ...(inicio ? { current_period_start: inicio } : {}),
    ...(fin ? { current_period_end: fin } : {}),
    canceled_at:
      status === 'canceled' ? (suscripcion.canceled_at ? new Date(suscripcion.canceled_at * 1000).toISOString() : ahora) : null,
    updated_at: ahora,
  };
}

/**
 * Evento `customer.subscription.*` de un complemento. Devuelve cuántas filas
 * tocó: 0 si aún no está enlazada (el evento llegó antes que
 * `checkout.session.completed`, que la enlaza leyendo el estado vivo).
 */
export async function sincronizarComplemento(
  sb: SupabaseClient,
  suscripcion: Stripe.Subscription,
  action: 'created' | 'updated' | 'deleted',
): Promise<number> {
  const { data, error } = await sb
    .from('subscription_addons')
    .update(cambiosDesdeStripe(suscripcion, action === 'deleted'))
    .eq('stripe_subscription_id', suscripcion.id)
    .select('id');
  if (error) throw new Error(`subscription_addons (${suscripcion.id}): ${error.message}`);
  return Array.isArray(data) ? data.length : 0;
}

export type ResultadoComplemento =
  | { estado: 'aplicado'; organizationId: number; status: EstadoComplemento }
  | { estado: 'invalido'; motivo: string };

const entero = (v: string | undefined): number => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/**
 * Checkout de un complemento completado: enlaza la fila pendiente con su
 * suscripción y la deja en el estado vivo de Stripe. Si la fila no existe (se
 * pagó pero su registro falló), la crea con la metadata que puso el servidor.
 */
export async function activarComplementoDeCheckout(
  sb: SupabaseClient,
  stripe: Pick<Stripe, 'subscriptions'>,
  checkout: Pick<Stripe.Checkout.Session, 'id' | 'metadata' | 'subscription' | 'currency'>,
): Promise<ResultadoComplemento> {
  const m = checkout.metadata ?? {};
  const organizationId = entero(m.organizationId);
  const quantity = entero(m.quantity);
  const subscriptionId = typeof checkout.subscription === 'string' ? checkout.subscription : checkout.subscription?.id ?? null;
  if (!organizationId || !m.addonType || !quantity) return { estado: 'invalido', motivo: 'metadata incompleta' };
  if (!subscriptionId) return { estado: 'invalido', motivo: 'el Checkout no tiene suscripción' };

  const suscripcion = await stripe.subscriptions.retrieve(subscriptionId);
  const cambios = { ...cambiosDesdeStripe(suscripcion, false), stripe_subscription_id: subscriptionId };

  const { data, error } = await sb
    .from('subscription_addons')
    .update(cambios)
    .eq('stripe_checkout_session_id', checkout.id)
    .eq('organization_id', organizationId)
    .select('id');
  if (error) throw new Error(`subscription_addons (checkout ${checkout.id}): ${error.message}`);

  if (!Array.isArray(data) || data.length === 0) {
    const { error: errAlta } = await sb.from('subscription_addons').insert({
      organization_id: organizationId,
      addon_type: m.addonType,
      quantity,
      unit_price_cents: Number(m.unitPriceCents) || 0,
      currency: checkout.currency ?? 'usd',
      stripe_checkout_session_id: checkout.id,
      ...cambios,
    });
    // 23505: otra entrega del mismo evento ya la creó (índice único por suscripción).
    if (errAlta && errAlta.code !== '23505') throw new Error(`subscription_addons (alta ${checkout.id}): ${errAlta.message}`);
  }
  return { estado: 'aplicado', organizationId, status: cambios.status };
}
