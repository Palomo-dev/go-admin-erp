/**
 * SG-38 fase 3 — comisión del 1 % por ventas web: lectura del libro, anulación
 * de pedidos cancelados y factura INDEPENDIENTE de Stripe.
 *
 * Reglas (spec §FASE 3):
 * - `web_orders` solo se LEE (nunca se escribe ni se le crean disparadores).
 * - La comisión NO va como invoice item de la suscripción anual del plan
 *   (Stripe la dejaría para la renovación del año): se crea una Invoice suelta
 *   con `pending_invoice_items_behavior: 'exclude'` y el item ligado a ESA
 *   factura (`invoice: id`), con el método de pago que ya tenga el cliente.
 * - Al pagarse la factura, el webhook marca las filas `invoiced`.
 * - Sin el bloque E aplicado (`platform_fee_ledger`, `fn_fee_web_calcular`)
 *   todo devuelve «sin_migracion» y no hace nada.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  TIPO_FACTURA_COMISION_WEB,
  aCentavosUsd,
  agruparPendientes,
  filasAAnular,
  inicioDeMes,
  periodoACobrar,
  type CobroOrg,
  type FilaLedger,
  type PedidoWeb,
} from './comisionWeb';

const TABLA = 'platform_fee_ledger';
const LOTE = 500;
/** Ids por petición en un `.in(...)`: van en la URL y con 500 uuid se pasa del límite. */
const LOTE_IDS = 100;
/** Monto mínimo que Stripe acepta en USD (50 ¢). Debajo, se acumula para el mes siguiente. */
export const MINIMO_CENTAVOS_USD = Number(process.env.SG38_COMISION_WEB_MINIMO_CENTAVOS ?? 50) || 50;

export function esTablaFaltante(error: { code?: string } | null | undefined): boolean {
  return !!error && (error.code === 'PGRST205' || error.code === '42P01' || error.code === 'PGRST202' || error.code === '42883');
}

/** El cobro real solo corre si Juan lo activa (env). Sin eso, el cron hace un ensayo sin tocar Stripe. */
export function cobroComisionWebActivo(): boolean {
  return process.env.SG38_COMISION_WEB_COBRO_ACTIVO === 'true';
}

/** Ejecuta `fn_fee_web_calcular()` (solo lee web_orders). Null si la función no existe aún. */
export async function calcularLedger(sb: SupabaseClient, orgId?: number): Promise<number | null> {
  const { data, error } = await sb.rpc('fn_fee_web_calcular', orgId ? { p_org: orgId } : {});
  if (error) {
    if (esTablaFaltante(error)) return null;
    throw new Error(`fn_fee_web_calcular: ${error.message}`);
  }
  return Number(data ?? 0);
}

async function leerPendientesSinFactura(sb: SupabaseClient): Promise<FilaLedger[] | null> {
  const filas: FilaLedger[] = [];
  for (let desde = 0; ; desde += LOTE) {
    const { data, error } = await sb
      .from(TABLA)
      .select('id, organization_id, source_id, base_amount, currency, fee_rate, fee_amount, status, accrued_on, invoiced_at, stripe_invoice_item_id')
      .eq('status', 'pending')
      .is('stripe_invoice_item_id', null)
      .order('accrued_on', { ascending: true })
      // Desempate estable: sin él, dos páginas pueden repetir o saltarse filas del mismo día.
      .order('id', { ascending: true })
      .range(desde, desde + LOTE - 1);
    if (error) {
      if (esTablaFaltante(error)) return null;
      throw new Error(`${TABLA}: ${error.message}`);
    }
    filas.push(...((data ?? []) as FilaLedger[]));
    if (!data || data.length < LOTE) return filas;
  }
}

