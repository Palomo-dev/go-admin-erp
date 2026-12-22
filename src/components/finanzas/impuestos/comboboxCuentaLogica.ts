/**
 * Lógica pura del selector con buscador de cuentas contables para impuestos,
 * retenciones y autorretenciones.
 *
 * Prioriza los prefijos relevantes del PUC en la parte superior de la lista sin
 * excluir ninguna otra cuenta de detalle activa de la misma clase.
 */

export interface CuentaOpcion {
  codigo: string;
  nombre: string;
  parent_code?: string | null;
}

export const PREFIJOS_CUENTA = {
  retencionCompras: ['2365', '2366', '2367', '2368', '240870'],
  autorretencionCredito: ['2366', '2365', '2367', '2368'],
  retencionVentas: ['1355'],
  autorretencionDebito: ['1355'],
  ivaVentas: ['240805', '2408'],
  ivaDevolucionVentas: ['240855', '240805', '2408'],
  ivaCompras: ['240850', '240810', '2408'],
  ivaGastosServicios: ['240860', '240850', '240810', '2408'],
  ivaDevolucionCompras: ['240810', '240850', '2408'],
  inc: ['2495', '2408'],
  otroImpuesto: ['2495', '2408'],
} as const;

export function normalizarTextoBusqueda(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Índice de prioridad según el primer prefijo que coincide con el código.
 * Si ninguno coincide devuelve `prefijos.length` para que quede al final,
 * nunca excluido.
 */
export function indicePrioridadPrefijo(codigo: string, prefijos: readonly string[]): number {
  for (let i = 0; i < prefijos.length; i++) {
    if (codigo.startsWith(prefijos[i])) return i;
  }
  return prefijos.length;
}

/**
 * Ordena las cuentas poniendo primero las que coinciden con `prefijos` (en el
 * orden de los prefijos y luego por código ascendente) y después el resto de
 * cuentas activas de detalle (por código ascendente).
 */
export function ordenarCuentasPorPrefijos<T extends { codigo: string }>(
  cuentas: readonly T[],
  prefijos: readonly string[],
): T[] {
  return cuentas.slice().sort((a, b) => {
    const pa = indicePrioridadPrefijo(a.codigo, prefijos);
    const pb = indicePrioridadPrefijo(b.codigo, prefijos);
    if (pa !== pb) return pa - pb;
    return a.codigo.localeCompare(b.codigo);
  });
}

/** Filtra cuentas por código o nombre (sin distinguir mayúsculas ni tildes). */
export function filtrarCuentas<T extends { codigo: string; nombre: string }>(
  cuentas: readonly T[],
  busqueda: string,
): T[] {
  const q = normalizarTextoBusqueda(busqueda);
  if (!q) return cuentas.slice();
  return cuentas.filter(
    (c) =>
      normalizarTextoBusqueda(c.codigo).includes(q) ||
      normalizarTextoBusqueda(c.nombre).includes(q),
  );
}

/**
 * Sugiere una cuenta real de detalle de `cuentasDetalle` (nunca una cuenta de
 * título). Revisa primero `preferidas` exactas y luego los `prefijos` en orden.
 */
export function sugerirCuentaDetalle<T extends { codigo: string }>(
  cuentasDetalle: readonly T[],
  prefijos: readonly string[],
  preferidas: readonly string[] = [],
): string | null {
  const codigos = new Set(cuentasDetalle.map((c) => c.codigo));
  for (const pref of preferidas) {
    if (codigos.has(pref)) return pref;
  }
  const ordenadas = ordenarCuentasPorPrefijos(cuentasDetalle, prefijos);
  const prioritaria = ordenadas.find((c) => indicePrioridadPrefijo(c.codigo, prefijos) < prefijos.length);
  return prioritaria?.codigo ?? null;
}
