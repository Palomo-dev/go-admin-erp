/**
 * @jest-environment jsdom
 *
 * Interceptor del 400 del refresh contra el SDK REAL (`@supabase/auth-js`), no
 * contra un simulacro — 8-dic-2026.
 *
 * Por qué: el 7-dic se arregló el interceptor con auth-js 2.119.2 (el de
 * node_modules local), pero producción usa el del lock, 2.69.1, que ante CUALQUIER
 * 400 no reintentable del refresh llama `_removeSession()` (borra la sesión y emite
 * SIGNED_OUT) aunque el interceptor ya hubiera adoptado la sesión rotada. Ahora,
 * al adoptar, el SDK recibe una 200 sintética con esa sesión.
 *
 * En CI `npm ci` instala la versión del lock. En local se puede apuntar a una
 * copia: AUTH_JS_DIR=/tmp/authjs-2691/node_modules/@supabase/auth-js
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { reiniciarAntiBucleAdopcion, resolverRefresh400, respuestaDeSesion } from '../sesionCompartida';

/* eslint-disable @typescript-eslint/no-require-imports */
const authJsRuta = process.env.AUTH_JS_DIR || '@supabase/auth-js';
const { GoTrueClient } = require(authJsRuta) as { GoTrueClient: new (o: Record<string, unknown>) => AuthCliente };
const VERSION_SDK: string = require(`${authJsRuta}/package.json`).version;
/* eslint-enable @typescript-eslint/no-require-imports */

interface AuthCliente {
  getSession(): Promise<{ data: { session: { refresh_token: string; access_token: string } | null }; error: unknown }>;
  onAuthStateChange(cb: (evento: string) => void): unknown;
}

// jsdom no trae `Response`: una mínima, con lo que el SDK necesita de una respuesta.
class RespuestaMinima {
  readonly ok: boolean;
  readonly headers: { get: (k: string) => string | null };
  constructor(private readonly cuerpo: string, readonly init: { status: number; headers?: Record<string, string> }) {
    this.ok = init.status >= 200 && init.status < 300;
    const h = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    this.headers = { get: (k) => h[k.toLowerCase()] ?? null };
  }
  get status() {
    return this.init.status;
  }
  json() {
    return Promise.resolve(JSON.parse(this.cuerpo));
  }
  text() {
    return Promise.resolve(this.cuerpo);
  }
  clone() {
    return new RespuestaMinima(this.cuerpo, this.init);
  }
}
if (typeof (globalThis as { Response?: unknown }).Response === 'undefined') {
  (globalThis as unknown as { Response: unknown }).Response = RespuestaMinima;
}

