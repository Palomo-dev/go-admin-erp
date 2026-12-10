/**
 * @jest-environment jsdom
 *
 * SG-38 (9-dic-2026) — «Recargas y paquetes» con el kit y el diálogo de
 * confirmación, y «Mis números».
 */
import { fireEvent, screen } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

jest.mock('@/lib/hooks/useOrganization', () => ({ cambiarOrganizacionActiva: jest.fn(), limpiarOrganizacionActiva: jest.fn() }));
jest.mock('@/lib/services/branchService', () => ({ branchService: {} }));
jest.mock('@/lib/supabase/config', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
  usePathname: () => '/app/organizacion/plan',
  useSearchParams: () => new URLSearchParams(),
}));

// eslint-disable-next-line import/first
import { ExtrasPlan } from '../ExtrasPlan';
// eslint-disable-next-line import/first
import { MisNumeros } from '../MisNumeros';

const base = {
  recargasMinutos: [
    { code: 'voz_100', channel: 'voice', amount: 100, priceCents: 2700, currency: 'usd' },
    { code: 'voz_500', channel: 'voice', amount: 500, priceCents: 13000, currency: 'usd' },
    { code: 'voz_1000', channel: 'voice', amount: 1000, priceCents: 26000, currency: 'usd' },
  ],
  paquetesFacturas: [
    { code: 'fe_100', kind: 'pack', name: '100 facturas', quantity: 100, unitPriceCop: 80, priceCop: 8000, validMonths: 12, moneda: 'cop' },
    { code: 'firma', kind: 'certificate', name: 'Firma', quantity: null, unitPriceCop: null, priceCop: 130000, validMonths: 12, moneda: 'cop' },
  ],
  ivaRecargasPct: 19,
};

const conPrecios = (telefono: unknown) => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ ...base, telefono }) })) as unknown as typeof fetch;
};

describe('SG-38 · Recargas y paquetes', () => {
  test('número sin fila en addon_pricing: la tarjeta se ve y dice «No disponible en tu plan»', async () => {
    conPrecios(null);
    renderConIdioma(<ExtrasPlan organizationId={358} puedeComprar />);
    expect(await screen.findByText('Número de teléfono local (Colombia)')).toBeTruthy();
    expect(screen.getByText('No disponible en tu plan')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Agregar número' }) as HTMLButtonElement).disabled).toBe(true);
    // El texto de la tarjeta no promete el número.
    expect(screen.queryByText(/número de teléfono local\./)).toBeNull();
  });

  test('con precio: US$49/mes + IVA 19 % y «Agregar número» abre la confirmación con el IVA', async () => {
    conPrecios({ unitarioCentavos: 4900, moneda: 'usd', ivaPct: 19 });
    renderConIdioma(<ExtrasPlan organizationId={358} puedeComprar />);
    expect(await screen.findByText(/49\/mes \+ IVA 19 %/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar número' }));
    expect(screen.getByText('Agregar número de teléfono')).toBeTruthy();
    expect(screen.getByText('Resumen de la compra')).toBeTruthy();
    expect(screen.getByText('IVA 19 %')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Pagar .*58,31/ })).toBeTruthy();
  });

  test('minutos: la compra pasa por el diálogo (paquetes, IVA, total), no va directo a la pasarela', async () => {
    conPrecios(null);
    renderConIdioma(<ExtrasPlan organizationId={358} puedeComprar />);
    fireEvent.click(await screen.findByRole('button', { name: 'Comprar minutos' }));
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getAllByText('Popular').length).toBeGreaterThan(0);
    // Elegido el del medio: 130 + 19 % = 154,70.
    expect(screen.getByRole('button', { name: /Pagar .*154,70/ })).toBeTruthy();
    expect((global.fetch as jest.Mock).mock.calls.every((c) => !String(c[0]).includes('/api/stripe/'))).toBe(true);
  });
});

describe('SG-38 · Decisiones de Juan (10-dic)', () => {
  test('facturas y firma en pesos y dólares con la tasa del servidor; el cobro sigue en pesos', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ...base, telefono: null, tasasUsd: { cop: { porUsd: 3495.255758, fecha: '2026-12-09', fuente: 'openexchangerates' } } }),
    })) as unknown as typeof fetch;
    renderConIdioma(<ExtrasPlan organizationId={358} puedeComprar />);
    // 8.000 COP / 3.495,26 = US$ 2,29; 130.000 COP = US$ 37,19.
    expect((await screen.findAllByText(/≈ US\$\s?2,29/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/≈ US\$\s?37,19/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Opcional: puedes activar la facturación electrónica sin comprarla/)).toBeTruthy();
    expect(screen.getByText(/a nombre de GO Admin/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Comprar paquete' }));
    expect(screen.getByText('Equivale a (aprox.)')).toBeTruthy();
    expect(screen.getByText(/con la tasa del 9 de diciembre de 2026/)).toBeTruthy();
    // Se paga en pesos.
    expect(screen.getByRole('button', { name: /Pagar .*8\.000/ })).toBeTruthy();
  });

  test('sin tasa de cambio: solo pesos, sin «≈ US$»', async () => {
    conPrecios(null);
    renderConIdioma(<ExtrasPlan organizationId={358} puedeComprar />);
    expect(await screen.findByText('Número de teléfono local (Colombia)')).toBeTruthy();
    expect(screen.queryByText(/≈/)).toBeNull();
  });
});

describe('SG-38 · Mis números', () => {
  test('tres estados y «Disponibles: N de M»', () => {
    renderConIdioma(
      <MisNumeros
        numeros={{
          maximo: 2,
          usados: 1,
          comprados: 1,
          lista: [
            { id: 'a', numero: '+573001112233', etiqueta: null, usos: ['llamadas'], asignadoA: null, estado: 'activo' },
            { id: 'b', numero: '+573004445566', etiqueta: null, usos: ['llamadas'], asignadoA: null, estado: 'inactivo' },
            { id: 'pendiente:1', numero: null, etiqueta: null, usos: ['llamadas'], asignadoA: null, estado: 'pendienteAsignar' },
          ],
        }}
      />,
    );
    expect(screen.getByText('Disponibles: 1 de 2')).toBeTruthy();
    // celular (lista) y escritorio (tabla)
    expect(screen.getAllByText('+57 300 111 2233')).toHaveLength(2);
    // celular (lista) y escritorio (tabla)
    expect(screen.getAllByText('Activo')).toHaveLength(2);
    // celular (lista) y escritorio (tabla)
    expect(screen.getAllByText('Inactivo')).toHaveLength(2);
    // celular (lista) y escritorio (tabla)
    expect(screen.getAllByText('Comprado · pendiente de asignar')).toHaveLength(2);
    expect(screen.getByRole('link', { name: /Configurar llamadas/ }).getAttribute('href')).toBe('/app/configuracion?modulo=crm&tab=telefonia');
  });

  test('vacío con explicación', () => {
    renderConIdioma(<MisNumeros numeros={{ maximo: null, usados: 0, comprados: 0, lista: [] }} onAgregar={() => undefined} />);
    expect(screen.getByText('Aún no tienes números')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Agregar número' })).toBeTruthy();
  });
});
