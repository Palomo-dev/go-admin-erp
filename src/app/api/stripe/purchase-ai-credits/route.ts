/**
 * API Endpoint: Comprar Créditos de IA via Stripe Checkout
 * GO Admin ERP - Compra one-time de créditos IA
 *
 * Crea una sesión de Stripe Checkout (mode: payment) para que
 * el usuario compre créditos IA adicionales. Los créditos comprados
 * no expiran y se suman al saldo de la organización.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireStripe, stripe } from '@/lib/stripe/server';
import { contextoDeFacturacion } from '@/lib/stripe/contextoFacturacion';
import { routeErrorResponse } from '@/lib/security/orgGuards';
import { paquetesCreditosIa, precioCreditosIa } from '@/lib/stripe/preciosCompras';
import { clienteStripeDeOrg, metadataDeCargo, vendedorDeOrg } from '@/lib/stripe/clienteStripeOrg';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

function createSupabaseClient() {
  return createClient(supabaseUrl, supabaseServiceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}


export async function POST(request: NextRequest) {
  try {
    if (!stripe) {
      return NextResponse.json(
        { error: 'Stripe no está configurado. Verifica STRIPE_SECRET_KEY.' },
        { status: 500 }
      );
    }
    requireStripe();

    let body: { organizationId?: unknown; creditsAmount?: unknown; packCode?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
    }

    // GO-sec (2026-09-24): sesión + membresía + permiso de facturación. Antes
    // no había autenticación (`/api/stripe/` está fuera del middleware) y el
    // usuario salía de una cookie `sb-user-id` que controla el navegador.
    const ctx = await contextoDeFacturacion(body.organizationId, 'stripe/purchase-ai-credits');
    const organizationId = ctx.organizationId;
    const effectiveUserId = ctx.userId;
    let creditsAmount = Number(body.creditsAmount);
    const packCode = typeof body.packCode === 'string' ? body.packCode : '';

    // Service role SOLO después de la comprobación.
    const supabase = createSupabaseClient();

    // SG-38 §2.2: si hay catálogo de paquetes (`ai_credit_pack_catalog`), solo
    // se venden esos paquetes y el mínimo es el más chico. Sin catálogo (SQL
    // aún sin aplicar) sigue la compra libre con mínimo 100, como antes.
    const paquetes = await paquetesCreditosIa(supabase);
    const { unitarioCentavos: precioUnitarioTabla, moneda: monedaTabla } = await precioCreditosIa(supabase);
    let unitPriceCents = precioUnitarioTabla;
    let currency = monedaTabla;
    let totalPriceCents: number;
    let paqueteElegido: string | null = null;

    if (paquetes.length > 0) {
      const paquete = packCode
        ? paquetes.find((p) => p.code === packCode)
        : paquetes.find((p) => p.credits === creditsAmount);
      if (!paquete) {
        return NextResponse.json(
          {
            error: `Elige uno de los paquetes: ${paquetes.map((p) => p.credits).join(', ')} créditos (mínimo ${paquetes[0].credits})`,
          },
          { status: 400 }
        );
      }
      creditsAmount = paquete.credits;
      totalPriceCents = paquete.priceCents;
      currency = paquete.currency;
      unitPriceCents = Math.round(paquete.priceCents / paquete.credits);
      paqueteElegido = paquete.code;
    } else {
      if (!Number.isInteger(creditsAmount) || creditsAmount < 100) {
        return NextResponse.json(
          { error: 'Parámetros inválidos: organizationId y creditsAmount (min 100) son requeridos' },
          { status: 400 }
        );
      }
      totalPriceCents = creditsAmount * unitPriceCents;
    }

    // Validar monto mínimo de Stripe (50 centavos para USD)
    if (totalPriceCents < 50) {
      return NextResponse.json(
        { error: `El monto mínimo de compra es de $0.50 USD (${Math.ceil(50 / unitPriceCents)} créditos)` },
        { status: 400 }
      );
    }

    // Obtener datos de la organización
    const { data: org, error: orgError } = await supabase
      .from('organizations')
      .select('name, email')
      .eq('id', organizationId)
      .single();

    if (orgError || !org) {
      return NextResponse.json(
        { error: 'Organización no encontrada' },
        { status: 404 }
      );
    }

    // Customer de Stripe: se crea al primer pago si la org no tiene (año gratis).
    const sellerId = await vendedorDeOrg(supabase, organizationId);
    const customerId = await clienteStripeDeOrg(stripe, supabase, organizationId, effectiveUserId, org, sellerId);
    const etiqueta = metadataDeCargo(organizationId, sellerId, 'ai_credits', {
      pack_code: paqueteElegido,
      credits: creditsAmount,
      net_cents: totalPriceCents,
    });

    // Crear producto y precio one-time para esta compra
    const product = await stripe.products.create({
      name: `Créditos IA - ${creditsAmount.toLocaleString()} créditos`,
      description: `Compra de ${creditsAmount.toLocaleString()} créditos de IA para GO Admin ERP`,
      metadata: {
        organization_id: String(organizationId),
        credits_amount: String(creditsAmount),
        type: 'ai_credit_purchase',
        ...etiqueta,
      },
    });

    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: totalPriceCents,
      currency: currency,
    });

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    const successUrl = `${baseUrl}/app/organizacion/plan?ai_credits=success&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${baseUrl}/app/organizacion/plan?ai_credits=canceled`;

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [
        {
          price: price.id,
          quantity: 1,
        },
      ],
      payment_intent_data: { metadata: etiqueta },
      metadata: {
        ...etiqueta,
        organizationId: organizationId.toString(),
        creditsAmount: creditsAmount.toString(),
        unitPriceCents: unitPriceCents.toString(),
        totalPriceCents: totalPriceCents.toString(),
        type: 'ai_credit_purchase',
        userId: effectiveUserId,
      },
      success_url: successUrl,
      cancel_url: cancelUrl,
      billing_address_collection: 'required',
      customer_update: {
        address: 'auto',
        name: 'auto',
      },
    });

    // Registrar la compra como pendiente en la BD. Solo el servidor escribe esta
    // tabla (migración 20261008013059). Si este insert falla, el webhook registra
    // la compra al confirmarse el pago (aplicarCompraCreditosIa).
    const { error: errorRegistro } = await supabase.from('ai_credit_purchases').insert({
      organization_id: organizationId,
      credits_amount: creditsAmount,
      unit_price_cents: unitPriceCents,
      total_price_cents: totalPriceCents,
      currency: currency,
      stripe_checkout_session_id: session.id,
      status: 'pending',
      purchased_by: effectiveUserId,
    });
    if (errorRegistro) {
      console.error('❌ No se registró la compra pendiente de créditos IA:', session.id, errorRegistro.message);
    }

    return NextResponse.json({
      success: true,
      sessionId: session.id,
      url: session.url,
    });
  } catch (error: unknown) {
    return routeErrorResponse('stripe/purchase-ai-credits', error);
  }
}
