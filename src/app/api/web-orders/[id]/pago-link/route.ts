import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { getServiceClient } from '@/lib/supabase/server-service';
import { esMetodoPagoLink, numeroOperacion } from '@/lib/pagos/pagoLinkMercadoPago';
import { buscarPagosDelLink } from '@/lib/pagos/buscarPagosLink.server';

export const dynamic = 'force-dynamic';

const SIN_CACHE = { 'Cache-Control': 'private, no-store' } as const;
const fallo = (status: number, codigo: string, error: string) => NextResponse.json({ error, codigo }, { status, headers: SIN_CACHE });

/** Los mismos permisos que exige `fn_web_order_pago_link_verificar`. */
const PERMISOS = ['pos.pedidos_web.marcar_pagado', 'pos.void'] as const;

/**
 * GET /api/web-orders/[id]/pago-link[?operacion=<número>]
 *
 * Pagos recibidos en la cuenta de Mercado Pago de la tienda que pueden ser los de este pedido, para
 * «Verificar pago». Sesión + membresía (`withOrg`), permiso de marcar pagado y acceso a la sede,
 * todo con el cliente del usuario; el service role se usa después, solo para leer el Access Token y
 * saber si un pago ya se usó. No confirma nada.
 */
export const GET = withOrg(async (ctx, request, routeParams) => {
  const params = (await routeParams?.params) ?? {};
  const id = typeof params.id === 'string' ? params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fallo(400, 'PEDIDO', 'Pedido inválido.');
  const pedida = new URL(request.url).searchParams.get('operacion');
  const operacion = pedida === null ? null : numeroOperacion(pedida);
  if (pedida !== null && !operacion) return fallo(400, 'OPERACION_INVALIDA', 'Número de operación inválido.');

  const { data: pedido, error } = await ctx.supabase
    .from('web_orders')
    .select('id, branch_id, total, payment_method, created_at')
    .eq('id', id)
    .eq('organization_id', ctx.organizationId)
    .maybeSingle();
  if (error) {
    console.error('[pago-link] pedido', error.message);
    return fallo(500, 'INTERNAL', 'No se pudo leer el pedido.');
  }
  if (!pedido) return fallo(404, 'PEDIDO', 'Pedido no encontrado.');
  if (!esMetodoPagoLink(pedido.payment_method)) return fallo(409, 'NO_ES_PAGO_CON_LINK', 'Este pedido no se paga con el link.');

  const [sede, ...permisos] = await Promise.all([
    ctx.supabase.rpc('app_branch_access', { p_branch_id: pedido.branch_id }),
    ...PERMISOS.map((p_code) => ctx.supabase.rpc('fn_tiene_permiso', { p_organization_id: ctx.organizationId, p_code })),
  ]);
  if (sede.data !== true || !permisos.some((p) => p.data === true)) {
    return fallo(403, 'SIN_PERMISO', 'No tienes permiso para verificar pagos de este pedido.');
  }

  const db = getServiceClient();
  const { data: abonos, error: errAbonos } = await db
    .from('payments')
    .select('amount')
    .eq('organization_id', ctx.organizationId)
    .eq('source', 'web_order')
    .eq('source_id', id)
    .eq('status', 'completed')
    .eq('processor_response->>tipo', 'abono_link');
  try {
    if (errAbonos) throw new Error(`payments: ${errAbonos.message}`);
    const abonado = ((abonos ?? []) as { amount: number | string }[]).reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const r = await buscarPagosDelLink(db, ctx.organizationId, { id, total: Number(pedido.total) || 0, abonado, creadoEn: pedido.created_at }, operacion);
    return NextResponse.json(r, { headers: SIN_CACHE });
  } catch (err) {
    console.error('[pago-link] búsqueda', err instanceof Error ? err.message : err);
    return fallo(500, 'INTERNAL', 'No se pudieron buscar los pagos.');
  }
});
