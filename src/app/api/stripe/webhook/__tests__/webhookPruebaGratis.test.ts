/**
 * Webhook de Stripe con una prueba gratis vigente (metadata gratis_365_*): eventos firmados con el
 * `constructEvent` real y una base en memoria. Comprueba lo que de verdad se escribe en
 * `subscriptions` y que no se desactivan módulos. Sin red ni base real.
 */
import Stripe from 'stripe';
import { NextRequest } from 'next/server';

const SECRETO = 'whsec_prueba_local';
process.env.STRIPE_SECRET_KEY = 'sk_test_prueba_local';
process.env.STRIPE_WEBHOOK_SECRET = SECRETO;

type Fila = Record<string, unknown>;

/** Base en memoria con lo que usa updateSubscriptionInDatabase (select/eq/or/limit/single, update, not). */
function baseFalsa(tablas: Record<string, Fila[]>) {
  const escrituras: Array<{ tabla: string; op: 'update' | 'insert'; valores: Fila }> = [];
  const cliente = {
    from(tabla: string) {
      const filtros: Array<(f: Fila) => boolean> = [];
      const ordenes: Array<[string, boolean]> = [];
      let cambios: Fila | null = null;
      const filas = () => {
        const rs = (tablas[tabla] ?? []).filter((f) => filtros.every((fn) => fn(f)));
        // order(col, {ascending}): se aplican en el orden pedido, como PostgREST.
        return ordenes.length === 0
          ? rs
          : [...rs].sort((a, b) => {
              for (const [c, asc] of ordenes) {
                const x = String(a[c] ?? '');
                const y = String(b[c] ?? '');
                if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
              }
              return 0;
            });
      };
      const aplicar = () => {
        const rs = filas();
        if (cambios) {
          escrituras.push({ tabla, op: 'update', valores: cambios });
          rs.forEach((f) => Object.assign(f, cambios));
        }
        return rs;
      };
      const q: Record<string, unknown> = {
        select: () => q,
        eq: (c: string, v: unknown) => (filtros.push((f) => f[c] === v), q),
        not: () => q,
        in: (c: string, vs: unknown[]) => (filtros.push((f) => vs.includes(f[c])), q),
        order: (c: string, o?: { ascending?: boolean }) => (ordenes.push([c, o?.ascending !== false]), q),
        limit: () => q,
        or: (expr: string) => {
          const partes = expr.split(',').map((p) => p.split('.eq.'));
          filtros.push((f) => partes.some(([c, v]) => String(f[c]) === v));
          return q;
        },
        update: (c: Fila) => ((cambios = c), q),
        insert: async (fila: Fila) => {
          escrituras.push({ tabla, op: 'insert', valores: fila });
          (tablas[tabla] ??= []).push(fila);
          return { error: null };
        },
        single: async () => ({ data: aplicar()[0] ?? null, error: null }),
        maybeSingle: async () => ({ data: aplicar()[0] ?? null, error: null }),
        then: (ok: (r: { data: Fila[]; error: null }) => unknown) => Promise.resolve({ data: aplicar(), error: null }).then(ok),
      };
      return q;
    },
  };
  return { cliente, tablas, escrituras };
}

let base = baseFalsa({});
jest.mock('@/lib/supabase/server-service', () => ({ getServiceClient: () => base.cliente }));
jest.mock('@/lib/stripe/paymentService', () => ({ processSuccessfulPayment: jest.fn() }));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { POST } = require('../route') as typeof import('../route');
const stripe = new Stripe('sk_test_prueba_local');

const TRIAL_LOCAL = '2027-11-16T05:00:00.000Z';
const HOY = Math.floor(Date.parse('2026-11-18T05:00:00.000Z') / 1000);

function filaLocal(o: Fila = {}): Fila {
  return {
    id: 's1',
    organization_id: 120,
    stripe_subscription_id: 'sub_120',
    status: 'trialing',
    trial_end: TRIAL_LOCAL,
    current_period_end: TRIAL_LOCAL,
    metadata: { gratis_365_2026_11_16: { por: 'soporte' } },
    ...o,
  };
}

