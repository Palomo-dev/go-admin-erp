/**
 * SG-38 fase 3 — comisión del 1 % por ventas web: lógica pura (sin red ni BD).
 *
 * El libro es `platform_fee_ledger` (bloque E de 2_APLICAR): lo llena
 * `fn_fee_web_calcular()` leyendo `web_orders` (solo SELECT). El porcentaje y
 * los meses gratis salen de `plans.features` (`web_sales_commission_pct`,
 * `web_sales_commission_free_months`); nada fijo por plan.
 */

import { DEFAULT_TIMEZONE } from '@/lib/utils/dateCore';

/** Zona de corte del cobro mensual de la plataforma (el cron corre el día 1): la de respaldo. */
export const ZONA_CORTE_COMISION = DEFAULT_TIMEZONE;

/** Metadata `type` de la factura INDEPENDIENTE del 1 % en Stripe. */
export const TIPO_FACTURA_COMISION_WEB = 'platform_fee_web';

/** Meses gratis por defecto si el plan no trae `web_sales_commission_free_months` (igual que el SQL). */
export const MESES_GRATIS_POR_DEFECTO = 12;

export type EstadoLedger = 'waived_free_year' | 'pending' | 'invoiced' | 'void';

export interface FilaLedger {
  id: string;
  organization_id: number;
  source_id: string;
  base_amount: number | string;
  currency: string;
  fee_rate: number | string;
  fee_amount: number | string;
  status: EstadoLedger;
  accrued_on: string;
  invoiced_at?: string | null;
  stripe_invoice_item_id?: string | null;
}

export interface PedidoWeb {
  id: string;
  status: string | null;
  payment_status: string | null;
}

const num = (v: number | string | null | undefined): number => {
  const n = typeof v === 'string' ? Number(v) : v ?? 0;
  return Number.isFinite(n) ? (n as number) : 0;
};

/** Desfase (ms) de una zona horaria en un instante: hora local − UTC. */
function desfaseZona(instante: Date, zona: string): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instante);
  const v = (t: string) => Number(partes.find((p) => p.type === t)?.value ?? 0);
  return Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second')) - instante.getTime();
}

/** Año y mes (1–12) de un instante en la zona dada. */
export function mesEnZona(instante: Date, zona = ZONA_CORTE_COMISION): { anio: number; mes: number } {
  const local = new Date(instante.getTime() + desfaseZona(instante, zona));
  return { anio: local.getUTCFullYear(), mes: local.getUTCMonth() + 1 };
}

/** Instante UTC del día 1 a las 00:00 (en la zona) del mes de `instante` desplazado `desplazamiento` meses. */
export function inicioDeMes(instante: Date, zona = ZONA_CORTE_COMISION, desplazamiento = 0): Date {
  const { anio, mes } = mesEnZona(instante, zona);
  const comoUtc = Date.UTC(anio, mes - 1 + desplazamiento, 1);
  // Dos pasadas por si el desfase cambia (horario de verano) entre el UTC aproximado y el real.
  let t = comoUtc - desfaseZona(new Date(comoUtc), zona);
  t = comoUtc - desfaseZona(new Date(t), zona);
  return new Date(t);
}

