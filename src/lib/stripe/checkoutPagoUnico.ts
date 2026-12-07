/**
 * SG-38 fase 2 — Checkout de Stripe de pago único para los paquetes de extras
 * (créditos IA, minutos, facturas, firma Factus). Una línea por el paquete y,
 * si aplica, otra por el IVA aparte. Toda la metadata del cargo va también en
 * el PaymentIntent (org y vendedor, §2.5).
 */
import type Stripe from 'stripe';

export interface PagoUnico {
  customerId: string;
  nombre: string;
  descripcion?: string;
  currency: string;
  /** Neto del paquete en la unidad menor de la moneda (centavos). */
  netoCentavos: number;
  ivaCentavos?: number;
  ivaPct?: number;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
}

export function lineasPagoUnico(p: Pick<PagoUnico, 'nombre' | 'descripcion' | 'currency' | 'netoCentavos' | 'ivaCentavos' | 'ivaPct'>) {
  const lineas: Stripe.Checkout.SessionCreateParams.LineItem[] = [
    {
      price_data: {
        currency: p.currency,
        unit_amount: p.netoCentavos,
        product_data: { name: p.nombre, ...(p.descripcion ? { description: p.descripcion } : {}) },
      },
      quantity: 1,
    },
  ];
  if (p.ivaCentavos && p.ivaCentavos > 0) {
    lineas.push({
      price_data: {
        currency: p.currency,
        unit_amount: p.ivaCentavos,
        product_data: { name: p.ivaPct != null ? `IVA ${p.ivaPct} %` : 'IVA' },
      },
      quantity: 1,
    });
  }
  return lineas;
}

export async function crearCheckoutPagoUnico(stripe: Stripe, p: PagoUnico): Promise<Stripe.Checkout.Session> {
  return stripe.checkout.sessions.create({
    customer: p.customerId,
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: lineasPagoUnico(p),
    metadata: p.metadata,
    payment_intent_data: { metadata: p.metadata },
    success_url: p.successUrl,
    cancel_url: p.cancelUrl,
    billing_address_collection: 'required',
    customer_update: { address: 'auto', name: 'auto' },
  });
}

export function urlsDePlan(param: string): { successUrl: string; cancelUrl: string } {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
  return {
    successUrl: `${baseUrl}/app/organizacion/plan?${param}=success&session_id={CHECKOUT_SESSION_ID}`,
    cancelUrl: `${baseUrl}/app/organizacion/plan?${param}=canceled`,
  };
}
