/**
 * @jest-environment jsdom
 *
 * SG-38 (9-dic-2026) — diálogo «Comprar usuarios extra / sucursales extra /
 * créditos de IA» con el Figma 08 (`421:172834`, `421:173516`, `421:176765`):
 * todo sale del servidor (precio, paquetes, IVA, renovación).
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

jest.mock('@/lib/hooks/useOrganization', () => ({
  cambiarOrganizacionActiva: jest.fn(),
  limpiarOrganizacionActiva: jest.fn(),
}));
jest.mock('@/lib/services/branchService', () => ({ branchService: {} }));
jest.mock('@/lib/supabase/config', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
  usePathname: () => '/app/organizacion/plan',
  useSearchParams: () => new URLSearchParams(),
}));

// eslint-disable-next-line import/first
import { DialogoCompra } from '../DialogoCompra';

const respuesta = {
  usuarios: { unitarioCentavos: 500, moneda: 'usd', minimo: 1, maximo: null, paquetes: [5, 10, 25, 50], ivaPct: 0, mensual: true, renuevaEl: '2027-01-09' },
  sucursales: { unitarioCentavos: 2000, moneda: 'usd', minimo: 1, maximo: null, paquetes: [1, 3, 5, 10], ivaPct: 0, mensual: true, renuevaEl: '2027-01-09' },
  creditos: { unitarioCentavos: 20, moneda: 'usd', minimo: 25, maximo: null, paquetes: [25, 50, 100, 250], ivaPct: 0, mensual: false, renuevaEl: null },
  paquetesCreditosIa: [
    { code: 'ia_25', credits: 25, priceCents: 500, currency: 'usd' },
    { code: 'ia_50', credits: 50, priceCents: 1000, currency: 'usd' },
    { code: 'ia_100', credits: 100, priceCents: 2000, currency: 'usd' },
    { code: 'ia_250', credits: 250, priceCents: 5000, currency: 'usd' },
  ],
};

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => respuesta })) as unknown as typeof fetch;
});

const texto = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ');

describe('SG-38 · DialogoCompra con precios del servidor', () => {
  test('usuarios: US$5 c/u, paquetes 5/10/25/50 = 25/50/125/250, «Popular» en el del medio y límite actual', async () => {
    renderConIdioma(<DialogoCompra abierto onAbiertoChange={() => undefined} tipo="usuarios" organizationId={358} estadoPlan="activa" maximo={10} usados={8} />);
    expect(screen.getByText('Comprar usuarios extra')).toBeTruthy();
    expect(screen.getByText('Límite actual: 10 usuarios · Usados: 8')).toBeTruthy();
    const opciones = await screen.findAllByRole('radio');
    expect(opciones).toHaveLength(4);
    expect(opciones.map(texto).join(' | ')).toMatch(/5 usuarios extra.*25.*\| 10 usuarios extra.*50.*Popular.*\| 25 usuarios extra.*125.*\| 50 usuarios extra.*250/);
    // El del medio va elegido de entrada.
    expect(opciones[1].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Resumen de la compra')).toBeTruthy();
    expect(screen.getByText('Total a pagar hoy')).toBeTruthy();
    // Sin IVA (el servidor no lo suma a usuarios).
    expect(screen.queryByText(/IVA/)).toBeNull();
    expect(screen.getByRole('button', { name: /Pagar .*50/ })).toBeTruthy();
  });

  test('sucursales: US$20 c/u; cantidad personalizada con equivalencia y mínimo', async () => {
    renderConIdioma(<DialogoCompra abierto onAbiertoChange={() => undefined} tipo="sucursales" organizationId={358} estadoPlan="activa" maximo={3} usados={3} />);
    const opciones = await screen.findAllByRole('radio');
    expect(texto(opciones[0])).toMatch(/1 sucursal extra.*20/);
    expect(texto(opciones[3])).toMatch(/10 sucursales extra.*200/);
    fireEvent.change(screen.getByLabelText('Cantidad personalizada'), { target: { value: '4' } });
    await waitFor(() => expect(screen.getByText(/= .*80.*\/mes/)).toBeTruthy());
    expect(screen.getByText('Mínimo: 1 sucursal')).toBeTruthy();
    expect(opciones.every((o) => o.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  test('créditos: catálogo 25/50/100/250 = 5/10/20/50, saldo y sin bonificación', async () => {
    renderConIdioma(
      <DialogoCompra
        abierto
        onAbiertoChange={() => undefined}
        tipo="creditos"
        organizationId={358}
        estadoPlan="activa"
        creditos={{ saldo: 9600, incluidosMes: 10000, seRenuevan: null }}
      />,
    );
    expect(screen.getByText(/Saldo actual: 9\.600 créditos · Incluidos en el plan: 10\.000 al mes/)).toBeTruthy();
    const opciones = await screen.findAllByRole('radio');
    expect(opciones.map(texto).join(' | ')).toMatch(/25 créditos.*5.*\| 50 créditos.*10.*\| 100 créditos.*20.*\| 250 créditos.*50/);
    expect(screen.queryByText(/bonificación/i)).toBeNull();
    expect(screen.queryByLabelText('Cantidad personalizada')).toBeNull();
  });

  test('créditos con bonificación del catálogo (bonusPct): detalle verde y filas «Bonificación» y «Créditos que recibes»', async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        ...respuesta,
        paquetesCreditosIa: respuesta.paquetesCreditosIa.map((p, i) => ({ ...p, bonusPct: [0, 10, 15, 20][i] })),
      }),
    })) as unknown as typeof fetch;
    renderConIdioma(<DialogoCompra abierto onAbiertoChange={() => undefined} tipo="creditos" organizationId={358} estadoPlan="activa" />);
    const opciones = await screen.findAllByRole('radio');
    expect(texto(opciones[0])).not.toMatch(/bonificación/);
    expect(texto(opciones[1])).toMatch(/\+10 % de bonificación = 55 en total/);
    expect(texto(opciones[3])).toMatch(/\+20 % de bonificación = 300 en total/);
    // Elegido el del medio (50): +5 = 55; el precio no cambia.
    expect(screen.getByText('Bonificación (+10 %)')).toBeTruthy();
    expect(screen.getByText('+5')).toBeTruthy();
    expect(screen.getByText('Créditos que recibes')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Pagar .*10/ })).toBeTruthy();
  });
});
