/**
 * GET /api/pos/carritos/[id]/whatsapp — el número completo (con indicativo) para abrir WhatsApp
 * desde «Ventas › Carritos». Es lo ÚNICO que saca el celular sin enmascarar, y solo de un carrito
 * cuya persona marcó «Recuérdame mi carrito». Nada se envía desde aquí: el mensaje lo manda la
 * persona del equipo desde su WhatsApp. Organización de la sesión, acceso igual que Pedidos online.
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { numeroWhatsappCarrito } from '@/lib/services/carritosService';
import { SIN_CACHE, sinAccesoCarritos } from '@/lib/pos/carritos/carritosServidor';

export const dynamic = 'force-dynamic';

const PATRON_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withOrg(async (ctx, _req, routeParams) => {
  const params = routeParams ? await routeParams.params : {};
  const id = typeof params.id === 'string' ? params.id : '';
  if (!PATRON_UUID.test(id)) return NextResponse.json({ error: 'Carrito no válido', codigo: 'id' }, { status: 400, headers: SIN_CACHE });
  const bloqueo = await sinAccesoCarritos(ctx, 'pos/carritos/[id]/whatsapp');
  if (bloqueo) return bloqueo;
  try {
    const numero = await numeroWhatsappCarrito(ctx.supabase, ctx.organizationId, id);
    if (!numero) return NextResponse.json({ error: 'Sin celular para WhatsApp', codigo: 'sin_celular' }, { status: 404, headers: SIN_CACHE });
    return NextResponse.json({ numero }, { headers: SIN_CACHE });
  } catch (err) {
    console.error('[pos/carritos/[id]/whatsapp]', { id, organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: 'No se pudo leer el celular', codigo: 'error' }, { status: 500, headers: SIN_CACHE });
  }
});
