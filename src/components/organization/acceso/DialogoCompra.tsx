'use client';

/**
 * «Comprar usuarios extra / sucursales extra / créditos de IA» (Figma 08:
 * `421:172834`, `421:173516`, `421:176765`, sin impuesto `433:197143`, hoja
 * móvil `425:177471`), un solo diálogo para los tres.
 *
 * Fases: elegir (paquete o cantidad personalizada + resumen) → procesando
 * (redirección a la pasarela; «Cancelar» bloqueado) → error (alerta y
 * «Reintentar») · éxito (al volver de la pasarela) · el plan no lo permite
 * (con salida a Plan).
 *
 * TODO lo que se muestra sale de `GET /api/organizacion/compras/precio`, que
 * usa la misma función que el cobro (`src/lib/stripe/preciosCompras.ts`):
 * precio unitario, paquetes ofrecidos, IVA que se suma aparte (solo si el
 * servidor lo suma), moneda y próximo cobro. Sin prorrateo: los extras son
 * una suscripción mensual aparte que cobra desde hoy (el prorrateo del Figma
 * no aplica). Créditos: catálogo `ai_credit_pack_catalog` sin bonificación.
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, Building2, CheckCircle2, Loader2, Sparkles, UserPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { CampoNumero, OpcionPaquete, PanelAdaptable, ResumenCompra, clasesBoton, type FilaResumenCompra } from '@/components/kit';
import { useFormatoEntero, useLocaleIntl } from '@/components/kit/useIdiomaKit';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { formatDateInTz } from '@/lib/utils/dateDisplay';
import {
  cantidadValida,
  desgloseCompra,
  motivoNoPermite,
  type EstadoPlan,
  type FaseCompra,
  type TipoCompra,
} from '@/lib/organizacion/plan';
import { creditosDeBono, formatoCompra, ivaDeCompra } from '@/lib/organizacion/compraResumen';

const ICONO = { usuarios: UserPlus, sucursales: Building2, creditos: Sparkles } as const;

export interface PrecioTipo {
  unitarioCentavos: number;
  moneda: string;
  minimo: number;
  maximo: number | null;
  /** Cantidades que se ofrecen como paquete (las decide el servidor). */
  paquetes?: number[];
  /** IVA que el cobro suma aparte (0 = no se suma). */
  ivaPct?: number;
  /** Complemento mensual (usuarios, sucursales, número) o pago único (créditos). */
  mensual?: boolean;
  /** Próximo cobro de un complemento mensual comprado hoy (AAAA-MM-DD). */
  renuevaEl?: string | null;
}

/** Paquete de créditos IA del catálogo (`ai_credit_pack_catalog`, SG-38 §2.2). */
interface PaqueteIa {
  code: string;
  credits: number;
  priceCents: number;
  currency: string;
  /** SG-38 (10-dic): % de bonificación del catálogo (`bonus_pct`); 0 o ausente = sin bono. */
  bonusPct?: number;
}

/** El paquete del medio (el «Popular» del Figma) o el único que haya. */
function paqueteInicial(paquetes: readonly number[] | undefined): number | null {
  if (!paquetes || paquetes.length === 0) return null;
  return paquetes[Math.min(1, paquetes.length - 1)];
}

export interface DialogoCompraProps {
  abierto: boolean;
  onAbiertoChange: (abierto: boolean) => void;
  tipo: TipoCompra;
  organizationId: number;
  estadoPlan: EstadoPlan;
  /** Tope actual (usuarios o sucursales); `null` = ilimitado. Ignorado en créditos. */
  maximo?: number | null;
  /** Usados del tope actual: arma «Límite actual: 10 usuarios · Usados: 8». */
  usados?: number | null;
  /** Créditos: «Saldo actual · Incluidos en el plan · Se renuevan el …». */
  creditos?: { saldo: number; incluidosMes: number | null; seRenuevan: string | null };
  /** Texto propio para la línea de cupo (reemplaza al armado con `maximo`/`usados`). */
  resumenActual?: string;
  /** Abrir directamente en un estado (al volver de la pasarela: `exito`). */
  faseInicial?: FaseCompra;
}

