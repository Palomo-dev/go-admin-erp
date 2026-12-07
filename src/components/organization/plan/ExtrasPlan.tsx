'use client';

/**
 * SG-38 fase 2 — «Recargas y paquetes» en /app/organizacion/plan:
 * minutos de voz, paquetes de facturas electrónicas y firma Factus, y número
 * de teléfono local (complemento mensual). Se cobran también durante el año
 * gratis (la tarjeta se pide al comprar).
 *
 * Todo sale de `GET /api/organizacion/compras/precio` (tablas editables
 * `comm_recharge_catalog`, `invoice_pack_catalog`, `addon_pricing`). Si una
 * tabla no tiene filas, su bloque no se muestra: sin el SQL de SG-38 la
 * pantalla queda como hoy.
 */
import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { FileText, Loader2, Phone, PhoneCall } from 'lucide-react';
import { toast } from 'sonner';
import { Tarjeta, clasesBoton } from '@/components/kit';
import { useFormatoEntero, useLocaleIntl } from '@/components/kit/useIdiomaKit';

import { bloquesExtras, type PreciosExtras } from './extrasPlanLogica';

export function ExtrasPlan({ organizationId, puedeComprar }: { organizationId: number; puedeComprar: boolean }) {
  const t = useTranslations('org.plan.extras');
  const entero = useFormatoEntero();
  const locale = useLocaleIntl();
  const router = useRouter();
  const params = useSearchParams();
  const [precios, setPrecios] = useState<PreciosExtras | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    fetch('/api/organizacion/compras/precio', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Partial<PreciosExtras> | null) => {
        if (!vivo || !j) return;
        setPrecios({
          telefono: j.telefono ?? null,
          recargasMinutos: Array.isArray(j.recargasMinutos) ? j.recargasMinutos : [],
          paquetesFacturas: Array.isArray(j.paquetesFacturas) ? j.paquetesFacturas : [],
          ivaRecargasPct: typeof j.ivaRecargasPct === 'number' ? j.ivaRecargasPct : 19,
        });
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, []);

  // Regreso de la pasarela (?minutos=…, ?facturas=…).
  useEffect(() => {
    if (!params) return;
    const minutos = params.get('minutos');
    const facturas = params.get('facturas');
    if (!minutos && !facturas) return;
    const ok = (minutos ?? facturas) === 'success';
    if (ok) toast.success(t(minutos ? 'exitoMinutos' : 'exitoFacturas'));
    else toast.info(t('cancelado'));
    router.replace('/app/organizacion/plan', { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const usd = useMemo(
    () => (centavos: number, moneda = 'usd') =>
      new Intl.NumberFormat(locale, { style: 'currency', currency: moneda.toUpperCase(), maximumFractionDigits: 2 }).format(centavos / 100),
    [locale],
  );
  // Catálogo de facturas en su moneda (pesos), sin decimales.
  const enMoneda = useMemo(
    () => (valor: number, moneda = 'cop') =>
      new Intl.NumberFormat(locale, { style: 'currency', currency: moneda.toUpperCase(), maximumFractionDigits: 0 }).format(valor),
    [locale],
  );

  const bloques = bloquesExtras(precios);
  if (!precios || (!bloques.minutos && !bloques.facturas && !bloques.telefono)) return null;

  const comprar = async (clave: string, url: string, cuerpo: Record<string, unknown>) => {
    setOcupado(clave);
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organizationId, ...cuerpo }),
      });
      const j = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!r.ok || !j.url) {
        toast.error(r.status === 403 ? t('sinPermiso') : j.error ?? t('error'));
        setOcupado(null);
        return;
      }
      window.location.href = j.url;
    } catch {
      toast.error(t('error'));
      setOcupado(null);
    }
  };

  const boton = (clave: string, texto: string, accion: () => void) => (
    <button
      type="button"
      className={clasesBoton({ variante: 'secundario', tamano: 'sm' })}
      disabled={!puedeComprar || ocupado !== null}
      aria-busy={ocupado === clave}
      onClick={accion}
    >
      {ocupado === clave && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
      {texto}
    </button>
  );

  return (
    <Tarjeta titulo={t('titulo')} descripcion={t('descripcion')}>
      <div className="flex flex-col gap-6">
        {bloques.minutos && (
          <section aria-labelledby="extras-minutos" className="flex flex-col gap-3">
            <h3 id="extras-minutos" className="flex items-center gap-2 text-sm font-semibold text-fg">
              <PhoneCall aria-hidden="true" className="size-4" /> {t('minutos.titulo')}
            </h3>
            <p className="text-[13px] text-fg-secondary">{t('minutos.ayuda', { iva: precios.ivaRecargasPct })}</p>
            <ul className="grid gap-2 sm:grid-cols-3">
              {precios.recargasMinutos.map((r) => (
                <li key={r.code} className="flex flex-col gap-2 rounded-xl border border-line p-3">
                  <span className="text-sm font-semibold text-fg">{t('minutos.paquete', { n: entero(r.amount) })}</span>
                  <span className="text-[13px] tabular-nums text-fg-secondary">
                    {t('masIva', { precio: usd(r.priceCents, r.currency), iva: precios.ivaRecargasPct })}
                  </span>
                  {boton(r.code, t('comprar'), () => void comprar(r.code, '/api/stripe/purchase-comm-recharge', { packCode: r.code }))}
                </li>
              ))}
            </ul>
          </section>
        )}

        {bloques.facturas && (
          <section aria-labelledby="extras-facturas" className="flex flex-col gap-3">
            <h3 id="extras-facturas" className="flex items-center gap-2 text-sm font-semibold text-fg">
              <FileText aria-hidden="true" className="size-4" /> {t('facturas.titulo')}
            </h3>
            <p className="text-[13px] text-fg-secondary">{t('facturas.ayuda')}</p>
            <ul className="grid gap-2 sm:grid-cols-2">
              {precios.paquetesFacturas.map((p) => (
                <li key={p.code} className="flex flex-col gap-2 rounded-xl border border-line p-3">
                  <span className="text-sm font-semibold text-fg">{p.name}</span>
                  <span className="text-[13px] tabular-nums text-fg-secondary">
                    {p.kind === 'pack' && p.unitPriceCop != null
                      ? t('facturas.precioPaquete', { precio: enMoneda(p.priceCop, p.moneda), unitario: enMoneda(p.unitPriceCop, p.moneda), meses: p.validMonths })
                      : t('facturas.precioFirma', { precio: enMoneda(p.priceCop, p.moneda), meses: p.validMonths })}
                  </span>
                  {boton(p.code, t('comprar'), () => void comprar(p.code, '/api/stripe/purchase-invoice-pack', { packCode: p.code }))}
                </li>
              ))}
            </ul>
          </section>
        )}

        {bloques.telefono && precios.telefono && (
          <section aria-labelledby="extras-telefono" className="flex flex-col gap-3">
            <h3 id="extras-telefono" className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Phone aria-hidden="true" className="size-4" /> {t('telefono.titulo')}
            </h3>
            <p className="text-[13px] text-fg-secondary">
              {t('telefono.ayuda', {
                precio: usd(precios.telefono.unitarioCentavos, precios.telefono.moneda),
                iva: precios.ivaRecargasPct,
              })}
            </p>
            <div>
              {boton('telefono', t('telefono.comprar'), () =>
                void comprar('telefono', '/api/stripe/create-addon-subscription', { addonType: 'phone_number', quantity: 1 }),
              )}
            </div>
          </section>
        )}
        {!puedeComprar && <p className="text-[13px] text-fg-secondary">{t('noPermite')}</p>}
      </div>
    </Tarjeta>
  );
}
