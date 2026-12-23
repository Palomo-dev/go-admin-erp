/**
 * API Endpoint: Crear Stripe Checkout Session
 * GO Admin ERP - Checkout Session para upgrades de plan
 * 
 * Crea una sesión de checkout de Stripe para que el usuario
 * pueda pagar y guardar su método de pago para cobros recurrentes.
 *
 * Seguridad: el middleware no cubre /api/stripe/. La ruta exige sesión y que
 * el usuario sea miembro activo Y administrador (super admin, rol 1/2 o el
 * permiso admin.full_access) de la organización para la que crea el checkout.
 * Antes no comprobaba nada: cualquiera podía marcar para cancelar la
 * suscripción de otra organización. El usuario sale de la sesión (antes, de
 * una cookie `sb-user-id` que el cliente controla).
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { requireStripe, stripe } from '@/lib/stripe/server'
import { getEnterprisePricing } from '@/lib/services/pricingService'
import {
  getServerOrgContextFor,
  requireOrgAdminOrPermission,
  OrgContextError,
} from '@/lib/utils/orgContext'
import { leerSuscripcionVigente } from '@/lib/subscriptions/suscripcionVigente'
import { diasPruebaCheckout, periodoDeCobro, precioStripeDelPlan, type FilaPlan } from '@/lib/planes/catalogoPlanes'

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
      )
    }
    requireStripe()

    const cuerpo = await request.json()
    const { 
      organizationId, 
      planCode, 
      successUrl,
      cancelUrl,
      enterpriseConfig,
      couponCode
    } = cuerpo
    // SG-38: `let` porque un plan solo anual lo fuerza a 'yearly' más abajo.
    let billingPeriod: 'monthly' | 'yearly' | undefined = cuerpo.billingPeriod

    if (!organizationId || !planCode || !billingPeriod) {
      return NextResponse.json(
        { error: 'Parámetros faltantes: organizationId, planCode, billingPeriod son requeridos' },
        { status: 400 }
      )
    }

    // Sesión + membresía activa + admin de ESA organización (401/403).
    const orgIdNum = Number(organizationId)
    if (!Number.isInteger(orgIdNum) || orgIdNum <= 0) {
      return NextResponse.json({ error: 'organizationId inválido' }, { status: 400 })
    }
    let effectiveUserId: string
    try {
      const ctx = await getServerOrgContextFor(orgIdNum)
      await requireOrgAdminOrPermission(ctx)
      effectiveUserId = ctx.userId
    } catch (err) {
      if (err instanceof OrgContextError) {
        if (err.statusCode === 403) {
          console.warn('[stripe/create-checkout-session] sin permiso sobre la organización → 403', { organizationId: orgIdNum, code: err.code })
        }
        return NextResponse.json({ error: err.message, code: err.code }, { status: err.statusCode })
      }
      throw err
    }

    // Service role SOLO después de la comprobación (planes, suscripción, cupones).
    const supabase = createSupabaseClient();

    let priceId: string
    // Fila del plan (no Enterprise dinámico): sirve para el precio y los días de prueba.
    let filaPlan: FilaPlan | null = null

    if (planCode === 'enterprise' && enterpriseConfig) {
      const pricing = await getEnterprisePricing();
      
      const additionalModules = Math.max(0, enterpriseConfig.modulesCount - 6);
      const modulesPrice = additionalModules * pricing.moduleUnitPrice;
      const branchesPrice = enterpriseConfig.branchesCount * pricing.branchUnitPrice;
      const usersPrice = enterpriseConfig.usersCount * pricing.userUnitPrice;
      const aiCreditsPrice = (enterpriseConfig.aiCredits || 0) * (pricing.aiCreditUnitPrice / 100);
      
      const monthlyPrice = pricing.basePrice + modulesPrice + branchesPrice + usersPrice + aiCreditsPrice;
      const isYearly = billingPeriod === 'yearly';
      const calculatedPrice = isYearly ? Math.round(monthlyPrice * 10) : Math.round(monthlyPrice);
      
      const product = await stripe.products.create({
        name: `Enterprise ${isYearly ? 'Anual' : 'Mensual'} - Org ${organizationId}`,
        description: `${enterpriseConfig.modulesCount} módulos, ${enterpriseConfig.branchesCount} sucursales, ${enterpriseConfig.usersCount} usuarios, ${enterpriseConfig.aiCredits || 0} créditos IA`,
        metadata: {
          organization_id: String(organizationId),
          modules_count: String(enterpriseConfig.modulesCount),
          branches_count: String(enterpriseConfig.branchesCount),
          users_count: String(enterpriseConfig.usersCount),
          ai_credits: String(enterpriseConfig.aiCredits || 0),
          billing_period: billingPeriod,
          is_dynamic: 'true',
        },
      });
      
      const stripePrice = await stripe.prices.create({
        product: product.id,
        unit_amount: Math.round(calculatedPrice * 100),
        currency: 'usd',
        recurring: { 
          interval: isYearly ? 'year' : 'month',
          interval_count: 1 
        },
      });
      
      priceId = stripePrice.id;
    } else {
      const { data: plan, error: planError } = await supabase
        .from('plans')
        .select('*')
        .eq('code', planCode)
        .maybeSingle()

      // SG-38: un plan oculto (`is_active = false`) no se contrata, salvo que sea el que
      // ya tiene esta organización: tiene que poder seguir pagándolo.
      let ofrecido = plan?.is_active === true
      if (plan && !ofrecido) {
        const { data: vigente } = await leerSuscripcionVigente<{ plan_id: number | null }>(supabase, orgIdNum, 'plan_id')
        ofrecido = vigente?.plan_id === plan.id
      }

      if (planError || !plan || !ofrecido) {
        return NextResponse.json(
          { error: 'Plan no encontrado' },
          { status: 404 }
        )
      }

      filaPlan = plan as FilaPlan
      // SG-38: plan solo anual → precio por año (stripe_price_yearly_id), aunque llegue 'monthly'.
      billingPeriod = periodoDeCobro(filaPlan, billingPeriod === 'yearly' ? 'yearly' : 'monthly')
      priceId = precioStripeDelPlan(filaPlan, billingPeriod) as string

      if (!priceId) {
        return NextResponse.json(
          { error: `Plan ${planCode} no tiene precio configurado en Stripe para ${billingPeriod}` },
          { status: 400 }
        )
      }
    }

    const { data: org, error: orgError } = await supabase
      .from('organizations')
      .select('name, email')
      .eq('id', organizationId)
      .single()

    if (orgError || !org) {
      return NextResponse.json(
        { error: 'Organización no encontrada' },
        { status: 404 }
      )
    }

    // Buscar suscripción existente (incluyendo canceled/past_due para reutilizar stripe_customer_id)
    const { data: currentSub } = await supabase
      .from('subscriptions')
      .select('stripe_customer_id, stripe_subscription_id, plan_id, status')
      .eq('organization_id', organizationId)
      .not('stripe_customer_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .single()

    let customerId = currentSub?.stripe_customer_id

    if (customerId) {
      // Verificar que el customer existe en el entorno actual de Stripe (test vs live)
      try {
        await stripe.customers.retrieve(customerId)
      } catch (retrieveErr: any) {
        // El customer no existe en este entorno (ej: creado en test, ahora usamos live)
        console.warn('⚠️ Stripe customer no encontrado, creando uno nuevo:', retrieveErr.message)
        customerId = undefined
      }
    }

    if (!customerId) {
      const customer = await stripe.customers.create({
        email: org.email || `org-${organizationId}@placeholder.com`,
        name: org.name,
        metadata: {
          organizationId: organizationId.toString(),
          userId: effectiveUserId || 'unknown',
        },
      })
      customerId = customer.id

      // Actualizar el stripe_customer_id en la suscripción existente
      if (currentSub) {
        await supabase
          .from('subscriptions')
          .update({ stripe_customer_id: customerId })
          .eq('organization_id', organizationId)
          .eq('stripe_customer_id', currentSub.stripe_customer_id)
      }
    }

    // Días de prueba del Checkout (SG-38): trial_days del plan (15 solo si es null);
    // SIN prueba si ya hay suscripción de Stripe o si la organización ya tuvo el
    // año gratis sin tarjeta (marca gratis_365_* / sin_tarjeta): al terminar el año
    // se paga el año completo, sin otra prueba.
    const { data: subLocal } = await supabase
      .from('subscriptions')
      .select('stripe_subscription_id, metadata')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const diasPrueba = filaPlan
      ? diasPruebaCheckout(filaPlan, {
          stripe_subscription_id: currentSub?.stripe_subscription_id ?? subLocal?.stripe_subscription_id ?? null,
          metadata: (subLocal?.metadata as Record<string, unknown> | null) ?? null,
        })
      : (currentSub?.stripe_subscription_id ? 0 : 15)

    // Solo cancelar suscripción anterior si está activa o past_due (no si ya está canceled)
    if (currentSub?.stripe_subscription_id && currentSub.status !== 'canceled') {
      try {
        await stripe.subscriptions.update(currentSub.stripe_subscription_id, {
          cancel_at_period_end: true,
        })
      } catch (e: any) {
        console.warn('⚠️ No se pudo marcar suscripción anterior (puede no existir en este entorno):', e.message)
      }
    }

    // Buscar cupón si se proporcionó un código
    let stripeCouponId: string | undefined
    if (couponCode) {
      const { data: couponData, error: couponError } = await supabase
        .from('subscription_coupons')
        .select('stripe_coupon_id, is_active, max_redemptions, redemption_count, valid_until')
        .eq('code', couponCode.toUpperCase())
        .eq('is_active', true)
        .single();

      if (couponError || !couponData) {
        console.warn('⚠️ Cupón no encontrado o inactivo:', couponCode);
      } else if (couponData.max_redemptions && couponData.redemption_count >= couponData.max_redemptions) {
        console.warn('⚠️ Cupón alcanzó límite de redenciones:', couponCode);
      } else if (couponData.valid_until && new Date(couponData.valid_until) < new Date()) {
        console.warn('⚠️ Cupón expirado:', couponCode);
      } else if (!couponData.stripe_coupon_id) {
        console.warn('⚠️ Cupón sin stripe_coupon_id:', couponCode);
      } else {
        stripeCouponId = couponData.stripe_coupon_id;
        console.log('✅ Cupón válido para checkout:', stripeCouponId);
      }
    }

    const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
    const defaultSuccessUrl = `${baseUrl}/app/organizacion/plan?checkout=success&session_id={CHECKOUT_SESSION_ID}`
    const defaultCancelUrl = `${baseUrl}/app/organizacion/plan?checkout=canceled`

    const sessionConfig: any = {
      customer: customerId,
      mode: 'subscription',
      payment_method_types: ['card'],
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      ...(stripeCouponId ? { discounts: [{ coupon: stripeCouponId }] } : {}),
      subscription_data: {
        metadata: {
          organizationId: organizationId.toString(),
          planCode: planCode,
          billingPeriod: billingPeriod,
          previousPlanId: currentSub?.plan_id?.toString() || '',
          ...(couponCode ? { couponCode: couponCode.toUpperCase() } : {}),
        },
        ...(diasPrueba > 0 ? { trial_period_days: diasPrueba } : {}),
      },
      metadata: {
        organizationId: organizationId.toString(),
        planCode: planCode,
        billingPeriod: billingPeriod,
        userId: effectiveUserId || 'unknown',
        ...(couponCode ? { couponCode: couponCode.toUpperCase() } : {}),
      },
      success_url: successUrl || defaultSuccessUrl,
      cancel_url: cancelUrl || defaultCancelUrl,
      ...(stripeCouponId ? {} : { allow_promotion_codes: true }),
      billing_address_collection: 'required',
      customer_update: {
        address: 'auto',
        name: 'auto',
      },
      payment_method_collection: 'always',
    }

    const checkoutSession = await stripe.checkout.sessions.create(sessionConfig)

    // Incrementar redemption_count del cupón
    if (stripeCouponId && couponCode) {
      try {
        const { data: couponRow } = await supabase
          .from('subscription_coupons')
          .select('redemption_count')
          .eq('code', couponCode.toUpperCase())
          .single();
        if (couponRow) {
          await supabase
            .from('subscription_coupons')
            .update({ redemption_count: (couponRow.redemption_count || 0) + 1 })
            .eq('code', couponCode.toUpperCase());
        }
      } catch (e) {
        console.warn('⚠️ No se pudo incrementar redemption_count del cupón:', e);
      }
    }

    return NextResponse.json({
      success: true,
      sessionId: checkoutSession.id,
      url: checkoutSession.url,
    })

  } catch (error: any) {
    console.error('❌ Error creando checkout session:', error)
    return NextResponse.json(
      { error: error.message || 'Error interno del servidor' },
      { status: 500 }
    )
  }
}
