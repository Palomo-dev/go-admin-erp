/**
 * API Endpoint: Crear suscripción de addon (usuarios/sucursales extra)
 * GO Admin ERP - Addons recurrentes mensuales
 *
 * Crea una sesión de Stripe Checkout (mode: subscription) para que
 * el usuario compre usuarios o sucursales adicionales.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireStripe, stripe } from '@/lib/stripe/server';
import { contextoDeFacturacion } from '@/lib/stripe/contextoFacturacion';
import { routeErrorResponse } from '@/lib/security/orgGuards';
import {
  ivaCentavos,
  ivaRecargasPct,
  precioComplemento,
  PrecioNoDisponibleError,
  TIPOS_COMPLEMENTO,
  type TipoComplemento,
} from '@/lib/stripe/preciosCompras';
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

    let body: { organizationId?: unknown; addonType?: unknown; quantity?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'JSON inválido' }, { status: 400 });
    }

    // GO-sec (2026-09-24): sesión + membresía + permiso de facturación. Antes
    // no había autenticación (`/api/stripe/` está fuera del middleware) y el
    // usuario salía de una cookie `sb-user-id` que controla el navegador.
    const ctx = await contextoDeFacturacion(body.organizationId, 'stripe/create-addon-subscription');
    const organizationId = ctx.organizationId;
    const effectiveUserId = ctx.userId;
    const addonType = typeof body.addonType === 'string' ? body.addonType : '';
    const quantity = Number(body.quantity);

    // Service role SOLO después de la comprobación.
    const supabase = createSupabaseClient();

    if (!addonType || !Number.isInteger(quantity) || quantity < 1) {
      return NextResponse.json(
        { error: 'Parámetros inválidos: organizationId, addonType y quantity (min 1) son requeridos' },
        { status: 400 }
      );
    }

    if (!(TIPOS_COMPLEMENTO as readonly string[]).includes(addonType)) {
      return NextResponse.json(
        { error: 'addonType debe ser "extra_users", "extra_branches" o "phone_number"' },
        { status: 400 }
      );
    }

    // Precio: la misma función que muestra el desglose del diálogo de compra
    // (`/api/organizacion/compras/precio`), para no cobrar otro número.
    let precio;
    try {
      precio = await precioComplemento(supabase, organizationId, addonType as TipoComplemento);
    } catch (err) {
      if (err instanceof PrecioNoDisponibleError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
    const unitPriceCents = precio.unitarioCentavos;
    const currency = precio.moneda;
    const maxQty = precio.maximo;

    if (maxQty && quantity > maxQty) {
      return NextResponse.json(
        { error: `La cantidad máxima para este addon es ${maxQty}` },
        { status: 400 }
      );
    }

    if (quantity < precio.minimo) {
      return NextResponse.json(
        { error: `La cantidad mínima es ${precio.minimo}` },
        { status: 400 }
      );
    }

    const totalPriceCents = unitPriceCents * quantity;
    // SG-38 §2.4: el número de teléfono lleva IVA aparte (los demás extras no cambian).
    const ivaPct = addonType === 'phone_number' ? ivaRecargasPct() : 0;
    const ivaCents = ivaPct > 0 ? ivaCentavos(totalPriceCents, ivaPct) : 0;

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

    // Customer de Stripe: si la org no tiene (año gratis, suscripción solo
    // local), se crea ahora y se guarda en la org (SG-38 §2.1).
    const sellerId = await vendedorDeOrg(supabase, organizationId);
    const customerId = await clienteStripeDeOrg(stripe, supabase, organizationId, effectiveUserId, org, sellerId);
    const etiqueta = metadataDeCargo(organizationId, sellerId, addonType as TipoComplemento, {
      addon_type: addonType,
      quantity,
      net_cents: totalPriceCents,
      iva_cents: ivaCents || null,
    });

    // Crear producto y precio recurrente (mensual) para el addon
    const addonLabel =
      addonType === 'extra_users' ? 'Usuarios Extra' : addonType === 'extra_branches' ? 'Sucursales Extra' : 'Número de teléfono local (Colombia)';

    const product = await stripe.products.create({
      name: `${addonLabel} - ${quantity} unidad(es)`,
      description: `Suscripción mensual de ${quantity} ${addonLabel.toLowerCase()} para GO Admin ERP`,
      metadata: {
        organization_id: String(organizationId),
        addon_type: addonType,
        quantity: String(quantity),
        type: 'addon_subscription',
        ...etiqueta,
      },
    });

    const price = await stripe.prices.create({
      product: product.id,
      unit_amount: totalPriceCents,
      currency: currency,
      recurring: {
        interval: 'month',
      },
    });

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    const successUrl = `${baseUrl}/app/organizacion/plan?addon=success&extra=${addonType}&session_id={CHECKOUT_SESSION_ID}`;
    const cancelUrl = `${baseUrl}/app/organizacion/plan?addon=canceled`;

    const session = await stripe.checkout.sessions.create({
      customer: customerId,
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [
        {
          price: price.id,
          quantity: 1,
        },
        ...(ivaCents > 0
          ? [
              {
                price_data: {
                  currency,
                  unit_amount: ivaCents,
                  recurring: { interval: 'month' as const },
                  product_data: { name: `IVA ${ivaPct} % — ${addonLabel}` },
                },
                quantity: 1,
              },
            ]
          : []),
      ],
      // Suscripción MENSUAL aparte de la del plan y SIN el trial del plan: los
      // extras se cobran desde ya, también en el año gratis. Sin
      // `organizationId` en esta metadata a propósito: el webhook la tomaría
      // por la suscripción del plan.
      subscription_data: {
        metadata: { type: 'addon_subscription', ...etiqueta },
      },
      metadata: {
        ...etiqueta,
        organizationId: organizationId.toString(),
        addonType,
        quantity: quantity.toString(),
        unitPriceCents: unitPriceCents.toString(),
        totalPriceCents: totalPriceCents.toString(),
        type: 'addon_subscription',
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

    // Registrar el addon como pendiente en la BD
    const { error: errPendiente } = await supabase.from('subscription_addons').insert({
      organization_id: organizationId,
      addon_type: addonType,
      quantity,
      unit_price_cents: unitPriceCents,
      currency,
      stripe_price_id: price.id,
      stripe_checkout_session_id: session.id,
      status: 'pending',
      created_by: effectiveUserId,
    });
    if (errPendiente) {
      // Igual que en las demás compras: sin registro local no se deja pagar.
      console.error('[stripe/create-addon-subscription] no se registró la compra:', errPendiente.message);
      await stripe.checkout.sessions.expire(session.id).catch(() => undefined);
      return NextResponse.json({ error: 'No se pudo registrar la compra. Intenta de nuevo.' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      sessionId: session.id,
      url: session.url,
    });
  } catch (error: unknown) {
    return routeErrorResponse('stripe/create-addon-subscription', error);
  }
}
