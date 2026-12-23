/**
 * SG-38 fase 2 — aplica en la base los Checkouts de pago único YA pagados de:
 * - recargas de minutos (`comm_recharge_purchases`, metadata.type = 'comm_recharge_purchase');
 * - paquetes de facturas y firma Factus (`invoice_pack_purchases`, metadata.type = 'invoice_pack_purchase').
 *
 * Igual que `aplicarCompraCreditosIa`: solo marca la compra como `completed`.
 * Sumar los minutos lo hace la base una sola vez (trigger
 * `trg_aplicar_recarga_comm`, marca `applied_at`); el cupo de facturas lo lee
 * `fn_facturas_cupo` de las compras `completed` no vencidas. Idempotente: un
 * evento repetido encuentra la compra ya `completed` y no escribe nada.
 * La fila pendiente que creó el servidor manda sobre la metadata.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { organizacionDelCheckout } from '@/lib/stripe/aplicarCheckoutDePlan';

export type TipoCompraExtra = 'comm_recharge_purchase' | 'invoice_pack_purchase';

export type ResultadoCompraExtra =
  | { estado: 'aplicado' | 'ya_aplicado'; organizationId: number; tabla: string }
  | { estado: 'sin_pagar' }
  | { estado: 'invalido'; motivo: string };

export type CheckoutDeCompraExtra = Pick<
  Stripe.Checkout.Session,
  'id' | 'mode' | 'metadata' | 'payment_status' | 'payment_intent'
>;

const TABLA: Record<TipoCompraExtra, string> = {
  comm_recharge_purchase: 'comm_recharge_purchases',
  invoice_pack_purchase: 'invoice_pack_purchases',
};

export function tipoCompraExtra(checkout: Pick<Stripe.Checkout.Session, 'mode' | 'metadata'>): TipoCompraExtra | null {
  if (checkout.mode !== 'payment') return null;
  const t = checkout.metadata?.type;
  return t === 'comm_recharge_purchase' || t === 'invoice_pack_purchase' ? t : null;
}

/** Vencimiento del paquete de facturas: compra + `valid_months` (12 por defecto). */
export function vencimientoPaquete(desde: Date, meses: number): string {
  const d = new Date(desde.getTime());
  d.setUTCMonth(d.getUTCMonth() + (Number.isInteger(meses) && meses > 0 ? meses : 12));
  return d.toISOString();
}

export async function aplicarCompraExtra(
  supabase: SupabaseClient,
  checkout: CheckoutDeCompraExtra,
  ahora: Date = new Date(),
): Promise<ResultadoCompraExtra> {
  const tipo = tipoCompraExtra(checkout);
  if (!tipo) return { estado: 'invalido', motivo: 'no es una compra de extras de pago único' };
  const organizationId = organizacionDelCheckout(checkout as Stripe.Checkout.Session);
  if (!organizationId) return { estado: 'invalido', motivo: 'metadata sin organizationId' };
  if (checkout.payment_status !== 'paid') return { estado: 'sin_pagar' };

  const tabla = TABLA[tipo];
  const { data: fila, error } = await supabase
    .from(tabla)
    .select(tipo === 'comm_recharge_purchase' ? 'id, organization_id, status, metadata, applied_at' : 'id, organization_id, status, metadata')
    .eq('stripe_checkout_session_id', checkout.id)
    .maybeSingle();
  if (error) throw new Error(`${tabla} (lectura): ${error.message}`);
  if (!fila) {
    // El servidor siempre deja la fila pendiente antes de abrir el Checkout; sin
    // ella no hay importes confiables. Se lanza para que Stripe reintente.
    throw new Error(`${tabla}: no hay compra pendiente para el Checkout ${checkout.id}`);
  }
  const f = fila as unknown as { id: string; organization_id: number; status: string; applied_at?: string | null; metadata?: Record<string, unknown> | null };
  if (f.organization_id !== organizationId) {
    return { estado: 'invalido', motivo: 'la organización de la compra no coincide con la del Checkout' };
  }
  // Una recarga cobrada cuyos minutos no se sumaron (`applied_at` nulo) se vuelve a intentar:
  // el trigger la aplica al reescribirla, una sola vez.
  const sinAcreditar = tipo === 'comm_recharge_purchase' && f.status === 'completed' && f.applied_at === null;
  if (f.status === 'completed' && !sinAcreditar) return { estado: 'ya_aplicado', organizationId, tabla };
  if (f.status !== 'pending' && !sinAcreditar) return { estado: 'invalido', motivo: `la compra está ${f.status}` };

  const paymentIntentId =
    typeof checkout.payment_intent === 'string' ? checkout.payment_intent : checkout.payment_intent?.id ?? null;
  const cambios: Record<string, unknown> = {
    status: 'completed',
    stripe_payment_intent_id: paymentIntentId,
    purchased_at: ahora.toISOString(),
    updated_at: ahora.toISOString(),
  };
  if (tipo === 'invoice_pack_purchase') {
    const meses = Number(f.metadata?.valid_months ?? checkout.metadata?.validMonths ?? 12);
    cambios.expires_at = vencimientoPaquete(ahora, meses);
  }
  const { data: hecha, error: errUpd } = await supabase
    .from(tabla)
    .update(cambios)
    .eq('id', f.id)
    .eq('status', f.status)
    .select(tipo === 'comm_recharge_purchase' ? 'id, applied_at' : 'id')
    .maybeSingle();
  if (errUpd) throw new Error(`${tabla} (actualización): ${errUpd.message}`);
  if (hecha && tipo === 'comm_recharge_purchase' && (hecha as { applied_at?: string | null }).applied_at === null) {
    // Cobrada pero sin fila en comm_settings: que se vea y que Stripe reintente, en vez de perder los minutos.
    throw new Error(`${tabla}: los minutos de la org ${organizationId} no se acreditaron (sin comm_settings)`);
  }
  return { estado: hecha ? 'aplicado' : 'ya_aplicado', organizationId, tabla };
}
