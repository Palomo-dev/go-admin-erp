/**
 * Errores de falta de permiso de Postgres/Supabase en Finanzas.
 *
 * Las RPC de Finanzas y Contabilidad rechazan a quien no tiene el permiso con
 * `errcode = '42501'` y un mensaje `sin_permiso` / `SIN_PERMISO` (p. ej.
 * `fn_plan_saldos`, `fn_salud_contable`). PostgREST también responde 42501 con
 * «permission denied» cuando RLS o un GRANT niegan la operación. En esos casos
 * la pantalla debe decir que falta el permiso, no «Revisa tu conexión».
 */

export const MENSAJE_SIN_PERMISO_VER = 'No tienes permiso para ver esta sección';

interface ErrorParecido {
  code?: unknown;
  status?: unknown;
  message?: unknown;
  details?: unknown;
  detail?: unknown;
  hint?: unknown;
  error?: unknown;
  cause?: unknown;
}

const PATRON_SIN_PERMISO = /sin[_\s-]?permiso|permission denied|insufficient[_\s]privilege|\b42501\b/i;

function texto(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v && typeof v === 'object') {
    try {
      return JSON.stringify(v);
    } catch {
      return '';
    }
  }
  return '';
}

function esSinPermisoPlano(e: ErrorParecido): boolean {
  if (String(e.code ?? '') === '42501') return true;
  if (e.status === 403 || e.code === 403) return true;
  return [e.message, e.details, e.detail, e.hint].some((v) => PATRON_SIN_PERMISO.test(texto(v)));
}

/**
 * `true` si el error es de falta de permiso: código `42501`, respuesta 403, o
 * mensaje/detalle/hint con `SIN_PERMISO`, `sin_permiso`, `permission denied` o
 * `42501`. Acepta el objeto de error de supabase-js, un `Error`, una cadena o
 * un error envuelto (`cause` / `error`).
 */
export function esErrorSinPermiso(error: unknown, profundidad = 0): boolean {
  if (error == null || profundidad > 3) return false;
  if (typeof error === 'string') return PATRON_SIN_PERMISO.test(error);
  if (typeof error !== 'object') return false;
  const e = error as ErrorParecido;
  if (esSinPermisoPlano(e)) return true;
  if (e.cause != null && esErrorSinPermiso(e.cause, profundidad + 1)) return true;
  if (e.error != null && e.error !== error && esErrorSinPermiso(e.error, profundidad + 1)) return true;
  return false;
}

/**
 * ¿Se muestran en la pantalla los botones de crear/editar de Finanzas?
 * Hace falta `finance.create` Y poder leer la pantalla (`finance.view`):
 * quien puede crear pero no ver no debe ver «+ Nueva cuenta» ni similares en
 * una pantalla que no puede leer, tampoco cuando la carga terminó en falta de
 * permiso.
 */
export function puedeCrearEnPantallaFinanzas(p: {
  crear: boolean;
  ver: boolean;
  cargando?: boolean;
  pantallaSinPermiso?: boolean;
}): boolean {
  if (!p.crear || !p.ver) return false;
  if (p.pantallaSinPermiso) return false;
  return true;
}

/**
 * ¿Ocultar un botón de crear que antes se mostraba a todo el mundo (p. ej.
 * «Nuevo asiento» del inicio de Contabilidad)? Solo cuando se sabe que la
 * persona tiene `finance.create` y no tiene `finance.view`. Si los permisos no
 * se pudieron leer, el hook los deja todos en `false` y no se oculta nada que
 * antes se veía.
 */
export function ocultarCrearSinLectura(p: { crear: boolean; ver: boolean; cargando: boolean }): boolean {
  return !p.cargando && p.crear && !p.ver;
}
