/**
 * /api/logistica/envios/fecha-estimada — la fecha estimada de entrega contada DESDE EL DESPACHO
 * (2026-11-28). Antes solo se calculaba al confirmar y el aviso «En reparto» salía con una fecha
 * vencida cuando el comercio despachaba días después.
 *
 * - GET `?envios=id,id` (hasta 50): vista previa para la hoja «Asignar» (no escribe). Responde
 *   `{ fechas: { [envioId]: 'YYYY-MM-DD' | null } }`.
 * - POST `{ envios?: string[], pedidos?: string[], momento: 'asignar' | 'despacho', manual?: boolean }`:
 *   recalcula y deja envío (`expected_delivery_date`) y pedido web (`estimated_delivery_at`) con la
 *   MISMA fecha. `manual`: la hoja «Asignar» mandó una fecha cambiada a mano (ya la guardó la RPC
 *   `logistica_asignar_domiciliario`); se copia al pedido y no se recalcula al pasar a «En reparto».
 *   El body nunca trae fechas: todo sale de la base.
 *
 * Sesión + organización (`withOrg`). Envíos y pedidos se leen primero con el cliente de la SESIÓN
 * (RLS) y filtrados por la organización: lo que la persona no ve no vuelve. Después, service role
 * para leer la configuración y escribir solo esas filas (el domiciliario no escribe `shipments`
 * directo; su paso a «En reparto» también debe dejar la fecha al día). Nunca reescribe envíos ni
 * pedidos cerrados.
 */
import { NextResponse } from 'next/server';
import { readOrgBody, withOrg } from '@/lib/utils/orgContext';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  COLUMNAS_ENVIO,
  COLUMNAS_PEDIDO,
  contextoOrgFecha,
  fechaAlDespacharEnvio,
  fechaAlDespacharPedido,
  type EnvioFila,
  type PedidoFila,
  type ResultadoFecha,
} from '@/lib/services/logistica/fechaEstimadaServer';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IDS = 50;
const SIN_CACHE = { 'Cache-Control': 'private, no-store' };

function ids(v: unknown): string[] {
  const lista = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  return [...new Set(lista.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter((x) => UUID.test(x)))].slice(0, MAX_IDS);
}

export const GET = withOrg(async (ctx, request) => {
  const envioIds = ids(new URL(request.url).searchParams.get('envios'));
  if (envioIds.length === 0) return NextResponse.json({ fechas: {} }, { headers: SIN_CACHE });
  const { data, error } = await ctx.supabase.from('shipments').select(COLUMNAS_ENVIO).eq('organization_id', ctx.organizationId).in('id', envioIds);
  if (error) return NextResponse.json({ error: 'Error interno', code: 'ERROR' }, { status: 500, headers: SIN_CACHE });
  const envios = (data ?? []) as unknown as EnvioFila[];
  const db = getSupabaseAdmin();
  const [org, pedidos] = await Promise.all([contextoOrgFecha(db, ctx.organizationId), pedidosDe(db, ctx.organizationId, envios)]);
  const ahora = new Date();
  const fechas: Record<string, string | null> = {};
  for (const e of envios) {
    const r = await fechaAlDespacharEnvio(db, org, e, e.source_id ? pedidos.get(e.source_id) ?? null : null, { momento: 'asignar', manual: false, ahora, escribir: false });
    fechas[e.id] = r.fecha;
  }
  return NextResponse.json({ fechas }, { headers: SIN_CACHE });
});

async function pedidosDe(db: ReturnType<typeof getSupabaseAdmin>, organizationId: number, envios: readonly EnvioFila[]): Promise<Map<string, PedidoFila>> {
  const pedidoIds = [...new Set(envios.filter((e) => e.source_type === 'web_order' && e.source_id).map((e) => e.source_id as string))];
  if (pedidoIds.length === 0) return new Map();
  const { data } = await db.from('web_orders').select(COLUMNAS_PEDIDO).eq('organization_id', organizationId).in('id', pedidoIds);
  return new Map(((data ?? []) as unknown as PedidoFila[]).map((p) => [p.id, p]));
}

export const POST = withOrg(async (ctx, request) => {
  const body = await readOrgBody<{ envios?: unknown; pedidos?: unknown; momento?: unknown; manual?: unknown }>(ctx, request, { route: 'logistica/envios/fecha-estimada' });
  const momento = body?.momento === 'asignar' ? 'asignar' : body?.momento === 'despacho' ? 'despacho' : null;
  if (!momento) return NextResponse.json({ error: 'Momento inválido', code: 'MOMENTO' }, { status: 400, headers: SIN_CACHE });
  const manual = body?.manual === true && momento === 'asignar';
  const envioIds = ids(body?.envios);
  const pedidoIds = ids(body?.pedidos);
  if (envioIds.length === 0 && pedidoIds.length === 0) return NextResponse.json({ resultados: [] }, { headers: SIN_CACHE });

  // Validación con la sesión (RLS + organización).
  const [enviosR, pedidosR] = await Promise.all([
    envioIds.length ? ctx.supabase.from('shipments').select(COLUMNAS_ENVIO).eq('organization_id', ctx.organizationId).in('id', envioIds) : Promise.resolve({ data: [], error: null }),
    pedidoIds.length ? ctx.supabase.from('web_orders').select(COLUMNAS_PEDIDO).eq('organization_id', ctx.organizationId).in('id', pedidoIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (enviosR.error || pedidosR.error) {
    console.error('[logistica/fecha-estimada] lectura falló', { organizationId: ctx.organizationId, message: enviosR.error?.message ?? pedidosR.error?.message });
    return NextResponse.json({ error: 'Error interno', code: 'ERROR' }, { status: 500, headers: SIN_CACHE });
  }
  const envios = (enviosR.data ?? []) as unknown as EnvioFila[];
  const pedidosSolos = (pedidosR.data ?? []) as unknown as PedidoFila[];

  const db = getSupabaseAdmin();
  const org = await contextoOrgFecha(db, ctx.organizationId);
  const pedidosDeEnvios = await pedidosDe(db, ctx.organizationId, envios);
  const ahora = new Date();
  const resultados: ResultadoFecha[] = [];
  const pedidosHechos = new Set<string>();

  for (const e of envios) {
    const pedido = e.source_id ? pedidosDeEnvios.get(e.source_id) ?? null : null;
    if (pedido) pedidosHechos.add(pedido.id);
    resultados.push(await fechaAlDespacharEnvio(db, org, e, pedido, { momento, manual, ahora }));
  }

  // Pedidos web que pasaron a «En reparto» desde Pedidos online: con su envío si lo tienen.
  const pendientes = pedidosSolos.filter((p) => !pedidosHechos.has(p.id));
  if (pendientes.length > 0) {
    const { data } = await db
      .from('shipments')
      .select(COLUMNAS_ENVIO)
      .eq('organization_id', ctx.organizationId)
      .eq('source_type', 'web_order')
      .in('source_id', pendientes.map((p) => p.id))
      .order('created_at', { ascending: false });
    const envioDe = new Map<string, EnvioFila>();
    for (const e of (data ?? []) as unknown as EnvioFila[]) if (e.source_id && !envioDe.has(e.source_id)) envioDe.set(e.source_id, e);
    for (const p of pendientes) resultados.push(await fechaAlDespacharPedido(db, org, p, envioDe.get(p.id) ?? null, ahora));
  }

  return NextResponse.json({ resultados }, { headers: SIN_CACHE });
});
