/**
 * @jest-environment jsdom
 *
 * «Cobrar dentro de la tienda» de Mercado Pago (Figma «16 Sitio web» 12b 3349:100363; aprobado el
 * 2026-11-30). Como Bold y Wompi, viene APAGADO por defecto (decisión del dueño): solo
 * `settings.cobrar_en_tienda = true` lo prende. Muestra cómo paga cada medio. Sin la llave pública de
 * Mercado Pago queda bloqueado con una línea que lo explica, y al guardar se conserva lo guardado.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

const actualizaciones: Record<string, unknown>[] = [];
let credenciales: { id: string }[] = [];
const consultasCredenciales: string[][] = [];

function consulta(tabla: string) {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'neq', 'not', 'order', 'limit', 'maybeSingle', 'single', 'in']) q[m] = () => q;
  q.or = (filtro: string) => {
    consultasCredenciales.push([tabla, filtro]);
    return q;
  };
  q.update = (fila: Record<string, unknown>) => {
    actualizaciones.push(fila);
    return q;
  };
  q.then = (ok: (v: unknown) => unknown) =>
    Promise.resolve({ data: tabla === 'integration_credentials' ? credenciales : [{ id: 1 }], error: null }).then(ok);
  return q;
}
jest.mock('@/lib/supabase/config', () => ({
  supabase: { from: (tabla: string) => consulta(tabla), rpc: () => Promise.resolve({ data: null, error: null }) },
}));
jest.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/shared/RichTextEditor', () => ({ RichTextEditor: () => null }));
jest.mock('../SucursalesMetodoPago', () => ({ SelectorSucursalesMetodoPago: () => null }));

import PaymentMethodForm from '../PaymentMethodForm';
import type { OrganizationPaymentMethod } from '../PaymentMethodsPage';

function metodo(settings: OrganizationPaymentMethod['settings'], conexion: string | null = 'c-mp'): OrganizationPaymentMethod {
  return {
    id: 1,
    organization_id: 7,
    payment_method_code: 'mp',
    is_active: true,
    settings,
    integration_connection_id: conexion,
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
      globalMethods={[{ code: 'mp', name: 'Mercado Pago', requires_reference: false } as never]}
      selectedMethod={m}
      onSaveComplete={() => {}}
    />,
  );
}

const interruptor = () => screen.getByRole('switch', { name: 'Cobrar dentro de la tienda' });

beforeEach(() => {
  actualizaciones.length = 0;
  consultasCredenciales.length = 0;
  credenciales = [{ id: 'cred-pk' }];
});

test('sale APAGADO aunque settings no tenga la clave (al revés que Bold y Wompi)', async () => {
  abrir(metodo({ gateway: 'Mercado Pago' }));
  await waitFor(() => expect(interruptor().hasAttribute('disabled')).toBe(false));
  expect(interruptor().getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(/Apagado: se cobra como hoy, en la página de Mercado Pago\. Prende para probarlo\./)).toBeTruthy();
  // Solo se pregunta si existe la llave pública de la conexión del método.
  expect(consultasCredenciales).toEqual([['integration_credentials', 'purpose.eq.public_key,credential_type.eq.public_key']]);
});

test('muestra cómo paga cada medio (diseño 12b)', async () => {
  abrir(metodo({}));
  await waitFor(() => expect(interruptor().hasAttribute('disabled')).toBe(false));
  for (const [medio, como] of [
    ['Tarjeta', 'Dentro de la página, en el formulario seguro de Mercado Pago'],
    ['PSE', 'Va a su banco y vuelve solo'],
    ['Bancolombia', 'Va a Bancolombia a aprobar y vuelve solo'],
    ['Efecty', 'Recibe un código y paga en efectivo'],
    ['Nequi', 'No viene como medio propio: queda como banco dentro de PSE'],
  ]) {
    expect(screen.getByText(medio)).toBeTruthy();
    expect(screen.getByText(como)).toBeTruthy();
  }
});

test('prenderlo guarda cobrar_en_tienda=true y conserva las demás claves', async () => {
  abrir(metodo({ gateway: 'Mercado Pago', usar_en_pos: false }));
  await waitFor(() => expect(interruptor().hasAttribute('disabled')).toBe(false));
  fireEvent.click(interruptor());
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(actualizaciones.length).toBe(1));
  const settings = actualizaciones[0].settings as Record<string, unknown>;
  expect(settings.cobrar_en_tienda).toBe(true);
  expect(settings.gateway).toBe('Mercado Pago');
  expect(settings.usar_en_pos).toBe(false);
});

test('guardado prendido (y con llave pública), se abre prendido', async () => {
  abrir(metodo({ cobrar_en_tienda: true }));
  await waitFor(() => expect(interruptor().getAttribute('aria-checked')).toBe('true'));
});

test('sin llave pública: bloqueado, con la línea que lo explica, y al guardar no se toca la clave', async () => {
  credenciales = [];
  abrir(metodo({ cobrar_en_tienda: true }));
  await waitFor(() => expect(screen.getByText(/Falta la llave pública \(public key\) de Mercado Pago/)).toBeTruthy());
  expect(interruptor().hasAttribute('disabled')).toBe(true);
  expect(interruptor().getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
  await waitFor(() => expect(actualizaciones.length).toBe(1));
  expect((actualizaciones[0].settings as Record<string, unknown>).cobrar_en_tienda).toBe(true);
});

test('sin conexión enlazada: bloqueado sin consultar credenciales', async () => {
  abrir(metodo({}, null));
  await waitFor(() => expect(screen.getByText(/Falta la llave pública/)).toBeTruthy());
  expect(interruptor().hasAttribute('disabled')).toBe(true);
  expect(consultasCredenciales.length).toBe(0);
});
