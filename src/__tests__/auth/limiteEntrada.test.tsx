/**
 * @jest-environment jsdom
 *
 * QA Soporte 8-dic: tras elegir la organización el selector se quedaba en
 * «Entrando…» y no avanzaba. Ahora hay tiempo límite (~8 s) en proceedWithLogin
 * y en el GET /api/me/sucursales: si vence, se sigue al destino.
 */
import { act, screen } from '@testing-library/react';
import { renderConIdioma } from '@/test-utils/renderConIdioma';

const salir = jest.fn();
const getSession = jest.fn();
const ensureSessionSynced = jest.fn();

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('dest=/app/pos'),
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
  usePathname: () => '/auth/select-organization/sucursal',
}));
jest.mock('@/lib/supabase/config', () => ({
  supabase: { auth: { getSession: (...a: unknown[]) => getSession(...a), signOut: jest.fn().mockResolvedValue({}) } },
  ensureSessionSynced: (...a: unknown[]) => ensureSessionSynced(...a),
}));
jest.mock('@/lib/auth/deadSession', () => ({ limpiarSesionMuerta: jest.fn().mockResolvedValue(undefined) }));
jest.mock('@/lib/auth/seleccionSucursal', () => ({
  ...jest.requireActual('@/lib/auth/seleccionSucursal'),
  salirDelPaso: (url: string) => salir(url),
}));
jest.mock('@/lib/hooks/useOrganization', () => ({
  getCurrentBranchId: () => null,
  guardarSucursalActiva: jest.fn(),
  guardarOrganizacionActiva: jest.fn(),
  invalidateBranchIdCache: jest.fn(),
  organizacionGuardadaId: () => null,
}));
jest.mock('@/lib/services/biometricService', () => ({ saveBiometricCredentials: jest.fn() }));
jest.mock('@/lib/auth/huellaDispositivo', () => ({ huellaDispositivo: jest.fn().mockResolvedValue({}) }));

/* eslint-disable import/first -- después de los mocks */
import { LIMITE_ENTRADA_MS, LimiteEsperaVencido, armarLimiteDeEntrada, fetchConLimite } from '@/lib/auth/limiteEspera';
import { proceedWithLogin } from '@/lib/auth/organizationAuth';
import SeleccionSucursalPage from '@/app/auth/select-organization/sucursal/page';
/* eslint-enable import/first */

/** fetch que no responde nunca, pero respeta `signal` (como el real). */
function fetchColgado(): jest.Mock {
  return jest.fn(
    (_u: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_ok, ko) => {
        init?.signal?.addEventListener('abort', () => ko(new DOMException('Aborted', 'AbortError')));
      }),
  );
}

beforeEach(() => {
  jest.useFakeTimers();
  salir.mockReset();
  getSession.mockReset();
  ensureSessionSynced.mockReset();
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('limiteEspera', () => {
  test('el límite de entrada es de unos 8 s', () => {
    expect(LIMITE_ENTRADA_MS).toBe(8000);
  });

  test('fetchConLimite aborta y lanza LimiteEsperaVencido al vencer', async () => {
    const f = fetchColgado();
    const p = fetchConLimite('/x', {}, 8000, f as unknown as typeof fetch);
    const resultado = p.then(() => 'ok', (e) => e);
    await jest.advanceTimersByTimeAsync(7999);
    expect(f).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2);
    expect(await resultado).toBeInstanceOf(LimiteEsperaVencido);
  });

  test('fetchConLimite deja pasar la respuesta y los errores normales', async () => {
    const ok = jest.fn().mockResolvedValue({ status: 200 });
    await expect(fetchConLimite('/x', {}, 8000, ok as unknown as typeof fetch)).resolves.toEqual({ status: 200 });
    const falla = jest.fn().mockRejectedValue(new TypeError('red'));
    await expect(fetchConLimite('/x', {}, 8000, falla as unknown as typeof fetch)).rejects.toBeInstanceOf(TypeError);
  });

  test('armarLimiteDeEntrada se puede cancelar', async () => {
    const ir = jest.fn();
    const cancelar = armarLimiteDeEntrada(8000, ir);
    cancelar();
    await jest.advanceTimersByTimeAsync(9000);
    expect(ir).not.toHaveBeenCalled();
  });
});

describe('proceedWithLogin con límite (select-organization)', () => {
  test('si getSession se cuelga, a los 8 s sigue al destino en vez de quedarse en «Entrando…»', async () => {
    getSession.mockReturnValue(new Promise(() => {}));
    void proceedWithLogin(false, 'a@b.co', { destino: '/auth/select-organization/sucursal?dest=%2Fapp%2Finicio', limiteMs: 8000 });
    await jest.advanceTimersByTimeAsync(7900);
    expect(salir).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(200);
    expect(salir).toHaveBeenCalledTimes(1);
    expect(salir).toHaveBeenCalledWith('/auth/select-organization/sucursal?dest=%2Fapp%2Finicio');
  });

  test('si falla (sin sesión) lanza el error y NO navega sola después', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: new Error('x') });
    await expect(proceedWithLogin(false, 'a@b.co', { destino: '/app/inicio', limiteMs: 8000 })).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(20000);
    expect(salir).not.toHaveBeenCalled();
  });

  test('sin limiteMs (login, alta) no arma vigilante', async () => {
    getSession.mockReturnValue(new Promise(() => {}));
    void proceedWithLogin(false, 'a@b.co', { destino: '/app/inicio' });
    await jest.advanceTimersByTimeAsync(20000);
    expect(salir).not.toHaveBeenCalled();
  });
});

describe('paso de sucursal: GET /api/me/sucursales colgado', () => {
  test('a los 8 s sigue al destino sin elegir sucursal', async () => {
    const f = fetchColgado();
    (globalThis as unknown as { fetch: unknown }).fetch = f;
    renderConIdioma(<SeleccionSucursalPage />);
    expect(f).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(7900);
    });
    expect(salir).not.toHaveBeenCalled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(200);
    });
    expect(salir).toHaveBeenCalledWith('/app/pos');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
