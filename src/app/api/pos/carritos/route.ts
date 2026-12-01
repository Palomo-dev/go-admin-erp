/**
 * GET /api/pos/carritos?pagina&porPagina&estado&paso&desde&hasta&sucursal&contacto&q[&tienda=1]
 * — «Ventas › Carritos» (Figma 3353:212911): la página de carritos, el total y «● N activos
 * ahora» en una respuesta (`fn_carritos_listar`). Con `tienda=1` agrega si la tienda web está
 * activa, su enlace y las sedes publicadas.
 *
 * Organización de la sesión; acceso igual que Pedidos online (resuelto aquí); lectura con el
 * cliente de la sesión (RLS). El celular sale enmascarado: el número completo solo lo da
 * `GET /api/pos/carritos/[id]/whatsapp`.
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { filaParaNavegador, listarCarritos } from '@/lib/services/carritosService';
import { opcionesDeQuery, SIN_CACHE, sinAccesoCarritos, tiendaDeCarritos } from '@/lib/pos/carritos/carritosServidor';

export const dynamic = 'force-dynamic';

export const GET = withOrg(async (ctx, req) => {
  const bloqueo = await sinAccesoCarritos(ctx, 'pos/carritos');
  if (bloqueo) return bloqueo;
  const url = new URL(req.url);
  try {
    const [pagina, tienda] = await Promise.all([
      listarCarritos(ctx.supabase, ctx.organizationId, opcionesDeQuery(url)),
      url.searchParams.get('tienda') === '1' ? tiendaDeCarritos(ctx) : Promise.resolve(undefined),
    ]);
    return NextResponse.json({ ...pagina, filas: pagina.filas.map(filaParaNavegador), tienda }, { headers: SIN_CACHE });
  } catch (err) {
    const mensaje = err instanceof Error ? err.message : String((err as { message?: unknown })?.message ?? err);
    console.error('[pos/carritos] lectura', { organizationId: ctx.organizationId, message: mensaje });
    const status = /sucursal/i.test(mensaje) ? 400 : 500;
    return NextResponse.json({ error: 'No se pudieron leer los carritos', codigo: status === 400 ? 'sucursal' : 'error' }, { status, headers: SIN_CACHE });
  }
});