function evento(tipo: string, sub: Partial<Stripe.Subscription>) {
  return {
    id: `evt_${tipo}`,
    object: 'event',
    type: tipo,
    data: {
      object: {
        id: 'sub_120',
        object: 'subscription',
        customer: 'cus_120',
        status: 'past_due',
        trial_end: HOY,
        current_period_start: HOY - 86400 * 30,
        current_period_end: HOY,
        cancel_at_period_end: false,
        cancel_at: null,
        canceled_at: null,
        livemode: false,
        metadata: { organizationId: '120' },
        ...sub,
      },
    },
  };
}

function peticion(cuerpo: unknown): NextRequest {
  const payload = JSON.stringify(cuerpo);
  const firma = stripe.webhooks.generateTestHeaderString({ payload, secret: SECRETO });
  return new NextRequest('http://localhost/api/stripe/webhook', { method: 'POST', body: payload, headers: { 'content-type': 'application/json', 'stripe-signature': firma } });
}

let avisos: string[] = [];
beforeEach(() => {
  avisos = [];
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation((m: unknown) => void avisos.push(String(m)));
});
afterEach(() => jest.restoreAllMocks());

const moduloActivo = () => [{ organization_id: 120, module_code: 'crm', is_active: true }];

describe('webhook con prueba gratis vigente', () => {
  test('subscription.updated con past_due y fechas de hoy: queda trialing con las fechas locales y el registro', async () => {
    base = baseFalsa({ subscriptions: [filaLocal()], plans: [], organization_modules: moduloActivo(), modules: [] });
    const res = await POST(peticion(evento('customer.subscription.updated', {})));
    expect(res.status).toBe(200);
    const fila = base.tablas.subscriptions[0];
    expect(fila).toMatchObject({ status: 'trialing', trial_end: TRIAL_LOCAL, current_period_end: TRIAL_LOCAL });
    const meta = fila.metadata as Record<string, unknown>;
    expect(meta.gratis_365_2026_11_16).toEqual({ por: 'soporte' });
    expect(meta.webhook_ignorados).toEqual([expect.objectContaining({ action: 'updated', stripe_status: 'past_due', stripe_trial_end: '2026-11-18T05:00:00.000Z' })]);
    expect(avisos.some((a) => a.includes('org 120') && a.includes('sub_120') && a.includes('stripe_status=past_due'))).toBe(true);
  });

  test('subscription.deleted: no se cancela, no se desactivan módulos y queda el registro', async () => {
    base = baseFalsa({ subscriptions: [filaLocal()], organization_modules: moduloActivo(), modules: [] });
    const res = await POST(peticion(evento('customer.subscription.deleted', { status: 'canceled', canceled_at: HOY })));
    expect(res.status).toBe(200);
    expect(base.tablas.subscriptions[0]).toMatchObject({ status: 'trialing', trial_end: TRIAL_LOCAL });
    expect(base.escrituras.filter((e) => e.tabla === 'organization_modules')).toEqual([]);
    expect(base.tablas.organization_modules[0].is_active).toBe(true);
    const meta = base.tablas.subscriptions[0].metadata as Record<string, unknown>;
    expect(meta.webhook_ignorados).toEqual([expect.objectContaining({ action: 'deleted', stripe_status: 'canceled' })]);
    expect(meta.gratis_365_2026_11_16).toBeDefined();
  });

  test('active con un periodo más corto: pasa a active sin acortar fechas', async () => {
    base = baseFalsa({ subscriptions: [filaLocal()], plans: [] });
    await POST(peticion(evento('customer.subscription.updated', { status: 'active', trial_end: null })));
    expect(base.tablas.subscriptions[0]).toMatchObject({ status: 'active', trial_end: TRIAL_LOCAL, current_period_end: TRIAL_LOCAL });
  });
});

