'use client';

/**
 * Medidor de uso del plan (Figma «02 Componentes» › `PlanUsageMeter` 619:378172):
 * etiqueta, cifra, «+ Comprar más» a la derecha y barra proporcional. El color
 * sale de la regla única de `src/lib/organizacion/cupo.ts` (amarillo desde el
 * 80 %; rojo con exceso). Sin tope (`maximo = null`) la barra queda vacía y la
 * cifra dice el saldo.
 *
 * Lo usan «Uso del plan» (usuarios, sucursales, créditos de IA, facturas
 * electrónicas, minutos de voz y números) y el cupo de facturas de
 * Configuración › Facturación electrónica. Antes vivía en
 * `organization/acceso/Cupo.tsx` como `MedidorUso` (que ahora lo reexporta).
 */
import type { ReactNode } from 'react';
import { Plus, type LucideIcon } from 'lucide-react';
import { cn } from '@/utils/Utils';
import { nivelUso, porcentajeUso, type NivelUso } from '@/lib/organizacion/cupo';

const COLOR_BARRA: Record<NivelUso, string> = {
  normal: 'bg-brand-action',
  advertencia: 'bg-warning',
  peligro: 'bg-danger',
  ilimitado: 'bg-brand-action',
};

export interface PlanUsageMeterProps {
  etiqueta: string;
  actual: number;
  /** `null` = sin tope. */
  maximo: number | null;
  /** Texto de la cifra («8 de 10»). */
  valor: string;
  detalle?: ReactNode;
  icono?: LucideIcon;
  onComprar?: () => void;
  /** En lugar de `onComprar`: «Comprar más» lleva a otra pantalla. */
  hrefComprar?: string;
  textoComprar?: string;
  className?: string;
}

export function PlanUsageMeter({
  etiqueta,
  actual,
  maximo,
  valor,
  detalle,
  icono: Icono,
  onComprar,
  hrefComprar,
  textoComprar = 'Comprar más',
  className,
}: PlanUsageMeterProps) {
  const pct = porcentajeUso(actual, maximo);
  const nivel = nivelUso(actual, maximo);
  const claseComprar =
    'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[13px] font-medium text-brand hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand';
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-fg">
          {Icono && <Icono aria-hidden="true" className="size-4 shrink-0 text-fg-secondary" strokeWidth={1.5} />}
          {etiqueta}
        </span>
        <div className="ml-auto flex items-center gap-3">
          <span className="text-sm tabular-nums text-fg-secondary">{valor}</span>
          {onComprar ? (
            <button type="button" onClick={onComprar} className={claseComprar}>
              <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {textoComprar}
            </button>
          ) : hrefComprar ? (
            <a href={hrefComprar} className={claseComprar}>
              <Plus aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {textoComprar}
            </a>
          ) : null}
        </div>
      </div>
      <div
        role="progressbar"
        aria-label={etiqueta}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct === null ? undefined : Math.round(pct)}
        aria-valuetext={valor}
        className="h-2 w-full overflow-hidden rounded-full bg-subtle"
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none', COLOR_BARRA[nivel])}
          // Un uso mínimo se ve (el Figma pinta una muesca): nunca 0 px con algo usado.
          style={{ width: pct === null ? '0%' : `${actual > 0 ? Math.max(pct, 1) : 0}%` }}
        />
      </div>
      {detalle && <p className="text-xs text-fg-secondary">{detalle}</p>}
    </div>
  );
}
