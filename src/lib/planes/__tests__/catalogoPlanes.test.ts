/**
 * SG-38 · Reglas del catálogo de planes (puras): nada fijo por código de plan.
 */
import {
  anioGratisSinTarjeta,
  cambiosAnioGratisAlta,
  codigoDeSeleccion,
  diasDePruebaPlan,
  diasPruebaCheckout,
  esPlanSoloAnual,
  esPlanTope,
  fechaMarcaBogota,
  periodoDeCobro,
  planPorDefecto,
  precioStripeDelPlan,
  rasgosDelPlan,
  suscripcionAnioGratis,
  type FilaPlan,
} from '../catalogoPlanes';
import { estaProtegida } from '@/lib/stripe/protegerGratisVigente';

const esencial: FilaPlan = {
  id: 6,
  code: 'esencial',
  name: 'Plan Esencial',
  is_active: true,
  price_usd_month: '10.00',
  price_usd_year: '120.00',
  trial_days: 365,
  max_modules: null,
  max_users: 1,
  max_branches: 1,
  max_invoices_monthly: 0,
  ai_credits_monthly: 10,
  comm_voice_minutes_monthly: 0,
  stripe_price_monthly_id: null,
  stripe_price_yearly_id: 'price_anual',
  features: { billing_period: 'annual', free_year_no_card: true, all_modules: true, max_phones: 0, everything_else_is_addon: true },
};
const pro: FilaPlan = { id: 2, code: 'pro', name: 'Plan Pro', is_active: true, price_usd_month: '20.00', price_usd_year: '199.00', trial_days: 15, max_modules: 13, max_users: 10, max_branches: 1, stripe_price_monthly_id: 'price_m', stripe_price_yearly_id: 'price_y', features: {} };
const enterprise: FilaPlan = { id: 4, code: 'enterprise', is_active: false, is_custom_enterprise: true, price_usd_month: null, price_usd_year: null, features: { hidden_from_public: true } };

describe('catálogo de planes', () => {
  test('plan por defecto = el activo más barato (no un código fijo)', () => {
    expect(planPorDefecto([pro, esencial, enterprise])?.code).toBe('esencial');
    expect(planPorDefecto([pro, enterprise])?.code).toBe('pro');
    expect(planPorDefecto([{ ...esencial, is_active: false }, pro])?.code).toBe('pro');
    expect(planPorDefecto([])).toBeNull();
  });

  test('solo anual y año gratis salen de features', () => {
    expect(esPlanSoloAnual(esencial)).toBe(true);
    expect(esPlanSoloAnual(pro)).toBe(false); // tiene price_usd_year pero se paga de las dos formas
    expect(anioGratisSinTarjeta(esencial)).toBe(true);
    expect(anioGratisSinTarjeta(pro)).toBe(false);
  });

  test('periodo y precio de Stripe: el plan anual usa stripe_price_yearly_id aunque llegue monthly', () => {
    expect(periodoDeCobro(esencial, 'monthly')).toBe('yearly');
    expect(precioStripeDelPlan(esencial, 'monthly')).toBe('price_anual');
    expect(precioStripeDelPlan(pro, 'monthly')).toBe('price_m');
    expect(precioStripeDelPlan({ ...esencial, stripe_price_yearly_id: null }, 'yearly')).toBeNull();
  });

  test('días de prueba: trial_days del plan, 15 solo si es null', () => {
    expect(diasDePruebaPlan(esencial)).toBe(365);
    expect(diasDePruebaPlan({ ...pro, trial_days: null })).toBe(15);
    expect(diasDePruebaPlan({ ...pro, trial_days: 0 })).toBe(0);
  });

  test('checkout al terminar el año gratis: SIN prueba; sin marca, trial_days del plan', () => {
    expect(diasPruebaCheckout(esencial, { metadata: { gratis_365_2026_12_07: {}, sin_tarjeta: true } })).toBe(0);
    expect(diasPruebaCheckout(esencial, { metadata: { sin_tarjeta: true } })).toBe(0);
    expect(diasPruebaCheckout(pro, { stripe_subscription_id: 'sub_1', metadata: {} })).toBe(0);
    expect(diasPruebaCheckout({ ...pro, trial_days: 30 }, { metadata: {} })).toBe(30);
    expect(diasPruebaCheckout({ ...pro, trial_days: null }, null)).toBe(15);
  });

  test('plan tope: el más caro de los que se ofrecen hoy, sin mirar su código', () => {
    expect(esPlanTope(pro, [esencial, pro])).toBe(true);
    expect(esPlanTope(esencial, [esencial, pro])).toBe(false);
    expect(esPlanTope(esencial, [esencial, { ...pro, is_active: false }])).toBe(true);
  });

  test('códigos del selector', () => {
    expect(codigoDeSeleccion('esencial-yearly')).toBe('esencial');
    expect(codigoDeSeleccion('Business')).toBe('business');
  });

  test('fila del año gratis = la del trigger del bloque C, y la protege protegerGratisVigente', () => {
    const ahora = new Date('2026-12-08T02:00:00.000Z'); // 7-dic 21:00 en Bogotá
    expect(fechaMarcaBogota(ahora)).toBe('2026_12_07');
    const fila = suscripcionAnioGratis(esencial, ahora);
    expect(fila).toMatchObject({ plan_id: 6, status: 'trialing', skip_trial: false, billing_period: 'yearly' });
    expect(Date.parse(fila.trial_end) - ahora.getTime()).toBe(365 * 86_400_000);
    expect(fila.metadata).toMatchObject({ sin_tarjeta: true, gratis_365_2026_12_07: expect.any(Object) });
    expect(estaProtegida({ status: fila.status, trial_end: fila.trial_end, current_period_end: fila.current_period_end, metadata: fila.metadata }, ahora)).toBe(true);
  });

  test('marcar el año gratis solo en el alta: ni con Stripe, ni pasadas 24 h, ni si ya tiene la marca', () => {
    const ahora = new Date('2026-12-07T20:00:00.000Z');
    const reciente = { plan_id: 6, stripe_subscription_id: null, created_at: '2026-12-07T19:59:00.000Z', metadata: {} };
    expect(cambiosAnioGratisAlta(esencial, reciente, ahora)?.status).toBe('trialing');
    expect(cambiosAnioGratisAlta(esencial, { ...reciente, stripe_subscription_id: 'sub_1' }, ahora)).toBeNull();
    expect(cambiosAnioGratisAlta(esencial, { ...reciente, created_at: '2026-12-01T00:00:00.000Z' }, ahora)).toBeNull();
    expect(cambiosAnioGratisAlta(esencial, { ...reciente, metadata: { gratis_365_2026_12_07: {} } }, ahora)).toBeNull();
    expect(cambiosAnioGratisAlta(pro, reciente, ahora)).toBeNull();
  });

  test('lo que muestra la tarjeta sale de la fila', () => {
    const r = rasgosDelPlan(esencial);
    expect(r).toEqual(expect.arrayContaining(['1 usuario', '1 sucursal', 'Todos los módulos', '0 facturas electrónicas al mes', '10 créditos de IA al mes', '0 minutos de voz', '0 teléfonos', 'Recarga lo que necesites']));
    expect(rasgosDelPlan(pro)).toEqual(expect.arrayContaining(['10 usuarios', 'Hasta 13 módulos activos']));
  });
});