describe('webhook sin protección: como siempre', () => {
  test('sin marca: past_due y fechas de Stripe', async () => {
    base = baseFalsa({ subscriptions: [filaLocal({ metadata: {} })], plans: [] });
    await POST(peticion(evento('customer.subscription.updated', {})));
    expect(base.tablas.subscriptions[0]).toMatchObject({ status: 'past_due', trial_end: '2026-11-18T05:00:00.000Z', current_period_end: '2026-11-18T05:00:00.000Z' });
    expect(base.tablas.subscriptions[0].metadata).toEqual({});
    expect(avisos).toEqual([]);
  });

  test('marca con trial_end local vencido: deleted cancela y desactiva módulos', async () => {
    base = baseFalsa({ subscriptions: [filaLocal({ trial_end: '2026-11-01T05:00:00.000Z' })], organization_modules: moduloActivo(), modules: [] });
    await POST(peticion(evento('customer.subscription.deleted', { status: 'canceled', canceled_at: HOY })));
    expect(base.tablas.subscriptions[0].status).toBe('canceled');
    expect(base.escrituras.some((e) => e.tabla === 'organization_modules' && e.valores.is_active === false)).toBe(true);
  });
});

describe('SG-38 · plan anual al terminar el año gratis sin tarjeta', () => {
  const ANIO = 86400 * 365;
  const VENCIDO = '2026-11-01T05:00:00.000Z';

  test('pago del plan anual (sin prueba): queda active y el periodo corre UN AÑO, no un mes', async () => {
    base = baseFalsa({
      subscriptions: [filaLocal({ stripe_subscription_id: null, trial_end: VENCIDO, current_period_end: VENCIDO, metadata: { gratis_365_2025_11_01: {}, sin_tarjeta: true } })],
      plans: [{ id: 6, code: 'esencial' }],
    });
    const res = await POST(
      peticion(
        evento('customer.subscription.created', {
          status: 'active',
          trial_end: null,
          current_period_start: HOY,
          current_period_end: HOY + ANIO,
          metadata: { organizationId: '120', planCode: 'esencial', billingPeriod: 'yearly' },
        } as Partial<Stripe.Subscription>),
      ),
    );
    expect(res.status).toBe(200);
    const fila = base.tablas.subscriptions[0];
    expect(fila).toMatchObject({ status: 'active', plan_id: 6, stripe_subscription_id: 'sub_120' });
    const dias = (Date.parse(String(fila.current_period_end)) - Date.parse(String(fila.current_period_start))) / 86_400_000;
    expect(dias).toBe(365);
  });

  test('suscripción de complementos (sin organizationId en su metadata) no toca la fila del plan', async () => {
    base = baseFalsa({ subscriptions: [filaLocal({ stripe_subscription_id: null })], plans: [] });
    const antes = { ...base.tablas.subscriptions[0] };
    await POST(peticion(evento('customer.subscription.updated', { status: 'active', trial_end: null, metadata: {} })));
    expect(base.tablas.subscriptions[0]).toEqual(antes);
    expect(base.escrituras.filter((e) => e.tabla === 'subscriptions')).toEqual([]);
  });
});