/** Periodo `AAAA-MM` que se cobra el día 1: el mes ANTERIOR al de `ahora`. */
export function periodoACobrar(ahora: Date, zona = ZONA_CORTE_COMISION): string {
  const inicio = inicioDeMes(ahora, zona, -1);
  const { anio, mes } = mesEnZona(inicio, zona);
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

/**
 * Convierte el monto en la moneda del pedido a centavos de USD con la tasa del
 * catálogo `currency_rates` (base USD: `rate` = unidades de la moneda por 1 USD).
 */
export function aCentavosUsd(monto: number, unidadesPorUsd: number): number {
  if (!(unidadesPorUsd > 0)) throw new RangeError('Tasa de cambio inválida');
  return Math.round((monto / unidadesPorUsd) * 100);
}

/**
 * Filas que se anulan (`void`): pendientes aún NO facturadas cuyo pedido se
 * canceló, se reembolsó o ya no está pagado. Las ya facturadas no se tocan.
 */
export function filasAAnular(filas: readonly FilaLedger[], pedidos: readonly PedidoWeb[]): string[] {
  const porId = new Map(pedidos.map((p) => [p.id, p]));
  return filas
    .filter((f) => f.status === 'pending' && !f.stripe_invoice_item_id)
    .filter((f) => {
      const p = porId.get(f.source_id);
      if (!p) return true; // el pedido ya no existe
      return p.status === 'cancelled' || p.payment_status !== 'paid';
    })
    .map((f) => f.id);
}

export interface CobroOrg {
  organizationId: number;
  moneda: string;
  filas: string[];
  base: number;
  comision: number;
}

/**
 * Agrupa por organización (y moneda) las filas pendientes, sin factura, con
 * `accrued_on` ANTES del corte (día 1 del mes en curso).
 */
export function agruparPendientes(filas: readonly FilaLedger[], corte: Date): CobroOrg[] {
  const grupos = new Map<string, CobroOrg>();
  for (const f of filas) {
    if (f.status !== 'pending' || f.stripe_invoice_item_id) continue;
    if (!(new Date(f.accrued_on).getTime() < corte.getTime())) continue;
    const moneda = String(f.currency || '').toLowerCase();
    const clave = `${f.organization_id}:${moneda}`;
    const g = grupos.get(clave) ?? { organizationId: f.organization_id, moneda, filas: [], base: 0, comision: 0 };
    g.filas.push(f.id);
    g.base += num(f.base_amount);
    g.comision += num(f.fee_amount);
    grupos.set(clave, g);
  }
  return [...grupos.values()].map((g) => ({ ...g, base: redondear2(g.base), comision: redondear2(g.comision) }));
}

const redondear2 = (n: number) => Math.round(n * 100) / 100;

/** Fecha hasta la que el 1 % es gratis: igual que `fn_fee_web_calcular` (trial_end, o alta + meses del plan). */
export function gratisHasta(
  sub: { trial_end?: string | null; created_at?: string | null },
  mesesGratis: number | null | undefined,
): Date | null {
  if (sub.trial_end) return new Date(sub.trial_end);
  if (!sub.created_at) return null;
  const d = new Date(sub.created_at);
  d.setUTCMonth(d.getUTCMonth() + (Number.isFinite(mesesGratis as number) ? (mesesGratis as number) : MESES_GRATIS_POR_DEFECTO));
  return d;
}

/** Porcentaje del plan (`features.web_sales_commission_pct`) o null si el plan no cobra comisión web. */
export function pctComisionDePlan(features: Record<string, unknown> | null | undefined): number | null {
  const v = features?.web_sales_commission_pct;
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface ResumenMes {
  pedidos: number;
  base: number;
  comision: number;
  /** Parte del mes que no se cobra por estar en el año gratis. */
  exonerada: number;
  /** Pendiente de facturar (incluye meses anteriores sin cobrar). */
  pendiente: number;
  moneda: string | null;
}

/** Acumulado del mes en curso (pendiente + exonerado) y lo pendiente de cobrar, para la tarjeta de /app/plan. */
export function resumenDelMes(filas: readonly FilaLedger[], inicioMes: Date): ResumenMes {
  let pedidos = 0, base = 0, comision = 0, exonerada = 0, pendiente = 0;
  let moneda: string | null = null;
  for (const f of filas) {
    if (f.status === 'void') continue;
    moneda = moneda ?? String(f.currency || '').toLowerCase();
    if (f.status === 'pending' && !f.invoiced_at) pendiente += num(f.fee_amount);
    if (new Date(f.accrued_on).getTime() < inicioMes.getTime()) continue;
    pedidos += 1;
    base += num(f.base_amount);
    comision += num(f.fee_amount);
    if (f.status === 'waived_free_year') exonerada += num(f.fee_amount);
  }
  return {
    pedidos, base: redondear2(base), comision: redondear2(comision),
    exonerada: redondear2(exonerada), pendiente: redondear2(pendiente), moneda,
  };
}
