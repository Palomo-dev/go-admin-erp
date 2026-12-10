/**
 * SG-38 (9-dic-2026) — cuentas del «Resumen de la compra» de los diálogos de
 * Plan y facturación. Puro (cliente y pruebas). Mismo redondeo que el cobro
 * (`ivaCentavos` de `src/lib/stripe/preciosCompras.ts`): al centavo.
 */

/** IVA en la menor unidad de la moneda; 0 si el servidor no lo suma. */
export function ivaDeCompra(netoMenor: number, pct: number | null | undefined): number {
  if (!pct || pct <= 0 || !Number.isFinite(netoMenor)) return 0;
  return Math.round((netoMenor * pct) / 100);
}

/** Neto + IVA: lo que se paga hoy. */
export function totalConIva(netoMenor: number, pct: number | null | undefined): number {
  return netoMenor + ivaDeCompra(netoMenor, pct);
}
