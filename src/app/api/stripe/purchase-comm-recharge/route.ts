/**
 * POST /api/stripe/purchase-comm-recharge — SG-38 §2.4: recarga de minutos de
 * voz (pago único por Stripe Checkout, IVA aparte).
 *
 * Precios desde `comm_recharge_catalog` (editables). Deja la compra `pending` en
 * `comm_recharge_purchases`; el webhook la pasa a `completed` al confirmarse el
 * pago y la base suma los minutos una sola vez (trigger `trg_aplicar_recarga_comm`).
 * Se cobra también en el año gratis: si la org no tiene customer de Stripe, se crea.
 * SMS y WhatsApp no tienen precio: no se venden.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireStripe, stripe } from '@/lib/stripe/server';
import { contextoDeFacturacion } from '@/lib/stripe/contextoFacturacion';
import { routeErrorResponse } from '@/lib/security/orgGuards';
import { getServiceClient } from '@/lib/supabase/server-service';
import { ivaCentavos, ivaRecargasPct, recargasComm } from '@/lib/stripe/preciosCompras';
import { clienteStripeDeOrg, metadataDeCargo, vendedorDeOrg } from '@/lib/stripe/clienteStripeOrg';
import { crearCheckoutPagoUnico, urlsDePlan } from '@/lib/stripe/checkoutPagoUnico';

export async function POST(request: NextRequest) {
  try {
    if (!stripe) {
      return NextResponse.json({ error: 'Stripe no está configurado. Verifica STRIPE_SECRET_KEY.' }, { status: 500 });
    }
    requireStripe();

    let body: { organizationId?: unknown; packCode?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
    }

    const ctx = await contextoDeFacturacion(body.organizationId, 'stripe/purchase-comm-recharge');
    const organizationId = ctx.organizationId;
    const packCode = typeof body.packCode === 'string' ? body.packCode : '';
    const supabase = getServiceClient();

    const paquete = (await recargasComm(supabase)).find((p) => p.code === packCode && p.channel === 'voice');
    if (!paquete) {
      return NextResponse.json({ error: 'Recarga no disponible' }, { status: 400 });
    }

    const { data: org } = await supabase.from('organizations').select('name, email').eq('id', organizationId).single();
    if (!org) return NextResponse.json({ error: 'Organización no encontrada' }, { status: 404 });

    const ivaPct = ivaRecargasPct();
    const iva = ivaCentavos(paquete.priceCents, ivaPct);
    const sellerId = await vendedorDeOrg(supabase, organizationId);
    const customerId = await clienteStripeDeOrg(stripe, supabase, organizationId, ctx.userId, org, sellerId);
    const etiqueta = metadataDeCargo(organizationId, sellerId, 'voice_minutes', {
      pack_code: paquete.code,
      channel: paquete.channel,
      amount: paquete.amount,
      net_cents: paquete.priceCents,
      iva_cents: iva || null,
    });

    const session = await crearCheckoutPagoUnico(stripe, {
      customerId,
      nombre: `Recarga de ${paquete.amount.toLocaleString('es-CO')} minutos de voz`,
      descripcion: 'Minutos para llamadas desde GO Admin ERP',
      currency: paquete.currency,
      netoCentavos: paquete.priceCents,
      ivaCentavos: iva,
      ivaPct,
      metadata: {
        ...etiqueta,
        organizationId: String(organizationId),
        type: 'comm_recharge_purchase',
        userId: ctx.userId,
      },
      ...urlsDePlan('minutos'),
    });

    const { error } = await supabase.from('comm_recharge_purchases').insert({
      organization_id: organizationId,
      channel: paquete.channel,
      amount: paquete.amount,
      unit_price_cents: Math.round(paquete.priceCents / paquete.amount),
      total_price_cents: paquete.priceCents + iva,
      currency: paquete.currency,
      status: 'pending',
      stripe_checkout_session_id: session.id,
      purchased_by: ctx.userId,
      metadata: { ...etiqueta, iva_pct: ivaPct },
    });
    if (error) {
      // Sin fila pendiente el webhook no puede acreditar: no se abre el pago.
      console.error('❌ No se registró la recarga pendiente:', session.id, error.message);
      try {
        await stripe.checkout.sessions.expire(session.id);
      } catch {
        /* best-effort */
      }
      return NextResponse.json({ error: 'No se pudo registrar la recarga. Intenta de nuevo.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, sessionId: session.id, url: session.url });
  } catch (error: unknown) {
    return routeErrorResponse('stripe/purchase-comm-recharge', error);
  }
}
