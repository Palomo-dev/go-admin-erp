'use client';

import { useState, useEffect } from 'react';
import { supabase } from '@/lib/supabase/config';
import { TagIcon, CheckCircle2 } from 'lucide-react';
import { cn } from '@/utils/Utils';
import { useTranslations } from 'next-intl';
import { anioGratisSinTarjeta, codigoDeSeleccion, esPlanSoloAnual, type FilaPlan } from '@/lib/planes/catalogoPlanes';
import { formatMoneda } from '@/lib/utils/moneda';
import { MONEDA_PLAN_SAAS } from '@/lib/organizacion/plan';

export interface CouponData {
  code: string;
  name: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  durationMonths: number | null;
  discountDescription: string;
  durationDescription: string;
}

interface PriceSummaryProps {
  subscriptionPlan: string;
  billingPeriod: 'monthly' | 'yearly';
  skipTrial?: boolean;
  coupon?: CouponData | null;
  compact?: boolean;
  className?: string;
  /** Fila del plan ya cargada (SG-38). Si falta, se consulta por código. */
  planFila?: FilaPlan | null;
}

export default function PriceSummary({
  subscriptionPlan,
  billingPeriod,
  skipTrial = false,
  coupon = null,
  compact = false,
  className,
  planFila = null,
}: PriceSummaryProps) {
  const t = useTranslations('auth.signup.subscription');
  const [planPrice, setPlanPrice] = useState<number | null>(null);
  const [planName, setPlanName] = useState<string>('');
  const [fila, setFila] = useState<FilaPlan | null>(planFila);

  useEffect(() => {
    const fetchPlanPrice = async () => {
      const planCode = codigoDeSeleccion(subscriptionPlan);
      if (!planCode) return;
      const data = planFila && planFila.code === planCode
        ? planFila
        : ((await supabase
            .from('plans')
            .select('code, name, price_usd_month, price_usd_year, features')
            .eq('code', planCode)
            .single()).data as FilaPlan | null);

      if (data) {
        setFila(data);
        setPlanName(data.name ?? data.code);
        const price = billingPeriod === 'yearly' || esPlanSoloAnual(data)
          ? parseFloat(String(data.price_usd_year))
          : parseFloat(String(data.price_usd_month));
        setPlanPrice(price);
      }
    };
    fetchPlanPrice().catch((e) => console.error('[PriceSummary] No se pudo leer el plan:', e));
  }, [subscriptionPlan, billingPeriod, planFila]);

  const padding = compact ? 'p-3' : 'p-4';
  const textSize = compact ? 'text-xs' : 'text-sm';
  const titleSize = compact ? 'text-sm' : 'text-base';

  if (planPrice === null || Number.isNaN(planPrice)) return null;

  // Año gratis sin tarjeta: nada que pagar hoy.
  if (anioGratisSinTarjeta(fila)) {
    return (
      <div className={cn('rounded-xl border border-line bg-canvas shadow-sm', padding, className)}>
        <h4 className={cn('mb-3 flex items-center gap-1.5 font-semibold text-fg', titleSize)}>
          <TagIcon className="size-4 text-brand" aria-hidden="true" />
          {planName}
        </h4>
        <div className="flex items-center justify-between text-sm">
          <span className="text-fg-secondary">Hoy</span>
          <span className="font-semibold text-fg">{formatMoneda(0, MONEDA_PLAN_SAAS)}</span>
        </div>
        <p className="mt-2 flex items-center gap-1 text-xs text-success-text">
          <CheckCircle2 className="size-3" aria-hidden="true" />
          {t('freeYearThenPrice', { price: formatMoneda(planPrice, MONEDA_PLAN_SAAS) })}
        </p>
      </div>
    );
  }

  const anual = billingPeriod === 'yearly' || esPlanSoloAnual(fila);
  const periodLabel = anual ? '/año' : '/mes';
  const periodLabelShort = anual ? 'anual' : 'mensual';

  let discountAmount = 0;
  let finalPrice = planPrice;

  if (coupon) {
    if (coupon.discountType === 'percentage') {
      discountAmount = planPrice * (coupon.discountValue / 100);
    } else {
      discountAmount = Math.min(coupon.discountValue, planPrice);
    }
    finalPrice = Math.max(planPrice - discountAmount, 0);
  }

  return (
    <div className={cn('rounded-xl border border-line bg-canvas shadow-sm', padding, className)}>
      <h4 className={cn('mb-3 flex items-center gap-1.5 font-semibold text-fg', titleSize)}>
        <TagIcon className="size-4 text-brand" aria-hidden="true" />
        Resumen de pago
      </h4>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-sm">
          <span className="text-fg-secondary">{planName} ({periodLabelShort})</span>
          <span className="font-medium text-fg">${planPrice.toFixed(2)} {periodLabel}</span>
        </div>

        {coupon && discountAmount > 0 && (
          <div className="flex items-center justify-between text-sm text-success-text">
            <span className="flex items-center gap-1">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Descuento ({coupon.code})
            </span>
            <span className="font-medium">-${discountAmount.toFixed(2)}</span>
          </div>
        )}

        {coupon && coupon.durationMonths && (
          <p className="text-xs italic text-success-text">{coupon.durationDescription}</p>
        )}

        <div className="mt-1.5 border-t border-line pt-1.5">
          <div className="flex items-center justify-between">
            <span className={cn('font-semibold text-fg', textSize)}>Total a pagar</span>
            <span className={cn('font-bold text-fg', textSize)}>
              ${finalPrice.toFixed(2)} {periodLabel}
            </span>
          </div>
        </div>
      </div>

      {skipTrial ? (
        <p className="mt-2 flex items-center gap-1 text-xs text-warning-text">
          Se cobrará ahora al verificar la tarjeta
        </p>
      ) : (
        <p className="mt-2 flex items-center gap-1 text-xs text-success-text">
          <CheckCircle2 className="size-3" aria-hidden="true" />
          No se cobrará hasta que termine el período de prueba
        </p>
      )}
    </div>
  );
}