export function DialogoCompra({
  abierto,
  onAbiertoChange,
  tipo,
  organizationId,
  estadoPlan,
  maximo,
  usados,
  creditos,
  resumenActual,
  faseInicial,
}: DialogoCompraProps) {
  const t = useTranslations('org.acceso.compras');
  const entero = useFormatoEntero();
  const locale = useLocaleIntl();
  const { timezone } = useFormatDate();
  const noPermite = motivoNoPermite(tipo, estadoPlan, maximo);
  const [fase, setFase] = useState<FaseCompra>('elegir');
  const [cantidad, setCantidad] = useState<number | null>(null);
  const [personalizada, setPersonalizada] = useState<number | null>(null);
  const [precio, setPrecio] = useState<PrecioTipo | null>(null);
  // SG-38 §2.2: con catálogo de paquetes solo se venden esos (sin cantidad libre).
  const [paquetesIa, setPaquetesIa] = useState<PaqueteIa[]>([]);
  const conCatalogo = tipo === 'creditos' && paquetesIa.length > 0;
  // Las cantidades de los paquetes salen del servidor (`GET /api/organizacion/compras/precio`).
  const opciones: readonly number[] = conCatalogo ? paquetesIa.map((p) => p.credits) : precio?.paquetes ?? [];
  const [errorPrecio, setErrorPrecio] = useState(false);
  // El plan no vende este complemento (`addon_pricing` inactivo): el servidor manda `null`.
  const [noDisponible, setNoDisponible] = useState(false);
  const [mensajeError, setMensajeError] = useState<string | null>(null);

  useEffect(() => {
    if (!abierto) return;
    setFase(faseInicial ?? (noPermite ? 'noPermite' : 'elegir'));
    setCantidad(conCatalogo ? paqueteInicial(paquetesIa.map((p) => p.credits)) : paqueteInicial(precio?.paquetes));
    setPersonalizada(null);
    setMensajeError(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [abierto, faseInicial, noPermite, tipo]);

  useEffect(() => {
    if (!abierto || precio || errorPrecio || noDisponible) return;
    let vivo = true;
    fetch('/api/organizacion/compras/precio', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const json = (await r.json()) as Record<TipoCompra, PrecioTipo | null> & { paquetesCreditosIa?: PaqueteIa[] };
        if (!vivo) return;
        if (!json[tipo]) {
          setNoDisponible(true);
          return;
        }
        setPrecio(json[tipo]);
        if (tipo === 'creditos' && Array.isArray(json.paquetesCreditosIa) && json.paquetesCreditosIa.length > 0) {
          setPaquetesIa(json.paquetesCreditosIa);
          setCantidad(paqueteInicial(json.paquetesCreditosIa.map((p) => p.credits)));
        } else {
          setCantidad((c) => c ?? paqueteInicial(json[tipo]?.paquetes));
        }
      })
      .catch(() => vivo && setErrorPrecio(true));
    return () => {
      vivo = false;
    };
  }, [abierto, precio, errorPrecio, noDisponible, tipo]);

  const minimo = precio?.minimo ?? (tipo === 'creditos' ? 100 : 1);
  const maximoCompra = precio?.maximo ?? null;
  const paqueteElegido = conCatalogo ? paquetesIa.find((p) => p.credits === cantidad) ?? null : null;
  const valida = conCatalogo ? paqueteElegido !== null : cantidad !== null && cantidadValida(cantidad, minimo, maximoCompra);
  const desglose = paqueteElegido
    ? { cantidad: paqueteElegido.credits, unitario: paqueteElegido.priceCents / paqueteElegido.credits, total: paqueteElegido.priceCents }
    : desgloseCompra(cantidad ?? 0, precio?.unitarioCentavos ?? null);
  const ivaPct = precio?.ivaPct ?? 0;
  const iva = desglose.total !== null ? ivaDeCompra(desglose.total, ivaPct) : null;
  const totalHoy = desglose.total !== null ? desglose.total + (iva ?? 0) : null;
  const mensual = precio?.mensual ?? tipo !== 'creditos';
  const precioOpcion = (n: number): number | null => {
    if (conCatalogo) return paquetesIa.find((p) => p.credits === n)?.priceCents ?? null;
    return precio ? n * precio.unitarioCentavos : null;
  };
  const dinero = useMemo(() => {
    const moneda = precio?.moneda ?? 'usd';
    // Precios de cupo en centavos (USD hoy): sin decimales si es entero («US$ 25»).
    return (centavos: number) => formatoCompra(centavos, moneda, locale);
  }, [precio?.moneda, locale]);
  const fecha = (v: string | null | undefined) => (v ? formatDateInTz(v.length === 10 ? `${v}T12:00:00Z` : v, timezone, { locale, day: 'numeric', month: 'long' }) : '');

  const comprar = async () => {
    if (!valida || cantidad === null) return;
    setFase('procesando');
    setMensajeError(null);
    try {
      const respuesta = await fetch(tipo === 'creditos' ? '/api/stripe/purchase-ai-credits' : '/api/stripe/create-addon-subscription', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          tipo === 'creditos'
            ? { organizationId, creditsAmount: cantidad, ...(paqueteElegido ? { packCode: paqueteElegido.code } : {}) }
            : { organizationId, addonType: tipo === 'usuarios' ? 'extra_users' : 'extra_branches', quantity: cantidad }
        ),
      });
      const json = (await respuesta.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!respuesta.ok || !json.url) {
        setMensajeError(respuesta.status === 403 ? t('error.sinPermiso') : json.error ?? null);
        setFase('error');
        return;
      }
      // Se queda en «procesando» mientras el navegador va a la pasarela.
      window.location.href = json.url;
    } catch {
      setMensajeError(null);
      setFase('error');
    }
  };

  const ocupado = fase === 'procesando';
  const titulo = t(`titulo.${tipo}`);
  const Icono = ICONO[tipo];

  const lineaCupo = (() => {
    if (resumenActual) return resumenActual;
    if (tipo === 'creditos') {
      if (!creditos) return null;
      return [
        t('lineaCupo.saldo', { n: entero(creditos.saldo) }),
        creditos.incluidosMes != null ? t('lineaCupo.incluidos', { n: entero(creditos.incluidosMes) }) : null,
        creditos.seRenuevan ? t('lineaCupo.seRenuevan', { fecha: fecha(creditos.seRenuevan) }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
    }
    if (maximo == null) return null;
    return [t(`lineaCupo.limite.${tipo}`, { n: maximo, cifra: entero(maximo) }), usados != null ? t('lineaCupo.usados', { n: entero(usados) }) : null]
      .filter(Boolean)
      .join(' · ');
  })();

  const pie = (() => {
    switch (fase) {
      case 'elegir':
        return (
          <>
            <button type="button" className={clasesBoton({ variante: 'tinte' })} onClick={() => onAbiertoChange(false)}>
              {t('cancelar')}
            </button>
            <button type="button" className={clasesBoton()} onClick={() => void comprar()} disabled={!valida || !precio}>
              {totalHoy !== null && valida ? t('pagar', { total: dinero(totalHoy) }) : t('continuar')}
            </button>
          </>
        );
      case 'procesando':
        return (
          <>
            <button type="button" className={clasesBoton({ variante: 'tinte' })} disabled title={t('procesando.noCancelar')}>
              {t('cancelar')}
            </button>
            <button type="button" className={clasesBoton()} disabled aria-busy="true">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              {t('procesando.boton')}
            </button>
          </>
        );
      case 'error':
        return (
          <>
            <button type="button" className={clasesBoton({ variante: 'tinte' })} onClick={() => onAbiertoChange(false)}>
              {t('cerrar')}
            </button>
            <button type="button" className={clasesBoton()} onClick={() => setFase('elegir')}>
              {t('error.reintentar')}
            </button>
          </>
        );
      case 'noPermite':
        return (
          <>
            <button type="button" className={clasesBoton({ variante: 'tinte' })} onClick={() => onAbiertoChange(false)}>
              {t('cerrar')}
            </button>
            <Link href="/app/organizacion/plan" className={clasesBoton()} onClick={() => onAbiertoChange(false)}>
              {t('noPermite.verPlanes')}
            </Link>
          </>
        );
      default:
        return (
          <button type="button" className={clasesBoton()} onClick={() => onAbiertoChange(false)}>
            {t('exito.listo')}
          </button>
        );
    }
  })();

  // Bonificación del paquete elegido: % del catálogo (fuente única), créditos de regalo
  // con el mismo redondeo que el trigger de la base que los acredita.
  const bonoPct = paqueteElegido?.bonusPct ?? 0;
  const bono = paqueteElegido ? creditosDeBono(paqueteElegido.credits, bonoPct) : 0;
  const filas: FilaResumenCompra[] = [
    { etiqueta: t(`desglose.cantidad.${tipo}`), valor: entero(desglose.cantidad) },
    ...(bono > 0 && paqueteElegido
      ? [
          { etiqueta: t('desglose.bonificacion', { pct: bonoPct }), valor: `+${entero(bono)}` },
          { etiqueta: t('desglose.creditosQueRecibes'), valor: entero(paqueteElegido.credits + bono) },
        ]
      : []),
    {
      etiqueta: t('desglose.unitario'),
      valor:
        desglose.unitario !== null
          ? t(`desglose.unitarioValor.${tipo}`, { precio: dinero(desglose.unitario) })
          : noDisponible
            ? '—'
            : errorPrecio
            ? t('desglose.sinPrecio')
            : '…',
    },
    { etiqueta: t(mensual ? 'desglose.subtotalMes' : 'desglose.subtotal'), valor: desglose.total !== null && valida ? dinero(desglose.total) : '—' },
    ...(ivaPct > 0 ? [{ etiqueta: t('desglose.iva', { pct: ivaPct }), valor: iva !== null && valida ? dinero(iva) : '—' }] : []),
  ];
  const nota =
    tipo === 'creditos'
      ? t('desglose.notaCreditos', { precio: precio ? dinero(conCatalogo && paqueteElegido ? paqueteElegido.priceCents / paqueteElegido.credits : precio.unitarioCentavos) : '—' })
      : precio?.renuevaEl && totalHoy !== null && valida
        ? t(ivaPct > 0 ? 'desglose.notaRenovacionIva' : 'desglose.notaRenovacion', { fecha: fecha(precio.renuevaEl), total: dinero(totalHoy) })
        : t('desglose.notaMes');

  return (
    <PanelAdaptable
      abierto={abierto}
      onAbiertoChange={onAbiertoChange}
      titulo={titulo}
      descripcion={t(`descripcion.${tipo}`)}
      icono={Icono}
      ancho={672}
      ocupado={ocupado}
      bloquearClicFuera={ocupado}
      pie={pie}
    >
      {fase === 'exito' && (
        <div role="status" className="flex flex-col items-center gap-3 py-6 text-center">
          <CheckCircle2 aria-hidden="true" className="size-12 text-success" strokeWidth={1.5} />
          <p className="text-base font-semibold text-fg">{t('exito.titulo')}</p>
          <p className="max-w-sm text-sm text-fg-secondary">{t(`exito.descripcion.${tipo}`)}</p>
        </div>
      )}

      {fase === 'noPermite' && noPermite && (
        <div role="status" className="flex gap-3 rounded-lg border border-line-warning bg-warning-subtle p-4">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-warning-text" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-semibold text-warning-text">{t('noPermite.titulo')}</p>
            <p className="text-[13px] text-fg-secondary">{t(`noPermite.${noPermite}`)}</p>
          </div>
        </div>
      )}

      {fase === 'error' && (
        <div role="alert" className="mb-4 flex gap-3 rounded-lg border border-line-danger bg-danger-subtle p-4">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-danger-text" strokeWidth={1.5} />
          <div>
            <p className="text-sm font-semibold text-danger-text">{t('error.titulo')}</p>
            <p className="text-[13px] text-fg-secondary">{mensajeError ?? t('error.descripcion')}</p>
          </div>
        </div>
      )}

      {(fase === 'elegir' || fase === 'procesando' || fase === 'error') && (
        <fieldset disabled={ocupado} className="flex min-w-0 flex-col gap-4">
          <legend className="sr-only">{t('paquetes')}</legend>
          {lineaCupo && <p className="text-xs text-fg-muted">{lineaCupo}</p>}
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-fg">{t('paquetes')}</h3>
            <div role="radiogroup" aria-label={t('paquetes')} className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {opciones.map((n, i) => {
                const p = precioOpcion(n);
                const paq = conCatalogo ? paquetesIa.find((x) => x.credits === n) : undefined;
                const bonoN = paq ? creditosDeBono(paq.credits, paq.bonusPct ?? 0) : 0;
                return (
                  <OpcionPaquete
                    key={n}
                    titulo={t(`paquete.${tipo}`, { n, cifra: entero(n) })}
                    precio={p !== null ? t(mensual ? 'precioMes' : 'precioUnico', { precio: dinero(p) }) : '—'}
                    detalle={
                      bonoN > 0 && paq ? (
                        <span className="text-success-text">{t('bonoDetalle', { pct: paq.bonusPct ?? 0, total: entero(paq.credits + bonoN) })}</span>
                      ) : undefined
                    }
                    seleccionada={cantidad === n && personalizada === null}
                    insignia={opciones.length > 2 && i === 1 ? t('popular') : undefined}
                    onSeleccionar={() => {
                      setCantidad(n);
                      setPersonalizada(null);
                    }}
                  />
                );
              })}
              {noDisponible && (
                <p role="status" className="text-[13px] text-fg-secondary">
                  {t('noDisponible')}
                </p>
              )}
              {opciones.length === 0 && !errorPrecio && !noDisponible && <p className="text-[13px] text-fg-secondary">…</p>}
            </div>
          </div>
          {!conCatalogo && !noDisponible && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`compra-personalizada-${tipo}`} className="text-sm font-semibold text-fg">
                {t('cantidad')}
              </label>
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <CampoNumero
                    id={`compra-personalizada-${tipo}`}
                    valor={personalizada}
                    onValorChange={(v) => {
                      setPersonalizada(v);
                      setCantidad(v);
                    }}
                    decimales={0}
                    minimo={minimo}
                    maximo={maximoCompra ?? undefined}
                  />
                </div>
                <span className="shrink-0 text-sm tabular-nums text-fg-secondary">
                  {personalizada !== null && precio ? t(mensual ? 'equivalenciaMes' : 'equivalencia', { precio: dinero(personalizada * precio.unitarioCentavos) }) : ''}
                </span>
              </div>
              <p className="text-xs text-fg-muted">{t(`minimo.${tipo}`, { n: minimo, cifra: entero(minimo) })}</p>
            </div>
          )}

          <ResumenCompra
            titulo={t('desglose.titulo')}
            filas={filas}
            totalEtiqueta={t(mensual ? 'desglose.totalHoy' : 'desglose.totalUnico')}
            total={totalHoy !== null && valida ? dinero(totalHoy) : '—'}
            nota={nota}
          />
          {ocupado && (
            <p role="status" className="text-[13px] text-fg-secondary">
              {t('procesando.descripcion')}
            </p>
          )}
        </fieldset>
      )}
    </PanelAdaptable>
  );
}