/** Pasa a `void` las pendientes no facturadas cuyo pedido se canceló o dejó de estar pagado. Lee web_orders (SELECT). */
export async function anularCancelados(sb: SupabaseClient, filas: readonly FilaLedger[]): Promise<number> {
  let anuladas = 0;
  for (let i = 0; i < filas.length; i += LOTE_IDS) {
    const tramo = filas.slice(i, i + LOTE_IDS);
    const { data, error } = await sb
      .from('web_orders')
      .select('id, status, payment_status')
      .in('id', tramo.map((f) => f.source_id));
    if (error) throw new Error(`web_orders: ${error.message}`);
    const ids = filasAAnular(tramo, (data ?? []) as PedidoWeb[]);
    if (ids.length === 0) continue;
    const { error: errUp } = await sb
      .from(TABLA)
      .update({ status: 'void' })
      .in('id', ids)
      .eq('status', 'pending')
      .is('stripe_invoice_item_id', null);
    if (errUp) throw new Error(`${TABLA} void: ${errUp.message}`);
    anuladas += ids.length;
  }
  return anuladas;
}

/** Tasa vigente (unidades por 1 USD) de `currency_rates`, la última con fecha ≤ hoy. */
async function tasaPorUsd(sb: SupabaseClient, moneda: string, cache: Map<string, number | null>): Promise<number | null> {
  const clave = moneda.toUpperCase();
  if (cache.has(clave)) return cache.get(clave) ?? null;
  if (clave === 'USD') {
    cache.set(clave, 1);
    return 1;
  }
  const hoy = new Date().toISOString().slice(0, 10);
  const { data } = await sb
    .from('currency_rates')
    .select('rate')
    .eq('code', clave)
    .lte('rate_date', hoy)
    .order('rate_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  const tasa = Number((data as { rate?: number } | null)?.rate ?? NaN);
  const valor = tasa > 0 ? tasa : null;
  cache.set(clave, valor);
  return valor;
}

interface Cobrable {
  customerId: string;
  paymentMethod: string;
}

/** Customer de Stripe de la org y un método de pago ya guardado (del cliente o de su suscripción). */
async function cobrableDeOrg(stripe: Stripe, sb: SupabaseClient, orgId: number): Promise<Cobrable | { motivo: string }> {
  const { data } = await sb
    .from('subscriptions')
    .select('stripe_customer_id, stripe_subscription_id')
    .eq('organization_id', orgId)
    .not('stripe_customer_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(5);
  const filas = (data ?? []) as { stripe_customer_id: string; stripe_subscription_id: string | null }[];
  const customerId = filas[0]?.stripe_customer_id;
  if (!customerId) return { motivo: 'sin_cliente_stripe' };

  const cliente = await stripe.customers.retrieve(customerId);
  if ((cliente as Stripe.DeletedCustomer).deleted) return { motivo: 'cliente_borrado' };
  const pm = (cliente as Stripe.Customer).invoice_settings?.default_payment_method;
  if (pm) return { customerId, paymentMethod: typeof pm === 'string' ? pm : pm.id };

  for (const f of filas) {
    if (f.stripe_customer_id !== customerId || !f.stripe_subscription_id) continue;
    try {
      const sub = await stripe.subscriptions.retrieve(f.stripe_subscription_id);
      const spm = sub.default_payment_method;
      if (spm) return { customerId, paymentMethod: typeof spm === 'string' ? spm : spm.id };
    } catch {
      /* suscripción que ya no existe en Stripe: se prueba la siguiente */
    }
  }
  return { motivo: 'sin_metodo_pago' };
}

export interface ResultadoOrg {
  organizationId: number;
  filas: number;
  comision: number;
  moneda: string;
  centavosUsd: number | null;
  estado: 'facturada' | 'ensayo' | 'omitida';
  motivo?: string;
  invoiceId?: string;
}

export interface ResumenCobro {
  estado: 'ok' | 'sin_migracion';
  cobroActivo: boolean;
  periodo: string;
  calculadas: number | null;
  anuladas: number;
  orgs: ResultadoOrg[];
}

/** Crea la factura independiente de una org y liga las filas al invoice item. */
async function facturarOrg(
  stripe: Stripe,
  sb: SupabaseClient,
  g: CobroOrg,
  centavos: number,
  cobrable: Cobrable,
  periodo: string,
): Promise<string> {
  const etiqueta = { type: TIPO_FACTURA_COMISION_WEB, org_id: String(g.organizationId), periodo };
  const clave = `sg38-comision-web-${g.organizationId}-${g.moneda}-${periodo}`;
  const descripcion = `Comisión por ventas web ${periodo} (${g.filas.length} pedidos)`;

  const factura = await stripe.invoices.create(
    {
      customer: cobrable.customerId,
      currency: 'usd',
      collection_method: 'charge_automatically',
      auto_advance: true,
      // Nada de items sueltos del cliente (prorrateos, etc.) en esta factura.
      pending_invoice_items_behavior: 'exclude',
      default_payment_method: cobrable.paymentMethod,
      description: descripcion,
      metadata: etiqueta,
    },
    { idempotencyKey: `${clave}-factura` },
  );
  const item = await stripe.invoiceItems.create(
    {
      customer: cobrable.customerId,
      invoice: factura.id, // ligado a ESTA factura: nunca queda pendiente para la suscripción anual
      currency: 'usd',
      amount: centavos,
      description: descripcion,
      metadata: { ...etiqueta, base: String(g.base), comision: String(g.comision), moneda: g.moneda },
    },
    { idempotencyKey: `${clave}-item` },
  );
  try {
    for (let i = 0; i < g.filas.length; i += LOTE_IDS) {
      const { error } = await sb
        .from(TABLA)
        .update({ stripe_invoice_item_id: item.id })
        .in('id', g.filas.slice(i, i + LOTE_IDS))
        .eq('status', 'pending')
        .is('stripe_invoice_item_id', null);
      if (error) throw new Error(`${TABLA} item: ${error.message}`);
    }
  } catch (err) {
    // Filas sin ligar = se cobrarían otra vez el mes siguiente. El borrador se borra
    // (con `auto_advance` Stripe lo cobraría solo) y las que alcanzaron a ligarse se sueltan.
    await stripe.invoices.del(factura.id!);
    await sb.from(TABLA).update({ stripe_invoice_item_id: null }).eq('stripe_invoice_item_id', item.id).eq('status', 'pending');
    throw err;
  }
  await stripe.invoices.finalizeInvoice(factura.id!, { auto_advance: true });
  return factura.id!;
}

/**
 * Corrida mensual (día 1): calcula, anula cancelados y cobra lo pendiente de
 * meses anteriores. Con `cobrar = false` es un ensayo: no llama a Stripe ni
 * marca filas (solo calcula y anula, que no cobra nada).
 */
export async function cobrarComisionWeb(
  stripe: Stripe | null,
  sb: SupabaseClient,
  { ahora = new Date(), cobrar = cobroComisionWebActivo() }: { ahora?: Date; cobrar?: boolean } = {},
): Promise<ResumenCobro> {
  const periodo = periodoACobrar(ahora);
  const calculadas = await calcularLedger(sb);
  const pendientes = await leerPendientesSinFactura(sb);
  if (calculadas === null || pendientes === null) {
    return { estado: 'sin_migracion', cobroActivo: cobrar, periodo, calculadas, anuladas: 0, orgs: [] };
  }
  const anuladas = await anularCancelados(sb, pendientes);
  const vigentes = anuladas > 0 ? ((await leerPendientesSinFactura(sb)) ?? []) : pendientes;
  const grupos = agruparPendientes(vigentes, inicioDeMes(ahora));
  const tasas = new Map<string, number | null>();
  const orgs: ResultadoOrg[] = [];

  for (const g of grupos) {
    const base = { organizationId: g.organizationId, filas: g.filas.length, comision: g.comision, moneda: g.moneda };
    const tasa = await tasaPorUsd(sb, g.moneda, tasas);
    if (!tasa) {
      orgs.push({ ...base, centavosUsd: null, estado: 'omitida', motivo: 'sin_tasa_de_cambio' });
      continue;
    }
    const centavos = aCentavosUsd(g.comision, tasa);
    if (centavos < MINIMO_CENTAVOS_USD) {
      orgs.push({ ...base, centavosUsd: centavos, estado: 'omitida', motivo: 'bajo_minimo_se_acumula' });
      continue;
    }
    if (!cobrar || !stripe) {
      orgs.push({ ...base, centavosUsd: centavos, estado: 'ensayo' });
      continue;
    }
    try {
      const cobrable = await cobrableDeOrg(stripe, sb, g.organizationId);
      if ('motivo' in cobrable) {
        orgs.push({ ...base, centavosUsd: centavos, estado: 'omitida', motivo: cobrable.motivo });
        continue;
      }
      const invoiceId = await facturarOrg(stripe, sb, g, centavos, cobrable, periodo);
      orgs.push({ ...base, centavosUsd: centavos, estado: 'facturada', invoiceId });
    } catch (err) {
      console.error('[comisionWeb] org', g.organizationId, err instanceof Error ? err.message : err);
      orgs.push({ ...base, centavosUsd: centavos, estado: 'omitida', motivo: 'error_stripe' });
    }
  }
  return { estado: 'ok', cobroActivo: cobrar, periodo, calculadas, anuladas, orgs };
}

/** Invoice items de una factura (API vieja `line.invoice_item` y nueva `parent.invoice_item_details`). */
export function itemsDeFactura(invoice: {
  lines?: { data?: Array<{ invoice_item?: string | { id: string } | null; parent?: { invoice_item_details?: { invoice_item?: string | null } | null } | null }> };
}): string[] {
  const ids = new Set<string>();
  for (const l of invoice.lines?.data ?? []) {
    const viejo = typeof l.invoice_item === 'string' ? l.invoice_item : l.invoice_item?.id;
    const nuevo = l.parent?.invoice_item_details?.invoice_item ?? undefined;
    for (const id of [viejo, nuevo]) if (id) ids.add(id);
  }
  return [...ids];
}

export function esFacturaComisionWeb(invoice: { metadata?: Record<string, string> | null }): boolean {
  return invoice.metadata?.type === TIPO_FACTURA_COMISION_WEB;
}

/** Webhook `invoice.payment_succeeded` de la factura del 1 %: filas → `invoiced`. Idempotente. */
export async function marcarComisionWebPagada(
  sb: SupabaseClient,
  invoice: Parameters<typeof itemsDeFactura>[0],
  ahora = new Date(),
): Promise<number> {
  const items = itemsDeFactura(invoice);
  if (items.length === 0) return 0;
  const { data, error } = await sb
    .from(TABLA)
    .update({ status: 'invoiced', invoiced_at: ahora.toISOString() })
    .in('stripe_invoice_item_id', items)
    .eq('status', 'pending')
    .select('id');
  if (error) {
    if (esTablaFaltante(error)) return 0;
    throw new Error(`${TABLA} invoiced: ${error.message}`);
  }
  return (data ?? []).length;
}

/** Webhook `invoice.voided`: las filas vuelven a quedar pendientes sin factura (se cobran el mes siguiente). */
export async function liberarComisionWebAnulada(sb: SupabaseClient, invoice: Parameters<typeof itemsDeFactura>[0]): Promise<number> {
  const items = itemsDeFactura(invoice);
  if (items.length === 0) return 0;
  const { data, error } = await sb
    .from(TABLA)
    .update({ stripe_invoice_item_id: null })
    .in('stripe_invoice_item_id', items)
    .eq('status', 'pending')
    .select('id');
  if (error) {
    if (esTablaFaltante(error)) return 0;
    throw new Error(`${TABLA} liberar: ${error.message}`);
  }
  return (data ?? []).length;
}
