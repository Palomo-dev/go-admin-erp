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
