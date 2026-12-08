/**
 * SG-38 · Qué planes se listan en «Crear organización» y en el modal «Cambiar plan».
 * Indicador de datos: features.offered_self_service o features.free_year_no_card.
 */
import { esPlanOfrecidoAutoservicio, filasSegunAlcance, hayPlanOfrecidoAutoservicio, type FilaPlan } from '../catalogoPlanes';

const pro: FilaPlan = { id: 2, code: 'pro', name: 'Plan Pro', is_active: true, price_usd_month: 20, price_usd_year: 199, features: {} };
const business: FilaPlan = { id: 3, code: 'business', name: 'Plan Business', is_active: true, price_usd_month: 49, price_usd_year: 490, features: {} };
const enterprise: FilaPlan = { id: 4, code: 'enterprise', name: 'Plan Enterprise', is_active: false, is_custom_enterprise: true, features: { hidden_from_public: true } };
const ultimate: FilaPlan = { id: 5, code: 'ultimate', name: 'Plan Ultimate', is_active: true, price_usd_month: 199, price_usd_year: 1990, features: {} };
const diez: FilaPlan = { id: 6, code: 'nuevo', name: 'Plan nuevo', is_active: true, price_usd_month: null, price_usd_year: 120, features: { billing_period: 'annual', free_year_no_card: true } };

const hoy = [pro, business, enterprise, ultimate];
const conDiez = [diez, ...hoy];
const codigos = (f: FilaPlan[]) => f.map((p) => p.code);

describe('planes ofrecidos (sin código fijo)', () => {
  it('ofrecido = activo, no Enterprise, con free_year_no_card u offered_self_service', () => {
    expect(esPlanOfrecidoAutoservicio(diez)).toBe(true);
    expect(esPlanOfrecidoAutoservicio({ ...pro, features: { offered_self_service: true } })).toBe(true);
    expect(esPlanOfrecidoAutoservicio(pro)).toBe(false);
    expect(esPlanOfrecidoAutoservicio({ ...diez, is_active: false })).toBe(false);
    expect(esPlanOfrecidoAutoservicio({ ...enterprise, features: { free_year_no_card: true } })).toBe(false);
    expect(hayPlanOfrecidoAutoservicio(hoy)).toBe(false);
    expect(hayPlanOfrecidoAutoservicio(conDiez)).toBe(true);
  });

  it('catálogo (registro): siempre como hoy', () => {
    expect(codigos(filasSegunAlcance(hoy, 'catalogo'))).toEqual(codigos(hoy));
    expect(codigos(filasSegunAlcance(conDiez, 'catalogo'))).toEqual(codigos(conDiez));
  });

  it('Crear organización: sin plan ofrecido sigue como hoy; con él, solo ofrecido + Enterprise', () => {
    expect(codigos(filasSegunAlcance(hoy, 'alta-app'))).toEqual(codigos(hoy));
    expect(codigos(filasSegunAlcance(conDiez, 'alta-app'))).toEqual(['nuevo', 'enterprise']);
  });

  it('Cambiar plan: plan actual + ofrecidos + Enterprise', () => {
    expect(codigos(filasSegunAlcance(hoy, 'cambio-plan', 'ultimate'))).toEqual(['enterprise', 'ultimate']);
    expect(codigos(filasSegunAlcance(conDiez, 'cambio-plan', 'ultimate'))).toEqual(['nuevo', 'enterprise', 'ultimate']);
    expect(codigos(filasSegunAlcance(conDiez, 'cambio-plan', 'pro'))).toEqual(['nuevo', 'pro', 'enterprise']);
    // Org en el plan de US$10: ese y Enterprise, sin duplicar.
    expect(codigos(filasSegunAlcance(conDiez, 'cambio-plan', 'nuevo-yearly'))).toEqual(['nuevo', 'enterprise']);
  });

  it('Cambiar plan: el plan actual oculto (is_active = false) sigue apareciendo', () => {
    const proOculto = { ...pro, is_active: false };
    expect(codigos(filasSegunAlcance([proOculto, business, enterprise, ultimate, diez], 'cambio-plan', 'pro'))).toEqual(['pro', 'enterprise', 'nuevo']);
  });
});
