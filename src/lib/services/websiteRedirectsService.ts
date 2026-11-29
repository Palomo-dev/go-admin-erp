import { supabase } from '@/lib/supabase/config';

/**
 * Redirecciones del sitio público (`website_redirects`): una URL vieja de la tienda
 * (`/categorias/slug-viejo`) responde con redirección permanente a una vigente
 * (`/categorias/slug-nuevo`). Sin fila, la tienda muestra su página 404 en español.
 *
 * El sitio (goadmin-websites) solo LEE; la edición vive aquí. Rutas sin host ni prefijo de
 * sede, siempre internas de la misma tienda. `branch_id` nulo = todas las sedes.
 *
 * Mientras la migración no esté aplicada, la tabla no existe: `disponible: false` y la UI lo
 * explica en vez de fallar.
 */

export interface RedireccionSitio {
  id: string;
  from_path: string;
  to_path: string;
  branch_id: number | null;
  is_active: boolean;
}

export class ErrorRedireccion extends Error {
  sinTabla: boolean;
  sinPermiso: boolean;
  constructor(error: { message?: string; code?: string }) {
    const mensaje = error.message ?? '';
    const sinTabla =
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      (/website_redirects/.test(mensaje) && /does not exist|schema cache/.test(mensaje));
    const sinPermiso = error.code === '42501';
    super(
      sinTabla
        ? 'Las redirecciones de la tienda aún no están activadas en la base de datos.'
        : sinPermiso
          ? 'No tienes permiso para editar las redirecciones de la tienda.'
          : error.message || 'No se pudo guardar la redirección.',
    );
    this.name = 'ErrorRedireccion';
    this.sinTabla = sinTabla;
    this.sinPermiso = sinPermiso;
  }
}

/** `/categorias/x/` → `/categorias/x`; sin query, ancla ni barras repetidas. */
export function normalizarRutaTienda(ruta: string): string {
  let r = (ruta ?? '').trim();
  const corte = r.search(/[?#]/);
  if (corte >= 0) r = r.slice(0, corte);
  if (!r.startsWith('/')) r = `/${r}`;
  r = r.replace(/\/{2,}/g, '/');
  if (r.length > 1) r = r.replace(/\/+$/, '');
  return r;
}

/** Ruta de la tienda para una categoría. */
export function rutaCategoriaTienda(slug: string): string {
  return normalizarRutaTienda(`/categorias/${slug}`);
}

/** Solo rutas internas de la misma tienda (nunca `https://…` ni `//host`) y distintas del origen. */
export function destinoValido(fromPath: string, toPath: string): boolean {
  const t = (toPath ?? '').trim();
  if (!t.startsWith('/') || t.startsWith('//') || t.startsWith('/\\') || /\s/.test(t)) return false;
  return normalizarRutaTienda(t) !== normalizarRutaTienda(fromPath);
}

/** Redirección general (todas las sedes) de una ruta, o null. `disponible: false` sin tabla. */
export async function obtenerRedireccion(
  organizationId: number,
  fromPath: string,
): Promise<{ disponible: boolean; redireccion: RedireccionSitio | null }> {
  const { data, error } = await (supabase as any)
    .from('website_redirects')
    .select('id, from_path, to_path, branch_id, is_active')
    .eq('organization_id', organizationId)
    .eq('from_path', normalizarRutaTienda(fromPath))
    .is('branch_id', null)
    .maybeSingle();
  if (error) {
    const e = new ErrorRedireccion(error);
    if (e.sinTabla) return { disponible: false, redireccion: null };
    throw e;
  }
  return { disponible: true, redireccion: (data as RedireccionSitio | null) ?? null };
}

/** Crea o actualiza la redirección general de `fromPath` (activa). */
export async function guardarRedireccion(organizationId: number, fromPath: string, toPath: string): Promise<void> {
  const desde = normalizarRutaTienda(fromPath);
  if (!destinoValido(desde, toPath)) throw new ErrorRedireccion({ message: 'El destino debe ser otra página de la misma tienda.' });
  const actual = await obtenerRedireccion(organizationId, desde);
  if (!actual.disponible) throw new ErrorRedireccion({ code: 'PGRST205' });
  const fila = { to_path: toPath.trim(), is_active: true };
  const { error } = actual.redireccion
    ? await (supabase as any).from('website_redirects').update(fila).eq('id', actual.redireccion.id).eq('organization_id', organizationId)
    : await (supabase as any).from('website_redirects').insert({ organization_id: organizationId, branch_id: null, from_path: desde, ...fila });
  if (error) throw new ErrorRedireccion(error);
}

/** Quita la redirección general de `fromPath`: la URL vuelve a mostrar el 404 de la tienda. */
export async function quitarRedireccion(organizationId: number, fromPath: string): Promise<void> {
  const { error } = await (supabase as any)
    .from('website_redirects')
    .delete()
    .eq('organization_id', organizationId)
    .eq('from_path', normalizarRutaTienda(fromPath))
    .is('branch_id', null);
  if (error) throw new ErrorRedireccion(error);
}
