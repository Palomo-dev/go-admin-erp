/**
 * SG-38 · Selector de planes: tarjetas desde la tabla, sin planes fijos.
 */
import { tarjetasDesdeCatalogo } from '../SubscriptionPlanSelector';

jest.mock('@/lib/supabase/config', () => ({ supabase: {} }));

describe('tarjetasDesdeCatalogo', () => {
  const filas = [
    { id: 6, code: 'esencial', name: 'Plan Esencial', is_active: true, price_usd_month: '10', price_usd_year: '120', trial_days: 365, max_users: 1, max_branches: 1, max_modules: null, features: { billing_period: 'annual', free_year_no_card: true, popular: true } },
    { id: 2, code: 'pro', name: 'Plan Pro', is_active: true, price_usd_month: '20', price_usd_year: '199', trial_days: 15, max_users: 10, max_branches: 1, max_modules: 13, features: {} },
    { id: 4, code: 'enterprise', name: 'Plan Enterprise', is_active: false, is_custom_enterprise: true, price_usd_month: null, price_usd_year: null, features: { hidden_from_public: true } },
  ];

  test('plan solo anual: una sola tarjeta por año con el precio de price_usd_year', () => {
    const { planes } = tarjetasDesdeCatalogo(filas);
    const es = planes.filter((p) => p.id.startsWith('esencial'));
    expect(es).toEqual([expect.objectContaining({ id: 'esencial-yearly', price: 120, billingPeriod: 'yearly', soloAnual: true, anioGratis: true, isPopular: true })]);
  });

  test('Popular sale de features.popular, no del código', () => {
    const { planes } = tarjetasDesdeCatalogo(filas);
    expect(planes.find((p) => p.id === 'pro')?.isPopular).toBe(false);
  });

  test('Enterprise a medida va aparte (tarjeta «hablemos»), sin precio', () => {
    const { planes, enterprise } = tarjetasDesdeCatalogo(filas);
    expect(planes.some((p) => p.id.startsWith('enterprise'))).toBe(false);
    expect(enterprise.map((p) => p.code)).toEqual(['enterprise']);
  });

  test('sin filas no se inventan planes', () => {
    expect(tarjetasDesdeCatalogo([])).toEqual({ planes: [], enterprise: [] });
  });
});
