/**
 * SG-38 §2.3 — cupo de facturas electrónicas del plan (`plans.max_invoices_monthly`)
 * más los paquetes comprados (`invoice_pack_purchases`).
 *
 * La base decide (`fn_facturas_cupo`, `fn_facturas_consumir`, bloque F del SQL
 * de SG-38). Aquí solo:
 * - antes de encolar: si el plan hace cumplir el tope y no queda cupo, el
 *   documento queda RETENIDO con `hold_reason = 'sin_cupo'`. NUNCA se bloquea la
 *   venta ni el POS: la venta ya quedó registrada; solo espera el envío a la DIAN;
 * - cuando la DIAN valida (`accepted`): `fn_facturas_consumir` (idempotente por job);
 * - al comprar un paquete: se liberan los retenidos por cupo hasta donde alcance.
 *
 * Si el SQL no está aplicado (la función no existe) no se hace cumplir nada:
 * todo sigue como hoy. Los planes sin `features.enforce_invoice_limit` tampoco cambian.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const HOLD_SIN_CUPO = 'sin_cupo';

export const MENSAJE_SIN_CUPO =
  'Llegaste al cupo de facturas electrónicas de tu plan. La venta quedó registrada; compra un paquete de facturas en Plan para enviarla a la DIAN.';

/** Liberar a mano un retenido por cupo sin haber comprado un paquete. */
export class SinCupoFacturasError extends Error {
  readonly code = 'sin_cupo';
  constructor() {
    super(MENSAJE_SIN_CUPO);
    this.name = 'SinCupoFacturasError';
  }
}

export interface CupoFacturas {
  aplica: boolean;
  ilimitado: boolean;
  plan_mensual: number | null;
  usadas_mes_plan: number;
  plan_restante: number | null;
  paquetes_restante: number;
  total_restante: number | null;
  firma_vigente: boolean;
}

export async function leerCupoFacturas(db: SupabaseClient, organizationId: number): Promise<CupoFacturas | null> {
  try {
    const { data, error } = await db.rpc('fn_facturas_cupo', { p_org: organizationId });
    if (error) return null;
    const fila = (Array.isArray(data) ? data[0] : data) as CupoFacturas | null | undefined;
    return fila ?? null;
  } catch {
    return null;
  }
}

/** Documentos de la org que ya van camino de la DIAN y aún no consumen cupo. */
async function enVuelo(db: SupabaseClient, organizationId: number): Promise<number> {
  const { count } = await db
    .from('electronic_invoicing_jobs')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .in('status', ['pending', 'processing'])
    .is('hold_reason', null);
  return count ?? 0;
}

/** Puro: ¿cuántos documentos más pueden salir ya? `null` = sin tope. */
export function cupoDisponible(cupo: CupoFacturas | null, documentosEnVuelo: number): number | null {
  if (!cupo || !cupo.aplica || cupo.ilimitado || cupo.total_restante == null) return null;
  return Math.max(0, Number(cupo.total_restante) - Math.max(0, documentosEnVuelo));
}

/** ¿El documento nuevo debe quedar retenido por falta de cupo? */
export async function debeRetenerPorCupo(db: SupabaseClient, organizationId: number): Promise<boolean> {
  const cupo = await leerCupoFacturas(db, organizationId);
  if (!cupo || !cupo.aplica || cupo.ilimitado) return false;
  const disponible = cupoDisponible(cupo, await enVuelo(db, organizationId));
  return disponible != null && disponible <= 0;
}

/** Consume cupo cuando la DIAN validó el documento. Best-effort: nunca rompe el envío. */
export async function consumirCupoFactura(db: SupabaseClient, organizationId: number, jobId: string): Promise<string | null> {
  try {
    const { data, error } = await db.rpc('fn_facturas_consumir', { p_org: organizationId, p_job: jobId });
    if (error) {
      if (!/does not exist|PGRST202/i.test(`${error.code ?? ''} ${error.message ?? ''}`)) {
        console.warn('[cupoFacturas] fn_facturas_consumir falló', organizationId, jobId, error.message);
      }
      return null;
    }
    return typeof data === 'string' ? data : null;
  } catch (err) {
    console.warn('[cupoFacturas] fn_facturas_consumir', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Libera (vuelve a la cola) los documentos retenidos por cupo, en orden de
 * llegada, hasta donde alcance el cupo nuevo. Devuelve cuántos liberó.
 */
export async function liberarRetenidosSinCupo(db: SupabaseClient, organizationId: number): Promise<number> {
  const cupo = await leerCupoFacturas(db, organizationId);
  if (!cupo) return 0;
  let limite: number;
  if (!cupo.aplica || cupo.ilimitado) {
    limite = 50;
  } else {
    limite = Math.min(50, cupoDisponible(cupo, await enVuelo(db, organizationId)) ?? 0);
  }
  if (limite <= 0) return 0;
  const { data: retenidos } = await db
    .from('electronic_invoicing_jobs')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('status', 'pending')
    .eq('hold_reason', HOLD_SIN_CUPO)
    .order('created_at', { ascending: true })
    .limit(limite);
  const ids = ((retenidos ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (ids.length === 0) return 0;
  const { error } = await db
    .from('electronic_invoicing_jobs')
    .update({ hold_reason: null })
    .in('id', ids)
    .eq('hold_reason', HOLD_SIN_CUPO);
  if (error) {
    console.warn('[cupoFacturas] No se liberaron los retenidos por cupo', organizationId, error.message);
    return 0;
  }
  return ids.length;
}
