/**
 * @jest-environment jsdom
 *
 * SG-38 Parte 4 (9-dic-2026) — «Cupo de facturas» en Facturación electrónica
 * y el retenido por cupo en la bandeja (solo mostrar).
 */
import { screen } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

jest.mock('@/lib/hooks/useOrganization', () => ({ cambiarOrganizacionActiva: jest.fn(), limpiarOrganizacionActiva: jest.fn() }));
jest.mock('@/lib/services/branchService', () => ({ branchService: {} }));
jest.mock('@/lib/supabase/config', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
  usePathname: () => '/app/finanzas/facturacion-electronica',
  useSearchParams: () => new URLSearchParams(),
}));

// eslint-disable-next-line import/first
import { CupoFacturasTarjeta } from '../CupoFacturasTarjeta';
// eslint-disable-next-line import/first
import { RUTA_COMPRAR_PAQUETE, lecturaCupoFacturas, type CupoFacturasVista } from '@/lib/planes/consumosPlan';
// eslint-disable-next-line import/first
import { respuestaVisible, retenidoSinCupo, type FilaEnvio } from '@/lib/finanzas/facturacionElectronica/bandejaLogica';

const cupo = (c: Partial<CupoFacturasVista>): CupoFacturasVista => ({
  aplica: true,
  ilimitado: false,
  planMensual: 0,
  usadasMesPlan: 0,
  planRestante: 0,
  paquetesRestante: 0,
  totalRestante: 0,
  firmaVigente: false,
  paquetesVencen: null,
  firmaVence: null,
  ...c,
});

describe('lecturaCupoFacturas', () => {
  it('Esencial (tope 0, sin paquetes) → sinPlan', () => {
    expect(lecturaCupoFacturas(cupo({})).tipo).toBe('sinPlan');
  });
  it('Esencial con paquete → conTope con lo de paquetes', () => {
    expect(lecturaCupoFacturas(cupo({ paquetesRestante: 100, totalRestante: 100 }))).toEqual({ tipo: 'conTope', quedan: 100, delPlan: 0, dePaquetes: 100, usadas: 0, maximo: 100 });
  });
  it('Ultimate (ilimitado) y planes que no hacen cumplir el tope → sinTope', () => {
    expect(lecturaCupoFacturas(cupo({ ilimitado: true, planMensual: null, usadasMesPlan: 7 }))).toEqual({ tipo: 'sinTope', usadas: 7 });
    expect(lecturaCupoFacturas(cupo({ aplica: false, planMensual: 500 })).tipo).toBe('sinTope');
  });
});

describe('retenido por cupo en la bandeja', () => {
  const fila = (motivo: string | null): FilaEnvio =>
    ({ estadoCola: 'pending', retenido: true, motivoRetencion: motivo, intentos: 0, errorCodigo: null, errorMensaje: null, mensajesDian: [] }) as unknown as FilaEnvio;
  it('sin_cupo se reconoce y se explica sin el código técnico', () => {
    expect(retenidoSinCupo(fila('sin_cupo'))).toBe(true);
    expect(respuestaVisible(fila('sin_cupo')).clave).toBe('retenidoSinCupo');
  });
  it('otros retenidos siguen igual', () => {
    expect(retenidoSinCupo(fila('servicio_no_activo'))).toBe(false);
    expect(respuestaVisible(fila('servicio_no_activo')).clave).toBe('retenido');
  });
});

describe('CupoFacturasTarjeta', () => {
  it('Esencial: dice que el plan no incluye facturas y ofrece comprar paquete', () => {
    renderConIdioma(<CupoFacturasTarjeta cupo={cupo({})} retenidosSinCupo={2} />);
    expect(screen.getAllByText('Tu plan no incluye facturas: compra un paquete para enviarlas a la DIAN').length).toBeGreaterThan(0);
    expect(screen.getByText('No comprada · opcional')).toBeTruthy();
    expect(screen.getByText(/2 documentos retenidos/)).toBeTruthy();
    const enlaces = screen.getAllByRole('link', { name: /Comprar paquete/ });
    expect(enlaces.length).toBeGreaterThan(0);
    enlaces.forEach((a) => expect(a.getAttribute('href')).toBe(RUTA_COMPRAR_PAQUETE));
  });
  it('con paquetes y firma: «Te quedan N · del plan M · de paquetes P» y firma vigente', () => {
    renderConIdioma(
      <CupoFacturasTarjeta cupo={cupo({ planMensual: 50, usadasMesPlan: 10, planRestante: 40, paquetesRestante: 100, totalRestante: 140, firmaVigente: true, paquetesVencen: '2027-12-01T00:00:00Z', firmaVence: '2027-12-01T00:00:00Z' })} />,
    );
    expect(screen.getByText('Te quedan 140')).toBeTruthy();
    expect(screen.getByText(/Del plan 40 · de paquetes 100, vence el/)).toBeTruthy();
    expect(screen.getByText(/Comprada · vigente hasta/)).toBeTruthy();
  });
  it('sin cupo (SQL sin aplicar) no dibuja nada', () => {
    const { container } = renderConIdioma(<CupoFacturasTarjeta cupo={null} />);
    expect(container.textContent).toBe('');
  });
});
