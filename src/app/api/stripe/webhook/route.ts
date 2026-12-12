/**
 * API Endpoint: Webhook de Stripe
 * GO Admin ERP - Stripe Webhook Handler
 * 
 * Este endpoint recibe eventos de Stripe y los procesa.
 * Es llamado automáticamente por Stripe cuando ocurren eventos.
 * 
 * URL del webhook: https://app.goadmin.io/api/stripe/webhook
 */

import { NextRequest, NextResponse } from 'next/server'
import { constructWebhookEvent } from '@/lib/stripe/server'
import { processSuccessfulPayment } from '@/lib/stripe/paymentService'
import { StripeEventType } from '@/lib/stripe/types'
import { getServiceClient } from '@/lib/supabase/server-service'
import { aplicarCheckoutDePlan } from '@/lib/stripe/aplicarCheckoutDePlan'
import { aplicarCompraCreditosIa, esCheckoutDeCreditosIa } from '@/lib/stripe/aplicarCompraCreditosIa'
import { aplicarCompraExtra, tipoCompraExtra } from '@/lib/stripe/aplicarComprasExtra'
import { liberarRetenidosSinCupo } from '@/lib/services/einvoicing/cupoFacturas.server'
import { aplicarReembolsoComision, registrarComisionExtra } from '@/lib/stripe/comisionVendedorExtra'
import { vendedorDeOrg, type TipoCargoExtra } from '@/lib/stripe/clienteStripeOrg'
import { esFacturaComisionWeb, liberarComisionWebAnulada, marcarComisionWebPagada } from '@/lib/stripe/comisionWeb.server'
import { periodoSuscripcionISO } from '@/lib/stripe/periodoSuscripcion'
import { leerSuscripcionVigente } from '@/lib/subscriptions/suscripcionVigente'
import { avisoEventoIgnorado, protegerGratisVigente, type SuscripcionLocal } from '@/lib/stripe/protegerGratisVigente'
import type Stripe from 'stripe'

/** Fila local de suscripción que el webhook actualiza (columnas que lee al buscarla). */
type SuscripcionExistente = SuscripcionLocal & { id: string }

/** Campos de la factura de Stripe que se leen (en las versiones nuevas de la API ya no están todos tipados). */
type FacturaStripe = {
  id: string
  subscription?: string | null
  total_paid_amount?: number
  amount_paid?: number
  total?: number
  currency?: string
  /** API nueva: la suscripción vive en parent.subscription_details. */
  parent?: { subscription_details?: { subscription?: string | null; metadata?: Record<string, string> | null } | null } | null
  subscription_details?: { metadata?: Record<string, string> | null } | null
  metadata?: Record<string, string> | null
  lines?: { data?: Array<{ invoice_item?: string | { id: string } | null; parent?: { invoice_item_details?: { invoice_item?: string | null } | null } | null }> }
}

/** Metadata de la suscripción que generó la factura (la de complementos lleva type = addon_subscription). */
function metadataSuscripcionDeFactura(invoice: FacturaStripe): Record<string, string> | null {
  return invoice.parent?.subscription_details?.metadata ?? invoice.subscription_details?.metadata ?? null
}

/** Suscripción de una factura (API vieja y nueva). */
function suscripcionDeFactura(invoice: FacturaStripe): string | null {
  return invoice.subscription ?? invoice.parent?.subscription_details?.subscription ?? null
}


/**
 * POST /api/stripe/webhook
 * 
 * Recibe eventos de Stripe y los procesa
 */
