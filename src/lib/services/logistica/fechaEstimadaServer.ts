/**
 * Fecha estimada de entrega al despachar — SOLO servidor (lecturas y escrituras). La decisión es
 * pura (`@/lib/logistica/fechaEstimadaDespacho` y `fechaEntregaAlDespachar` de
 * `@/lib/pos/pedidosWeb/tiemposPedidos`). La usa `/api/logistica/envios/fecha-estimada`.
 *
 * Nunca lanza hacia quien despacha: si algo falla, el envío sigue con la fecha que tenía y se deja
 * el motivo en el log. Escribe con el cliente que le pasen (la ruta valida antes, con la sesión,
 * que los envíos y pedidos son de la organización y la persona los ve).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { fechaEntregaAlDespachar, tipoDeEntrega, verticalDeTipo, type AjustesTiemposPedidos, type VerticalTiempos } from '@/lib/pos/pedidosWeb/tiemposPedidos';
import { diasTransitoTarifa, leerAjustesTiempos } from '@/lib/services/webOrders/tiemposPedidosServer';
import { getOrganizationTimezone } from '@/lib/services/organizationTimezoneService';
import { toPlainDate } from '@/lib/utils/dateCore';
import { fechaPuestaAMano, planFechaEstimada, type MomentoFechaEstimada, type PlanFechaEstimada } from '@/lib/logistica/fechaEstimadaDespacho';

export interface ContextoOrgFecha {
  organizationId: number;
  ajustes: AjustesTiemposPedidos | null;
  vertical: VerticalTiempos;
  zona: string;
}

export interface EnvioFila {
  id: string;
  organization_id: number;
  branch_id: number | null;
  source_type: string | null;
  source_id: string | null;
  status: string | null;
  expected_delivery_date: string | null;
  metadata: Record<string, unknown> | null;
}

export interface PedidoFila {
  id: string;
  organization_id: number;
  branch_id: number | null;
  status: string | null;
  delivery_type: string | null;
  delivery_address: unknown;
  scheduled_at: string | null;
  estimated_delivery_at: string | null;
}

export const COLUMNAS_ENVIO = 'id, organization_id, branch_id, source_type, source_id, status, expected_delivery_date, metadata';
export const COLUMNAS_PEDIDO = 'id, organization_id, branch_id, status, delivery_type, delivery_address, scheduled_at, estimated_delivery_at';

export async function contextoOrgFecha(db: SupabaseClient, organizationId: number): Promise<ContextoOrgFecha> {
  const [ajustes, org, zona] = await Promise.all([
    leerAjustesTiempos(db, organizationId),
    db.from('organizations').select('type_id').eq('id', organizationId).maybeSingle(),
    getOrganizationTimezone(organizationId, db),
  ]);
  return { organizationId, ajustes, vertical: verticalDeTipo((org.data as { type_id?: number | null } | null)?.type_id), zona };
}

/** La cuenta desde el despacho para un pedido (null = no aplica). */
export async function calcularDesdeDespacho(db: SupabaseClient, ctx: ContextoOrgFecha, pedido: PedidoFila | null, sedeEnvio: number | null, ahora: Date) {
  if (!pedido) return null;
  const tipo = tipoDeEntrega(pedido.delivery_type);
  if (tipo === 'recoger') return null;
  const sede = pedido.branch_id ?? sedeEnvio;
  const guardado = (sede !== null && sede !== undefined ? ctx.ajustes?.por_sede[String(sede)]?.[tipo]?.entrega : undefined) ?? ctx.ajustes?.por_tipo[tipo]?.entrega;
  const sinGuardar = !guardado;
  // La tarifa solo cuenta si el negocio no guardó tiempos (ver `fechaEntregaAlDespachar`).
  const dias = sinGuardar
    ? await diasTransitoTarifa(db, { organization_id: pedido.organization_id, branch_id: pedido.branch_id, delivery_type: pedido.delivery_type, delivery_address: pedido.delivery_address })
    : null;
  return fechaEntregaAlDespachar({
    ajustes: ctx.ajustes,
    sedeId: sede,
    deliveryType: pedido.delivery_type,
    vertical: ctx.vertical,
    despacho: ahora,
    diasTransitoTarifa: dias,
    programadoPara: pedido.scheduled_at,
  });
}

export interface ResultadoFecha {
  envioId: string | null;
  pedidoId: string | null;
  fecha: string | null;
  estimadoAt: string | null;
  escrito: boolean;
}