const CLAVE = 'sb-prueba-auth-token';
const AHORA = Math.floor(Date.now() / 1000);
const usuario = { id: 'u1', aud: 'authenticated', email: 'a@b.co', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' };
const sesion = (refresh: string, expiraEnSeg: number) => ({
  access_token: `acc-${refresh}`,
  refresh_token: refresh,
  token_type: 'bearer',
  expires_in: Math.max(expiraEnSeg, 0),
  expires_at: AHORA + expiraEnSeg,
  user: usuario,
});
const guardar = (s: object) => localStorage.setItem(CLAVE, JSON.stringify(s));
const guardado = () => {
  const c = localStorage.getItem(CLAVE);
  return c ? (JSON.parse(c) as { refresh_token: string }) : null;
};

const ya400 = () =>
  new Response(JSON.stringify({ code: 400, error_code: 'refresh_token_already_used', msg: 'Invalid Refresh Token: Already Used' }), {
    status: 400,
    headers: { 'Content-Type': 'application/json' },
  });

type Servidor = (url: string, init: { body?: string }) => Promise<Response>;

/** Cliente real del SDK; `conInterceptor` envuelve el fetch igual que lo hace config.ts. */
function crearCliente(servidor: Servidor, conInterceptor: boolean, bloquear: () => void) {
  const fetchSdk = async (url: string, init: { body?: string } = {}) => {
    const resp = await servidor(String(url), init);
    if (conInterceptor && resp.status === 400 && String(url).includes('grant_type=refresh_token')) {
      const { respuesta } = await resolverRefresh400(resp, init.body, CLAVE, bloquear, { esperaMs: 80, pasoMs: 10 });
      return respuesta;
    }
    return resp;
  };
  const cliente = new GoTrueClient({
    url: 'http://auth.prueba/auth/v1',
    storageKey: CLAVE,
    storage: localStorage,
    fetch: fetchSdk,
    autoRefreshToken: false,
    persistSession: true,
    detectSessionInUrl: false,
    headers: {},
  });
  const eventos: string[] = [];
  // Al suscribirse, el SDK carga la sesión (y renueva si está vencida) y emite
  // INITIAL_SESSION al terminar: se espera ese evento antes de mirar nada.
  let listoOk: () => void = () => {};
  const listo = new Promise<void>((ok) => {
    listoOk = ok;
  });
  cliente.onAuthStateChange((e) => {
    eventos.push(e);
    if (e === 'INITIAL_SESSION') listoOk();
  });
  return { cliente, eventos, listo };
}

// Temporizadores de «otra pestaña»: se cancelan al terminar cada caso para que no se filtren al siguiente.
const otrasPestanas: ReturnType<typeof setTimeout>[] = [];
const otraPestanaGuardaLuego = (s: object, ms: number) => {
  otrasPestanas.push(setTimeout(() => guardar(s), ms));
};

function borrarCookies() {
  for (const c of document.cookie.split(';')) {
    const n = c.split('=')[0].trim();
    if (n) document.cookie = `${n}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT`;
  }
}

beforeEach(() => {
  reiniciarAntiBucleAdopcion();
  localStorage.clear();
  borrarCookies(); // el interceptor también lee la cookie: no debe quedar la de otro caso
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  otrasPestanas.splice(0).forEach(clearTimeout);
  jest.restoreAllMocks();
});

describe(`refresh con 400 «Already Used» contra auth-js ${VERSION_SDK}`, () => {
  it('token viejo con la sesión rotada ya guardada: el SDK conserva la sesión rotada (no SIGNED_OUT)', async () => {
    guardar(sesion('A', -10)); // vencida: el SDK renueva con A
    const bloquear = jest.fn();
    const { cliente, eventos, listo } = crearCliente(
      async () => {
        guardar(sesion('B', 3600)); // otra pestaña rotó y guardó antes de que llegue nuestro 400
        return ya400();
      },
      true,
      bloquear,
    );
    await listo;
    const { data, error } = await cliente.getSession();
    expect(error).toBeNull();
    expect(data.session?.refresh_token).toBe('B');
    expect(guardado()?.refresh_token).toBe('B');
    expect(eventos).not.toContain('SIGNED_OUT');
    expect(bloquear).not.toHaveBeenCalled();
  });

  it('dos pestañas: la otra guarda el token rotado DESPUÉS del 400 (durante la espera): no cierra la sesión', async () => {
    guardar(sesion('A', -10));
    const bloquear = jest.fn();
    const { cliente, eventos, listo } = crearCliente(
      async () => {
        otraPestanaGuardaLuego(sesion('B', 3600), 25);
        return ya400();
      },
      true,
      bloquear,
    );
    await listo;
    const { data } = await cliente.getSession();
    expect(data.session?.refresh_token).toBe('B');
    expect(eventos).not.toContain('SIGNED_OUT');
    expect(bloquear).not.toHaveBeenCalled();
  });

  it('token realmente inválido (el guardado es el mismo que se envió): se borra y se bloquea', async () => {
    guardar(sesion('A', -10));
    const bloquear = jest.fn();
    const { cliente, eventos, listo } = crearCliente(async () => ya400(), true, bloquear);
    await listo;
    const { data } = await cliente.getSession();
    expect(data.session).toBeNull();
    expect(guardado()).toBeNull();
    expect(eventos).toContain('SIGNED_OUT');
    expect(bloquear).toHaveBeenCalledTimes(1);
  });

  it('sin bucle: tras limpiar no se vuelve a pedir un refresh', async () => {
    guardar(sesion('A', -10));
    const servidor = jest.fn(async () => ya400());
    const { cliente, listo } = crearCliente(servidor as unknown as Servidor, true, jest.fn());
    await listo;
    await cliente.getSession();
    await cliente.getSession();
    await cliente.getSession();
    expect(servidor).toHaveBeenCalledTimes(1);
  });

  it('sin bucle tras adoptar: la sesión adoptada vigente no dispara más refrescos', async () => {
    guardar(sesion('A', -10));
    const servidor = jest.fn(async () => {
      guardar(sesion('B', 3600));
      return ya400();
    });
    const { cliente, listo } = crearCliente(servidor as unknown as Servidor, true, jest.fn());
    await listo;
    await cliente.getSession();
    await cliente.getSession();
    expect(servidor).toHaveBeenCalledTimes(1);
  });

  it('bucle del 11-dic: el mismo token viejo una y otra vez con otra sesión guardada → 1 adopción y luego borra y bloquea', async () => {
    // Producción (a72bb4db9): cada recarga/llamada volvía a mandar el token viejo
    // 13064, el interceptor «adoptaba» sin bloquear y se repetía cada ~2 s.
    const bloquear = jest.fn();
    const servidor = jest.fn(async () => {
      guardar(sesion('B', 3600)); // siempre hay «otra» sesión guardada
      return ya400();
    });
    const resultados: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      guardar(sesion('A', -10)); // la página vuelve a leer el token viejo
      const { cliente, listo } = crearCliente(servidor as unknown as Servidor, true, bloquear);
      await listo;
      const { data } = await cliente.getSession();
      resultados.push(data.session?.refresh_token ?? null);
    }
    expect(resultados[0]).toBe('B');
    expect(resultados.slice(1)).toEqual([null, null, null]);
    expect(bloquear).toHaveBeenCalledTimes(3);
  });

  // Documenta la causa raíz; solo tiene sentido con el SDK fijado en el lock.
  (VERSION_SDK.startsWith('2.69.') ? it : it.skip)(
    'CONTROL (solo 2.69.x): sin la 200 sintética el SDK borra la sesión aunque el storage ya tenga la rotada',
    async () => {
      guardar(sesion('A', -10));
      const { cliente, eventos, listo } = crearCliente(
        async () => {
          guardar(sesion('B', 3600));
          return ya400();
        },
        false,
        jest.fn(),
      );
      await listo;
    const { data } = await cliente.getSession();
      expect(data.session).toBeNull();
      expect(eventos).toContain('SIGNED_OUT');
      expect(guardado()).toBeNull();
    },
  );
});

