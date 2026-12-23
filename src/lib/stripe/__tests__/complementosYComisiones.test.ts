/**
 * SG-38 — ciclo de vida de los extras mensuales y comisión del vendedor por el
 * plan. Base en memoria y Stripe falso; sin red ni base real.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { activarComplementoDeCheckout, estadoComplemento, sincronizarComplemento } from '../complementosSuscripcion';
import { registrarComisionPlan, type FacturaDePlan } from '../comisionVendedorPlan';

type Fila = Record<string, unknown>;

function base(tablas: Record<string, Fila[]>, falla?: { tabla: string; error: { code?: string; message: string } }) {
  const from = (tabla: string) => {
    const filtros: Array<(f: Fila) => boolean> = [];
    let cambios: Fila | null = null;
    const error = falla?.tabla === tabla ? falla.error : null;
    const correr = () => {
      const rs = (tablas[tabla] ?? []).filter((f) => filtros.every((fn) => fn(f)));
      if (cambios && !error) rs.forEach((f) => Object.assign(f, cambios));
      return { data: error ? null : rs, error };
    };
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => (filtros.push((f) => f[c] === v), q),
      not: () => q,
      order: () => q,
      limit: () => q,
      update: (c: Fila) => ((cambios = c), q),
      insert: async (f: Fila) => {
        if (error) return { error };
        (tablas[tabla] ??= []).push(f);
        return { error: null };
      },
      maybeSingle: async () => {
        const r = correr();
        return { data: r.data?.[0] ?? null, error: r.error };
      },
      then: (ok: (r: unknown) => unknown) => Promise.resolve(correr()).then(ok),
    };
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

const FIN = Math.floor(Date.parse('2027-01-23T05:00:00.000Z') / 1000);
const sub = (o: Fila = {}) =>
  ({ id: 'sub_x', status: 'active', canceled_at: null, current_period_start: FIN - 86400 * 31, current_period_end: FIN, ...o }) as unknown as Stripe.Subscription;

describe('extras mensuales', () => {
  test('el estado local sigue al de Stripe: impaga o cancelada deja de sumar cupo', () => {
    expect(['active', 'trialing', 'past_due'].map(estadoComplemento)).toEqual(['active', 'active', 'active']);
    expect(['unpaid', 'canceled', 'incomplete_expired', 'paused'].map(estadoComplemento)).toEqual(['canceled', 'canceled', 'canceled', 'canceled']);
    expect(estadoComplemento('incomplete')).toBe('pending');
  });

  test('cancelar en Stripe apaga el extra; reactivarlo lo vuelve a encender', async () => {
    const t = { subscription_addons: [{ id: 'a1', stripe_subscription_id: 'sub_x', status: 'active' }] as Fila[] };
    expect(await sincronizarComplemento(base(t), sub(), 'deleted')).toBe(1);
    expect(t.subscription_addons[0].status).toBe('canceled');
    expect(t.subscription_addons[0].canceled_at).toBeTruthy();
    await sincronizarComplemento(base(t), sub(), 'updated');
    expect(t.subscription_addons[0]).toMatchObject({ status: 'active', canceled_at: null, current_period_end: '2027-01-23T05:00:00.000Z' });
  });

  const checkout = {
    id: 'cs_1',
    subscription: 'sub_x',
    currency: 'usd',
    metadata: { organizationId: '120', addonType: 'extra_users', quantity: '2', unitPriceCents: '500' },
  };
  const stripe = { subscriptions: { retrieve: async () => sub() } } as unknown as Stripe;

  test('pagado sin fila pendiente: se crea con lo que puso el servidor', async () => {
    const t: Record<string, Fila[]> = { subscription_addons: [] };
    await activarComplementoDeCheckout(base(t), stripe, checkout);
    expect(t.subscription_addons).toEqual([
      expect.objectContaining({ organization_id: 120, addon_type: 'extra_users', quantity: 2, unit_price_cents: 500, status: 'active', stripe_subscription_id: 'sub_x' }),
    ]);
  });

  test('si la base falla se lanza, para que Stripe reintente', async () => {
    const sb = base({}, { tabla: 'subscription_addons', error: { message: 'caída' } });
    await expect(activarComplementoDeCheckout(sb, stripe, checkout)).rejects.toThrow('caída');
    await expect(sincronizarComplemento(sb, sub(), 'updated')).rejects.toThrow('caída');
  });
});

describe('comisión del vendedor por el plan', () => {
  const factura: FacturaDePlan = {
    invoiceId: 'in_1',
    eventId: 'evt_1',
    stripeSubscriptionId: 'sub_p',
    baseAmount: 120,
    currency: 'USD',
    metadata: { organizationId: '120', planCode: 'x', billingPeriod: 'yearly' },
  };
  const tablas = (vendedor: Fila, enterprise = false): Record<string, Fila[]> => ({
    subscriptions: [],
    plans: [{ code: 'x', is_custom_enterprise: enterprise }],
    seller_referrals: [{ organization_id: 120, seller_id: 'v1' }],
    sellers: [{ id: 'v1', ...vendedor }],
    seller_commissions: [],
  });

  test('plan normal con la tasa del vendedor, aunque la factura llegue antes que la fila local', async () => {
    const t = tablas({ commission_rate: 10, enterprise_commission_rate: 25 });
    expect(await registrarComisionPlan(base(t), factura)).toBe('creada');
    expect(t.seller_commissions[0]).toMatchObject({ commission_type: 'plan', organization_id: 120, rate_used: 10, amount: 12, currency: 'usd', billing_period: 'yearly', source_id: 'in_1' });
  });

  test('Enterprise usa su propia tasa; sin tasa queda por definir y no en cero', async () => {
    const con = tablas({ commission_rate: 10, enterprise_commission_rate: 25 }, true);
    await registrarComisionPlan(base(con), factura);
    expect(con.seller_commissions[0]).toMatchObject({ commission_type: 'enterprise', rate_used: 25, amount: 30 });
    const sin = tablas({ commission_rate: 10, enterprise_commission_rate: null }, true);
    await registrarComisionPlan(base(sin), factura);
    expect(sin.seller_commissions[0]).toMatchObject({ commission_type: 'enterprise', rate_used: null, amount: null });
  });

  test('año gratis (factura en 0) y organización sin vendedor: no hay comisión', async () => {
    const t = tablas({ commission_rate: 10 });
    expect(await registrarComisionPlan(base(t), { ...factura, baseAmount: 0 })).toBe('sin_cobro');
    t.seller_referrals = [];
    expect(await registrarComisionPlan(base(t), factura)).toBe('sin_vendedor');
    expect(t.seller_commissions).toHaveLength(0);
  });
});
