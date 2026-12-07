import { periodoDeSeleccion, precioDelPlan, type FilaPlan } from '../catalogoPlanes';

const ultimate = { code: 'ultimate', name: 'Plan Ultimate', price_usd_month: 199, price_usd_year: 1990 } as FilaPlan;
const soloAnual = { code: 'nuevo', name: 'X', price_usd_month: 10, price_usd_year: 120, features: { billing_period: 'annual' } } as unknown as FilaPlan;

describe('periodo y precio de la selección (QA 7-dic: Ultimate anual mostraba 199)', () => {
  it('la tarjeta anual (code-yearly) cobra el precio anual aunque el interruptor diga mensual', () => {
    expect(periodoDeSeleccion('ultimate-yearly', 'monthly')).toBe('yearly');
    expect(precioDelPlan(ultimate, periodoDeSeleccion('ultimate-yearly', 'monthly'))).toBe(1990);
  });
  it('mensual sigue con el precio mensual', () => {
    expect(precioDelPlan(ultimate, periodoDeSeleccion('ultimate', 'monthly'))).toBe(199);
    expect(periodoDeSeleccion('ultimate', 'yearly')).toBe('yearly');
  });
  it('plan solo anual', () => {
    expect(periodoDeSeleccion('nuevo', 'monthly', soloAnual)).toBe('yearly');
  });
});
