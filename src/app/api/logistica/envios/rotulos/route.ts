/**
 * POST /api/logistica/envios/rotulos — lo que el rótulo de envío solo puede saber en el servidor
 * (Figma «21 Logística» 3223:15627): el enlace de seguimiento de la tienda para el QR
 * (`/pedido/<n>?t=<token>`, el mismo HMAC con que la tienda valida; el secreto vive solo aquí) y si
 * el anticipo de la contraentrega está pagado (para decir «Saldo después del anticipo…»).
 *
 * - Sesión + organización (`withOrg`); un body con otra organización responde 403 (`readOrgBody`).
 * - Los envíos se leen con el cliente de la SESIÓN (RLS) y filtrados por la organización: un id
 *   que la persona no ve simplemente no vuelve. Después, service role solo para el pedido web de
 *   esos envíos ya validados y los dominios de la organización (mismo patrón que
 *   `/api/web-orders/[id]/enlace-pago`).
 * - Sin sitio publicado o sin pedido web, `seguimiento` es null y el QR lleva la guía.
 *
 * Body: `{ ids: string[] }` (hasta 200). Respuesta: `{ rotulos: { [envioId]: { seguimiento, anticipoPagado } } }`.
 */
import { NextResponse } from 'next/server';
import { readOrgBody, withOrg } from '@/lib/utils/orgContext';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { datosServidorDeRotulos } from '@/lib/logistica/datosServidorRotulos.server';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 200;
const SIN_CACHE = { 'Cache-Control': 'private, no-store' };

export const POST = withOrg(async (ctx, request) => {
  const body = await readOrgBody<{ ids?: unknown }>(ctx, request, { route: 'logistica/envios/rotulos' });
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.filter((v): v is string => typeof v === 'string' && UUID.test(v)))].slice(0, MAX_IDS) : [];
  if (ids.length === 0) return NextResponse.json({ rotulos: {} }, { headers: SIN_CACHE });

  const { data: envios, error } = await ctx.supabase
    .from('shipments')
    .select('id, source_type, source_id')
    .eq('organization_id', ctx.organizationId)
    .in('id', ids);
  if (error) {
    console.error('[logistica/rotulos] lectura de envíos falló', { organizationId: ctx.organizationId, message: error.message });
    return NextResponse.json({ error: 'Error interno', code: 'ERROR' }, { status: 500 });
  }

  const filas = (envios ?? []) as { id: string; source_type: string | null; source_id: string | null }[];
  // Misma lectura que la guía pública del chat (`/g/<token>`): `datosServidorDeRotulos`.
  const rotulos = await datosServidorDeRotulos(getSupabaseAdmin(), ctx.organizationId, filas);
  return NextResponse.json({ rotulos }, { headers: SIN_CACHE });
});
