'use client';

/**
 * Piezas de cupo del plan (Figma 08, secciones 5, 6, 7 y 9):
 * - `ChipCupo`: «8/10 usuarios · Comprar usuarios» junto al buscador;
 * - `MedidorUso`: barra proporcional, amarilla desde el 80 % y roja solo al
 *   pasar el tope (regla del 7-dic-2026), con «Comprar más» al lado;
 * - `AvisoCupo`: banner cuando el cupo se llenó, con salida (comprar o cambiar
 *   de plan). No borra la tabla: va encima.
 */
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/utils/Utils';
import { useFormatoEntero } from '@/components/kit/useIdiomaKit';
import { PlanUsageMeter, type PlanUsageMeterProps } from '@/components/kit/PlanUsageMeter';
import type { Cupo, NivelUso } from '@/lib/organizacion/cupo';

const COLOR_CHIP: Record<NivelUso, string> = {
  normal: 'border-line-brand bg-brand-tint text-brand-deep',
  advertencia: 'border-line-warning bg-warning-subtle text-warning-text',
  peligro: 'border-line-danger bg-danger-subtle text-danger-text',
  ilimitado: 'border-line bg-subtle text-fg-secondary',
};

export function ChipCupo({
  cupo,
  tipo,
  onComprar,
}: {
  cupo: Cupo | null;
  tipo: 'usuarios' | 'sucursales';
  onComprar?: () => void;
}) {
  const t = useTranslations('org.acceso.cupo');
  const entero = useFormatoEntero();
  if (!cupo || cupo.maximo === null) return null;
  const texto = t(`chip.${tipo}`, { usados: entero(cupo.usados), maximo: entero(cupo.maximo) });
  const contenido = (
    <>
      <span className="tabular-nums">{texto}</span>
      {onComprar && (
        <>
          <span aria-hidden="true">·</span>
          <span className="underline-offset-2 group-hover:underline">{t(`comprar.${tipo}`)}</span>
        </>
      )}
    </>
  );
  const clases = cn(
    'group inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-[13px] font-medium',
    COLOR_CHIP[cupo.nivel],
  );
  if (!onComprar) return <span className={clases}>{contenido}</span>;
  return (
    <button type="button" onClick={onComprar} className={cn(clases, 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand')}>
      {contenido}
    </button>
  );
}

/** «Uso del plan»: el `PlanUsageMeter` del kit con «Comprar más» traducido. */
export function MedidorUso(props: Omit<PlanUsageMeterProps, 'textoComprar'> & { textoComprar?: string }) {
  const t = useTranslations('org.acceso.cupo');
  return <PlanUsageMeter {...props} textoComprar={props.textoComprar ?? t('comprarMas')} />;
}

export function AvisoCupo({
  titulo,
  descripcion,
  onComprar,
  textoComprar,
  hrefPlan = '/app/organizacion/plan',
}: {
  titulo: string;
  descripcion: string;
  onComprar?: () => void;
  textoComprar: string;
  hrefPlan?: string;
}) {
  const t = useTranslations('org.acceso.cupo');
  return (
    <div role="status" className="flex flex-col gap-3 rounded-xl border border-line-warning bg-warning-subtle p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 gap-3">
        <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning-text" strokeWidth={1.5} />
        <div className="min-w-0">
          <p className="text-sm font-semibold text-warning-text">{titulo}</p>
          <p className="text-[13px] text-fg-secondary">{descripcion}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {onComprar && (
          <button
            type="button"
            onClick={onComprar}
            className="inline-flex h-9 items-center rounded-lg bg-brand-action px-3 text-sm font-medium text-fg-on-brand hover:bg-brand-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {textoComprar}
          </button>
        )}
        <Link
          href={hrefPlan}
          className="inline-flex h-9 items-center rounded-lg border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          {t('cambiarPlan')}
        </Link>
      </div>
    </div>
  );
}
