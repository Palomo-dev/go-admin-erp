/**
 * @jest-environment jsdom
 *
 * Interceptor del refresh (bloque 400 de config.ts) — 7-dic-2026.
 * Casos: token viejo con sesión rotada guardada, dos pestañas, token inválido
 * igual al guardado y ausencia de bucle.
 */
import {
  copiaMasNueva,
  decidirRefresh400,
  reiniciarAntiBucleAdopcion,
  haySesionMasNueva,
  leerCopiasSesion,
  refreshTokenEnviado,
} from '../sesionCompartida';

const CLAVE = 'sb-proyecto-auth-token';
const AHORA = Math.floor(Date.now() / 1000);
const sesion = (refresh: string, expiraEnSeg = 3600) =>
  JSON.stringify({ access_token: `acc-${refresh}`, refresh_token: refresh, expires_at: AHORA + expiraEnSeg });
const cuerpo = (refresh: string) => JSON.stringify({ refresh_token: refresh });

function borrarCookies() {
  for (const c of document.cookie.split(';')) {
    const n = c.split('=')[0].trim();
    if (n) document.cookie = `${n}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT`;
  }
}

beforeEach(() => {
  reiniciarAntiBucleAdopcion();
  localStorage.clear();
  sessionStorage.clear();
  borrarCookies();
});

