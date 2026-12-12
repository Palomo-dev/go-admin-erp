/**
 * Sesión de Supabase compartida entre pestañas (localStorage + cookie).
 *
 * Caso (Soporte, 7-dic-2026): dos renovaciones con el mismo refresh token, en
 * la misma página o en dos pestañas. Una lo rota y guarda la sesión nueva; la
 * otra recibe 400 «Invalid Refresh Token: Already Used» con el token viejo.
 * El interceptor de `config.ts` borraba la sesión ante cualquier 400. Aquí se
 * decide si el 400 es de un token VIEJO (hay una sesión más nueva guardada) y
 * entonces no se borra nada.
 *
 * Se lee siempre el storage compartido en ese momento (localStorage y
 * document.cookie), nunca una copia en memoria.
 */

const getCookieDomain = (): string => {
  if (process.env.NODE_ENV !== 'production') return '';
  if (typeof window === 'undefined') return '; domain=.goadmin.io';
  const host = window.location.hostname;
  return host === 'goadmin.io' || host.endsWith('.goadmin.io') ? '; domain=.goadmin.io' : '';
};

export interface SesionGuardada {
  refresh_token?: string;
  expires_at?: number;
  [k: string]: unknown;
}

export interface CopiaSesion {
  origen: 'localStorage' | 'cookie';
  /** Valor tal cual está guardado (puede ser «base64-…»). */
  crudo: string;
  /** El mismo valor en JSON legible (decodificado si venía en base64). */
  json: string;
  sesion: SesionGuardada;
}

/** Cuerpo de la petición de refresh: `{ "refresh_token": "..." }`. */
export function refreshTokenEnviado(body: unknown): string | null {
  if (typeof body !== 'string' || !body) return null;
  try {
    const j = JSON.parse(body) as { refresh_token?: unknown };
    return typeof j?.refresh_token === 'string' && j.refresh_token ? j.refresh_token : null;
  } catch {
    return null;
  }
}

function aJson(crudo: string | null): string | null {
  if (!crudo) return null;
  let texto = crudo.trim();
  if (texto.startsWith('base64-')) {
    try {
      const b64 = texto.slice('base64-'.length).replace(/-/g, '+').replace(/_/g, '/');
      if (typeof atob === 'function') {
        const bin = atob(b64);
        const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
        texto =
          typeof TextDecoder !== 'undefined'
            ? new TextDecoder().decode(bytes)
            : decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
      }
    } catch {
      return null;
    }
  }
  if (texto.startsWith('%')) {
    try {
      texto = decodeURIComponent(texto);
    } catch {
      /* se intenta tal cual */
    }
  }
  return texto;
}

function parsearSesion(crudo: string | null): SesionGuardada | null {
  const texto = aJson(crudo);
  if (!texto) return null;
  try {
    const j = JSON.parse(texto) as unknown;
    if (j && typeof j === 'object' && !Array.isArray(j)) return j as SesionGuardada;
    // Algunos formatos guardan [access_token, refresh_token, ...]
    if (Array.isArray(j) && typeof j[1] === 'string') return { refresh_token: j[1] };
    return null;
  } catch {
    return null;
  }
}

/** Valor de una cookie, simple o en trozos `.0`, `.1`… (se concatenan crudos y se decodifican). */
export function leerCookie(nombre: string, cookieDoc: string): string | null {
  const partes = cookieDoc.split(';');
  let simple: string | null = null;
  const trozos: { i: number; v: string }[] = [];
  for (const p of partes) {
    const eq = p.indexOf('=');
    if (eq === -1) continue;
    const n = p.substring(0, eq).trim();
    const v = p.substring(eq + 1);
    if (n === nombre) simple = v;
    else if (n.startsWith(`${nombre}.`)) {
      const i = Number(n.substring(nombre.length + 1));
      if (Number.isInteger(i)) trozos.push({ i, v });
    }
  }
  const crudo = simple ?? (trozos.length ? trozos.sort((a, b) => a.i - b.i).map((t) => t.v).join('') : null);
  if (crudo == null) return null;
  try {
    return decodeURIComponent(crudo);
  } catch {
    return crudo;
  }
}