export async function POST(request: NextRequest) {
  try {
    // Obtener el body raw (necesario para verificar la firma)
    const body = await request.text()
    const signature = request.headers.get('stripe-signature')

    if (!signature) {
      console.error('❌ No se recibió stripe-signature header')
      return NextResponse.json(
        { error: 'No signature header' },
        { status: 400 }
      )
    }

    // Verificar y construir el evento
    let event: Stripe.Event

    try {
      event = constructWebhookEvent(body, signature)
      console.log('✅ Webhook verificado:', event.type, '- ID:', event.id)
    } catch (error: unknown) {
      console.error('❌ Error verificando webhook:', error instanceof Error ? error.message : String(error))
      return NextResponse.json(
        { error: 'Webhook signature verification failed' },
        { status: 400 }
      )
    }

    // Procesar según el tipo de evento
    switch (event.type) {
      case StripeEventType.PAYMENT_INTENT_SUCCEEDED: {
        const paymentIntent = event.data.object as Stripe.PaymentIntent
        console.log('💳 Pago exitoso:', paymentIntent.id)

        try {
          await processSuccessfulPayment(paymentIntent.id)
          console.log('✅ Pago procesado y guardado en BD')
        } catch (error: unknown) {
          console.error('❌ Error procesando pago exitoso:', error)
          // No retornar error a Stripe para evitar reintentos infinitos
          // El pago ya se procesó en Stripe, solo falló guardar en nuestra BD
        }
        break
      }

      case StripeEventType.PAYMENT_INTENT_FAILED: {
        const paymentIntent = event.data.object as Stripe.PaymentIntent
        console.log('❌ Pago fallido:', paymentIntent.id)
        console.log('Razón:', paymentIntent.last_payment_error?.message)

        // Aquí podrías registrar el pago fallido en tu BD
        // O enviar notificación al usuario
        break
      }

      case StripeEventType.PAYMENT_INTENT_CANCELED: {
        const paymentIntent = event.data.object as Stripe.PaymentIntent
        console.log('🚫 Pago cancelado:', paymentIntent.id)

        // Aquí podrías actualizar el estado en tu BD
        break
      }

      case StripeEventType.CHARGE_SUCCEEDED: {
        const charge = event.data.object as Stripe.Charge
        console.log('💰 Cargo exitoso:', charge.id)

        // Los cargos se procesan con payment_intent.succeeded
        // Este evento es principalmente para logging adicional
        break
      }

      case StripeEventType.CHARGE_FAILED: {
        const charge = event.data.object as Stripe.Charge
        console.log('❌ Cargo fallido:', charge.id)
        console.log('Razón:', charge.failure_message)
        break
      }

      case StripeEventType.CHARGE_REFUNDED: {
        const charge = event.data.object as Stripe.Charge
        console.log('💸 Cargo reembolsado:', charge.id)
        console.log('Monto reembolsado:', charge.amount_refunded)
        await handleChargeRefundedCommission(charge)

        // Aquí podrías actualizar los balances en tu BD
        // y crear un registro de reembolso
        break
      }

      // Checkout Session completada (nuevo upgrade de plan)
      case 'checkout.session.completed': {
        const checkoutSession = event.data.object as Stripe.Checkout.Session
        console.log('🎉 Checkout Session completada:', checkoutSession.id)
        
        if (checkoutSession.mode === 'subscription') {
          if (checkoutSession.metadata?.type === 'addon_subscription') {
            await handleAddonSubscriptionCompleted(checkoutSession)
          } else {
            await handleCheckoutSessionCompleted(checkoutSession)
          }
        } else if (esCheckoutDeCreditosIa(checkoutSession)) {
          await handleAiCreditPurchaseCompleted(checkoutSession)
        } else if (tipoCompraExtra(checkoutSession)) {
          await handleExtraPurchaseCompleted(checkoutSession)
        }
        break
      }

      // Pago diferido de un Checkout que llegó `unpaid` en checkout.session.completed
      case 'checkout.session.async_payment_succeeded': {
        const checkoutSession = event.data.object as Stripe.Checkout.Session
        if (esCheckoutDeCreditosIa(checkoutSession)) {
          await handleAiCreditPurchaseCompleted(checkoutSession)
        } else if (tipoCompraExtra(checkoutSession)) {
          await handleExtraPurchaseCompleted(checkoutSession)
        }
        break
      }

      // Eventos de suscripciones
      case 'customer.subscription.created': {
        const subscription = event.data.object as Stripe.Subscription
        console.log('📝 Suscripción creada:', subscription.id)
        await updateSubscriptionInDatabase(subscription, 'created')
        break
      }

      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription
        console.log('🔄 Suscripción actualizada:', subscription.id)
        await updateSubscriptionInDatabase(subscription, 'updated')
        break
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription
        console.log('🗑️ Suscripción eliminada:', subscription.id)
        await updateSubscriptionInDatabase(subscription, 'deleted')
        break
      }

      case 'customer.subscription.trial_will_end': {
        const subscription = event.data.object as Stripe.Subscription
        console.log('⏰ Trial terminando en 3 días:', subscription.id)
        // Enviar email de recordatorio al cliente
        break
      }

      case 'invoice.payment_succeeded': {
        const invoice = event.data.object as FacturaStripe
        console.log('✅ Pago de factura exitoso:', invoice.id)
        const suscripcionFactura = suscripcionDeFactura(invoice)
        if (!suscripcionFactura && esFacturaComisionWeb(invoice)) {
          // SG-38 fase 3: factura independiente del 1 % → libro `invoiced`. No genera comisión de vendedor.
          const marcadas = await marcarComisionWebPagada(getServiceClient(), invoice)
          console.log('   Comisión web pagada, filas:', marcadas)
        } else if (suscripcionFactura) {
          console.log('   Para suscripción:', suscripcionFactura)
          // SG-38 §2.5: la factura de COMPLEMENTOS no genera comisión de plan
          // (antes se creaba una sin tipo); genera la del extra con su tipo.
          const complemento =
            (await complementoDeSuscripcion(suscripcionFactura)) ?? complementoDesdeMetadata(metadataSuscripcionDeFactura(invoice))
          if (complemento) {
            await handleAddonInvoiceCommission(invoice, suscripcionFactura, complemento, event.id)
          } else {
            await processSellerCommission({ ...invoice, subscription: suscripcionFactura }, event.id)
          }
        }
        break
      }

      case 'invoice.voided': {
        const invoice = event.data.object as FacturaStripe
        if (esFacturaComisionWeb(invoice)) {
          // La factura del 1 % se anuló: sus filas vuelven a pendientes y se cobran el mes siguiente.
          await liberarComisionWebAnulada(getServiceClient(), invoice)
        }
        break
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as FacturaStripe
        console.log('❌ Pago de factura fallido:', invoice.id)
        if (invoice.subscription) {
          console.log('   Para suscripción:', invoice.subscription)
          await notifyPaymentFailed(invoice.subscription as string, invoice.id)
        }
        break
      }

      default:
        console.log('ℹ️ Evento no manejado:', event.type)
    }

    // Retornar 200 OK a Stripe
    return NextResponse.json({
      received: true,
      eventId: event.id,
      eventType: event.type,
    })
  } catch (error: unknown) {
    console.error('❌ Error en webhook de Stripe:', error)

    // Retornar 500 para que Stripe reintente
    return NextResponse.json(
      {
        error: 'Error procesando webhook',
        message: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    )
  }
}

