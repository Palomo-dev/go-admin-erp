// auth-manager.ts - Gestor centralizado de autenticación para reducir solicitudes de tokens
import { supabase } from './config';
import { describeError } from '@/lib/utils/errorMessage';

/**
 * Tiempo máximo para hablar con Supabase Auth.
 * Sin esto, si la base está intermitente (`upstream connect error ... connection
 * timeout`) la promesa de `getSession()` no se resuelve NUNCA: el proveedor de
 * sesión se queda en `loading` y toda la app gira para siempre sin ningún error.
 */
const AUTH_CALL_TIMEOUT_MS = 12_000;

/** Rechaza si `promise` no se resuelve dentro de `ms`. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} superó los ${Math.round(ms / 1000)} s sin responder`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Limpia tokens JWT corruptos o inválidos del almacenamiento
 */
const clearCorruptedTokens = () => {
  try {
    if (typeof window !== 'undefined') {
      // Limpiar localStorage
      const keysToRemove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('sb-') || key.includes('auth-token'))) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach(key => localStorage.removeItem(key));
      
      // Limpiar cookies de Supabase
      const cookies = document.cookie.split(';');
      cookies.forEach(cookie => {
        const [name] = cookie.trim().split('=');
        if (name && (name.startsWith('sb-') || name.includes('auth-token'))) {
          document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;`;
        }
      });
      
      console.log('🧹 Tokens JWT corruptos limpiados del almacenamiento');
    }
  } catch (error) {
    console.error('Error al limpiar tokens corruptos:', error);
  }
};

/**
 * Verifica si un error es relacionado con JWT inválido
 */
const isJWTError = (error: any): boolean => {
  const errorMessage = error?.message || error?.toString() || '';
  return errorMessage.includes('InvalidJWTToken') || 
         errorMessage.includes('Invalid JWT') ||
         errorMessage.includes('JWT') ||
         errorMessage.includes('exp');
};

// Almacena la última vez que se verificó la sesión para evitar verificaciones frecuentes
let lastSessionCheck = 0;
// Tiempo mínimo entre verificaciones (8 horas en ms para JWT expiry de 24h)
const MIN_CHECK_INTERVAL = 8 * 60 * 60 * 1000; // 8 horas
// Tiempo adicional para evitar que expiren los tokens (2 horas antes del expiry)
const REFRESH_BEFORE_EXPIRY = 2 * 60 * 60 * 1000; // 2 horas
// Tiempo de espera para debounce (5 segundos)
const DEBOUNCE_TIMEOUT = 5000;

// Verificamos también si hay una sesión guardada en localStorage para evitar llamadas iniciales
let cachedSession: any = null;
let sessionCheckPromise: Promise<any> | null = null;

try {
  if (typeof window !== 'undefined') {
    const sessionStr = localStorage.getItem('sb-session-cache');
    if (sessionStr) {
      const localStorageSession = JSON.parse(sessionStr);
      // Verificar si la sesión almacenada en localStorage aún es válida
      if (localStorageSession?.expires_at) {
        const expiryTime = localStorageSession.expires_at * 1000;
        if (expiryTime < Date.now()) {
          // La sesión expiró, limpiar
          localStorage.removeItem('sb-session-cache');
        } else {
          // La sesión es válida, usarla como caché inicial
          cachedSession = localStorageSession;
        }
      }
    }
  }
} catch (e) {
  console.warn('Error al leer sesión de localStorage:', e);
}

// Para mejorar debounce y deduplicación
let debounceTimer: NodeJS.Timeout | null = null;

/**
 * Obtiene la sesión actual del usuario de manera optimizada.
 * Utiliza caché en memoria y localStorage para reducir llamadas a Supabase.
 * Implementa mecanismos de debounce y deduplicación para minimizar peticiones.
 */
export const getOptimizedSession = async () => {
  const now = Date.now();
  
  // Deduplicación: Si hay una promesa en curso, esperar a que termine para evitar llamadas paralelas
  if (sessionCheckPromise) {
    return sessionCheckPromise;
  }
  
  // Mejora del caché: Si ya tenemos una sesión en caché y no ha pasado el tiempo mínimo, usarla
  if (cachedSession && (now - lastSessionCheck < MIN_CHECK_INTERVAL)) {
    const expiresAt = (cachedSession.expires_at || 0) * 1000;
    
    // Si la sesión ya expiró, invalidar caché y forzar refresh real
    if (expiresAt <= now) {
      console.log('⏰ [AUTH] Sesión cacheada expirada, forzando refresh...');
      cachedSession = null;
      lastSessionCheck = 0;
      // No retornar, continuar al bloque de verificación con Supabase
    } else {
      // Sesión válida: verificar si está próxima a expirar y refrescarla
      if (expiresAt - now < REFRESH_BEFORE_EXPIRY) {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          refreshSessionToken();
        }, DEBOUNCE_TIMEOUT);
      }
      return { session: cachedSession, error: null };
    }
  }
  
  // Crear una nueva promesa para obtener la sesión
  sessionCheckPromise = new Promise(async (resolve) => {
    try {
      // Verificación más completa para reducir llamadas innecesarias
      const hasSupabaseCookie = typeof document !== 'undefined' && 
        document.cookie.split(';').some(c => c.trim().startsWith('sb-'));
      const hasLocalStorageSession = typeof localStorage !== 'undefined' && 
        localStorage.getItem('sb-session-cache') !== null;
        
      if (!hasSupabaseCookie && !hasLocalStorageSession) {
        resolve({ session: null, error: null });
        return;
      }

      // Si llegamos aquí, necesitamos verificar con Supabase
      const { data, error } = await withTimeout(
        supabase.auth.getSession(),
        AUTH_CALL_TIMEOUT_MS,
        'supabase.auth.getSession()'
      );
      
      // Actualizar caché y timestamp solo si la operación fue exitosa
      if (!error && data.session) {
        cachedSession = data.session;
        lastSessionCheck = now;
        
        // Guardar en localStorage para persistencia entre recargas
        try {
          localStorage.setItem('sb-session-cache', JSON.stringify(data.session));
        } catch (e) {
          console.warn('Error al guardar sesión en localStorage:', e);
        }
      } else if (!data.session) {
        // Limpiar caché si no hay sesión
        cachedSession = null;
        localStorage.removeItem('sb-session-cache');
      }
      
      resolve({ session: data.session, error });
    } catch (e) {
      console.error(`Error al obtener sesión: ${describeError(e)}`, e);

      // Verificar si es un error JWT y limpiar tokens corruptos
      if (isJWTError(e)) {
        console.warn('🚨 Error JWT detectado, limpiando tokens corruptos...');
        clearCorruptedTokens();
        cachedSession = null;
        lastSessionCheck = 0;

        // Intentar obtener sesión nuevamente después de limpiar
        try {
          const { data: retryData, error: retryError } = await withTimeout(
            supabase.auth.getSession(),
            AUTH_CALL_TIMEOUT_MS,
            'supabase.auth.getSession() (reintento)'
          );
          resolve({ session: retryData?.session || null, error: retryError });
        } catch (retryE) {
          console.error(`Error en reintento después de limpiar tokens: ${describeError(retryE)}`, retryE);
          resolve({ session: null, error: retryE });
        }
      } else {
        // Timeout de red o base intermitente: si tenemos una sesión válida
        // en localStorage, usarla como fallback para no bloquear al usuario.
        // La próxima llamada a getOptimizedSession() re-verificará con Supabase.
        const errMsg = describeError(e);
        const isTimeout = errMsg.includes('superó los') || errMsg.includes('AbortError');
        if (isTimeout && typeof window !== 'undefined') {
          try {
            const lsStr = localStorage.getItem('sb-session-cache');
            if (lsStr) {
              const lsSession = JSON.parse(lsStr);
              if (lsSession?.expires_at && lsSession.expires_at * 1000 > Date.now()) {
                console.warn('⏱️ [AUTH] Timeout de getSession(), usando sesión de localStorage como fallback');
                cachedSession = lsSession;
                lastSessionCheck = Date.now();
                resolve({ session: lsSession, error: null });
                return;
              }
            }
          } catch (lsErr) {
            console.warn('Error al leer sesión de localStorage en fallback de timeout:', lsErr);
          }
        }
        resolve({ session: null, error: e });
      }
    }
  });

  // OJO: no liberar la promesa dentro del executor. Si el cuerpo se resuelve
  // de forma síncrona (caso "no hay cookie ni localStorage"), el `finally` se
  // ejecutaba ANTES de esta asignación y dejaba cacheada para siempre una
  // promesa ya resuelta con `{ session: null }`: tras iniciar sesión, todas las
  // llamadas seguían devolviendo "sin sesión".
  const inFlight = sessionCheckPromise;
  void inFlight.finally(() => {
    if (sessionCheckPromise === inFlight) sessionCheckPromise = null;
  });

  return inFlight;
};

/**
 * Refresca manualmente el token de sesión cuando sea necesario
 * en lugar de depender de la renovación automática
 */
// Timestamp del último fallo de refresh con token inválido.
// Si el refresh token es inválido, no reintentar por 60 segundos para evitar
// bucles infinitos que causan 429 (rate limiting) en Supabase Auth.
let lastRefreshFailure = 0;
const REFRESH_FAILURE_COOLDOWN = 60_000; // 60 segundos

// Mejora 2 (7-dic-2026): el flag «refrescando» vivía en sessionStorage, que
// sobrevive a una recarga. Si la página se recargaba a mitad de una renovación,
// quedaba en 'true' y refreshSessionToken() devolvía la caché en memoria (vacía
// tras la recarga) sin intentar renovar. Ahora es solo memoria con marca de
// tiempo: se pierde al recargar y caduca solo si una renovación se cuelga.
let refrescandoDesde = 0;
const REFRESCANDO_MAX_MS = 30_000;
const estaRefrescando = () => refrescandoDesde > 0 && Date.now() - refrescandoDesde < REFRESCANDO_MAX_MS;

export const refreshSessionToken = async () => {
  // Usar un flag para evitar múltiples refrescos simultáneos
  if (estaRefrescando()) {
    return { session: cachedSession, error: null };
  }

  // Si el último refresh falló por token inválido hace menos de 60s, no reintentar.
  // Esto previene el bucle infinito: refresh falla → onAuthStateChange → refresh → ...
  if (lastRefreshFailure > 0 && Date.now() - lastRefreshFailure < REFRESH_FAILURE_COOLDOWN) {
    return { session: null, error: 'Refresh token inválido, esperando cooldown' };
  }

  try {
    refrescandoDesde = Date.now();

    // Llamar directamente a refreshSession de Supabase
    // Esto usa el refresh_token almacenado, que es válido incluso si el access_token ya expiró
    console.log('🔄 [AUTH] Refrescando sesión con Supabase...');
    const { data, error } = await supabase.auth.refreshSession();

    if (data?.session) {
      // Refresh exitoso — resetear el cooldown de fallos
      lastRefreshFailure = 0;

      // Actualizar caché con la nueva sesión
      cachedSession = data.session;
      lastSessionCheck = Date.now();

      // Guardar en localStorage para persistencia entre recargas
      try {
        localStorage.setItem('sb-session-cache', JSON.stringify(data.session));
      } catch (e) {
        console.warn('Error al guardar sesión refrescada en localStorage:', e);
      }

      console.log('✅ [AUTH] Sesión refrescada exitosamente, expira:', new Date((data.session.expires_at || 0) * 1000).toLocaleString());
      refrescandoDesde = 0;
      return { session: data.session, error: null };
    }

    // Si el refresh falló, intentar getSession() antes de rendirse
    // El refresh_token puede haberse rotado pero la sesión aún ser válida
    console.warn('⚠️ [AUTH] refreshSession no retornó sesión:', error?.message);

    // Si el error es "Invalid Refresh Token" o "Refresh Token Not Found",
    // marcar el cooldown para evitar reintentos que causan 429
    if (error?.message?.includes('Invalid Refresh Token') ||
        error?.message?.includes('Refresh Token Not Found') ||
        error?.message?.includes('Too Many Requests')) {
      lastRefreshFailure = Date.now();
      console.warn(`⏸️ [AUTH] Refresh token inválido, cooldown de ${REFRESH_FAILURE_COOLDOWN / 1000}s activado`);
    }

    const { data: fallbackData } = await supabase.auth.getSession();
    if (fallbackData?.session) {
      cachedSession = fallbackData.session;
      lastSessionCheck = Date.now();
      console.log('✅ [AUTH] Sesión recuperada via getSession() tras refresh fallido');
      refrescandoDesde = 0;
      return { session: fallbackData.session, error: null };
    }

    // Si tampoco hay sesión via getSession(), limpiar caché
    cachedSession = null;
    lastSessionCheck = 0;
    refrescandoDesde = 0;
    return { session: null, error: error || 'No se pudo refrescar la sesión' };
  } catch (e) {
    console.error('Error al refrescar token:', e);
    lastRefreshFailure = Date.now();
    refrescandoDesde = 0;
    return { session: null, error: e };
  }
};

/**
 * Limpia la caché de sesión, útil al cerrar sesión
 */
export const clearSessionCache = async () => {
  cachedSession = null;
  lastSessionCheck = 0;
  lastHealthCheck = 0;
  
  // Limpiar timers para evitar ejecuciones pendientes
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  
  // Limpiar almacenamiento
  localStorage.removeItem('sb-session-cache');
  sessionStorage.removeItem('sb-refreshing-token');
  sessionStorage.removeItem('last-activity-time');
  
  // Cerrar sesión de Supabase para invalidar tokens en el servidor
  try {
    await supabase.auth.signOut();
    console.log('🔐 Sesión de Supabase cerrada correctamente');
  } catch (error) {
    console.error('Error al cerrar sesión de Supabase:', error);
  }
  
  // Limpiar cookies de autenticación
  clearCorruptedTokens();
};

/**
 * Comprueba si el usuario está autenticado de manera optimizada
 */
/**
 * Comprueba si el usuario está autenticado de manera optimizada
 * Intenta usar caché en todas las capas antes de hacer llamadas a Supabase
 * Optimizado para reducir verificaciones innecesarias
 */
export const isAuthenticated = async () => {
  // Verificar caché en memoria primero (la opción más rápida)
  if (cachedSession) {
    const expiresAt = (cachedSession.expires_at || 0) * 1000;
    if (expiresAt > Date.now()) {
      return { isAuthenticated: true, session: cachedSession, error: null };
    }
  }
  
  // Comprobar si hay cookies de sesión
  const hasSessionCookies = typeof document !== 'undefined' && 
    document.cookie.split(';').some(c => c.trim().startsWith('sb-'));
  
  // Si no hay cookies, verificar rápidamente el localStorage
  if (!hasSessionCookies) {
    const sessionStr = typeof localStorage !== 'undefined' ? localStorage.getItem('sb-session-cache') : null;
    if (!sessionStr) {
      // No hay indicios de sesión en ningún lado
      return { isAuthenticated: false, session: null, error: null };
    }
    
    try {
      // Verificar si la sesión en localStorage aún es válida antes de hacer una llamada
      const localSession = JSON.parse(sessionStr);
      if (localSession && localSession.expires_at) {
        const expiryTime = localSession.expires_at * 1000;
        if (expiryTime > Date.now()) {
          // Actualizar caché en memoria
          cachedSession = localSession;
          lastSessionCheck = Date.now() - (MIN_CHECK_INTERVAL / 2); // Forzar una verificación pronto pero no inmediatamente
          return { isAuthenticated: true, session: localSession, error: null };
        }
      }
    } catch (e) {
      console.warn('Error al leer sesión de localStorage:', e);
    }
  }
  
  // Si hay indicios de sesión, verificar con el método optimizado
  const { session, error } = await getOptimizedSession();
  return { isAuthenticated: !!session, session, error };
};

// Almacena la última verificación de salud para reducir llamadas innecesarias
let lastHealthCheck = 0;
const HEALTH_CHECK_INTERVAL = 8 * 60 * 60 * 1000; // 8 horas entre verificaciones de salud (proporcional a JWT expiry de 24h)

/**
 * Realiza una verificación de salud optimizada
 * Reduce la frecuencia de las verificaciones a una vez cada 30 minutos
 */
export const performHealthCheck = async () => {
  const now = Date.now();
  
  // Solo realizar la verificación si ha pasado el intervalo mínimo
  if (now - lastHealthCheck < HEALTH_CHECK_INTERVAL) {
    return { success: true, fromCache: true };
  }
  
  try {
    // Realizar verificación de sesión como parte del health check
    const { session } = await getOptimizedSession();
    lastHealthCheck = now;
    
    // Devolver éxito o fracaso basado en la sesión
    return { 
      success: !!session, 
      fromCache: false, 
      timestamp: now 
    };
  } catch (e) {
    console.error('Error en health check:', e);
    return { success: false, error: e, fromCache: false };
  }
};

/**
 * Hook personalizado para inicializar la sesión en páginas cliente
 * Llámalo una vez en el componente raíz de la aplicación
 */
export const initializeAuthState = () => {
  // Verificar sesión en caché al iniciar la aplicación
  setTimeout(() => {
    getOptimizedSession().then(({ session }) => {
      // Si encontramos sesión, programar un refresh si es necesario
      if (session) {
        const expiresAt = (session.expires_at || 0) * 1000;
        if (expiresAt - Date.now() < REFRESH_BEFORE_EXPIRY) {
          refreshSessionToken();
        }
        
        // Realizar verificación de salud inicial pero con una demora para no bloquear el renderizado
        setTimeout(() => {
          performHealthCheck();
        }, 5000);
      }
    });
  }, 0);
};
