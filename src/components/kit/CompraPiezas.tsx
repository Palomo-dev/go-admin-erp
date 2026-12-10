'use client';

/**
 * Piezas del diálogo de compra (Figma 08: «Comprar Usuarios Extra» `421:172834`,
 * «Comprar Sucursales Extra» `421:173516`, «Comprar Créditos de IA»
 * `421:176765`, sin impuesto `433:197143`, hoja móvil `425:177471`):
 *
 * - `OpcionPaquete`: tarjeta de paquete con ✓ al elegirla, precio en
 *   `brand-deep` y la insignia «Popular». En móvil va en una fila: nombre a
 *   la izquierda y precio a la derecha.
 * - `ResumenCompra`: bloque «Resumen de la compra» sobre `bg-subtle` con
 *   filas, total en azul y nota.
 *
 * Las usan `DialogoCompra` (usuarios, sucursales, créditos) y el diálogo de
 * «Recargas y paquetes» (minutos, facturas, firma, número): mismo dibujo.
 */
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/utils/Utils';
import { StatusBadge } from './StatusBadge';

export interface OpcionPaqueteProps {
  titulo: string;
  precio: ReactNode;
  detalle?: ReactNode;
  seleccionada: boolean;
  onSeleccionar: () => void;
  /** Texto de la insignia («Popular»); sin texto no hay insignia. */
  insignia?: string;
  deshabilitada?: boolean;
}

/**
 * En celular y tableta (< lg, donde el diálogo es hoja inferior) la tarjeta es
 * una fila a todo el ancho: nombre a la izquierda, precio y ✓ a la derecha
 * (`425:177471`). En escritorio, tarjeta en rejilla de 2 (`421:172834`).
 */
export function OpcionPaquete({ titulo, precio, detalle, seleccionada, onSeleccionar, insignia, deshabilitada }: OpcionPaqueteProps) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={seleccionada}
      disabled={deshabilitada}
      onClick={onSeleccionar}
      onKeyDown={(e) => {
        if (e.key === ' ') {
          e.preventDefault();
          onSeleccionar();
        }
      }}
      className={cn(
        'flex w-full min-w-0 items-center justify-between gap-3 rounded-lg border-2 bg-surface p-4 text-left transition-colors',
        'lg:flex-col lg:items-start lg:justify-start lg:gap-1.5',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2',
        'disabled:cursor-not-allowed disabled:opacity-50',
        seleccionada ? 'border-line-brand bg-brand-tint' : 'border-line hover:bg-hover',
      )}
    >
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-fg">
          <span className="min-w-0">{titulo}</span>
          {seleccionada && <Check aria-hidden="true" className="hidden size-4 shrink-0 text-fg-secondary lg:inline" strokeWidth={2} />}
        </span>
        {/* En celular el detalle va bajo el nombre (antes se ocultaba y se perdía, p. ej. la bonificación). */}
        {detalle ? <span className="text-xs text-fg-secondary lg:hidden">{detalle}</span> : null}
        {insignia ? (
          <span className="lg:hidden">
            <StatusBadge estado="popular" etiqueta={insignia} tono="marca" apariencia="solido" tamano="sm" />
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2 lg:flex-col lg:items-start lg:gap-1.5">
        <span className={cn('text-base font-semibold tabular-nums', seleccionada ? 'text-brand-deep' : 'text-fg')}>{precio}</span>
        {seleccionada && <Check aria-hidden="true" className="size-4 shrink-0 text-fg-secondary lg:hidden" strokeWidth={2} />}
        {detalle ? <span className="hidden text-xs text-fg-secondary lg:inline">{detalle}</span> : null}
        {insignia ? (
          <span className="hidden lg:inline-flex">
            <StatusBadge estado="popular" etiqueta={insignia} tono="marca" apariencia="solido" tamano="sm" />
          </span>
        ) : null}
      </span>
    </button>
  );
}

export interface FilaResumenCompra {
  etiqueta: ReactNode;
  valor: ReactNode;
}

export interface ResumenCompraProps {
  titulo: string;
  filas: FilaResumenCompra[];
  totalEtiqueta: string;
  total: ReactNode;
  nota?: ReactNode;
  className?: string;
}

export function ResumenCompra({ titulo, filas, totalEtiqueta, total, nota, className }: ResumenCompraProps) {
  return (
    <section aria-label={titulo} className={cn('flex flex-col gap-2 rounded-lg bg-subtle p-4', className)}>
      <h3 className="text-xs font-semibold text-fg-secondary">{titulo}</h3>
      <dl className="flex flex-col gap-1.5 text-sm">
        {filas.map((f, i) => (
          <div key={i} className="flex justify-between gap-3">
            <dt className="text-fg-secondary">{f.etiqueta}</dt>
            <dd className="text-right tabular-nums text-fg">{f.valor}</dd>
          </div>
        ))}
        <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-2">
          <dt className="font-semibold text-fg">{totalEtiqueta}</dt>
          <dd className="text-lg font-semibold tabular-nums text-brand-deep">{total}</dd>
        </div>
      </dl>
      {nota ? <p className="text-xs text-fg-muted">{nota}</p> : null}
    </section>
  );
}