/**
 * Manejar checkout session completada (cambio de plan).
 * Delega en `aplicarCheckoutDePlan`, el mismo punto que usa
 * `/api/stripe/confirm-plan-change` (regla dura 7): idempotente, organización
 * y plan desde la metadata que puso el servidor al crear el Checkout.
 */
async function handleCheckoutSessionCompleted(checkoutSession: Stripe.Checkout.Session) {
  try {
    const { stripe } = await import('@/lib/stripe/server')
    if (!stripe) {
      console.error('❌ Stripe no está configurado')
      return
    }
    const resultado = await aplicarCheckoutDePlan(getServiceClient(), stripe, checkoutSession)
    if (resultado.estado === 'invalido') {
      console.error('❌ Checkout de plan no aplicable:', checkoutSession.id, resultado.motivo)
    } else {
      console.log(`✅ Checkout de plan ${resultado.estado}: org ${resultado.organizationId} → ${resultado.plan.code}`)
    }
  } catch (error: unknown) {
    console.error('❌ Error en handleCheckoutSessionCompleted:', error instanceof Error ? error.message : String(error))
  }
}

/**
 * Actualizar suscripción en base de datos
 */
async function updateSubscriptionInDatabase(
  subscription: Stripe.Subscription,
  action: 'created' | 'updated' | 'deleted'
) {
  try {
    // Service role estricto: desde 20261006041343 la escritura de subscriptions está cerrada
    // para anon/authenticated, así que degradar a la anon key fallaría en silencio.
    const supabase = getServiceClient()

    // SG-38 §2.1: la suscripción MENSUAL de complementos (usuarios, sucursales,
    // número) es aparte de la del plan y nunca toca su fila.
    if (subscription.metadata?.type === 'addon_subscription') {
      console.log('ℹ️ Suscripción de complementos; no toca la del plan:', subscription.id)
      return
    }

    // Obtener organization_id del metadata
    const organizationId = parseInt(subscription.metadata?.organizationId || '0')
    
    if (!organizationId) {
      console.warn('⚠️ Suscripción sin organizationId en metadata:', subscription.id)
      return
    }

    const trialEndStripe = subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null
    const periodoStripe = periodoSuscripcionISO(subscription)
    const cambioStripe = { action, status: subscription.status, trial_end: trialEndStripe, current_period_end: periodoStripe.fin }

    if (action === 'deleted' || subscription.status === 'canceled') {
      // Prueba gratis vigente (metadata gratis_365_*): ni se cancela ni se desactivan módulos;
      // solo queda el registro del evento ignorado.
      const { data: filasLocales } = await supabase
        .from('subscriptions')
        .select('id, status, trial_end, current_period_end, metadata')
        .eq('stripe_subscription_id', subscription.id)
      const protegidas = ((filasLocales ?? []) as Array<SuscripcionLocal & { id: string }>)
        .map((fila) => ({ fila, decision: protegerGratisVigente({ local: fila, stripe: cambioStripe, ahora: new Date() }) }))
        .filter((x) => x.decision.protegida)
      if (protegidas.length > 0) {
        for (const { fila, decision } of protegidas) {
          if (!decision.protegida) continue
          console.warn(avisoEventoIgnorado(organizationId, subscription.id, decision))
          const { error } = await supabase
            .from('subscriptions')
            .update({ metadata: decision.metadata, updated_at: new Date().toISOString() })
            .eq('id', fila.id)
          if (error) throw new Error(`No se pudo registrar el evento ignorado de ${subscription.id}: ${error.message}`)
        }
        return
      }

      // Actualizar como cancelada
      const { error } = await supabase
        .from('subscriptions')
        .update({
          status: 'canceled',
          cancel_at: subscription.canceled_at ? new Date(subscription.canceled_at * 1000).toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq('stripe_subscription_id', subscription.id)

      if (error) {
        console.error('❌ Error actualizando suscripción cancelada:', error)
        throw new Error(`No se pudo marcar como cancelada la suscripción ${subscription.id}: ${error.message}`)
      } else {
        console.log('✅ Suscripción marcada como cancelada en BD')
        // Desactivar módulos no-core al cancelar suscripción
        await deactivateNonCoreModules(organizationId)
      }
    } else {
      // Obtener plan_id basado en planCode del metadata
      const planCode = subscription.metadata?.planCode
      let planId: number | null = null
      
      if (planCode) {
        const { data: planData } = await supabase
          .from('plans')
          .select('id')
          .eq('code', planCode)
          .single()
        
        planId = planData?.id || null
      }

      // Buscar la fila a actualizar (SG-46). Antes: .or(organization_id, stripe_subscription_id).limit(1).single(),
      // sin orden: con dos filas (p. ej. año gratis + Stripe) `.single()` fallaba, `existingSub` quedaba
      // nulo y se insertaba una fila nueva, o se escribía sobre la fila equivocada.
      //   1) la fila con ese stripe_subscription_id exacto (si hubiera varias, la más reciente);
      //   2) respaldo: la suscripción que rige a la organización (como fn_plan_vigente: la más reciente
      //      active/trialing/past_due; si no hay, la más reciente de cualquier estado).
      // Si la lectura falla, se lanza: el webhook responde 500 y Stripe reintenta (no se inserta a ciegas).
      const columnasExistente = 'id, status, trial_end, current_period_end, metadata'
      const { data: porStripeId, error: errorPorStripeId } = await supabase
        .from('subscriptions')
        .select(columnasExistente)
        .eq('stripe_subscription_id', subscription.id)
        .order('created_at', { ascending: false })
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (errorPorStripeId) throw new Error(`No se pudo buscar la suscripción ${subscription.id}: ${errorPorStripeId.message}`)
      let existingSub: SuscripcionExistente | null = (porStripeId as SuscripcionExistente | null) ?? null
      if (!existingSub) {
        const respaldo = await leerSuscripcionVigente<SuscripcionExistente>(supabase, organizationId, columnasExistente)
        if (respaldo.error) throw new Error(`No se pudo buscar la suscripción de la organización ${organizationId}: ${respaldo.error.message}`)
        existingSub = respaldo.data
      }

      const subscriptionData = {
        organization_id: organizationId,
        stripe_subscription_id: subscription.id,
        stripe_customer_id: subscription.customer as string,
        plan_id: planId,
        status: subscription.status,
        trial_end: trialEndStripe,
        current_period_start: periodoStripe.inicio,
        current_period_end: periodoStripe.fin,
        cancel_at_period_end: subscription.cancel_at_period_end,
        cancel_at: subscription.cancel_at ? new Date(subscription.cancel_at * 1000).toISOString() : null,
        livemode: subscription.livemode,
        updated_at: new Date().toISOString(),
      }

      // Prueba gratis vigente (metadata gratis_365_*): sin estado degradante ni fechas más cortas.
      const gratis = protegerGratisVigente({ local: existingSub as SuscripcionLocal | null, stripe: cambioStripe, ahora: new Date() })
      const datosAEscribir: typeof subscriptionData & { metadata?: Record<string, unknown> } = gratis.protegida
        ? {
            ...subscriptionData,
            status: gratis.status as typeof subscriptionData.status,
            trial_end: gratis.trial_end,
            current_period_end: gratis.current_period_end,
            ...(gratis.ignorado ? { metadata: gratis.metadata } : {}),
          }
        : subscriptionData
      if (gratis.protegida && gratis.ignorado) console.warn(avisoEventoIgnorado(organizationId, subscription.id, gratis))

      let error
      if (existingSub) {
        // Actualizar suscripción existente
        const result = await supabase
          .from('subscriptions')
          .update(datosAEscribir)
          .eq('id', existingSub.id)
        error = result.error
      } else {
        // Crear nueva suscripción
        const result = await supabase
          .from('subscriptions')
          .insert({
            ...subscriptionData,
            created_at: new Date().toISOString(),
          })
        error = result.error
      }

      if (error) {
        console.error('❌ Error actualizando suscripción en BD:', error)
        throw new Error(`No se pudo guardar la suscripción ${subscription.id}: ${error.message}`)
      } else {
        console.log('✅ Suscripción actualizada en BD')
      }

      // También actualizar plan_id en la organización si tenemos planId
      if (planId) {
        const { error: orgError } = await supabase
          .from('organizations')
          .update({ plan_id: planId, updated_at: new Date().toISOString() })
          .eq('id', organizationId)
        
        if (orgError) {
          console.error('❌ Error actualizando organización:', orgError)
        } else {
          console.log('✅ Organización actualizada con plan_id:', planId)
        }
      }
    }
  } catch (error: unknown) {
    // No se traga: el webhook responde 500 y Stripe reintenta el evento.
    console.error('❌ Error en updateSubscriptionInDatabase:', error)
    throw error
  }
}

/**
 * Notificar a los administradores de la organización cuando un pago falla
 */
async function notifyPaymentFailed(stripeSubscriptionId: string, invoiceId: string) {
  try {
    const supabase = getServiceClient()

    // Obtener organization_id desde la suscripción
    const { data: sub } = await supabase
      .from('subscriptions')
      .select('organization_id')
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .single()

    if (!sub?.organization_id) {
      console.warn('⚠️ No se encontró organización para suscripción:', stripeSubscriptionId)
      return
    }

    const orgId = sub.organization_id

    // Obtener admins de la organización (role_id 1 = Super Admin, 2 = Admin)
    const { data: admins } = await supabase
      .from('organization_members')
      .select('user_id, profiles ( email )')
      .eq('organization_id', orgId)
      .eq('is_active', true)
      .in('role_id', [1, 2])

    if (!admins || admins.length === 0) {
      console.warn('⚠️ No se encontraron admins para org:', orgId)
      return
    }

    // Crear notificación para cada admin
    const notifications = admins.map((admin: { user_id: string; profiles: { email: string | null } | { email: string | null }[] | null }) => ({
      organization_id: orgId,
      recipient_user_id: admin.user_id,
      recipient_email: (Array.isArray(admin.profiles) ? admin.profiles[0]?.email : admin.profiles?.email) || null,
      channel: 'push',
      payload: {
        type: 'payment_failed',
        title: 'Pago de suscripción fallido',
        message: 'Tu pago no pudo ser procesado. Actualiza tu método de pago para evitar la suspensión de tu cuenta.',
        invoice_id: invoiceId,
        action_url: '/app/organizacion/plan',
      },
      status: 'pending',
    }))

    const { error } = await supabase.from('notifications').insert(notifications)

    if (error) {
      console.error('❌ Error creando notificaciones de pago fallido:', error)
    } else {
      console.log(`✅ ${notifications.length} notificación(es) creada(s) para pago fallido en org ${orgId}`)
    }
  } catch (error) {
    console.error('❌ Error en notifyPaymentFailed:', error)
  }
}

/**
 * Desactivar módulos no-core cuando la suscripción se cancela
 */
async function deactivateNonCoreModules(organizationId: number) {
  try {
    const supabase = getServiceClient()

    // Obtener módulos core para excluirlos
    const { data: coreModules } = await supabase
      .from('modules')
      .select('code')
      .eq('is_core', true)

    const coreCodes = (coreModules || []).map((m: { code: string }) => m.code)

    // Desactivar módulos no-core de la organización
    const { data: deactivated, error } = await supabase
      .from('organization_modules')
      .update({
        is_active: false,
        disabled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .not('module_code', 'in', `(${coreCodes.map((c: string) => `"${c}"`).join(',')})`)
      .select('module_code')

    if (error) {
      console.error('❌ Error desactivando módulos no-core:', error)
    } else {
      const count = deactivated?.length || 0
      if (count > 0) {
        console.log(`✅ ${count} módulo(s) no-core desactivados para org ${organizationId}:`, deactivated?.map((m: { module_code: string }) => m.module_code))
      } else {
        console.log('ℹ️ No había módulos no-core activos para desactivar en org', organizationId)
      }
    }
  } catch (error) {
    console.error('❌ Error en deactivateNonCoreModules:', error)
  }
}

/**
 * Procesar comisión de vendedor cuando se cobra una factura
 * Busca la suscripción en DB, luego el referral del vendedor, y crea el registro de comisión
 */
async function processSellerCommission(invoice: FacturaStripe, eventId: string) {
  try {
    const supabase = getServiceClient()

    // 1. Idempotencia: verificar si ya existe una comisión para este invoice
    const { data: existing } = await supabase
      .from('seller_commissions')
      .select('id')
      .eq('stripe_invoice_id', invoice.id)
      .single()

    if (existing) {
      console.log('ℹ️ Comisión ya existe para invoice:', invoice.id, '- saltando')
      return
    }

    // 2. Buscar la suscripción por stripe_subscription_id
    const stripeSubscriptionId = invoice.subscription as string
    const { data: sub } = await supabase
      .from('subscriptions')
      .select('organization_id, plan_id, billing_period')
      .eq('stripe_subscription_id', stripeSubscriptionId)
      .single()

    if (!sub?.organization_id) {
      console.log('ℹ️ No se encontró suscripción para:', stripeSubscriptionId)
      return
    }

    // 3. Buscar referral del vendedor para esta organización
    const { data: referral } = await supabase
      .from('seller_referrals')
      .select('seller_id')
      .eq('organization_id', sub.organization_id)
      .single()

    if (!referral?.seller_id) {
      console.log('ℹ️ No hay vendedor referido para org:', sub.organization_id)
      return
    }

    // 4. Obtener commission_rate del vendedor
    const { data: seller } = await supabase
      .from('sellers')
      .select('commission_rate')
      .eq('id', referral.seller_id)
      .single()

    if (!seller) {
      console.log('ℹ️ Vendedor no encontrado:', referral.seller_id)
      return
    }

    // 5. Calcular monto de comisión
    // El invoice de Stripe trae total_paid_amount en centavos
    const invoiceTotal = invoice.total_paid_amount || invoice.amount_paid || invoice.total || 0
    const paymentAmount = invoiceTotal / 100 // convertir de centavos a dólares

    if (paymentAmount <= 0) {
      console.log('ℹ️ Invoice con monto 0, saltando comisión')
      return
    }

    const commissionRate = Number(seller.commission_rate) || 0
    const commissionAmount = (paymentAmount * commissionRate) / 100

    // 6. Crear registro de comisión
    const { error: insertError } = await supabase
      .from('seller_commissions')
      .insert({
        seller_id: referral.seller_id,
        organization_id: sub.organization_id,
        subscription_id: stripeSubscriptionId,
        amount: commissionAmount,
        status: 'pending',
        billing_period: sub.billing_period || null,
        stripe_invoice_id: invoice.id,
        stripe_event_id: eventId,
      })

    if (insertError) {
      console.error('❌ Error creando comisión:', insertError)
    } else {
      console.log(`✅ Comisión creada: $${commissionAmount.toFixed(2)} para vendedor ${referral.seller_id} (org ${sub.organization_id})`)
    }
  } catch (error) {
    console.error('❌ Error en processSellerCommission:', error)
  }
}

/**
 * Compra de créditos IA pagada. Delega en `aplicarCompraCreditosIa`: marca la
 * compra como completed y la base suma los créditos UNA vez (trigger
 * `trg_aplicar_creditos_compra_ia`). Aquí no se toca `ai_settings`.
 * Si falla la escritura, lanza: el webhook responde 500 y Stripe reintenta, lo
 * que es seguro porque la aplicación es idempotente por compra.
 */
async function handleAiCreditPurchaseCompleted(checkoutSession: Stripe.Checkout.Session) {
  const resultado = await aplicarCompraCreditosIa(getServiceClient(), checkoutSession)
  if (resultado.estado === 'invalido') {
    console.error('❌ Compra de créditos IA no aplicable:', checkoutSession.id, resultado.motivo)
  } else if (resultado.estado === 'sin_pagar') {
    console.log('⏳ Compra de créditos IA aún sin pagar:', checkoutSession.id)
  } else {
    console.log(`✅ Compra de créditos IA ${resultado.estado}: ${resultado.creditos} créditos, org ${resultado.organizationId}`)
    if (resultado.estado === 'aplicado') await comisionDePagoUnico(checkoutSession, resultado.organizationId, 'ai_credits')
  }
}

/**
 * SG-38 fase 2: recarga de minutos o paquete de facturas pagado. Lanza si falla
 * la escritura (500 → Stripe reintenta; es idempotente por compra).
 */
async function handleExtraPurchaseCompleted(checkoutSession: Stripe.Checkout.Session) {
  const resultado = await aplicarCompraExtra(getServiceClient(), checkoutSession)
  if (resultado.estado === 'invalido') {
    console.error('❌ Compra de extra no aplicable:', checkoutSession.id, resultado.motivo)
  } else if (resultado.estado === 'sin_pagar') {
    console.log('⏳ Compra de extra aún sin pagar:', checkoutSession.id)
  } else {
    console.log(`✅ Compra de extra ${resultado.estado} en ${resultado.tabla}, org ${resultado.organizationId}`)
    if (resultado.estado === 'aplicado') {
      await comisionDePagoUnico(
        checkoutSession,
        resultado.organizationId,
        resultado.tabla === 'invoice_pack_purchases' ? 'invoice_pack' : 'voice_minutes',
      )
    }
    if (resultado.tabla === 'invoice_pack_purchases') {
      // Los documentos retenidos por falta de cupo vuelven a la cola (los envía el cron).
      const liberados = await liberarRetenidosSinCupo(getServiceClient(), resultado.organizationId)
      if (liberados > 0) console.log(`📄 ${liberados} documento(s) retenidos por cupo liberados, org ${resultado.organizationId}`)
    }
  }
}

// ─── SG-38 §2.5: comisión del vendedor sobre extras ─────────────────────────

type ComplementoLocal = { organization_id: number; addon_type: string; quantity: number | null; unit_price_cents: number | null; currency: string | null }

async function complementoDeSuscripcion(stripeSubscriptionId: string): Promise<ComplementoLocal | null> {
  const { data } = await getServiceClient()
    .from('subscription_addons')
    .select('organization_id, addon_type, quantity, unit_price_cents, currency')
    .eq('stripe_subscription_id', stripeSubscriptionId)
    .limit(1)
    .maybeSingle()
  return (data as ComplementoLocal | null) ?? null
}

/**
 * La primera factura puede llegar antes que checkout.session.completed (cuando
 * aún no está el stripe_subscription_id en subscription_addons): se usa la
 * metadata que puso create-addon-subscription en la suscripción.
 */
function complementoDesdeMetadata(m: Record<string, string> | null): ComplementoLocal | null {
  if (!m || m.type !== 'addon_subscription') return null
  const org = Number.parseInt(m.org_id ?? '', 10)
  if (!Number.isInteger(org) || org <= 0) return null
  const neto = Number(m.net_cents)
  return {
    organization_id: org,
    addon_type: m.extra_type || m.addon_type || 'extra_users',
    quantity: 1,
    unit_price_cents: Number.isFinite(neto) && neto > 0 ? neto : null,
    currency: null,
  }
}

/** Factura mensual pagada de un complemento: comisión con source = la factura. */
async function handleAddonInvoiceCommission(invoice: FacturaStripe, subId: string, addon: ComplementoLocal, eventId: string) {
  const pagado = (invoice.amount_paid ?? invoice.total ?? 0) / 100
  // Base sin IVA: lo neto del complemento, sin pasar de lo cobrado.
  const neto = addon.unit_price_cents != null && addon.quantity != null ? (addon.unit_price_cents * addon.quantity) / 100 : pagado
  const base = Math.min(pagado, neto)
  if (!(base > 0)) return
  const sb = getServiceClient()
  const r = await registrarComisionExtra(sb, {
    organizationId: addon.organization_id,
    sellerId: await vendedorDeOrg(sb, addon.organization_id),
    extraType: addon.addon_type as TipoCargoExtra,
    baseAmount: base,
    currency: invoice.currency ?? addon.currency ?? 'usd',
    sourceType: 'stripe_invoice',
    sourceId: invoice.id,
    stripeSubscriptionId: subId,
    stripeInvoiceId: invoice.id,
    stripeEventId: eventId,
  })
  console.log(`ℹ️ Comisión de extra (${addon.addon_type}) factura ${invoice.id}: ${r}`)
}

/** Pago único de un extra (créditos, minutos, facturas): source = payment_intent (no hay factura). */
async function comisionDePagoUnico(checkoutSession: Stripe.Checkout.Session, organizationId: number, extraType: TipoCargoExtra) {
  const pi = typeof checkoutSession.payment_intent === 'string' ? checkoutSession.payment_intent : checkoutSession.payment_intent?.id
  if (!pi) return
  const m = checkoutSession.metadata ?? {}
  const moneda = (checkoutSession.currency ?? 'usd').toLowerCase()
  // Base sin IVA desde la metadata que puso el servidor; si falta, lo cobrado.
  const base =
    m.net_cop != null ? Number(m.net_cop) : m.net_cents != null ? Number(m.net_cents) / 100 : (checkoutSession.amount_total ?? 0) / 100
  if (!(base > 0)) return
  const sb = getServiceClient()
  const r = await registrarComisionExtra(sb, {
    organizationId,
    sellerId: m.seller_id || (await vendedorDeOrg(sb, organizationId)),
    extraType: (m.extra_type as TipoCargoExtra) || extraType,
    baseAmount: base,
    currency: moneda,
    sourceType: 'stripe_payment_intent',
    sourceId: pi,
  })
  console.log(`ℹ️ Comisión de extra (${extraType}) pago ${pi}: ${r}`)
}

/** Reembolso: descuenta de la base de la comisión de ESE cargo. */
async function handleChargeRefundedCommission(charge: Stripe.Charge) {
  const c = charge as Stripe.Charge & { invoice?: string | { id: string } | null }
  const invoiceId = typeof c.invoice === 'string' ? c.invoice : c.invoice?.id ?? null
  const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id ?? null
  const sb = getServiceClient()
  if (invoiceId) await aplicarReembolsoComision(sb, 'stripe_invoice', invoiceId, charge.amount_refunded / 100, charge.amount / 100)
  else if (pi) await aplicarReembolsoComision(sb, 'stripe_payment_intent', pi, charge.amount_refunded / 100, charge.amount / 100)
}

/**
 * Manejar suscripción de addon completada (usuarios/sucursales extra)
 * Activa el addon en subscription_addons
 */
async function handleAddonSubscriptionCompleted(checkoutSession: Stripe.Checkout.Session) {
  try {
    const supabase = getServiceClient()

    const organizationId = parseInt(checkoutSession.metadata?.organizationId || '0', 10);
    const addonType = checkoutSession.metadata?.addonType;
    const quantity = parseInt(checkoutSession.metadata?.quantity || '0', 10);
    const sessionId = checkoutSession.id;
    const subscriptionId = typeof checkoutSession.subscription === 'string' ? checkoutSession.subscription : checkoutSession.subscription?.id ?? null;

    if (!organizationId || !addonType || !quantity) {
      console.error('❌ Metadata faltante en checkout session de addon:', checkoutSession.id);
      return;
    }

    console.log(`📦 Procesando addon ${addonType} x${quantity} para org ${organizationId}`);

    // Obtener periodos de la suscripción de Stripe
    let currentPeriodStart: string | null = null;
    let currentPeriodEnd: string | null = null;

    const { stripe } = await import('@/lib/stripe/server');
    if (subscriptionId && stripe) {
      try {
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        ({ inicio: currentPeriodStart, fin: currentPeriodEnd } = periodoSuscripcionISO(subscription));
      } catch (retrieveErr: unknown) {
        console.warn('⚠️ No se pudo obtener la suscripción de Stripe:', retrieveErr instanceof Error ? retrieveErr.message : String(retrieveErr));
      }
    }

    // Actualizar el registro de addon a active
    const { error: updateError } = await supabase
      .from('subscription_addons')
      .update({
        status: 'active',
        stripe_subscription_id: subscriptionId,
        current_period_start: currentPeriodStart,
        current_period_end: currentPeriodEnd,
        updated_at: new Date().toISOString(),
      })
      .eq('stripe_checkout_session_id', sessionId)
      .eq('status', 'pending');

    if (updateError) {
      console.error('❌ Error actualizando subscription_addons:', updateError);
    } else {
      console.log(`✅ Addon ${addonType} x${quantity} activado para org ${organizationId}`);
    }
  } catch (error: unknown) {
    console.error('❌ Error en handleAddonSubscriptionCompleted:', error);
  }
}

// Sin GET: Next responde 405 por sí solo a los métodos no exportados.

/**
 * Configuración de Next.js para deshabilitar el parsing del body
 * Necesario para poder leer el body raw y verificar la firma
 */
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
