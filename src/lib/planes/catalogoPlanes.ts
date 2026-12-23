/**
 * Catálogo de planes (SG-38, plan de US$10 / US$120 al año): reglas PURAS sobre
 * la fila de `plans`. Nada fijo por código de plan: todo sale de las columnas y
 * de `plans.features` (editables en la tabla).
 *
 *  - `features.billing_period = 'annual'` → el plan SOLO se cobra por año
 *    (precio `price_usd_year`, `stripe_price_yearly_id`).
 *  - `features.free_year_no_card = true` → la prueba (`trial_days`) se da sin
 *    tarjeta y sin Stripe, con la marca local `gratis_365_*` que ya protege
 *    `protegerGratisVigente.ts`.
 *  - `features.popular` → etiqueta «Popular» en el selector.
 *  - `is_custom_enterprise` → tarjeta «hablemos», sin precio.
 *
 * Nota: en la base `subscriptions.billing_period` solo admite 'monthly' | 'yearly'
 * (CHECK subscriptions_billing_period_check). El periodo anual se guarda como
 * 'yearly'; 'annual' es solo el valor de `plans.features.billing_period`.
 */
import { DEFAULT_TIMEZONE } from '@/lib/utils/dateCore';
import { PREFIJO_MARCA_GRATIS } from '@/lib/stripe/protegerGratisVigente';

export interface FilaPlan {
  id?: number;
  code: string;
  name?: string | null;
  is_active?: boolean | null;
  is_custom_enterprise?: boolean | null;
  price_usd_month?: number | string | null;
  price_usd_year?: number | string | null;
  trial_days?: number | null;
  max_modules?: number | null;
  max_users?: number | null;
  max_branches?: number | null;
  max_invoices_monthly?: number | null;
  ai_credits_monthly?: number | null;
  comm_voice_minutes_monthly?: number | null;
  stripe_price_monthly_id?: string | null;
  stripe_price_yearly_id?: string | null;
  features?: Record<string, unknown> | null;
}

/** Días de prueba por defecto si el plan no los define (`trial_days` null). */
export const DIAS_PRUEBA_RESPALDO = 15;

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

const rasgo = (plan: FilaPlan | null | undefined, clave: string): unknown =>
  plan?.features && typeof plan.features === 'object' ? (plan.features as Record<string, unknown>)[clave] : undefined;

const verdadero = (v: unknown): boolean => v === true || v === 'true';

/** El plan solo se cobra por año (`features.billing_period = 'annual'`). */
export function esPlanSoloAnual(plan: FilaPlan | null | undefined): boolean {
  const p = rasgo(plan, 'billing_period');
  return p === 'annual' || p === 'yearly';
}

/** Prueba sin tarjeta ni Stripe (`features.free_year_no_card`). */
export function anioGratisSinTarjeta(plan: FilaPlan | null | undefined): boolean {
  return verdadero(rasgo(plan, 'free_year_no_card'));
}

export function esPopular(plan: FilaPlan | null | undefined): boolean {
  return verdadero(rasgo(plan, 'popular'));
}

export function esEnterpriseAMedida(plan: FilaPlan | null | undefined): boolean {
  return plan?.is_custom_enterprise === true;
}

/**
 * Plan «ofrecido» en autoservicio (el de US$10 / US$120 al año con el primer año
 * gratis). Indicador de DATOS, sin código de plan fijo:
 *  - `features.offered_self_service = true` (propuesta explícita), o
 *  - `features.free_year_no_card = true` (ya lo pone el bloque A de SG-38).
 * Tiene que estar activo y no ser Enterprise a medida.
 */
export function esPlanOfrecidoAutoservicio(plan: FilaPlan | null | undefined): boolean {
  if (!plan || plan.is_active === false || esEnterpriseAMedida(plan)) return false;
  return verdadero(rasgo(plan, 'offered_self_service')) || anioGratisSinTarjeta(plan);
}

export function hayPlanOfrecidoAutoservicio(planes: readonly FilaPlan[] | null | undefined): boolean {
  return (planes ?? []).some(esPlanOfrecidoAutoservicio);
}

/** Dónde se listan los planes. */
export type AlcancePlanes =
  /** Catálogo como hoy: todos los activos elegibles + Enterprise (registro, cuenta congelada). */
  | 'catalogo'
  /** «Crear organización» dentro de la app: solo ofrecidos + Enterprise SI hay algún ofrecido; si no, como hoy. */
  | 'alta-app'
  /** Modal «Cambiar plan» de una org existente: su plan actual + ofrecidos + Enterprise. */
  | 'cambio-plan';

/**
 * Filas de `plans` que se muestran según el alcance. PURA.
 * Sin ningún plan ofrecido en la base, «alta-app» devuelve lo mismo que hoy
 * (nadie se quedaría solo con Enterprise).
 */