/** Lee las dos copias (localStorage y cookie) AHORA, sin caché en memoria. */
export function leerCopiasSesion(
  clave: string,
  almacen: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
  cookieDoc: string | null = typeof document !== 'undefined' ? document.cookie : null,
): CopiaSesion[] {
  const copias: CopiaSesion[] = [];
  try {
    const ls = almacen?.getItem(clave) ?? null;
    const s = parsearSesion(ls);
    if (ls && s) copias.push({ origen: 'localStorage', crudo: ls, json: aJson(ls) ?? ls, sesion: s });
  } catch {
    /* localStorage bloqueado */
  }
  try {
    const ck = cookieDoc != null ? leerCookie(clave, cookieDoc) : null;
    const s = parsearSesion(ck);
    if (ck && s) copias.push({ origen: 'cookie', crudo: ck, json: aJson(ck) ?? ck, sesion: s });
  } catch {
    /* sin cookies */
  }
  return copias;
}

const expira = (s: SesionGuardada) => (typeof s.expires_at === 'number' ? s.expires_at : 0);

/** La copia con `expires_at` más alto (en empate, localStorage). */
export function copiaMasNueva(copias: readonly CopiaSesion[]): CopiaSesion | null {
  let mejor: CopiaSesion | null = null;
  for (const c of copias) {
    if (!mejor) mejor = c;
    else if (expira(c.sesion) > expira(mejor.sesion)) mejor = c;
  }
  return mejor;
}

/**
 * ¿El 400 es de un refresh token VIEJO? Sí si alguna copia guardada tiene otro
 * refresh token y no está vencida (expires_at en el futuro). Si todas las
 * copias tienen el mismo token que se envió (o están vencidas), el token de
 * verdad no sirve y se limpia como siempre.
 */
export function haySesionMasNueva(
  enviado: string | null,
  copias: readonly CopiaSesion[],
  ahoraMs = Date.now(),
): CopiaSesion | null {
  if (!enviado) return null;
  const candidatas = copias.filter(
    (c) =>
      typeof c.sesion.refresh_token === 'string' &&
      c.sesion.refresh_token !== enviado &&
      expira(c.sesion) * 1000 > ahoraMs,
  );
  return copiaMasNueva(candidatas);
}

/**
 * Espera breve a que otra pestaña guarde el token rotado: escucha el evento
 * `storage` (solo llega de OTRAS pestañas) y vuelve a leer cada `pasoMs`.
 */
export function esperarSesionMasNueva(
  clave: string,
  enviado: string | null,
  { esperaMs = 1500, pasoMs = 150 }: { esperaMs?: number; pasoMs?: number } = {},
): Promise<CopiaSesion | null> {
  const ya = haySesionMasNueva(enviado, leerCopiasSesion(clave));
  if (ya || !enviado || typeof window === 'undefined') return Promise.resolve(ya);
  return new Promise((resolve) => {
    let terminado = false;
    const fin = (r: CopiaSesion | null) => {
      if (terminado) return;
      terminado = true;
      window.removeEventListener('storage', alCambiar);
      clearInterval(intervalo);
      clearTimeout(limite);
      resolve(r);
    };
    const revisar = () => {
      const r = haySesionMasNueva(enviado, leerCopiasSesion(clave));
      if (r) fin(r);
    };
    const alCambiar = (e: StorageEvent) => {
      if (e.key === null || e.key === clave) revisar();
    };
    window.addEventListener('storage', alCambiar);
    const intervalo = setInterval(revisar, pasoMs);
    const limite = setTimeout(() => fin(null), esperaMs);
  });
}

export interface OpcionesDecision {
  esperaMs?: number;
  pasoMs?: number;
}

export interface DecisionRefresh400 {
  accion: 'adoptar' | 'limpiar';
  copia: CopiaSesion | null;
}

/**
 * Borra la sesión igual que hacía el interceptor desde septiembre:
 * localStorage (auth-token y sb-session-cache) y la cookie con sus trozos.
 */
