/** SG-38 — lógica pura de «Recargas y paquetes» (ExtrasPlan). */

export interface Recarga {
  code: string;
  amount: number;
  priceCents: number;
  currency: string;
}
export interface PaqueteFactura {
  code: string;
  kind: 'pack' | 'certificate';
  name: string;
  quantity: number | null;
  unitPriceCop: number | null;
  priceCop: number;
  validMonths: number;
  moneda?: string;
}
import type { TasasUsdCompra } from '@/lib/organizacion/compraResumen';

export interface PreciosExtras {
  telefono: { unitarioCentavos: number; moneda: string; ivaPct?: number } | null;
  recargasMinutos: Recarga[];
  paquetesFacturas: PaqueteFactura[];
  ivaRecargasPct: number;
  /** SG-38 (10-dic): tasa a USD por moneda (`currency_rates`); sin dato → solo la moneda del cobro. */
  tasasUsd?: TasasUsdCompra;
}

export type BloqueExtra = 'minutos' | 'facturas' | 'firma' | 'telefono';

/**
 * Puro: qué bloques hay que mostrar. El número de teléfono se ve SIEMPRE
 * (decisión de Juan, 9-dic-2026: se vende en todos los planes); si el plan
 * aún no tiene precio en `addon_pricing`, la tarjeta dice que no está
 * disponible (`telefonoDisponible = false`).
 */
export function bloquesExtras(p: PreciosExtras | null): {
  minutos: boolean;
  facturas: boolean;
  firma: boolean;
  telefono: boolean;
  telefonoDisponible: boolean;
} {
  return {
    minutos: !!p && p.recargasMinutos.length > 0,
    facturas: !!p && p.paquetesFacturas.some((f) => f.kind === 'pack'),
    firma: !!p && p.paquetesFacturas.some((f) => f.kind === 'certificate'),
    telefono: !!p,
    telefonoDisponible: !!p?.telefono,
  };
}

/**
 * Lo que de verdad vende este plan, en orden, para el texto de la tarjeta
 * (antes era fijo: «Minutos de voz, facturas electrónicas y número de
 * teléfono» aunque el plan no vendiera el número).
 */
export function bloquesQueSeVenden(p: PreciosExtras | null): BloqueExtra[] {
  const b = bloquesExtras(p);
  const lista: BloqueExtra[] = [];
  if (b.minutos) lista.push('minutos');
  if (b.facturas) lista.push('facturas');
  if (b.firma) lista.push('firma');
  if (b.telefonoDisponible) lista.push('telefono');
  return lista;
}