export function filasSegunAlcance(
  planes: FilaPlan[],
  alcance: AlcancePlanes,
  codigoPlanActual?: string | null,
): FilaPlan[] {
  if (alcance === 'catalogo') return planes;
  const hayOferta = hayPlanOfrecidoAutoservicio(planes);
  if (alcance === 'alta-app') {
    if (!hayOferta) return planes;
    return planes.filter((p) => esPlanOfrecidoAutoservicio(p) || esEnterpriseAMedida(p));
  }
  const actual = codigoDeSeleccion(codigoPlanActual);
  return planes.filter(
    (p) =>
      (actual !== '' && codigoDeSeleccion(p.code) === actual) ||
      esPlanOfrecidoAutoservicio(p) ||
      esEnterpriseAMedida(p),
  );
}

/** `trial_days` del plan; 15 solo si es null. 0 = sin prueba. */
export function diasDePruebaPlan(plan: FilaPlan | null | undefined): number {
  const d = plan?.trial_days;
  return d == null ? DIAS_PRUEBA_RESPALDO : Math.max(0, Math.trunc(d));
}

/** Periodo con que se cobra: el plan solo anual manda; si no, el elegido. */
export function periodoDeCobro(plan: FilaPlan | null | undefined, elegido: 'monthly' | 'yearly'): 'monthly' | 'yearly' {
  return esPlanSoloAnual(plan) ? 'yearly' : elegido;
}

/** Precio de Stripe del periodo (el anual si el plan es solo anual). */
export function precioStripeDelPlan(plan: FilaPlan | null | undefined, elegido: 'monthly' | 'yearly'): string | null {
  if (!plan) return null;
  return (periodoDeCobro(plan, elegido) === 'yearly' ? plan.stripe_price_yearly_id : plan.stripe_price_monthly_id) || null;
}

/** Precio mensual equivalente para ordenar (US$120/año = 10). */
export function precioMensualEquivalente(plan: FilaPlan): number | null {
  const m = num(plan.price_usd_month);
  if (m != null) return m;
  const a = num(plan.price_usd_year);
  return a == null ? null : a / 12;
}

/** Planes que se pueden elegir solos (activos, con precio, no Enterprise a medida). */
export function planesElegibles(planes: FilaPlan[]): FilaPlan[] {
  return planes
    .filter((p) => p.is_active !== false && !esEnterpriseAMedida(p) && precioMensualEquivalente(p) != null)
    .sort((a, b) => (precioMensualEquivalente(a) ?? Infinity) - (precioMensualEquivalente(b) ?? Infinity));
}

/** Plan por defecto: el activo más barato (no un código fijo). */
export function planPorDefecto(planes: FilaPlan[]): FilaPlan | null {
  return planesElegibles(planes)[0] ?? null;
}

/** No hay otro plan elegible más caro al que subir (Enterprise a medida siempre es tope). */
export function esPlanTope(plan: FilaPlan | null | undefined, activos: FilaPlan[]): boolean {
  if (!plan) return false;
  if (esEnterpriseAMedida(plan)) return true;
  const precio = precioMensualEquivalente(plan);
  if (precio == null) return false;
  return !planesElegibles(activos).some((p) => p.code !== plan.code && (precioMensualEquivalente(p) ?? 0) > precio);
}

/** `pro`, `business-yearly`, `esencial-yearly` → código del catálogo. */
export function codigoDeSeleccion(seleccion: string | null | undefined): string {
  return (seleccion || '').trim().toLowerCase().replace(/-yearly$/, '');
}

/**
 * Periodo de la selección del selector: las tarjetas anuales llevan el id
 * `code-yearly`; el plan solo anual también. Si no, el periodo elegido.
 */
export function periodoDeSeleccion(
  seleccion: string | null | undefined,
  elegido: 'monthly' | 'yearly',
  plan?: FilaPlan | null,
): 'monthly' | 'yearly' {
  if (/-yearly$/i.test((seleccion || '').trim())) return 'yearly';
  return esPlanSoloAnual(plan) ? 'yearly' : elegido;
}

/** Precio (USD) del plan para ese periodo, de la fila de `plans`. */
export function precioDelPlan(plan: FilaPlan | null | undefined, periodo: 'monthly' | 'yearly'): number | null {
  const v = periodo === 'yearly' ? plan?.price_usd_year : plan?.price_usd_month;
  return num(v);
}

/** Fecha de la marca en la zona de respaldo de la plataforma (DEFAULT_TIMEZONE): `2026_12_07`. */
export function fechaMarcaBogota(ahora: Date): string {
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(ahora)
    .split('-');
  return partes.join('_');
}

/**
 * Fila local del año gratis sin tarjeta: lo mismo que deja el trigger
 * `create_default_subscription` del bloque C (trialing, trial_end = ahora +
 * trial_days, marca `gratis_365_<fecha>` y `sin_tarjeta`), sin Stripe.
 */