/** Aplica el plan: el día al envío (con su marca en metadata) y el instante al pedido. */
async function aplicarPlan(db: SupabaseClient, envio: EnvioFila | null, pedido: PedidoFila | null, plan: PlanFechaEstimada): Promise<boolean> {
  let ok = true;
  if (envio && plan.envio) {
    const { error } = await db
      .from('shipments')
      .update({
        expected_delivery_date: plan.envio.expected_delivery_date,
        metadata: { ...(envio.metadata ?? {}), fecha_estimada: plan.envio.fecha_estimada },
        updated_at: new Date().toISOString(),
      })
      .eq('id', envio.id)
      .eq('organization_id', envio.organization_id)
      .not('status', 'in', '(delivered,cancelled,returned)');
    if (error) {
      ok = false;
      console.warn('[fechaEstimada] envío sin actualizar', { envioId: envio.id, message: error.message });
    }
  }
  if (pedido && plan.pedido) {
    const { error } = await db
      .from('web_orders')
      .update({ estimated_delivery_at: plan.pedido.estimated_delivery_at })
      .eq('id', pedido.id)
      .eq('organization_id', pedido.organization_id)
      .not('status', 'in', '(delivered,cancelled,rejected,expired,refunded)');
    if (error) {
      ok = false;
      console.warn('[fechaEstimada] pedido sin actualizar', { pedidoId: pedido.id, message: error.message });
    }
  }
  return ok;
}

/**
 * Recalcula y guarda la fecha de un envío (y su pedido web). Envíos que no vienen de un pedido web
 * no se recalculan (los tiempos del panel son de pedidos online).
 */
export async function fechaAlDespacharEnvio(
  db: SupabaseClient,
  ctx: ContextoOrgFecha,
  envio: EnvioFila,
  pedido: PedidoFila | null,
  opciones: { momento: MomentoFechaEstimada; manual: boolean; ahora?: Date; escribir?: boolean },
): Promise<ResultadoFecha> {
  const ahora = opciones.ahora ?? new Date();
  const calculo = envio.source_type === 'web_order' ? await calcularDesdeDespacho(db, ctx, pedido, envio.branch_id, ahora) : null;
  const plan = planFechaEstimada({ momento: opciones.momento, manual: opciones.manual, envio, pedido, calculo, zona: ctx.zona, ahora });
  const fecha = plan?.envio?.expected_delivery_date ?? envio.expected_delivery_date ?? null;
  const estimadoAt = plan?.pedido?.estimated_delivery_at ?? pedido?.estimated_delivery_at ?? null;
  if (opciones.escribir === false) {
    // Vista previa (hoja «Asignar»): una fecha puesta a mano antes se respeta; si no, la cuenta.
    const previa = fechaPuestaAMano(envio.metadata) && envio.expected_delivery_date ? envio.expected_delivery_date : calculo ? toPlainDate(calculo.estimadoAt, ctx.zona) : fecha;
    return { envioId: envio.id, pedidoId: pedido?.id ?? null, fecha: previa, estimadoAt: calculo ? calculo.estimadoAt.toISOString() : estimadoAt, escrito: false };
  }
  if (!plan) return { envioId: envio.id, pedidoId: pedido?.id ?? null, fecha, estimadoAt, escrito: false };
  const escrito = await aplicarPlan(db, envio, pedido, plan);
  return { envioId: envio.id, pedidoId: pedido?.id ?? null, fecha, estimadoAt, escrito };
}

/**
 * Pedido web que pasa a «En reparto» desde Pedidos online. Con envío: la regla del envío. Sin envío
 * (entrega sin Logística): solo el instante del pedido.
 */
export async function fechaAlDespacharPedido(
  db: SupabaseClient,
  ctx: ContextoOrgFecha,
  pedido: PedidoFila,
  envio: EnvioFila | null,
  ahora: Date = new Date(),
): Promise<ResultadoFecha> {
  if (envio) return fechaAlDespacharEnvio(db, ctx, envio, pedido, { momento: 'despacho', manual: false, ahora });
  const calculo = await calcularDesdeDespacho(db, ctx, pedido, null, ahora);
  const plan = planFechaEstimada({ momento: 'despacho', manual: false, envio: { status: null, expected_delivery_date: null }, pedido, calculo, zona: ctx.zona, ahora });
  if (!plan?.pedido) return { envioId: null, pedidoId: pedido.id, fecha: null, estimadoAt: pedido.estimated_delivery_at, escrito: false };
  const escrito = await aplicarPlan(db, null, pedido, { envio: null, pedido: plan.pedido });
  return { envioId: null, pedidoId: pedido.id, fecha: calculo ? toPlainDate(calculo.estimadoAt, ctx.zona) : null, estimadoAt: plan.pedido.estimated_delivery_at, escrito };
}
