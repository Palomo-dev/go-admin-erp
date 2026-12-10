'use client';

/**
 * SG-38 (9-dic-2026) — confirmación de compra de «Recargas y paquetes»
 * (minutos de voz, paquetes de facturas, firma digital Factus y número de
 * teléfono). No existe en el Figma: se arma con las MISMAS piezas del diálogo
 * «Comprar usuarios extra» (`421:172834`): `PanelAdaptable` (hoja inferior en
 * celular), `OpcionPaquete`, `ResumenCompra` y los mismos estados (elegir,
 * procesando, error, el plan no lo permite). Antes un clic en «Comprar» iba
 * directo a Stripe sin resumen.
 *
 * El cobro NO cambia: llama a las mismas rutas de siempre
 * (`purchase-comm-recharge`, `purchase-invoice-pack`,
 * `create-addon-subscription`) con el mismo cuerpo. Precio e IVA salen de
 * `GET /api/organizacion/compras/precio`.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Loader2, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { OpcionPaquete, PanelAdaptable, ResumenCompra, clasesBoton, type FilaResumenCompra } from '@/components/kit';
import { ivaDeCompra } from '@/lib/organizacion/compraResumen';

export interface OpcionExtra {
  code: string;
  titulo: string;
  /** Neto en la menor unidad de la moneda (centavos de USD o de COP). */
  netoMenor: number;
  moneda: string;
  detalle?: string;
}

export interface DialogoCompraExtraProps {
  abierto: boolean;
  onAbiertoChange: (abierto: boolean) => void;
  titulo: string;
  descripcion: string;
  icono: LucideIcon;
  opciones: OpcionExtra[];
  /** IVA que el cobro suma aparte (0 = no se suma). */
  ivaPct: number;
  /** Mensual (número) o pago único (minutos, facturas, firma). */
  mensual: boolean;
  /** Nota bajo el total. */
  nota?: string;
  /** El plan no deja comprar (sin plan vigente o sin permiso de facturación). */
  noPermite?: string | null;
  /** Ruta y cuerpo del cobro actual, sin cambios. */
  cobro: (opcion: OpcionExtra) => { url: string; cuerpo: Record<string, unknown> };
  organizationId: number;
  formato: (menor: number, moneda: string) => string;
  /** SG-38 (10-dic): «≈ US$ …» de un importe en otra moneda; null = no se muestra (sin tasa o ya en USD). */
  equivalente?: (menor: number, moneda: string) => string | null;
  /** Tasa usada para el equivalente («1 US$ = $ 3.495 · tasa del 9 de diciembre»). */
  notaTasa?: string;
}

type Fase = 'elegir' | 'procesando' | 'error' | 'noPermite';

