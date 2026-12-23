'use client';

/**
 * «Recargas y paquetes» en /app/organizacion/plan (SG-38): minutos de voz,
 * paquetes de facturas electrónicas, firma digital Factus y número de teléfono
 * local. Se cobran también durante el año gratis (la tarjeta se pide al pagar).
 *
 * No hay frame en Figma: se arma con el kit (decisión de Juan, 9-dic-2026):
 * `Tarjeta`, `StatusBadge`, `clasesBoton` y, para comprar, el mismo diálogo de
 * confirmación que «Comprar usuarios extra» (`DialogoCompraExtra`: paquetes,
 * resumen con IVA, estados y «Pagar»). Antes cada «Comprar» iba directo a
 * Stripe con un clic.
 *
 * Todo sale de `GET /api/organizacion/compras/precio` (tablas editables
 * `comm_recharge_catalog`, `invoice_pack_catalog`, `addon_pricing`) y el
 * estado de la firma de `GET /api/organizacion/plan/consumos`. El número se ve
 * siempre; si el plan aún no tiene precio en `addon_pricing`, dice que no está
 * disponible. El cobro no cambia (mismas rutas y cuerpos).
 */
import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { BadgeCheck, FileText, Phone, PhoneCall, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { StatusBadge, Tarjeta, clasesBoton } from '@/components/kit';
import { useFormatoEntero, useLocaleIntl } from '@/components/kit/useIdiomaKit';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { formatDateInTz, formatPlainDate } from '@/lib/utils/dateDisplay';
import { equivalenteUsdCentavos, formatoCompra } from '@/lib/organizacion/compraResumen';
import { ID_RECARGAS_PLAN, type CupoFacturasVista } from '@/lib/planes/consumosPlan';
import { bloquesExtras, bloquesQueSeVenden, type BloqueExtra, type PreciosExtras } from './extrasPlanLogica';
import { DialogoCompraExtra, type OpcionExtra } from './DialogoCompraExtra';

export const ID_RECARGAS = ID_RECARGAS_PLAN;

export interface ExtrasPlanProps {
  organizationId: number;
  puedeComprar: boolean;
  /** Bloque cuyo diálogo hay que abrir («+ Comprar más» desde Uso del plan). */
  pedido?: BloqueExtra | null;
  onPedidoChange?: (b: BloqueExtra | null) => void;
  facturas?: CupoFacturasVista | null;
  /** Al volver de pagar minutos o facturas: la pantalla relee los consumos. */
  onPagado?: () => void;
}

function Bloque({
  icono: Icono,
  titulo,
  insignia,
  children,
  accion,
}: {
  icono: LucideIcon;
  titulo: string;
  insignia?: React.ReactNode;
  children: React.ReactNode;
  accion: React.ReactNode;
}) {
  return (
    <section aria-label={titulo} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-tint text-brand-deep">
            <Icono className="size-4" strokeWidth={1.5} />
          </span>
          <h3 className="min-w-0 text-sm font-semibold text-fg">{titulo}</h3>
        </div>
        {insignia}
      </div>
      <div className="flex flex-col gap-2 text-[13px] text-fg-secondary">{children}</div>
      <div className="mt-auto pt-1">{accion}</div>
    </section>
  );
}

export function ExtrasPlan({ organizationId, puedeComprar, pedido, onPedidoChange, facturas, onPagado }: ExtrasPlanProps) {
  const t = useTranslations('org.plan.extras');
  const entero = useFormatoEntero();
  const locale = useLocaleIntl();
  const { timezone } = useFormatDate();
  const router = useRouter();
  const params = useSearchParams();
  const [precios, setPrecios] = useState<PreciosExtras | null>(null);
  const [abiertoLocal, setAbiertoLocal] = useState<BloqueExtra | null>(null);
  const abierto = pedido !== undefined ? pedido : abiertoLocal;
  const abrir = (b: BloqueExtra | null) => (onPedidoChange ? onPedidoChange(b) : setAbiertoLocal(b));

  useEffect(() => {
    let vivo = true;
    fetch('/api/organizacion/compras/precio', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: (Partial<PreciosExtras> & { telefono?: PreciosExtras['telefono'] }) | null) => {
        if (!vivo || !j) return;
        setPrecios({
          telefono: j.telefono ?? null,
          recargasMinutos: Array.isArray(j.recargasMinutos) ? j.recargasMinutos : [],
          paquetesFacturas: Array.isArray(j.paquetesFacturas) ? j.paquetesFacturas : [],
          ivaRecargasPct: typeof j.ivaRecargasPct === 'number' ? j.ivaRecargasPct : 19,
          tasasUsd: j.tasasUsd && typeof j.tasasUsd === 'object' ? j.tasasUsd : {},
        });
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, []);

  // «Comprar paquete» desde Facturación electrónica llega con #recargas-y-paquetes:
  // la tarjeta se dibuja después de leer los precios, así que se baja a ella aquí.
  const listo = precios !== null;
  useEffect(() => {
    if (!listo || typeof window === 'undefined' || window.location.hash !== `#${ID_RECARGAS}`) return;
    document.getElementById(ID_RECARGAS)?.scrollIntoView({ block: 'start' });
  }, [listo]);

  // Regreso de la pasarela (?minutos=…, ?facturas=…).
  useEffect(() => {
    if (!params) return;
    const minutos = params.get('minutos');
    const fact = params.get('facturas');
    if (!minutos && !fact) return;
    const ok = (minutos ?? fact) === 'success';
    if (ok) {
      toast.success(t(minutos ? 'exitoMinutos' : 'exitoFacturas'));
      onPagado?.();
    } else toast.info(t('cancelado'));
    router.replace('/app/organizacion/plan', { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const formato = useMemo(() => (menor: number, moneda: string) => formatoCompra(menor, moneda, locale), [locale]);
  // SG-38 (10-dic): pesos y dólares. El cobro sigue en la moneda del paquete; el USD es
  // el equivalente con la tasa del servidor (`currency_rates`) y no se muestra sin tasa.
  const enUsd = (menor: number, moneda: string): string | null => {
    const usd = equivalenteUsdCentavos(menor, moneda, precios?.tasasUsd);
    return usd === null ? null : t('equivalenteUsd', { precio: formatoCompra(usd, 'usd', locale) });
  };
  const fecha = (v: string | null | undefined) => (v ? formatDateInTz(v, timezone, { locale, day: 'numeric', month: 'long', year: 'numeric' }) : '');

  const bloques = bloquesExtras(precios);
  if (!precios || !bloques.telefono) return null;
  const iva = precios.ivaRecargasPct;
  const vende = bloquesQueSeVenden(precios);
  const lista = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(vende.map((b) => t(`nombres.${b}`)));
  const paquetes = precios.paquetesFacturas.filter((p) => p.kind === 'pack');
  const firma = precios.paquetesFacturas.find((p) => p.kind === 'certificate') ?? null;
  const noPermite = puedeComprar ? null : t('noPermite');

  const boton = (b: BloqueExtra, texto: string, deshabilitado = false) => (
    <button
      type="button"
      className={clasesBoton({ variante: 'tinte', tamano: 'sm', anchoCompleto: true })}
      disabled={deshabilitado}
      onClick={() => abrir(b)}
    >
      {texto}
    </button>
  );

  const opcionesDe = (b: BloqueExtra): OpcionExtra[] => {
    switch (b) {
      case 'minutos':
        return precios.recargasMinutos.map((r) => ({ code: r.code, titulo: t('minutos.paquete', { n: entero(r.amount) }), netoMenor: r.priceCents, moneda: r.currency }));
      case 'facturas':
        return paquetes.map((p) => ({
          code: p.code,
          titulo: p.quantity != null ? t('facturas.paquete', { n: entero(p.quantity) }) : p.name,
          netoMenor: Math.round(p.priceCop * 100),
          moneda: p.moneda ?? 'cop',
          detalle: p.unitPriceCop != null ? t('facturas.porFactura', { precio: formato(Math.round(p.unitPriceCop * 100), p.moneda ?? 'cop'), meses: p.validMonths }) : undefined,
        }));
      case 'firma':
        return firma ? [{ code: firma.code, titulo: t('firma.titulo'), netoMenor: Math.round(firma.priceCop * 100), moneda: firma.moneda ?? 'cop', detalle: t('firma.vigencia', { meses: firma.validMonths }) }] : [];
      default:
        return precios.telefono ? [{ code: 'telefono', titulo: t('telefono.opcion'), netoMenor: precios.telefono.unitarioCentavos, moneda: precios.telefono.moneda }] : [];
    }
  };

  // Nota de la tasa solo en facturas y firma (lo que se cobra en otra moneda).
  const tasaPesos = paquetes[0] ? precios.tasasUsd?.[(paquetes[0].moneda ?? '').toLowerCase()] : undefined;
  const notaTasa =
    (abierto === 'facturas' || abierto === 'firma') && tasaPesos
      ? t('notaTasa', { tasa: formato(Math.round(tasaPesos.porUsd * 100), paquetes[0]?.moneda ?? ''), fecha: formatPlainDate(tasaPesos.fecha, { day: 'numeric', month: 'long', year: 'numeric' }) })
      : undefined;

  const ICONOS: Record<BloqueExtra, LucideIcon> = { minutos: PhoneCall, facturas: FileText, firma: BadgeCheck, telefono: Phone };
  const dialogo = abierto
    ? {
        titulo: t(`dialogo.titulo.${abierto}`),
        descripcion: t(`dialogo.descripcion.${abierto}`),
        ivaPct: abierto === 'minutos' || abierto === 'telefono' ? (abierto === 'telefono' ? precios.telefono?.ivaPct ?? iva : iva) : 0,
        mensual: abierto === 'telefono',
        nota: t(`dialogo.nota.${abierto}`, { iva }),
      }
    : null;

  return (
    <Tarjeta id={ID_RECARGAS} titulo={t('titulo')} descripcion={vende.length > 0 ? t('descripcionVende', { lista }) : t('descripcionSinVenta')}>
      <div className="grid gap-3 md:grid-cols-2">
        {bloques.minutos && (
          <Bloque icono={PhoneCall} titulo={t('minutos.titulo')} insignia={<StatusBadge estado="iva" etiqueta={t('ivaAparte', { iva })} tono="informacion" tamano="sm" />} accion={boton('minutos', t('minutos.comprar'))}>
            <p>{t('minutos.ayuda')}</p>
            <ul className="flex flex-col gap-1 tabular-nums">
              {precios.recargasMinutos.map((r) => (
                <li key={r.code} className="flex justify-between gap-3">
                  <span>{t('minutos.paquete', { n: entero(r.amount) })}</span>
                  <span className="font-medium text-fg">{formato(r.priceCents, r.currency)}</span>
                </li>
              ))}
            </ul>
          </Bloque>
        )}

        {bloques.facturas && (
          <Bloque icono={FileText} titulo={t('facturas.titulo')} insignia={<StatusBadge estado="cop" etiqueta={t('enPesos')} tono="neutro" tamano="sm" />} accion={boton('facturas', t('facturas.comprar'))}>
            <p>{t('facturas.ayuda')}</p>
            <ul className="flex flex-col gap-1 tabular-nums">
              {paquetes.map((p) => (
                <li key={p.code} className="flex justify-between gap-3">
                  <span>{p.quantity != null ? t('facturas.paquete', { n: entero(p.quantity) }) : p.name}</span>
                  <span className="flex flex-col items-end">
                    <span className="font-medium text-fg">{formato(Math.round(p.priceCop * 100), p.moneda ?? 'cop')}</span>
                    {enUsd(Math.round(p.priceCop * 100), p.moneda ?? 'cop') && <span className="text-xs text-fg-muted">{enUsd(Math.round(p.priceCop * 100), p.moneda ?? 'cop')}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </Bloque>
        )}

        {bloques.firma && firma && (
          <Bloque
            icono={BadgeCheck}
            titulo={t('firma.titulo')}
            insignia={
              facturas?.firmaVigente ? (
                <StatusBadge estado="vigente" etiqueta={facturas.firmaVence ? t('firma.vigenteHasta', { fecha: fecha(facturas.firmaVence) }) : t('firma.vigente')} tono="exito" tamano="sm" />
              ) : (
                <StatusBadge estado="no comprada" etiqueta={t('firma.noComprada')} tono="neutro" tamano="sm" />
              )
            }
            accion={boton('firma', t('firma.comprar'))}
          >
            <p>{t('firma.ayuda')}</p>
            <p className="flex justify-between gap-3 tabular-nums">
              <span>{t('firma.vigencia', { meses: firma.validMonths })}</span>
              <span className="flex flex-col items-end">
                <span className="font-medium text-fg">{formato(Math.round(firma.priceCop * 100), firma.moneda ?? 'cop')}</span>
                {enUsd(Math.round(firma.priceCop * 100), firma.moneda ?? 'cop') && <span className="text-xs text-fg-muted">{enUsd(Math.round(firma.priceCop * 100), firma.moneda ?? 'cop')}</span>}
              </span>
            </p>
          </Bloque>
        )}

        <Bloque
          icono={Phone}
          titulo={t('telefono.titulo')}
          insignia={
            bloques.telefonoDisponible ? (
              <StatusBadge estado="mensual" etiqueta={t('mensual')} tono="marca" tamano="sm" />
            ) : (
              <StatusBadge estado="no disponible" etiqueta={t('telefono.noDisponible')} tono="neutro" tamano="sm" />
            )
          }
          accion={boton('telefono', t('telefono.comprar'), !bloques.telefonoDisponible)}
        >
          {precios.telefono ? (
            <p className="text-sm font-semibold tabular-nums text-fg">
              {t('telefono.precio', { precio: formato(precios.telefono.unitarioCentavos, precios.telefono.moneda), iva: precios.telefono.ivaPct ?? iva })}
            </p>
          ) : (
            <p>{t('telefono.sinPrecio')}</p>
          )}
          <p>{t('telefono.noIncluyeMinutos')}</p>
          <p>{t('telefono.requisitos')}</p>
        </Bloque>
      </div>
      {!puedeComprar && <p className="mt-3 text-[13px] text-fg-secondary">{t('noPermite')}</p>}

      {abierto && dialogo && (
        <DialogoCompraExtra
          abierto
          onAbiertoChange={(a) => !a && abrir(null)}
          titulo={dialogo.titulo}
          descripcion={dialogo.descripcion}
          icono={ICONOS[abierto]}
          opciones={opcionesDe(abierto)}
          ivaPct={dialogo.ivaPct}
          mensual={dialogo.mensual}
          nota={dialogo.nota}
          noPermite={noPermite ?? (abierto === 'telefono' && !bloques.telefonoDisponible ? t('telefono.sinPrecio') : null)}
          organizationId={organizationId}
          formato={formato}
          equivalente={enUsd}
          notaTasa={notaTasa}
          cobro={(o) =>
            abierto === 'minutos'
              ? { url: '/api/stripe/purchase-comm-recharge', cuerpo: { packCode: o.code } }
              : abierto === 'telefono'
                ? { url: '/api/stripe/create-addon-subscription', cuerpo: { addonType: 'phone_number', quantity: 1 } }
                : { url: '/api/stripe/purchase-invoice-pack', cuerpo: { packCode: o.code } }
          }
        />
      )}
    </Tarjeta>
  );
}
