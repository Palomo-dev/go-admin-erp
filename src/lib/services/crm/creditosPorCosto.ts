/**
 * SG-38 §2.2 — regla de créditos de IA por costo real (puro, sin BD).
 *
 *   créditos = max(1, ceil(costo_real_USD / divisor))     divisor = 0,07 (editable)
 *
 * El costo real sale de los tokens de ENTRADA, SALIDA y RAZONAMIENTO de ESA
 * llamada con los precios vigentes de `provider_pricing` (por millón de
 * tokens). Los de razonamiento se facturan como salida; en OpenAI y xAI ya
 * vienen DENTRO de los de salida (`reasoningIncludedInOutput`, por defecto
 * true) y no se suman dos veces.
 *
 * El divisor es configurable por entorno (`AI_CREDIT_COST_DIVISOR_USD`), sin
 * tocar código. El precio de venta del crédito sale de `pricing_config`.
 */

export const DIVISOR_COSTO_CREDITO_USD_DEFECTO = 0.07;

export function divisorCostoCredito(): number {
  const v = Number(process.env.AI_CREDIT_COST_DIVISOR_USD ?? DIVISOR_COSTO_CREDITO_USD_DEFECTO);
  return Number.isFinite(v) && v > 0 ? v : DIVISOR_COSTO_CREDITO_USD_DEFECTO;
}

export type ProveedorIa = 'openai' | 'google' | 'anthropic' | 'xai' | 'elevenlabs';

/** Proveedor de `provider_pricing` según el nombre del modelo. */
export function proveedorDeModelo(model: string): ProveedorIa {
  const m = model.toLowerCase();
  if (m.startsWith('gemini')) return 'google';
  if (m.startsWith('claude')) return 'anthropic';
  if (m.startsWith('grok')) return 'xai';
  if (m.startsWith('scribe') || m.startsWith('eleven')) return 'elevenlabs';
  return 'openai';
}

/** 'gpt-5.6-luna' → 'gpt_5_6_luna'; 'claude-haiku-5.5' → 'claude_haiku_5_5'. */
export function skuBaseDeModelo(model: string): string {
  return model
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Modelos «pro» de OpenAI (≥ US$80 por millón de salida): no se ofrecen ni se
 * aceptan (a 20 centavos por crédito pueden dar pérdida).
 */
export function esModeloProOpenAI(model: string): boolean {
  const m = model.toLowerCase();
  return proveedorDeModelo(m) === 'openai' && /(^|[-_.])pro($|[-_.])/.test(m);
}

export interface TokensLlamada {
  input: number;
  output: number;
  /** Tokens de razonamiento («thinking»), si el proveedor los informa. */
  reasoning?: number;
  /** Parte de `input` servida desde caché (se cobra a la tarifa `_cached` si existe). */
  cached?: number;
  /** true (defecto): `output` ya incluye los de razonamiento (OpenAI, xAI). */
  reasoningIncludedInOutput?: boolean;
}

export interface PreciosModelo {
  /** USD por millón de tokens. */
  input: number | null;
  output: number | null;
  cached?: number | null;
}

const entero = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** Costo en USD de la llamada; null si falta el precio de entrada o de salida. */
export function costoDeTokens(t: TokensLlamada, p: PreciosModelo): number | null {
  if (p.input == null || p.output == null) return null;
  const input = entero(t.input);
  const cached = Math.min(entero(t.cached), input);
  const reasoning = entero(t.reasoning);
  const output = entero(t.output) + (t.reasoningIncludedInOutput === false ? reasoning : 0);
  const precioCache = p.cached ?? p.input;
  const usd = ((input - cached) * p.input + cached * precioCache + output * p.output) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

/** max(1, ceil(costo / divisor)). */
export function creditosPorCosto(costoUsd: number, divisor: number = divisorCostoCredito()): number {
  if (!Number.isFinite(costoUsd) || costoUsd <= 0) return 1;
  // Tolerancia para que 0,14 / 0,07 no dé 2,0000000004 → 3.
  return Math.max(1, Math.ceil(costoUsd / divisor - 1e-9));
}

/** ¿Los créditos cobrados (a su precio de venta en USD) cubren el costo real? */
export function cubreElCosto(creditos: number, precioCreditoUsd: number, costoUsd: number): boolean {
  return creditos * precioCreditoUsd + 1e-9 >= costoUsd;
}