describe('SG-46 · el webhook busca primero por stripe_subscription_id y, si no, la suscripción que rige', () => {
  const GRATIS = '2028-01-04T00:00:00.000Z';

  /** Org con año gratis (trialing, más vieja) + fila de Stripe cancelada (más nueva), como la org 358. */
  function dosFilas() {
    return [
      filaLocal({ id: 'gratis', stripe_subscription_id: null, status: 'trialing', trial_end: GRATIS, current_period_end: GRATIS, created_at: '2026-11-03T00:00:00Z', updated_at: '2026-11-03T00:00:00Z' }),
      filaLocal({ id: 'stripe', stripe_subscription_id: 'sub_120', status: 'canceled', trial_end: null, current_period_end: null, metadata: {}, created_at: '2026-11-28T00:00:00Z', updated_at: '2026-12-12T00:00:00Z' }),
    ];
  }

  test('con dos filas, un evento de esa suscripción de Stripe actualiza SU fila y no inserta otra ni toca la del año gratis', async () => {
    base = baseFalsa({ subscriptions: dosFilas(), plans: [] });
    const res = await POST(peticion(evento('customer.subscription.updated', { status: 'past_due', trial_end: null })));
    expect(res.status).toBe(200);
    expect(base.tablas.subscriptions).toHaveLength(2);
    expect(base.escrituras.filter((e) => e.tabla === 'subscriptions' && e.op === 'insert')).toEqual([]);
    const gratis = base.tablas.subscriptions.find((f) => f.id === 'gratis')!;
    const stripe = base.tablas.subscriptions.find((f) => f.id === 'stripe')!;
    expect(gratis).toMatchObject({ status: 'trialing', trial_end: GRATIS, stripe_subscription_id: null });
    expect(stripe).toMatchObject({ status: 'past_due', stripe_subscription_id: 'sub_120' });
  });

  test('si ninguna fila tiene ese stripe_subscription_id, el respaldo es la vigente (no una cancelada más nueva)', async () => {
    const filas = dosFilas();
    filas[1].stripe_subscription_id = 'sub_otra_vieja';
    base = baseFalsa({ subscriptions: filas, plans: [{ id: 6, code: 'esencial' }] });
    const res = await POST(
      peticion(
        evento('customer.subscription.created', {
          status: 'active',
          trial_end: null,
          current_period_start: HOY,
          current_period_end: HOY + 86400 * 30,
          metadata: { organizationId: '120', planCode: 'esencial', billingPeriod: 'monthly' },
        } as Partial<Stripe.Subscription>),
      ),
    );
    expect(res.status).toBe(200);
    expect(base.tablas.subscriptions).toHaveLength(2);
    expect(base.tablas.subscriptions.find((f) => f.id === 'gratis')).toMatchObject({ stripe_subscription_id: 'sub_120', plan_id: 6 });
    expect(base.tablas.subscriptions.find((f) => f.id === 'stripe')).toMatchObject({ status: 'canceled', stripe_subscription_id: 'sub_otra_vieja' });
  });

  test('si la lectura de la fila falla, responde error (Stripe reintenta) y no inserta a ciegas', async () => {
    base = baseFalsa({ subscriptions: dosFilas(), plans: [] });
    const original = base.cliente.from.bind(base.cliente);
    base.cliente.from = ((tabla: string) => {
      const q = original(tabla) as Record<string, unknown>;
      if (tabla === 'subscriptions') q.maybeSingle = async () => ({ data: null, error: { message: 'timeout' } });
      return q;
    }) as typeof base.cliente.from;
    const res = await POST(peticion(evento('customer.subscription.updated', { status: 'past_due', trial_end: null })));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(base.escrituras.filter((e) => e.op === 'insert')).toEqual([]);
  });
});

describe('SG-38 · eventos de otras suscripciones de Stripe de la misma organización', () => {
  test('cancelar la suscripción vieja tras un cambio de plan no toca la nueva ni apaga módulos', async () => {
    base = baseFalsa({
      subscriptions: [filaLocal({ stripe_subscription_id: 'sub_nueva', status: 'active', trial_end: null, metadata: {} })],
      plans: [],
      organization_modules: moduloActivo(),
      modules: [],
    });
    const res = await POST(peticion(evento('customer.subscription.deleted', { id: 'sub_vieja', status: 'canceled', canceled_at: HOY })));
    expect(res.status).toBe(200);
    expect(base.tablas.subscriptions[0]).toMatchObject({ stripe_subscription_id: 'sub_nueva', status: 'active' });
    expect(base.tablas.organization_modules[0].is_active).toBe(true);
  });

  test('cancelar un extra mensual apaga ese extra y no la suscripción del plan', async () => {
    base = baseFalsa({
      subscriptions: [filaLocal({ status: 'active', metadata: {} })],
      subscription_addons: [{ id: 'a1', organization_id: 120, addon_type: 'extra_users', quantity: 2, status: 'active', stripe_subscription_id: 'sub_extra' }],
      plans: [],
      organization_modules: moduloActivo(),
      modules: [],
    });
    const res = await POST(peticion(evento('customer.subscription.deleted', { id: 'sub_extra', status: 'canceled', canceled_at: HOY, metadata: { type: 'addon_subscription', org_id: '120' } })));
    expect(res.status).toBe(200);
    expect(base.tablas.subscription_addons[0].status).toBe('canceled');
    expect(base.tablas.subscriptions[0].status).toBe('active');
    expect(base.tablas.organization_modules[0].is_active).toBe(true);
  });
});