export function DialogoCompraExtra({
  abierto,
  onAbiertoChange,
  titulo,
  descripcion,
  icono,
  opciones,
  ivaPct,
  mensual,
  nota,
  noPermite,
  cobro,
  organizationId,
  formato,
  equivalente,
  notaTasa,
}: DialogoCompraExtraProps) {
  const t = useTranslations('org.plan.extras.dialogo');
  const [fase, setFase] = useState<Fase>('elegir');
  const [elegida, setElegida] = useState<string | null>(null);
  const [mensajeError, setMensajeError] = useState<string | null>(null);

  useEffect(() => {
    if (!abierto) return;
    setFase(noPermite ? 'noPermite' : 'elegir');
    setElegida(opciones.length > 0 ? opciones[Math.min(1, opciones.length - 1)].code : null);
    setMensajeError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto, noPermite]);

  const opcion = opciones.find((o) => o.code === elegida) ?? null;
  const iva = opcion ? ivaDeCompra(opcion.netoMenor, ivaPct) : 0;
  const total = opcion ? opcion.netoMenor + iva : null;
  const ocupado = fase === 'procesando';

  const pagar = async () => {
    if (!opcion) return;
    setFase('procesando');
    setMensajeError(null);
    const { url, cuerpo } = cobro(opcion);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId, ...cuerpo }),
      });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) {
        setMensajeError(r.status === 403 ? t('sinPermiso') : j.error ?? null);
        setFase('error');
        return;
      }
      window.location.href = j.url;
    } catch {
      setFase('error');
    }
  };

  const filas: FilaResumenCompra[] = opcion
    ? [
        { etiqueta: t('concepto'), valor: opcion.titulo },
        { etiqueta: t(mensual ? 'subtotalMes' : 'subtotal'), valor: formato(opcion.netoMenor, opcion.moneda) },
        ...(ivaPct > 0 ? [{ etiqueta: t('iva', { pct: ivaPct }), valor: formato(iva, opcion.moneda) }] : []),
        ...(total !== null && equivalente?.(total, opcion.moneda) ? [{ etiqueta: t('equivaleA'), valor: equivalente(total, opcion.moneda) }] : []),
      ]
    : [];
  const notaFinal = [nota, notaTasa && opcion && equivalente?.(opcion.netoMenor, opcion.moneda) ? notaTasa : null].filter(Boolean).join(' ') || undefined;

  const pie =
    fase === 'noPermite' ? (
      <>
        <button type="button" className={clasesBoton({ variante: 'tinte' })} onClick={() => onAbiertoChange(false)}>
          {t('cerrar')}
        </button>
        <Link href="/app/organizacion/plan" className={clasesBoton()} onClick={() => onAbiertoChange(false)}>
          {t('verPlan')}
        </Link>
      </>
    ) : (
      <>
        <button
          type="button"
          className={clasesBoton({ variante: 'tinte' })}
          disabled={ocupado}
          onClick={() => onAbiertoChange(false)}
        >
          {fase === 'error' ? t('cerrar') : t('cancelar')}
        </button>
        {fase === 'error' ? (
          <button type="button" className={clasesBoton()} onClick={() => setFase('elegir')}>
            {t('reintentar')}
          </button>
        ) : (
          <button type="button" className={clasesBoton()} disabled={!opcion || ocupado} aria-busy={ocupado} onClick={() => void pagar()}>
            {ocupado && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
            {ocupado ? t('procesando') : total !== null && opcion ? t('pagar', { total: formato(total, opcion.moneda) }) : t('continuar')}
          </button>
        )}
      </>
    );

  return (
    <PanelAdaptable
      abierto={abierto}
      onAbiertoChange={onAbiertoChange}
      titulo={titulo}
      descripcion={descripcion}
      icono={icono}
      ancho={672}
      ocupado={ocupado}
      bloquearClicFuera={ocupado}
      pie={pie}
    >
      {fase === 'noPermite' && noPermite ? (
        <div role="status" className="flex gap-3 rounded-lg border border-line-warning bg-warning-subtle p-4">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning-text" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-semibold text-warning-text">{t('noPermiteTitulo')}</p>
            <p className="text-[13px] text-fg-secondary">{noPermite}</p>
          </div>
        </div>
      ) : (
        <fieldset disabled={ocupado} className="flex min-w-0 flex-col gap-4">
          <legend className="sr-only">{t('paquetes')}</legend>
          {fase === 'error' && (
            <div role="alert" className="flex gap-3 rounded-lg border border-line-danger bg-danger-subtle p-4">
              <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger-text" strokeWidth={1.5} />
              <div>
                <p className="text-sm font-semibold text-danger-text">{t('errorTitulo')}</p>
                <p className="text-[13px] text-fg-secondary">{mensajeError ?? t('errorDescripcion')}</p>
              </div>
            </div>
          )}
          {opciones.length > 1 && <h3 className="text-sm font-semibold text-fg">{t('paquetes')}</h3>}
          <div role="radiogroup" aria-label={t('paquetes')} className={opciones.length > 1 ? 'grid grid-cols-1 gap-3 lg:grid-cols-2' : 'grid grid-cols-1 gap-3'}>
            {opciones.map((o, i) => (
              <OpcionPaquete
                key={o.code}
                titulo={o.titulo}
                precio={
                  equivalente?.(o.netoMenor, o.moneda) ? (
                    <span className="flex flex-col items-end lg:items-start">
                      <span>{t(mensual ? 'precioMes' : 'precio', { precio: formato(o.netoMenor, o.moneda) })}</span>
                      <span className="text-xs font-normal text-fg-muted">{equivalente(o.netoMenor, o.moneda)}</span>
                    </span>
                  ) : (
                    t(mensual ? 'precioMes' : 'precio', { precio: formato(o.netoMenor, o.moneda) })
                  )
                }
                detalle={o.detalle}
                seleccionada={elegida === o.code}
                insignia={opciones.length > 2 && i === 1 ? t('popular') : undefined}
                onSeleccionar={() => setElegida(o.code)}
              />
            ))}
          </div>
          {opcion && total !== null && (
            <ResumenCompra
              titulo={t('resumen')}
              filas={filas}
              totalEtiqueta={t('totalHoy')}
              total={formato(total, opcion.moneda)}
              nota={notaFinal}
            />
          )}
          {ocupado && (
            <p role="status" className="text-[13px] text-fg-secondary">
              {t('procesandoDescripcion')}
            </p>
          )}
        </fieldset>
      )}
    </PanelAdaptable>
  );
}
