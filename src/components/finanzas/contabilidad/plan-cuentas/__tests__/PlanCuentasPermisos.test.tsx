/**
 * @jest-environment jsdom
 *
 * SG-57 · Plan de cuentas: sin `finance.view` se dice «No tienes permiso para
 * ver esta sección» (no «Revisa tu conexión»), y quien tiene `finance.create`
 * sin `finance.view` no ve «Nueva cuenta».
 */
import { screen, waitFor } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => '/app/finanzas/contabilidad/plan-cuentas',
  useSearchParams: () => new URLSearchParams(),
}));

const permisos = { crear: true, ver: true, cargando: false };
jest.mock('@/lib/finanzas/usePermisosFinanzas', () => ({
  usePermisosFinanzas: () => ({ ...permisos }),
}));
jest.mock('@/lib/hooks/useOrgCurrency', () => ({
  useMonedaOrganizacion: () => ({ formatear: (n: number) => `$ ${n}` }),
}));
jest.mock('@/lib/context/OrganizationTimezoneContext', () => ({
  useFormatDate: () => ({ formatDate: (v: string | null) => v ?? '' }),
}));
jest.mock('@/components/ui/use-toast', () => ({ toastError: jest.fn(), toastSuccess: jest.fn() }));

const obtenerPlanCuentas = jest.fn();
const obtenerSaldosPlan = jest.fn();
jest.mock('../../ContabilidadService', () => ({
  ContabilidadService: {
    obtenerPlanCuentas: (...a: unknown[]) => obtenerPlanCuentas(...a),
    obtenerSaldosPlan: (...a: unknown[]) => obtenerSaldosPlan(...a),
    crearCuentaHija: jest.fn(),
    obtenerCatalogoPuc: jest.fn(async () => []),
    obtenerSucesoras: jest.fn(async () => new Map()),
    autorCuenta: jest.fn(async () => ({ creadaPor: null, creadaEn: null })),
  },
}));

import { PlanCuentasPage } from '../PlanCuentasPage';

const PLAN = [
  { account_code: '1', name: 'Activo', parent_code: null, es_movimiento: false, is_active: true, type: 'asset', organization_id: 7 },
  { account_code: '11', name: 'Disponible', parent_code: '1', es_movimiento: false, is_active: true, type: 'asset', organization_id: 7 },
];

beforeEach(() => {
  jest.clearAllMocks();
  permisos.crear = true;
  permisos.ver = true;
  permisos.cargando = false;
  obtenerPlanCuentas.mockResolvedValue(PLAN);
  obtenerSaldosPlan.mockResolvedValue(new Map());
});

describe('PlanCuentasPage · permisos', () => {
  it('con finance.view y finance.create carga el plan y muestra «Nueva cuenta»', async () => {
    renderConIdioma(<PlanCuentasPage />);
    await screen.findByRole('button', { name: /Abrir 1 Activo/ });
    expect(screen.getAllByRole('button', { name: /Nueva cuenta/ }).length).toBeGreaterThan(0);
  });

  it('si fn_plan_saldos responde 42501 SIN_PERMISO muestra el aviso de permiso, no el de conexión', async () => {
    obtenerSaldosPlan.mockRejectedValue({ code: '42501', message: 'SIN_PERMISO', details: null, hint: null });
    renderConIdioma(<PlanCuentasPage />);
    expect(await screen.findByText('No tienes permiso para ver esta sección')).toBeTruthy();
    expect(screen.queryByText(/Revisa tu conexión/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Nueva cuenta/ })).toBeNull();
  });

  it('un error de red sigue mostrando «Revisa tu conexión e inténtalo de nuevo.»', async () => {
    obtenerSaldosPlan.mockRejectedValue(new TypeError('Failed to fetch'));
    renderConIdioma(<PlanCuentasPage />);
    expect(await screen.findByText('Revisa tu conexión e inténtalo de nuevo.')).toBeTruthy();
    expect(screen.queryByText('No tienes permiso para ver esta sección')).toBeNull();
  });

  it('con finance.create sin finance.view, si la base niega la lectura, avisa y no muestra «Nueva cuenta»', async () => {
    permisos.ver = false;
    obtenerSaldosPlan.mockRejectedValue({ code: '42501', message: 'SIN_PERMISO' });
    renderConIdioma(<PlanCuentasPage />);
    expect(await screen.findByText('No tienes permiso para ver esta sección')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Nueva cuenta/ })).toBeNull();
  });

  it('con finance.create sin finance.view no muestra «Nueva cuenta» aunque el plan cargue', async () => {
    permisos.ver = false;
    renderConIdioma(<PlanCuentasPage />);
    await screen.findByRole('button', { name: /Abrir 1 Activo/ });
    expect(screen.queryByRole('button', { name: /Nueva cuenta/ })).toBeNull();
  });
});
