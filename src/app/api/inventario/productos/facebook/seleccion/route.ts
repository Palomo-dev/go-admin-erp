import {
  guardarModoSeleccionFeed,
  guardarSeleccionFeed,
  ProductosAjenosError,
  SeleccionNoDisponibleError,
  type AccionSeleccionFeed,
} from '@/lib/services/facebookFeedService';
import { esModoSeleccion } from '@/lib/services/facebookCatalog/seleccionFeed';
import { puedeGestionarFeedMeta } from '@/lib/services/productosPermisos';
import { jsonError, readOrgBody, withOrg } from '@/lib/utils/orgContext';

/**
 * POST /api/inventario/productos/facebook/seleccion
 * Body:
 *   - `{ accion: 'modo', modo: 'todos_menos_excluidos' | 'solo_seleccionados' }`
 *   - `{ accion: 'incluir' | 'excluir' | 'restablecer', productIds: number[] }`
 *   - `{ accion: 'restablecer', todos: true }` (quita todas las marcas del modo vigente)
 *
 * Qué productos entran al feed de Meta. La organización sale de la sesión
 * (`withOrg`); una organización distinta en el body es 403. Exige el mismo permiso
 * que regenerar el token o cambiar la moneda del feed. Los ids que no sean de la
 * organización se rechazan (403) y no se escribe nada.
 *
 * Solo escribe en `product_feed_selections` y, para el modo, en
 * `organization_preferences.settings`: nunca cambia el producto ni la tienda web.
 * Si la migración no está aplicada responde 409 `SELECCION_NO_DISPONIBLE`.
 */
const MAX_IDS = 20000;

export const POST = withOrg(async (ctx, request) => {
  const body = await readOrgBody<{ accion?: unknown; modo?: unknown; productIds?: unknown; todos?: unknown }>(ctx, request, {
    route: 'inventario/productos/facebook/seleccion',
  });
  if (!(await puedeGestionarFeedMeta(ctx))) return jsonError(403, 'FORBIDDEN', 'No tienes permiso para gestionar el feed de Meta');

  try {
    if (body.accion === 'modo') {
      if (!esModoSeleccion(body.modo)) return jsonError(400, 'INVALID_MODE', 'Modo de selección no válido');
      return Response.json({ success: true, ...(await guardarModoSeleccionFeed(ctx.organizationId, body.modo)) });
    }

    const accion = body.accion;
    if (accion !== 'incluir' && accion !== 'excluir' && accion !== 'restablecer') {
      return jsonError(400, 'INVALID_ACTION', 'Acción no válida');
    }
    const todos = accion === 'restablecer' && body.todos === true;
    const ids = Array.isArray(body.productIds) ? body.productIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0) : [];
    if (!todos && ids.length === 0) return jsonError(400, 'NO_PRODUCTS', 'No hay productos para marcar');
    if (ids.length > MAX_IDS) return jsonError(400, 'TOO_MANY', `Como máximo ${MAX_IDS} productos por vez`);

    const r = await guardarSeleccionFeed(ctx.organizationId, accion as AccionSeleccionFeed, ids, { todos, userId: ctx.userId });
    return Response.json({ success: true, ...r });
  } catch (error) {
    if (error instanceof SeleccionNoDisponibleError) return jsonError(409, error.code, error.message);
    if (error instanceof ProductosAjenosError) return jsonError(403, 'FOREIGN_PRODUCTS', error.message);
    console.error('[inventario/productos/facebook/seleccion]', error);
    return jsonError(500, 'INTERNAL', 'No se pudo guardar la selección del feed');
  }
});
