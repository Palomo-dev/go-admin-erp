/**
 * @jest-environment jsdom
 *
 * «Cobrar dentro de la tienda» en el diálogo del método de pago (Figma «16 Sitio web» › «Pagar sin
 * salir de la tienda», pantalla 12; aprobado 2026-11-30, punto 1: Bold en ventana encima de la
 * tienda; 2026-11-30 también Wompi en su Widget). Bold y Wompi lo muestran. APAGADO por defecto (el
 * dueño, 2026-11-30): solo `settings.cobrar_en_tienda = true` lo prende; si no, la tienda redirige como
 * hoy. Las demás claves de `settings` se conservan.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

const actualizaciones: Record<string, unknown>[] = [];
function consulta() {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'not', 'order', 'limit', 'maybeSingle', 'single']) q[m] = () => q;
  q.update = (fila: Record<string, unknown>) => {
    actualizaciones.push(fila);
    return q;
  };
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [{ id: 1 }], error: null }).then(ok);
  return q;
}
jest.mock('@/lib/supabase/config', () => ({
  supabase: { from: () => consulta(), rpc: () => Promise.resolve({ data: null, error: null }) },
}));
jest.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/shared/RichTextEditor', () => ({ RichTextEditor: () => null }));
jest.mock('../SucursalesMetodoPago', () => ({ SelectorSucursalesMetodoPago: () => null }));

import PaymentMethodForm from '../PaymentMethodForm';
import type { OrganizationPaymentMethod } from '../PaymentMethodsPage';

function metodo(code: string, settings: OrganizationPaymentMethod['settings']): OrganizationPaymentMethod {
  return {
    id: 1,
    organization_id: 7,
    payment_method_code: code,
    is_active: true,
    settings,
    integration_connection_id: 'c-1',
    show_on_website: true,
    website_display_order: 1,
  } as OrganizationPaymentMethod;
}

function abrir(m: OrganizationPaymentMethod) {
  return renderConIdioma(
    <PaymentMethodForm
      abierto
      onAbiertoChange={() => {}}
      organizationId={7}
      globalMethods={[{ code: m.payment_method_code, name: 'Bold (Link de Pago)', requires_reference: false } as never]}
      selectedMethod={m}
      onSaveComplete={() => {}}
    />,
  );
}

beforeEach(() => {
  actualizaciones.length = 0;
});

test('Bold: el interruptor sale APAGADO si settings no tiene la clave (el dueño, 2026-11-30)', () => {
  abrir(metodo('bold_link', { gateway: 'Bold', usar_en_pos: true }));
  const sw = screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' });
  expect(sw.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(/Bold se abre en una ventana encima de tu tienda/)).toBeTruthy();
  expect(screen.getByText(/Apagado: se cobra como hoy, en la página de Bold\. Prende para probarlo\./)).toBeTruthy();
  expect(screen.queryByText(/Viene prendido/)).toBeNull();
});

test('Bold: prenderlo guarda cobrar_en_tienda=true y conserva las demás claves', async () => {
  abrir(metodo('bold_link', { gateway: 'Bold', usar_en_pos: true }));
  fireEvent.click(screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' }));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(actualizaciones.length).toBe(1));
  const settings = actualizaciones[0].settings as Record<string, unknown>;
  expect(settings.cobrar_en_tienda).toBe(true);
  expect(settings.usar_en_pos).toBe(true);
  expect(settings.gateway).toBe('Bold');
});

test('Bold: guardar sin tocarlo deja cobrar_en_tienda=false', async () => {
  abrir(metodo('bold_link', { gateway: 'Bold' }));
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(actualizaciones.length).toBe(1));
  expect((actualizaciones[0].settings as Record<string, unknown>).cobrar_en_tienda).toBe(false);
});

test('Bold: guardado prendido, se abre prendido; guardado apagado, apagado', () => {
  const { unmount } = abrir(metodo('bold_link', { cobrar_en_tienda: true }));
  expect(screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' }).getAttribute('aria-checked')).toBe('true');
  unmount();
  abrir(metodo('bold_link', { cobrar_en_tienda: false }));
  expect(screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' }).getAttribute('aria-checked')).toBe('false');
});

test('Wompi: el mismo interruptor, apagado por defecto, con su marca', () => {
  abrir(metodo('wompi', { gateway: 'Wompi' }));
  expect(screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' }).getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(/Wompi se abre en una ventana encima de tu tienda/)).toBeTruthy();
});

test('otra pasarela (PayU): sin interruptor y sin la clave al guardar', async () => {
  abrir(metodo('payu', { gateway: 'PayU' }));
  expect(screen.queryByRole('switch', { name: 'Cobrar dentro de la tienda' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(actualizaciones.length).toBe(1));
  expect('cobrar_en_tienda' in (actualizaciones[0].settings as Record<string, unknown>)).toBe(false);
});
