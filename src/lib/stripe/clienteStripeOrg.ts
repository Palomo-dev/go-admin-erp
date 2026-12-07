/**
 * SG-38 fase 2 — piezas comunes de los cobros de extras (complementos
 * mensuales y paquetes de pago único).
 *
 * - `clienteStripeDeOrg`: customer de Stripe de la organización. Durante el año
 *   gratis la suscripción del plan es solo local y no tiene customer: se crea al
 *   primer extra y se guarda en la fila de `subscriptions` de la org (la misma
 *   columna que ya leen el checkout del plan y las demás compras). Nunca pisa un
 *   customer que ya exista.
 * - `vendedorDeOrg`: vendedor que refirió la org (`seller_referrals`), o null.
 * - `metadataDeCargo`: etiqueta de cada cobro de extra con la org y el vendedor
 *   (§2.5: la comisión del vendedor se calculará después a partir de esto).
 *   Usa `org_id` y NO `organizationId` en la metadata de la SUSCRIPCIÓN de Stripe
 *   de los complementos: el webhook toma `subscription.metadata.organizationId`
 *   como la suscripción del plan y la pisaría.
 *
 * Solo servidor: recibe el cliente service_role y una org YA validada.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Tipo de extra, con los MISMOS valores que `seller_commissions.extra_type` del
 * contrato de comisiones de vendedores (propuestas/sellers, SG-38 §2.5).
 * La firma Factus va como `invoice_pack` con `invoice_kind = certificate`.
 */
export type TipoCargoExtra =
  | 'extra_users'
  | 'extra_branches'
  | 'phone_number'
  | 'ai_credits'
  | 'invoice_pack'
  | 'voice_minutes';

export async function vendedorDeOrg(supabase: SupabaseClient, organizationId: number): Promise<string | null> {
  try {
    const { data } = await supabase
      .from('seller_referrals')
      .select('seller_id')
      .eq('organization_id', organizationId)
      .not('seller_id', 'is', null)
      .order('referred_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const id = (data as { seller_id?: string | null } | null)?.seller_id;
    return id ? String(id) : null;
  } catch {
    return null;
  }
}

/** Metadata común de un cobro de extra. Stripe solo acepta strings. */
export function metadataDeCargo(
  organizationId: number,
  sellerId: string | null,
  tipo: TipoCargoExtra,
  extra: Record<string, string | number | null | undefined> = {},
): Record<string, string> {
  const salida: Record<string, string> = {
    org_id: String(organizationId),
    commission_type: 'extra',
    extra_type: tipo,
  };
  if (sellerId) salida.seller_id = sellerId;
  for (const [k, v] of Object.entries(extra)) {
    if (v !== null && v !== undefined && v !== '') salida[k] = String(v);
  }
  return salida;
}

/**
 * Devuelve el customer de Stripe de la org; si no hay (o fue borrado en
 * Stripe), lo crea y lo guarda en la suscripción local más reciente que no
 * tenga customer. La tarjeta la pide el Checkout que se abre a continuación.
 */
export async function clienteStripeDeOrg(
  stripe: Stripe,
  supabase: SupabaseClient,
  organizationId: number,
  userId: string,
  org: { name?: string | null; email?: string | null },
  sellerId: string | null = null,
): Promise<string> {
  const { data: conCliente } = await supabase
    .from('subscriptions')
    .select('stripe_customer_id')
    .eq('organization_id', organizationId)
    .not('stripe_customer_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  let customerId = (conCliente as { stripe_customer_id?: string | null } | null)?.stripe_customer_id ?? undefined;
  if (customerId) {
    try {
      const c = await stripe.customers.retrieve(customerId);
      if ((c as { deleted?: boolean }).deleted) customerId = undefined;
    } catch {
      customerId = undefined;
    }
  }
  if (customerId) return customerId;

  const customer = await stripe.customers.create({
    email: org.email || `org-${organizationId}@placeholder.com`,
    name: org.name ?? undefined,
    metadata: {
      organizationId: String(organizationId),
      userId,
      ...(sellerId ? { seller_id: sellerId } : {}),
    },
  });

  // Guardarlo en la org: la suscripción local más reciente sin customer
  // (en el año gratis, la fila trialing local). Best-effort: si falla, el
  // cobro sigue y la próxima compra reutiliza el customer por la metadata.
  try {
    const { data: local } = await supabase
      .from('subscriptions')
      .select('id')
      .eq('organization_id', organizationId)
      .is('stripe_customer_id', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const id = (local as { id?: string | number } | null)?.id;
    if (id != null) {
      await supabase.from('subscriptions').update({ stripe_customer_id: customer.id }).eq('id', id).is('stripe_customer_id', null);
    }
  } catch (err) {
    console.warn('[stripe] No se guardó el customer nuevo en la org', organizationId, err instanceof Error ? err.message : err);
  }
  return customer.id;
}
