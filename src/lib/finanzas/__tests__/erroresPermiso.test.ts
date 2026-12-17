import {
  esErrorSinPermiso,
  ocultarCrearSinLectura,
  puedeCrearEnPantallaFinanzas,
} from '@/lib/finanzas/erroresPermiso';

describe('esErrorSinPermiso', () => {
  it('detecta el 42501 de fn_plan_saldos (SIN_PERMISO)', () => {
    expect(esErrorSinPermiso({ code: '42501', message: 'SIN_PERMISO', details: null, hint: null })).toBe(true);
  });

  it('detecta 42501 aunque el mensaje no diga nada', () => {
    expect(esErrorSinPermiso({ code: '42501', message: 'x' })).toBe(true);
  });

  it('detecta sin_permiso en minúsculas y en el detalle', () => {
    expect(esErrorSinPermiso({ message: 'sin_permiso' })).toBe(true);
    expect(esErrorSinPermiso({ code: 'P0001', message: 'fallo', details: '{"permiso":"finance.view"} sin_permiso' })).toBe(true);
    expect(esErrorSinPermiso({ message: 'fallo', hint: 'SIN_PERMISO' })).toBe(true);
  });

  it('detecta permission denied de RLS o GRANT', () => {
    expect(esErrorSinPermiso({ message: 'permission denied for function fn_plan_saldos' })).toBe(true);
  });

  it('detecta un 42501 dentro del texto y errores envueltos', () => {
    expect(esErrorSinPermiso(new Error('PostgREST 42501'))).toBe(true);
    expect(esErrorSinPermiso({ message: 'fallo', cause: { code: '42501' } })).toBe(true);
    expect(esErrorSinPermiso('SIN_PERMISO')).toBe(true);
    expect(esErrorSinPermiso({ status: 403, message: 'x' })).toBe(true);
  });

  it('no confunde errores de red o de datos con falta de permiso', () => {
    expect(esErrorSinPermiso(null)).toBe(false);
    expect(esErrorSinPermiso(undefined)).toBe(false);
    expect(esErrorSinPermiso(new TypeError('Failed to fetch'))).toBe(false);
    expect(esErrorSinPermiso({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false);
    expect(esErrorSinPermiso({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(esErrorSinPermiso({ code: 'PGRST301', message: 'JWT expired' })).toBe(false);
  });
});

describe('puedeCrearEnPantallaFinanzas', () => {
  it('con finance.create y finance.view muestra los botones de crear', () => {
    expect(puedeCrearEnPantallaFinanzas({ crear: true, ver: true })).toBe(true);
  });

  it('con finance.create sin finance.view no muestra botones de crear', () => {
    expect(puedeCrearEnPantallaFinanzas({ crear: true, ver: false })).toBe(false);
  });

  it('sin finance.create no muestra botones de crear', () => {
    expect(puedeCrearEnPantallaFinanzas({ crear: false, ver: true })).toBe(false);
  });

  it('si la pantalla terminó en falta de permiso no muestra botones de crear', () => {
    expect(puedeCrearEnPantallaFinanzas({ crear: true, ver: true, pantallaSinPermiso: true })).toBe(false);
  });
});

describe('ocultarCrearSinLectura', () => {
  it('oculta «Nuevo asiento» solo si hay finance.create sin finance.view',
    () => {
      expect(ocultarCrearSinLectura({ crear: true, ver: false, cargando: false })).toBe(true);
    });
  it('no oculta a quien puede ver, ni mientras cargan los permisos', () => {
    expect(ocultarCrearSinLectura({ crear: true, ver: true, cargando: false })).toBe(false);
    expect(ocultarCrearSinLectura({ crear: true, ver: false, cargando: true })).toBe(false);
  });
  it('si los permisos no se pudieron leer (todo false) no oculta lo que antes se veía', () => {
    expect(ocultarCrearSinLectura({ crear: false, ver: false, cargando: false })).toBe(false);
  });
});
