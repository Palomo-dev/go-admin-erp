/**
 * Servidor de «Ventas › Carritos» (Figma 3353:212911): lo que comparten las tres rutas de
 * `/api/pos/carritos`.
 *
 * - Acceso: el MISMO que Pedidos online. La página vive en el módulo Ventas (código `pos`): módulo
 *   activo en el plan, cargo con acceso y página no oculta. Se resuelve aquí con
 *   `resolverAccesoModulo` (la regla del middleware), nunca por el nombre de un rol ni con datos
 *   del cliente. Los datos, además, pasan por la RLS de `carts` (miembros de la organización).
 * - Tienda: «activa» si alguna sede está publicada en la web o ya hay carritos; el filtro de
 *   sucursal solo se ofrece con más de una sede publicada.
 */
import { NextResponse } from 'next/server';
import type { ServerOrgContext } from '@/lib/utils/orgContext';
import { resolverAccesoModulo } from '@/lib/organizacion/accesoModulo.server';
import { urlPublicaOrg } from '@/lib/website/urlPublicaOrg.server';
import { ESTADOS_CARRITO, PASOS_LISTA, RUTA_CARRITOS, type EstadoCarrito, type OpcionesListado, type PasoLista } from '@/lib/services/carritosService';

export const SIN_CACHE = { 'Cache-Control': 'private, no-store' } as const;

/** 403 si la sesión no puede usar la página (módulo, cargo o página oculta); null si puede. */
export async function sinAccesoCarritos(ctx: ServerOrgContext, ruta: string): Promise<NextResponse | null> {
  const acceso = await resolverAccesoModulo(ctx, RUTA_CARRITOS);
  if (!acceso.causa) return null;
  console.warn(`[${ruta}] sin acceso`, { organizationId: ctx.organizationId, userId: ctx.userId, causa: acceso.causa });
  return NextResponse.json({ error: 'Sin acceso a Carritos', codigo: 'sin_permiso' }, { status: 403, headers: SIN_CACHE });
}

function lista<T extends string>(valor: string | null, permitidos: readonly T[]): T[] {
  if (!valor) return [];
  return [...new Set(valor.split(',').map((v) => v.trim()))].filter((v): v is T => (permitidos as readonly string[]).includes(v));
}

function instante(valor: string | null): string | null {
  if (!valor) return null;
  const t = Date.parse(valor);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function entero(valor: string | null): number | null {
  const n = Number(valor);
  return valor && Number.isInteger(n) && n > 0 ? n : null;
}

/** Puro. Query de `GET /api/pos/carritos` → opciones del listado (lista blanca). */
export function opcionesDeQuery(url: URL): OpcionesListado {
  const q = url.searchParams;
  const contacto = q.get('contacto');
  return {
    estados: lista<EstadoCarrito>(q.get('estado'), ESTADOS_CARRITO),
    pasos: lista<PasoLista>(q.get('paso'), PASOS_LISTA),
    desde: instante(q.get('desde')),
    hasta: instante(q.get('hasta')),
    sucursalId: entero(q.get('sucursal')),
    contacto: contacto === 'si' ? true : contacto === 'no' ? false : null,
    busqueda: (q.get('q') ?? '').trim().slice(0, 80) || null,
    pagina: entero(q.get('pagina')) ?? 1,
    porPagina: entero(q.get('porPagina')) ?? undefined,
  };
}

export interface TiendaCarritos {
  activa: boolean;
  url: string | null;
  /** Sedes publicadas en la web (el filtro de sucursal solo aparece con más de una). */
  sedes: { id: number; nombre: string }[];
  /** Ya hubo algún carrito (sin ninguno, la lista muestra «Aún no hay carritos»). */
  hayCarritos: boolean;
}

export async function tiendaDeCarritos(ctx: ServerOrgContext): Promise<TiendaCarritos> {
  const [sedesR, carritosR, url] = await Promise.all([
    ctx.supabase
      .from('branches')
      .select('id, name, is_active, is_main')
      .eq('organization_id', ctx.organizationId)
      .eq('is_web_published', true)
      .order('is_main', { ascending: false })
      .order('name', { ascending: true }),
    ctx.supabase.from('carts').select('id').eq('organization_id', ctx.organizationId).eq('source', 'website').limit(1),
    urlPublicaOrg(ctx.supabase, ctx.organizationId).catch(() => null),
  ]);
  const sedes = ((sedesR.data ?? []) as { id: number; name: string | null; is_active: boolean | null }[])
    .filter((s) => s.is_active !== false)
    .map((s) => ({ id: s.id, nombre: s.name ?? `#${s.id}` }));
  const hayCarritos = ((carritosR.data ?? []) as unknown[]).length > 0;
  return { activa: sedes.length > 0 || hayCarritos, url, sedes, hayCarritos };
}