describe('respuestaDeSesion', () => {
  it('es una 200 JSON con la sesión y un expires_in coherente con expires_at', async () => {
    const ahora = Date.now();
    const r = respuestaDeSesion({ ...sesion('B', 600), expires_in: 99999 }, ahora);
    expect(r.status).toBe(200);
    const cuerpo = (await r.json()) as { refresh_token: string; expires_in: number; expires_at: number; token_type: string };
    expect(cuerpo.refresh_token).toBe('B');
    expect(cuerpo.token_type).toBe('bearer');
    expect(cuerpo.expires_in).toBe(cuerpo.expires_at - Math.floor(ahora / 1000));
  });
});

describe('config.ts: tiempo y reintentos del refresh (revisión de código)', () => {
  const src = readFileSync(join(process.cwd(), 'src/lib/supabase/config.ts'), 'utf8');

  it('el tiempo máximo del refresh está entre 30 y 45 s', () => {
    const m = src.match(/const TOKEN_REFRESH_TIMEOUT_MS = ([\d_]+);/);
    expect(m).not.toBeNull();
    const ms = Number((m as RegExpMatchArray)[1].replace(/_/g, ''));
    expect(ms).toBeGreaterThanOrEqual(30_000);
    expect(ms).toBeLessThanOrEqual(45_000);
  });

  it('un 429 del refresh activa el bloqueo de 60 s (el límite de Supabase es por IP)', () => {
    expect(src).toMatch(/response\.status === 429 && isTokenRefreshRequest && typeof window !== 'undefined'\) \{[\s\S]{0,200}blockRefresh\(\)/);
  });

  it('el wrapper no reintenta el refresh con el mismo token (ni por error de red ni por 429)', () => {
    expect(src).toMatch(/retriesLeft > 0 && !isAborted && !isTokenRefreshRequest/);
    expect(src).toMatch(/response\.status === 429 && isAuthRequest && !isTokenRefreshRequest/);
  });

  it('el 400 del refresh se resuelve con resolverRefresh400 y se entrega la 200 sintética al adoptar', () => {
    expect(src).toMatch(/resolverRefresh400\(response, requestBody, storageKey, blockRefresh\)/);
    expect(src).toMatch(/return resolve\(respuesta\)/);
  });
});
