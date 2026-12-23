/**
 * Precio de las compras de cupo (usuarios y sucursales extra, créditos de IA).
 *
 * Una sola definición para cobrar y para mostrar: la usan
 * `/api/stripe/create-addon-subscription` y `/api/stripe/purchase-ai-credits`
 * al crear el cobro, y `/api/organizacion/compras/precio` para el desglose del
 * diálogo «Comprar …» (Figma 08, sección 9). Antes el diálogo traía sus propios
 * precios cableados y podía mostrar uno distinto del que se cobraba.
 *
 * Solo servidor: recibe un cliente de servicio y una organización YA validada.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type TipoComplemento = 'extra_users' | 'extra_branches' | 'phone_number';

export const TIPOS_COMPLEMENTO: readonly TipoComplemento[] = ['extra_users', 'extra_branches', 'phone_number'];

/**
 * Respaldo si el plan no tiene fila en `addon_pricing` (centavos de USD). La
 * tabla manda siempre. El número de teléfono NO tiene respaldo: si su plan no
 * lo tiene en `addon_pricing`, no se vende (SG-38 §2.4).
 *
 * Decisión de Juan (9-dic-2026): usuario extra US$5/mes y sucursal extra
 * US$20/mes en TODOS los planes. Antes el respaldo era 10 y 8 y lo veían los
 * planes sin fila (Ultimate, Pro, Business, Free).
 */
export const PRECIO_COMPLEMENTO_RESPALDO: Partial<Record<TipoComplemento, number>> = {
  extra_users: 500,
  extra_branches: 2000,
};

/**
 * Cantidades que se ofrecen como paquete en «Comprar usuarios / sucursales»
 * (Figma 08 `421:172834`, `421:173516`). Las sirve
 * `GET /api/organizacion/compras/precio`: la pantalla ya no las tiene fijas.
 * Valor por defecto del servidor; el precio de cada una sale de `addon_pricing`.
 */
export const PAQUETES_COMPLEMENTO: Record<'extra_users' | 'extra_branches', readonly number[]> = {
  extra_users: [5, 10, 25, 50],
  extra_branches: [1, 3, 5, 10],
};

/**
 * IVA que el cobro suma aparte a cada complemento mensual. Mismo criterio que
 * `POST /api/stripe/create-addon-subscription`: solo el número de teléfono lleva
 * IVA aparte; usuario y sucursal no.
 */
export function ivaPctComplemento(tipo: TipoComplemento): number {
  return tipo === 'phone_number' ? ivaRecargasPct() : 0;
}

/**
 * Próximo cobro de un complemento mensual comprado hoy: los extras son una
 * suscripción mensual aparte que cobra desde el día de la compra (sin
 * prorrateo), así que el siguiente cobro es el mismo día del mes siguiente.
 */
export function proximoCobroComplemento(hoy: Date = new Date()): string {
  const d = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth() + 1, 1));
  const ultimo = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(hoy.getUTCDate(), ultimo));
  return d.toISOString().slice(0, 10);
}

/** El complemento no tiene precio para el plan de la organización. */
export class PrecioNoDisponibleError extends Error {
  constructor(tipo: string) {
    super(`El complemento ${tipo} no está disponible para tu plan.`);
    this.name = 'PrecioNoDisponibleError';
  }
}

/** Respaldo si no hay `pricing_config` activo (centavos de USD por crédito). */
export const PRECIO_CREDITO_RESPALDO = 4;

export interface PrecioComplemento {
  planCode: string;
  unitarioCentavos: number;
  moneda: string;
  minimo: number;
  maximo: number | null;
}

