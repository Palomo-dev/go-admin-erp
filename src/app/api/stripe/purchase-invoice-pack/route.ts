/**
 * POST /api/stripe/purchase-invoice-pack — SG-38 §2.3: paquete de facturas
 * electrónicas o firma digital Factus, pago único en COP por Stripe Checkout.
 *
 * Precios desde `invoice_pack_catalog` (editables). Deja la compra `pending` en
 * `invoice_pack_purchases`; el webhook la pasa a `completed` con su
 * vencimiento (`valid_months`) y `fn_facturas_cupo` la cuenta en el cupo.
 * No cambia cómo se emite la factura ni la firma. Se cobra también en el año
 * gratis: si la org no tiene customer de Stripe, se crea.
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireStripe, stripe } from '@/lib/stripe/server';
import { contextoDeFacturacion } from '@/lib/stripe/contextoFacturacion';
import { routeErrorResponse } from '@/lib/security/orgGuards';
import { getServiceClient } from '@/lib/supabase/server-service';
import { paquetesFacturas } from '@/lib/stripe/preciosCompras';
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

    const ctx = await contextoDeFacturacion(body.organizationId, 'stripe/purchase-invoice-pack');
    const organizationId = ctx.organizationId;
    const packCode = typeof body.packCode === 'string' ? body.packCode : '';
    const supabase = getServiceClient();

    const paquete = (await paquetesFacturas(supabase)).find((p) => p.code === packCode);
    if (!paquete) {
      return NextResponse.json({ error: 'Paquete no disponible' }, { status: 400 });
    }

    const { data: org } = await supabase.from('organizations').select('name, email').eq('id', organizationId).single();
    if (!org) return NextResponse.json({ error: 'Organización no encontrada' }, { status: 404 });

    // COP: Stripe recibe la unidad menor (centavos).
    const netoCentavos = Math.round(paquete.priceCop * 100);
    const sellerId = await vendedorDeOrg(supabase, organizationId);
    const customerId = await clienteStripeDeOrg(stripe, supabase, organizationId, ctx.userId, org, sellerId);
    const etiqueta = metadataDeCargo(organizationId, sellerId, 'invoice_pack', {
      invoice_kind: paquete.kind,
      pack_code: paquete.code,
      quantity: paquete.quantity,
      net_cop: paquete.priceCop,
      valid_months: paquete.validMonths,
    });

    const session = await crearCheckoutPagoUnico(stripe, {
      customerId,
      nombre: paquete.name,
      descripcion:
        paquete.kind === 'certificate'
          ? `Firma digital para facturación electrónica, vigencia ${paquete.validMonths} meses`
          : `${paquete.quantity ?? ''} documentos electrónicos, vigencia ${paquete.validMonths} meses`,
      currency: paquete.moneda,
      netoCentavos,
      metadata: {
        ...etiqueta,
        organizationId: String(organizationId),
        type: 'invoice_pack_purchase',
        validMonths: String(paquete.validMonths),
        userId: ctx.userId,
      },
      ...urlsDePlan('facturas'),
    });

    const { error } = await supabase.from('invoice_pack_purchases').insert({
      organization_id: organizationId,
      pack_code: paquete.code,
      kind: paquete.kind,
      quantity: paquete.quantity,
      price_cop: paquete.priceCop,
      status: 'pending',
      stripe_checkout_session_id: session.id,
      purchased_by: ctx.userId,
      metadata: { ...etiqueta },
    });
    if (error) {
      console.error('❌ No se registró el paquete de facturas pendiente:', session.id, error.message);
      try {
        await stripe.checkout.sessions.expire(session.id);
      } catch {
        /* best-effort */
      }
      return NextResponse.json({ error: 'No se pudo registrar la compra. Intenta de nuevo.' }, { status: 500 });
    }

    return NextResponse.json({ success: true, sessionId: session.id, url: session.url });
  } catch (error: unknown) {
    return routeErrorResponse('stripe/purchase-invoice-pack', error);
  }
}
