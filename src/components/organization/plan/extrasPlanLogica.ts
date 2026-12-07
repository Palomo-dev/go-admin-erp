/** SG-38 fase 2 — lógica pura de «Recargas y paquetes» (ExtrasPlan). */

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
export interface PreciosExtras {
  telefono: { unitarioCentavos: number; moneda: string } | null;
  recargasMinutos: Recarga[];
  paquetesFacturas: PaqueteFactura[];
  ivaRecargasPct: number;
}

/** Puro: qué bloques hay que mostrar. */
export function bloquesExtras(p: PreciosExtras | null): { minutos: boolean; facturas: boolean; telefono: boolean } {
  return {
    minutos: !!p && p.recargasMinutos.length > 0,
    facturas: !!p && p.paquetesFacturas.length > 0,
    telefono: !!p?.telefono,
  };
}