export async function precioComplemento(
  supabase: SupabaseClient,
  organizationId: number,
  tipo: TipoComplemento,
): Promise<PrecioComplemento> {
  // Un fallo de lectura LANZA: seguir con el respaldo podría cobrar un precio que Juan ya cambió.
  const { data: planData, error: errPlan } = await supabase.rpc('get_current_plan', { org_id: organizationId });
  if (errPlan) throw new Error(`Plan de la organización: ${errPlan.message}`);
  const fila = (Array.isArray(planData) ? planData[0] : planData) as { plan_code?: string; code?: string } | null | undefined;
  const planCode = fila?.plan_code || fila?.code || 'free';

  const { data: precio, error } = await supabase
    .from('addon_pricing')
    .select('unit_price_monthly_cents, currency, min_quantity, max_quantity, is_active')
    .eq('plan_code', planCode)
    .eq('addon_type', tipo)
    .maybeSingle();
  if (error) throw new Error(`addon_pricing: ${error.message}`);

  // El respaldo es solo para un plan SIN fila. Con la fila apagada («no se vende» en el panel) o
  // en 0, el extra no se ofrece: antes caía al respaldo y se seguía vendiendo.
  if (precio?.is_active === false) throw new PrecioNoDisponibleError(tipo);
  const unitario = precio ? precio.unit_price_monthly_cents : PRECIO_COMPLEMENTO_RESPALDO[tipo];
  if (!unitario) throw new PrecioNoDisponibleError(tipo);
  return {
    planCode,
    unitarioCentavos: unitario,
    moneda: precio?.currency || 'usd',
    minimo: precio?.min_quantity || 1,
    maximo: precio?.max_quantity ?? null,
  };
}

export async function precioCreditosIa(supabase: SupabaseClient): Promise<{ unitarioCentavos: number; moneda: string }> {
  const { data, error } = await supabase
    .from('pricing_config')
    .select('ai_credit_unit_price, currency')
    .eq('config_key', 'enterprise_default')
    .eq('is_active', true)
    .maybeSingle();
  if (error) throw new Error(`pricing_config: ${error.message}`);
  return {
    unitarioCentavos: data?.ai_credit_unit_price || PRECIO_CREDITO_RESPALDO,
    moneda: data?.currency || 'usd',
  };
}

// ─── SG-38 fase 2: catálogos de paquetes (pago único) ──────────────────────
// Todas las cifras salen de tablas editables. Si la tabla no existe todavía
// (SQL de SG-38 sin aplicar) devuelven [] y quien llama decide el respaldo.

export interface PaqueteCreditosIa {
  code: string;
  name: string;
  credits: number;
  priceCents: number;
  currency: string;
}

export async function paquetesCreditosIa(supabase: SupabaseClient): Promise<PaqueteCreditosIa[]> {
  const { data, error } = await supabase
    .from('ai_credit_pack_catalog')
    .select('code, name, credits, price_cents, currency, sort_order')
    .eq('is_active', true)
    .order('sort_order', { ascending: true });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>)
    .map((f) => ({
      code: String(f.code),
      name: String(f.name ?? f.code),
      credits: Number(f.credits),
      priceCents: Number(f.price_cents),
      currency: String(f.currency ?? 'usd'),
    }))
    .filter((p) => Number.isInteger(p.credits) && p.credits > 0 && Number.isFinite(p.priceCents) && p.priceCents >= 0)
    .sort((a, b) => a.credits - b.credits);
}

export interface PaqueteRecargaComm {
  code: string;
  channel: 'sms' | 'whatsapp' | 'voice';
  amount: number;
  priceCents: number;
  currency: string;
}

/** Recargas activas. Hoy solo voz (SMS y WhatsApp no tienen precio: no se ofrecen). */
export async function recargasComm(supabase: SupabaseClient): Promise<PaqueteRecargaComm[]> {
  const { data, error } = await supabase
    .from('comm_recharge_catalog')
    .select('code, channel, amount, price_cents, currency')
    .eq('is_active', true)
    .order('amount', { ascending: true });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>)
    .map((f) => ({
      code: String(f.code),
      channel: String(f.channel) as PaqueteRecargaComm['channel'],
      amount: Number(f.amount),
      priceCents: Number(f.price_cents),
      currency: String(f.currency ?? 'usd'),
    }))
    .filter((p) => p.amount > 0 && p.priceCents > 0);
}

export interface PaqueteFacturas {
  code: string;
  kind: 'pack' | 'certificate';
  name: string;
  quantity: number | null;
  unitPriceCop: number | null;
  priceCop: number;
  validMonths: number;
  /** Moneda de las columnas `*_cop` del catálogo (pesos colombianos). */
  moneda: string;
}

/** Las columnas del catálogo de facturas son en pesos (`price_cop`). */
export const MONEDA_PAQUETES_FACTURAS = 'cop';

