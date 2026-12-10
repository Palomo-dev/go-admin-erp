/**
 * SG-38 (9-dic-2026) — cuentas del «Resumen de la compra» de los diálogos de
 * Plan y facturación. Puro (cliente y pruebas). Mismo redondeo que el cobro
 * (`ivaCentavos` de `src/lib/stripe/preciosCompras.ts`): al centavo.
 */
import { decimalesDeMoneda } from '@/lib/utils/moneda';

/** IVA en la menor unidad de la moneda; 0 si el servidor no lo suma. */
export function ivaDeCompra(netoMenor: number, pct: number | null | undefined): number {
  if (!pct || pct <= 0 || !Number.isFinite(netoMenor)) return 0;
  return Math.round((netoMenor * pct) / 100);
}

/** Neto + IVA: lo que se paga hoy. */
export function totalConIva(netoMenor: number, pct: number | null | undefined): number {
  return netoMenor + ivaDeCompra(netoMenor, pct);
}

/**
 * Importe de compra (menor unidad → texto). Sin decimales si es entero
 * («US$ 25», «$ 8.000»), con 2 si no («US$ 0,20»). Las monedas sin decimales
 * (tabla única `decimalesDeMoneda`) nunca los llevan.
 */
export function formatoCompra(menor: number, moneda: string, locale: string): string {
  const codigo = (moneda || 'usd').toUpperCase();
  const valor = menor / 100;
  const sinDecimales = decimalesDeMoneda(codigo) === 0;
  const entero = Number.isInteger(valor) || sinDecimales;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: codigo,
    minimumFractionDigits: entero ? 0 : 2,
    maximumFractionDigits: entero ? 0 : 2,
  }).format(sinDecimales ? Math.round(valor) : valor);
}

/** Tasa a USD que sirve `GET /api/organizacion/compras/precio` (`tasasUsd`), por moneda en minúscula. */
export type TasasUsdCompra = Record<string, { porUsd: number; fecha: string; fuente?: string | null }>;

/**
 * SG-38 (10-dic): equivalente en centavos de USD de un importe en otra moneda,
 * con la tasa del servidor (`currency_rates`). `null` si la moneda ya es USD o no
 * hay tasa: entonces se muestra solo el valor en su moneda.
 */
export function equivalenteUsdCentavos(menor: number, moneda: string, tasas: TasasUsdCompra | null | undefined): number | null {
  const clave = (moneda || '').toLowerCase();
  if (!clave || clave === 'usd' || !Number.isFinite(menor)) return null;
  const tasa = tasas?.[clave]?.porUsd;
  if (!tasa || !(tasa > 0)) return null;
  return Math.round(menor / tasa);
}

/**
 * SG-38 (10-dic): créditos de IA de regalo de un paquete con `pct` % de bonificación.
 * Entero hacia abajo, igual que el trigger de la base que los acredita
 * (`fn_aplicar_creditos_compra_ia`, SQL `docs/sg38-precios/bono-creditos-ia/`).
 */
export function creditosDeBono(creditos: number, pct: number): number {
  if (!Number.isFinite(creditos) || creditos <= 0 || !Number.isFinite(pct) || pct <= 0) return 0;
  return Math.floor((creditos * pct) / 100);
}