export function limpiarSesionGuardada(clave: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(clave);
    localStorage.removeItem('sb-session-cache');
    const domain = getCookieDomain();
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${clave}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT; SameSite=Lax${secure}${domain}`;
    for (let i = 0; i < 20; i++) {
      document.cookie = `${clave}.${i}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT; SameSite=Lax${secure}${domain}`;
    }
  } catch {
    /* ignore */
  }
}

/**
 * Copia la sesión rotada (si solo estaba en una de las dos copias) a la otra,
 * para que el SDK (localStorage primero) y el middleware (cookie) lean la misma.
 */
export function adoptarSesionRotada(clave: string, copia: CopiaSesion): void {
  if (typeof window === 'undefined') return;
  try {
    // localStorage siempre en JSON (formato que escribe el SDK).
    if (localStorage.getItem(clave) !== copia.json) {
      localStorage.setItem(clave, copia.json);
    }
  } catch {
    /* ignore */
  }
  try {
    const enCookie = leerCookie(clave, document.cookie);
    // Si la cookie ya tiene la misma sesión (aunque en otro formato), no se toca.
    if (enCookie == null || (aJson(enCookie) ?? enCookie) !== copia.json) {
      // sb-session-cache no es cookie de auth; se escribe igual que el storage.
      const secure = window.location.protocol === 'https:' ? '; Secure' : '';
      const domain = getCookieDomain();
      const encoded = encodeURIComponent(copia.json);
      document.cookie = `${clave}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT; SameSite=Lax${secure}${domain}`;
      for (let i = 0; i < 20; i++) {
        document.cookie = `${clave}.${i}=; path=/; expires=Thu, 01 Jan 1970 00:00:01 GMT; SameSite=Lax${secure}${domain}`;
      }
      if (encoded.length < 3600) {
        document.cookie = `${clave}=${encoded}; path=/; max-age=2592000; SameSite=Lax${secure}${domain}`;
      } else {
        const CHUNK = 3500;
        let offset = 0;
        let idx = 0;
        while (offset < encoded.length) {
          let end = Math.min(offset + CHUNK, encoded.length);
          // No partir una secuencia %XX (igual que el storage de config.ts)
          if (end < encoded.length) {
            if (encoded[end - 2] === '%') end -= 2;
            else if (encoded[end - 1] === '%') end -= 1;
          }
          document.cookie = `${clave}.${idx}=${encoded.substring(offset, end)}; path=/; max-age=2592000; SameSite=Lax${secure}${domain}`;
          offset = end;
          idx++;
        }
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * Decisión del bloque 400 del interceptor de refresh.
 *
 * - Lee el storage compartido AHORA (localStorage + cookie) y, si aún no hay
 *   una sesión rotada, espera un instante breve escuchando `storage` y
 *   releyendo (otra pestaña puede estar guardándola justo después).
 * - Si hay una sesión guardada con OTRO refresh token y vigente → «adoptar».
 * - Si el token enviado es el guardado (token de verdad inválido), o no se
 *   puede saber cuál se envió → «limpiar» + bloqueo de 60 s (protección de
 *   septiembre contra el bucle 400/429).
 */
/**
 * Anti-bucle de la adopción (QA 12-dic-2026). En producción (master con
 * a72bb4db9) el bloque 400 adoptaba sin bloquear, y un 400 con el MISMO token
 * viejo se repetía cada ~2 s: 2.919 «Already Used» y 37.852 429
 * «over_request_rate_limit» desde una IP el 11-dic (18:57–20:32, Bogotá). El
 * límite de Supabase es por IP, así que los 429 cerraban también las demás
 * pestañas y equipos de esa red. Regla: como mucho UNA adopción por ventana;
 * cualquier 400 dentro de la ventana después de adoptar se trata como token
 * inválido (borrar + bloqueo de 60 s, como desde septiembre).
 */
export const VENTANA_ADOPCION_MS = 60_000;
/** La sesión adoptada debe vivir al menos esto (el SDK 2.69.1 renueva 90 s antes de vencer). */
export const VIDA_MINIMA_ADOPCION_MS = 120_000;
// En memoria y en sessionStorage: si el bucle incluye recargas de la página
// (cada recarga reinicia la memoria), la ventana sigue valiendo en esa pestaña.
const CLAVE_ADOPCION = 'sb-adopcion-400-ms';
let ultimaAdopcionMemoria = 0;
function ultimaAdopcion(): number {
  let guardada = 0;
  try {
    guardada = Number(typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(CLAVE_ADOPCION) : 0) || 0;
  } catch {
    /* sin sessionStorage */
  }
  return Math.max(ultimaAdopcionMemoria, guardada);
}
function marcarAdopcion(ms: number): void {
  ultimaAdopcionMemoria = ms;
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(CLAVE_ADOPCION, String(ms));
  } catch {
    /* sin sessionStorage */
  }
}
/** Solo para tests. */
export function reiniciarAntiBucleAdopcion(): void {
  ultimaAdopcionMemoria = 0;
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(CLAVE_ADOPCION);
  } catch {
    /* ignore */
  }
}

export async function decidirRefresh400(
  clave: string,
  cuerpoPeticion: unknown,
  bloquear: () => void,
  opciones: OpcionesDecision = {},
): Promise<DecisionRefresh400> {
  const ahora = Date.now();
  const ultima = ultimaAdopcion();
  const adopcionReciente = ultima > 0 && ahora - ultima < VENTANA_ADOPCION_MS;
  const enviado = refreshTokenEnviado(cuerpoPeticion);
  let copia: CopiaSesion | null = null;
  if (!adopcionReciente) {
    try {
      copia = await esperarSesionMasNueva(clave, enviado, opciones);
    } catch {
      copia = null;
    }
  }
  if (copia && expira(copia.sesion) * 1000 - Date.now() > VIDA_MINIMA_ADOPCION_MS) {
    marcarAdopcion(Date.now());
    adoptarSesionRotada(clave, copia);
    return { accion: 'adoptar', copia };
  }
  bloquear();
  limpiarSesionGuardada(clave);
  return { accion: 'limpiar', copia: null };
}

/**
 * Respuesta 200 sintética de `POST /auth/v1/token?grant_type=refresh_token` con
 * una sesión ya guardada (la rotada por otra pestaña u otro refresh).
 *
 * Por qué NO basta con no borrar el storage (QA Soporte 8-dic): el SDK fijado
 * en el lock (`@supabase/auth-js` 2.69.1) llama a `_removeSession()` ante
 * CUALQUIER 400 no reintentable del refresh, y eso borra la sesión guardada y
 * emite SIGNED_OUT aunque el interceptor ya hubiera adoptado la rotada. Con un
 * 200 el SDK guarda la sesión adoptada y emite TOKEN_REFRESHED.
 */
export function respuestaDeSesion(sesion: SesionGuardada, ahoraMs: number = Date.now()): Response {
  const ahoraSeg = Math.floor(ahoraMs / 1000);
  const expiresAt = typeof sesion.expires_at === 'number' ? sesion.expires_at : ahoraSeg + 3600;
  const cuerpo = {
    token_type: 'bearer',
    ...sesion,
    expires_at: expiresAt,
    // El SDK recalcula expires_at desde expires_in: que coincida con lo que queda de vida.
    expires_in: Math.max(expiresAt - ahoraSeg, 1),
  };
  return new Response(JSON.stringify(cuerpo), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'X-Sesion-Adoptada': 'true' },
  });
}

export interface ResultadoRefresh400 {
  /** La respuesta que debe ver el SDK: la 400 original o la 200 sintética. */
  respuesta: Response;
  decision: DecisionRefresh400;
}

/**
 * Bloque del 400 del interceptor de refresh, completo:
 * - Hay sesión rotada guardada con otro token → se adopta y el SDK recibe una
 *   200 sintética con ESA sesión (no llama a `_removeSession`).
 * - El token enviado es el guardado (token de verdad inválido) → se borra la
 *   sesión, se bloquea 60 s (`bloquear`) y el SDK recibe el 400 original.
 */
export async function resolverRefresh400(
  respuesta: Response,
  cuerpoPeticion: unknown,
  clave: string,
  bloquear: () => void,
  opciones: OpcionesDecision = {},
): Promise<ResultadoRefresh400> {
  const decision = await decidirRefresh400(clave, cuerpoPeticion, bloquear, opciones);
  if (decision.accion === 'adoptar' && decision.copia) {
    return { respuesta: respuestaDeSesion(decision.copia.sesion), decision };
  }
  return { respuesta, decision };
}