export async function paquetesFacturas(supabase: SupabaseClient): Promise<PaqueteFacturas[]> {
  const { data, error } = await supabase
    .from('invoice_pack_catalog')
    .select('code, kind, name, quantity, unit_price_cop, price_cop, valid_months')
    .eq('is_active', true)
    .order('price_cop', { ascending: true });
  if (error || !Array.isArray(data)) return [];
  return (data as Array<Record<string, unknown>>)
    .map((f) => ({
      code: String(f.code),
      kind: (f.kind === 'certificate' ? 'certificate' : 'pack') as PaqueteFacturas['kind'],
      name: String(f.name ?? f.code),
      quantity: f.quantity == null ? null : Number(f.quantity),
      unitPriceCop: f.unit_price_cop == null ? null : Number(f.unit_price_cop),
      priceCop: Number(f.price_cop),
      validMonths: Number(f.valid_months ?? 12) || 12,
      moneda: MONEDA_PAQUETES_FACTURAS,
    }))
    .filter((p) => Number.isFinite(p.priceCop) && p.priceCop > 0);
}

/**
 * IVA que se suma APARTE a las recargas de minutos y al número de teléfono
 * (SG-38 §2.4, criterio del Contador). Editable por entorno
 * (`SG38_IVA_RECARGAS_PCT`); 0 lo apaga.
 */
export function ivaRecargasPct(): number {
  const v = Number(process.env.SG38_IVA_RECARGAS_PCT ?? '19');
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : 19;
}

/** IVA en centavos sobre un neto en centavos (redondeo al centavo). */
export function ivaCentavos(netoCentavos: number, pct: number = ivaRecargasPct()): number {
  return Math.round((netoCentavos * pct) / 100);
}

// ─── SG-38 decisiones de Juan (10-dic-2026): bonificación de créditos y tasa USD ──
// Solo para MOSTRAR (`/api/organizacion/compras/precio`). No cambian el cobro:
// `paquetesCreditosIa` y los Checkouts siguen igual.

/**
 * Bonificación por paquete de créditos de IA (`ai_credit_pack_catalog.bonus_pct`,
 * SQL `docs/sg38-precios/bono-creditos-ia/`). La base es la que acredita el bono
 * (trigger `fn_aplicar_creditos_compra_ia`), con la misma regla.
 *
 * Respaldo: SIN columna (SQL sin aplicar) → `{}` = 0 % en todos. Es lo coherente con
 * la fuente única existente: hoy la base no acredita bono, así que la pantalla no
 * lo promete hasta que el SQL esté aplicado.
 */
export async function bonosCreditosIa(supabase: SupabaseClient): Promise<Record<string, number>> {
  const { data, error } = await supabase.from('ai_credit_pack_catalog').select('code, bonus_pct').eq('is_active', true);
  if (error || !Array.isArray(data)) return {};
  const bonos: Record<string, number> = {};
  for (const f of data as Array<{ code?: unknown; bonus_pct?: unknown }>) {
    const pct = Number(f.bonus_pct);
    if (typeof f.code === 'string' && Number.isFinite(pct) && pct > 0 && pct <= 100) bonos[f.code] = pct;
  }
  return bonos;
}

export interface TasaUsd {
  /** Unidades de la moneda por 1 USD. */
  porUsd: number;
  /** Día de la tasa (`currency_rates.rate_date`). */
  fecha: string;
  fuente: string | null;
}

/**
 * Tasa de cambio a USD de cada moneda pedida, la más reciente de `currency_rates`
 * (base USD; la actualiza a diario el proceso de tasas). Sin fila → la moneda no
 * aparece y la pantalla muestra solo el valor en su moneda. Nunca fija en código.
 */
export async function tasasUsd(supabase: SupabaseClient, monedas: readonly string[]): Promise<Record<string, TasaUsd>> {
  const codigos = Array.from(new Set(monedas.map((m) => m.toUpperCase()).filter((m) => m && m !== 'USD')));
  const tasas: Record<string, TasaUsd> = {};
  await Promise.all(
    codigos.map(async (codigo) => {
      const { data, error } = await supabase
        .from('currency_rates')
        .select('rate, rate_date, source')
        .eq('code', codigo)
        .eq('base_currency_code', 'USD')
        .order('rate_date', { ascending: false })
        .limit(1)
        .maybeSingle();
      const fila = data as { rate?: unknown; rate_date?: unknown; source?: unknown } | null;
      const porUsd = Number(fila?.rate);
      if (error || !fila || !(porUsd > 0) || typeof fila.rate_date !== 'string') return;
      tasas[codigo.toLowerCase()] = { porUsd, fecha: fila.rate_date, fuente: typeof fila.source === 'string' ? fila.source : null };
    }),
  );
  return tasas;
}