export function suscripcionAnioGratis(plan: FilaPlan, ahora: Date, metadataPrevia?: Record<string, unknown> | null) {
  const dias = diasDePruebaPlan(plan) || 365;
  const fin = new Date(ahora.getTime() + dias * 86_400_000).toISOString();
  const previa = metadataPrevia && typeof metadataPrevia === 'object' && !Array.isArray(metadataPrevia) ? metadataPrevia : {};
  const yaTieneMarca = Object.keys(previa).some((k) => k.startsWith(PREFIJO_MARCA_GRATIS));
  const metadata: Record<string, unknown> = {
    ...previa,
    ...(yaTieneMarca
      ? {}
      : { [`${PREFIJO_MARCA_GRATIS}${fechaMarcaBogota(ahora)}`]: { pedido: `${plan.name ?? plan.code}: primer año gratis sin tarjeta` } }),
    sin_tarjeta: true,
  };
  return {
    ...(plan.id != null ? { plan_id: plan.id } : {}),
    status: 'trialing' as const,
    trial_start: ahora.toISOString(),
    trial_end: fin,
    current_period_start: ahora.toISOString(),
    current_period_end: fin,
    skip_trial: false,
    // Igual que el bloque C: anual si el plan es solo anual o tiene precio por año.
    billing_period: (esPlanSoloAnual(plan) || num(plan.price_usd_year) != null ? 'yearly' : 'monthly') as 'yearly' | 'monthly',
    metadata,
  };
}

/**
 * Días de prueba de un Checkout de plan. Si la organización ya tuvo el año
 * gratis sin tarjeta (marca `gratis_365_*` o `sin_tarjeta`), el pago al terminar
 * el año va SIN prueba. Si no, `trial_days` del plan (15 solo si es null), y
 * nada si ya tiene suscripción de Stripe.
 */
export function diasPruebaCheckout(
  plan: FilaPlan | null | undefined,
  local: { stripe_subscription_id?: string | null; metadata?: Record<string, unknown> | null } | null | undefined,
): number {
  if (local?.stripe_subscription_id) return 0;
  const md = local?.metadata && typeof local.metadata === 'object' ? local.metadata : null;
  if (md && (md.sin_tarjeta === true || Object.keys(md).some((k) => k.startsWith(PREFIJO_MARCA_GRATIS)))) return 0;
  return diasDePruebaPlan(plan);
}

/** Lo que muestra la tarjeta del plan, leído de la fila (sin textos por código). */
export function rasgosDelPlan(plan: FilaPlan): string[] {
  const r: string[] = [];
  const usuarios = plan.max_users ?? num(rasgo(plan, 'max_users'));
  const sucursales = plan.max_branches;
  r.push(usuarios == null ? 'Usuarios ilimitados' : `${usuarios} ${usuarios === 1 ? 'usuario' : 'usuarios'}`);
  r.push(sucursales == null ? 'Sucursales ilimitadas' : `${sucursales} ${sucursales === 1 ? 'sucursal' : 'sucursales'}`);
  if (plan.max_modules == null || verdadero(rasgo(plan, 'all_modules'))) r.push('Todos los módulos');
  else r.push(`Hasta ${plan.max_modules} módulos activos`);
  const facturas = plan.max_invoices_monthly;
  r.push(facturas == null ? 'Facturas electrónicas ilimitadas' : `${facturas} facturas electrónicas al mes`);
  const creditos = plan.ai_credits_monthly ?? num(rasgo(plan, 'ai_credits_month'));
  if (creditos != null) r.push(`${creditos} créditos de IA al mes`);
  const minutos = plan.comm_voice_minutes_monthly ?? num(rasgo(plan, 'voice_minutes_month'));
  if (minutos != null) r.push(`${minutos} minutos de voz`);
  const telefonos = num(rasgo(plan, 'max_phones'));
  if (telefonos != null) r.push(`${telefonos} ${telefonos === 1 ? 'teléfono' : 'teléfonos'}`);
  if (verdadero(rasgo(plan, 'everything_else_is_addon'))) r.push('Recarga lo que necesites');
  return r;
}

/** Ventana para marcar el año gratis después del alta (evita renovar la prueba a mano). */
export const VENTANA_ALTA_MS = 24 * 3_600_000;

/**
 * Qué escribir en la suscripción local al terminar el alta de un plan con año
 * gratis sin tarjeta. `null` = no tocar nada:
 *  - ya tiene suscripción de Stripe;
 *  - la fila tiene más de 24 h (no es un alta: no se regala otro año);
 *  - ya tiene la marca (la puso el trigger del bloque C): no se alarga la prueba.
 */
export function cambiosAnioGratisAlta(
  plan: FilaPlan,
  local: { plan_id?: number | null; stripe_subscription_id?: string | null; created_at?: string | null; metadata?: Record<string, unknown> | null } | null | undefined,
  ahora: Date,
): ReturnType<typeof suscripcionAnioGratis> | null {
  if (!local || !anioGratisSinTarjeta(plan)) return null;
  if (local.stripe_subscription_id) return null;
  const creada = local.created_at ? Date.parse(local.created_at) : NaN;
  if (!Number.isFinite(creada) || ahora.getTime() - creada > VENTANA_ALTA_MS) return null;
  const md = local.metadata && typeof local.metadata === 'object' && !Array.isArray(local.metadata) ? local.metadata : {};
  if (Object.keys(md).some((k) => k.startsWith(PREFIJO_MARCA_GRATIS))) return null;
  return suscripcionAnioGratis(plan, ahora, md);
}
