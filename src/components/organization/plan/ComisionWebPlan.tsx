'use client';

/**
 * SG-38 fase 3 — tarjeta «Comisión por ventas web» en /app/plan
 * (Organización › Plan): acumulado del mes y «gratis hasta <fecha>».
 *
 * Datos de `GET /api/organizacion/comision-web`. Si el plan no cobra comisión
 * web (`features.web_sales_commission_pct`), la tarjeta no aparece.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Globe } from 'lucide-react';
import { Tarjeta } from '@/components/kit';
import { useFormatoEntero, useLocaleIntl } from '@/components/kit/useIdiomaKit';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { formatDateInTz } from '@/lib/utils/dateDisplay';
import { formatMoneda } from '@/lib/utils/moneda';

export interface DatosComisionWeb {
  aplica: boolean;
  pct?: number;
  gratisHasta?: string | null;
  enAnoGratis?: boolean;
  libro?: boolean;
  mes?: { pedidos: number; base: number; comision: number; exonerada: number; pendiente: number; moneda: string };
}

export function ComisionWebPlan() {
  const t = useTranslations('org.plan.comisionWeb');
  const locale = useLocaleIntl();
  const entero = useFormatoEntero();
  const { timezone } = useFormatDate();
  const [datos, setDatos] = useState<DatosComisionWeb | null>(null);

  useEffect(() => {
    let vivo = true;
    fetch('/api/organizacion/comision-web', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: DatosComisionWeb | null) => {
        if (vivo && j) setDatos(j);
      })
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, []);

  const dinero = useMemo(
    () => (valor: number, moneda: string) => formatMoneda(valor, moneda.toUpperCase(), { locale }),
    [locale],
  );

  if (!datos?.aplica || !datos.mes) return null;
  const { mes } = datos;
  const fecha = datos.gratisHasta
    ? formatDateInTz(datos.gratisHasta, timezone, { locale, day: 'numeric', month: 'long', year: 'numeric' })
    : null;

  return (
    <Tarjeta titulo={t('titulo')} descripcion={t('descripcion', { pct: datos.pct ?? 0 })}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="flex items-center gap-2 font-semibold text-fg">
          <Globe aria-hidden="true" className="size-4" />
          {t('acumulado', { monto: dinero(mes.comision, mes.moneda), pedidos: entero(mes.pedidos) })}
        </p>
        {fecha && <p className="text-fg-muted">{datos.enAnoGratis ? t('gratisHasta', { fecha }) : t('cobroDesde', { fecha })}</p>}
        {datos.enAnoGratis && mes.exonerada > 0 && (
          <p className="text-fg-muted">{t('exonerada', { monto: dinero(mes.exonerada, mes.moneda) })}</p>
        )}
        {!datos.enAnoGratis && mes.pendiente > 0 && (
          <p className="text-fg-muted">{t('pendiente', { monto: dinero(mes.pendiente, mes.moneda) })}</p>
        )}
        <p className="text-xs text-fg-muted">{t('nota')}</p>
      </div>
    </Tarjeta>
  );
}
