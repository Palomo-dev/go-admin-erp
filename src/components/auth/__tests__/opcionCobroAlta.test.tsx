/**
 * @jest-environment jsdom
 *
 * Al elegir el plan, «Usar días gratis» viene marcado (QA Soporte, 7-dic-2026;
 * antes, desde 0313d13ff, venía «Pagar ahora»). Pagar hoy sigue ahí si la
 * persona lo elige.
 */
import type { ReactElement } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import SubscriptionStep from '../SubscriptionStep';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

jest.mock('@/components/subscription/SubscriptionPlanSelector', () => {
  function Selector() {
    return <div>planes</div>;
  }
  return Selector;
});
jest.mock('../PriceSummary', () => {
  function Resumen() {
    return null;
  }
  return Resumen;
});
const mockCatalogo: { filas: Record<string, unknown>[] } = {
  filas: [{ code: 'pro', name: 'Plan Pro', is_active: true, trial_days: 15, price_usd_month: 30, price_usd_year: 300, features: {} }],
};
jest.mock('@/lib/supabase/config', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        or: () => ({ order: async () => ({ data: mockCatalogo.filas, error: null }) }),
        eq: () => ({
          single: async () => ({ data: { trial_days: 15, name: 'Plan Pro', price_usd_month: 30, price_usd_year: 300 } }),
        }),
      }),
    }),
  },
}));

function radios() {
  return {
    gratis: screen.getByRole('radio', { name: /Usar días gratis/ }) as HTMLInputElement,
    ahora: screen.getByRole('radio', { name: /Pagar ahora/ }) as HTMLInputElement,
  };
}

async function pintar(nodo: ReactElement) {
  await act(async () => {
    renderConIdioma(nodo);
    await Promise.resolve();
  });
}

describe('opción de cobro al elegir el plan', () => {
  it('deja «Usar días gratis» marcado cuando el alta no trae una elección', async () => {
    await pintar(
      <SubscriptionStep formData={{ subscriptionPlan: 'pro', billingPeriod: 'monthly' }} updateFormData={() => undefined} onNext={() => undefined} onBack={() => undefined} />,
    );
    const { gratis, ahora } = radios();
    expect(gratis.checked).toBe(true);
    expect(ahora.checked).toBe(false);
  });

  it('respeta «Pagar ahora» si ya venía elegido', async () => {
    await pintar(
      <SubscriptionStep formData={{ subscriptionPlan: 'pro', billingPeriod: 'monthly', skipTrial: true }} updateFormData={() => undefined} onNext={() => undefined} onBack={() => undefined} />,
    );
    const { gratis, ahora } = radios();
    expect(ahora.checked).toBe(true);
    expect(gratis.checked).toBe(false);
  });

  it('respeta los días gratis si ya venían elegidos', async () => {
    await pintar(
      <SubscriptionStep formData={{ subscriptionPlan: 'pro', billingPeriod: 'monthly', skipTrial: false }} updateFormData={() => undefined} onNext={() => undefined} onBack={() => undefined} />,
    );
    const { gratis, ahora } = radios();
    expect(gratis.checked).toBe(true);
    expect(ahora.checked).toBe(false);
  });

  it('al elegir los días gratis avisa al asistente', async () => {
    const updateFormData = jest.fn();
    await pintar(
      <SubscriptionStep formData={{ subscriptionPlan: 'pro', billingPeriod: 'monthly', skipTrial: true }} updateFormData={updateFormData} onNext={() => undefined} onBack={() => undefined} />,
    );
    fireEvent.click(screen.getByRole('radio', { name: /Usar días gratis/ }));
    expect(updateFormData).toHaveBeenCalledWith({ skipTrial: false });
  });

  it('SG-38: plan con año gratis sin tarjeta → sin «Pagar ahora» y con el precio anual de la tabla', async () => {
    mockCatalogo.filas = [
      { code: 'esencial', name: 'Plan Esencial', is_active: true, trial_days: 365, price_usd_month: 10, price_usd_year: 120, features: { billing_period: 'annual', free_year_no_card: true } },
      { code: 'pro', name: 'Plan Pro', is_active: true, trial_days: 15, price_usd_month: 20, price_usd_year: 199, features: {} },
    ];
    const updateFormData = jest.fn();
    await pintar(<SubscriptionStep formData={{ billingPeriod: 'monthly' }} updateFormData={updateFormData} onNext={() => undefined} onBack={() => undefined} />);
    await act(async () => {
      await Promise.resolve();
    });
    // Plan por defecto: el activo más barato, no 'pro'.
    expect(updateFormData).toHaveBeenCalledWith({ subscriptionPlan: 'esencial-yearly' });
    expect(updateFormData).toHaveBeenCalledWith(expect.objectContaining({ skipTrial: false, anioGratisSinTarjeta: true, billingPeriod: 'yearly' }));
    expect(screen.queryByRole('radio', { name: /Pagar ahora/ })).toBeNull();
    expect(screen.getByText(/Gratis el primer año, luego/)).toBeTruthy();
    expect(screen.getByText(/120/)).toBeTruthy();
  });
});