describe('lectura del storage compartido', () => {
  it('lee el refresh token enviado en el cuerpo', () => {
    expect(refreshTokenEnviado(cuerpo('viejo'))).toBe('viejo');
    expect(refreshTokenEnviado('no json')).toBeNull();
    expect(refreshTokenEnviado(undefined)).toBeNull();
  });

  it('mejora 1: elige la copia más nueva por expires_at entre localStorage y cookie', () => {
    localStorage.setItem(CLAVE, sesion('viejo', 60));
    document.cookie = `${CLAVE}=${encodeURIComponent(sesion('nuevo', 3600))}; path=/`;
    const mejor = copiaMasNueva(leerCopiasSesion(CLAVE));
    expect(mejor?.origen).toBe('cookie');
    expect(mejor?.sesion.refresh_token).toBe('nuevo');
  });

  it('lee cookies en trozos', () => {
    const v = encodeURIComponent(sesion('troceado'));
    const mitad = Math.floor(v.length / 2);
    document.cookie = `${CLAVE}.0=${v.slice(0, mitad)}; path=/`;
    document.cookie = `${CLAVE}.1=${v.slice(mitad)}; path=/`;
    const copias = leerCopiasSesion(CLAVE);
    expect(copias[0]?.sesion.refresh_token).toBe('troceado');
  });

  it('entiende la cookie en formato base64- (@supabase/ssr) y la adopta como JSON', async () => {
    const b64 = Buffer.from(sesion('rotado-b64'), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    localStorage.setItem(CLAVE, sesion('viejo'));
    document.cookie = `${CLAVE}=${encodeURIComponent('base64-' + b64)}; path=/`;
    const d = await decidirRefresh400(CLAVE, cuerpo('viejo'), jest.fn(), { esperaMs: 100, pasoMs: 50 });
    expect(d.accion).toBe('adoptar');
    expect(JSON.parse(localStorage.getItem(CLAVE)!).refresh_token).toBe('rotado-b64');
  });

  it('relee el storage en cada llamada (no guarda copia en memoria)', () => {
    localStorage.setItem(CLAVE, sesion('a'));
    expect(haySesionMasNueva('viejo', leerCopiasSesion(CLAVE))?.sesion.refresh_token).toBe('a');
    localStorage.setItem(CLAVE, sesion('b'));
    expect(haySesionMasNueva('viejo', leerCopiasSesion(CLAVE))?.sesion.refresh_token).toBe('b');
  });
});

describe('bloque 400 del interceptor', () => {
  it('token viejo con la sesión rotada guardada en localStorage: NO limpia y la adopta', async () => {
    localStorage.setItem(CLAVE, sesion('rotado'));
    const bloquear = jest.fn();
    const d = await decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 300, pasoMs: 50 });
    expect(d.accion).toBe('adoptar');
    expect(bloquear).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(CLAVE)!).refresh_token).toBe('rotado');
    // También queda en la cookie para el middleware.
    expect(decodeURIComponent(document.cookie)).toContain('"refresh_token":"rotado"');
  });

  it('token viejo con la sesión rotada guardada solo en la cookie: NO limpia y la copia a localStorage', async () => {
    localStorage.setItem(CLAVE, sesion('viejo'));
    document.cookie = `${CLAVE}=${encodeURIComponent(sesion('rotado'))}; path=/`;
    const bloquear = jest.fn();
    const d = await decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 300, pasoMs: 50 });
    expect(d.accion).toBe('adoptar');
    expect(bloquear).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(CLAVE)!).refresh_token).toBe('rotado');
  });

  it('dos pestañas: la otra pestaña guarda el token rotado DESPUÉS del 400 → NO limpia', async () => {
    localStorage.setItem(CLAVE, sesion('viejo'));
    const bloquear = jest.fn();
    const decision = decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 1500, pasoMs: 50 });
    // La otra pestaña termina su renovación 200 ms después y escribe en localStorage.
    setTimeout(() => {
      localStorage.setItem(CLAVE, sesion('rotado-otra-pestana'));
      window.dispatchEvent(new StorageEvent('storage', { key: CLAVE }));
    }, 200);
    const d = await decision;
    expect(d.accion).toBe('adoptar');
    expect(d.copia?.sesion.refresh_token).toBe('rotado-otra-pestana');
    expect(bloquear).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(CLAVE)!).refresh_token).toBe('rotado-otra-pestana');
  });

  it('dos pestañas: la otra pestaña guarda el token rotado solo en la cookie → NO limpia', async () => {
    localStorage.setItem(CLAVE, sesion('viejo'));
    const bloquear = jest.fn();
    const decision = decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 1500, pasoMs: 50 });
    setTimeout(() => {
      document.cookie = `${CLAVE}=${encodeURIComponent(sesion('rotado-cookie'))}; path=/`;
    }, 200);
    const d = await decision;
    expect(d.accion).toBe('adoptar');
    expect(bloquear).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(CLAVE)!).refresh_token).toBe('rotado-cookie');
  });

  it('token inválido igual al guardado: SÍ limpia y bloquea 60 s (protección de septiembre)', async () => {
    localStorage.setItem(CLAVE, sesion('muerto'));
    localStorage.setItem('sb-session-cache', sesion('muerto'));
    document.cookie = `${CLAVE}=${encodeURIComponent(sesion('muerto'))}; path=/`;
    const bloquear = jest.fn();
    const d = await decidirRefresh400(CLAVE, cuerpo('muerto'), bloquear, { esperaMs: 200, pasoMs: 50 });
    expect(d.accion).toBe('limpiar');
    expect(bloquear).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(CLAVE)).toBeNull();
    expect(localStorage.getItem('sb-session-cache')).toBeNull();
    expect(document.cookie).not.toContain(CLAVE);
  });

  it('sesión guardada distinta pero vencida: se trata como inválida y limpia', async () => {
    localStorage.setItem(CLAVE, sesion('otro', -10));
    const bloquear = jest.fn();
    const d = await decidirRefresh400(CLAVE, cuerpo('muerto'), bloquear, { esperaMs: 200, pasoMs: 50 });
    expect(d.accion).toBe('limpiar');
    expect(bloquear).toHaveBeenCalledTimes(1);
  });

  it('no se forma bucle: tras limpiar, los 400 siguientes siguen limpiando (sin adoptar nada)', async () => {
    localStorage.setItem(CLAVE, sesion('muerto'));
    const bloquear = jest.fn();
    for (let i = 0; i < 3; i++) {
      const d = await decidirRefresh400(CLAVE, cuerpo('muerto'), bloquear, { esperaMs: 100, pasoMs: 50 });
      expect(d.accion).toBe('limpiar');
    }
    expect(bloquear).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem(CLAVE)).toBeNull();
  });

  it('no se forma bucle: solo UNA adopción por minuto; los 400 siguientes limpian y bloquean (bucle del 11-dic)', async () => {
    const bloquear = jest.fn();
    localStorage.setItem(CLAVE, sesion('rotado'));
    const d1 = await decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 100, pasoMs: 50 });
    expect(d1.accion).toBe('adoptar');
    expect(bloquear).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) {
      localStorage.setItem(CLAVE, sesion('rotado'));
      const d = await decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 100, pasoMs: 50 });
      expect(d.accion).toBe('limpiar');
    }
    expect(bloquear).toHaveBeenCalledTimes(3);
    expect(localStorage.getItem(CLAVE)).toBeNull();
  });

  it('la ventana sobrevive a una recarga de la pestaña (sessionStorage)', async () => {
    localStorage.setItem(CLAVE, sesion('rotado'));
    expect((await decidirRefresh400(CLAVE, cuerpo('viejo'), jest.fn(), { esperaMs: 50, pasoMs: 10 })).accion).toBe('adoptar');
    jest.resetModules();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const recargado = require('../sesionCompartida') as typeof import('../sesionCompartida');
    localStorage.setItem(CLAVE, sesion('rotado'));
    const bloquear = jest.fn();
    expect((await recargado.decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 50, pasoMs: 10 })).accion).toBe('limpiar');
    expect(bloquear).toHaveBeenCalledTimes(1);
  });

  it('pasada la ventana de 60 s se puede volver a adoptar', async () => {
    const real = Date.now;
    const t0 = real();
    try {
      localStorage.setItem(CLAVE, sesion('rotado'));
      Date.now = () => t0;
      expect((await decidirRefresh400(CLAVE, cuerpo('viejo'), jest.fn(), { esperaMs: 50, pasoMs: 10 })).accion).toBe('adoptar');
      Date.now = () => t0 + 61_000;
      localStorage.setItem(CLAVE, sesion('rotado2'));
      expect((await decidirRefresh400(CLAVE, cuerpo('rotado'), jest.fn(), { esperaMs: 50, pasoMs: 10 })).accion).toBe('adoptar');
    } finally {
      Date.now = real;
    }
  });

  it('no adopta una sesión que vence en menos de 2 min (el SDK la volvería a renovar enseguida)', async () => {
    localStorage.setItem(CLAVE, sesion('rotado', 60));
    const bloquear = jest.fn();
    const d = await decidirRefresh400(CLAVE, cuerpo('viejo'), bloquear, { esperaMs: 50, pasoMs: 10 });
    expect(d.accion).toBe('limpiar');
    expect(bloquear).toHaveBeenCalledTimes(1);
  });

});
