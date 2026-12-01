/**
 * GET /api/pos/carritos/[id] — la hoja de un carrito (Figma 3353:212911): productos, recorrido,
 * visita de la analítica de la tienda y el recordatorio «Tu carrito te espera». Organización de la
 * sesión, acceso igual que Pedidos online, lectura con RLS. Celular y correo enmascarados.
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { detalleCarrito } from '@/lib/services/carritosService';
import { SIN_CACHE, sinAccesoCarritos } from '@/lib/pos/carritos/carritosServidor';

export const dynamic = 'force-dynamic';

const PATRON_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withOrg(async (ctx, _req, routeParams) => {
  const params = routeParams ? await routeParams.params : {};
  const id = typeof params.id === 'string' ? params.id : '';
  if (!PATRON_UUID.test(id)) return NextResponse.json({ error: 'Carrito no válido', codigo: 'id' }, { status: 400, headers: SIN_CACHE });
  const bloqueo = await sinAccesoCarritos(ctx, 'pos/carritos/[id]');
  if (bloqueo) return bloqueo;
  try {
    const detalle = await detalleCarrito(ctx.supabase, ctx.organizationId, id);
    if (!detalle) return NextResponse.json({ error: 'Carrito no encontrado', codigo: 'no_existe' }, { status: 404, headers: SIN_CACHE });
    return NextResponse.json(detalle, { headers: SIN_CACHE });
  } catch (err) {
    console.error('[pos/carritos/[id]] lectura', { id, organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: 'No se pudo leer el carrito', codigo: 'error' }, { status: 500, headers: SIN_CACHE });
  }
});
