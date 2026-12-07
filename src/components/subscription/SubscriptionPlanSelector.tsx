'use client';

/**
 * Selector de planes (alta, «Nueva organización», cambio de plan y cuenta congelada).
 *
 * SG-38: todo sale de `plans` (sin arreglo fijo de planes viejos). Si la carga
 * falla se muestra el error, no planes inventados. «Popular» = `features.popular`.
 * Un plan solo anual (`features.billing_period = 'annual'`) sale con su precio
 * POR AÑO y, si da el año gratis sin tarjeta, «Gratis el primer año, luego
 * US$X/año» (X = `price_usd_year`). El interruptor mensual/anual solo aparece si
 * hay planes que se pueden pagar de las dos formas. Enterprise a medida
 * (`is_custom_enterprise`) va como tarjeta «hablemos», sin precio.
 */
import { useState, useEffect } from 'react';
import { CheckIcon } from '@heroicons/react/24/solid';
import { supabase } from '@/lib/supabase/config';
import { formatMoneda } from '@/lib/utils/moneda';
import { MONEDA_PLAN_SAAS } from '@/lib/organizacion/plan';
import { cn } from '@/utils/Utils';
import {
  anioGratisSinTarjeta,
  esEnterpriseAMedida,
  esPlanSoloAnual,
  esPopular,
  planesElegibles,
  rasgosDelPlan,
  type FilaPlan,
} from '@/lib/planes/catalogoPlanes';

export interface SubscriptionPlan {
  id: string;
  name: string;
  description: string;
  price: number;
  billingPeriod: 'monthly' | 'yearly';
  features: string[];
  isPopular?: boolean;
  trialDays?: number;
  /** Solo se cobra por año: sale en las dos vistas y sin precio mensual. */
  soloAnual?: boolean;
  /** Primer año gratis sin tarjeta. */
  anioGratis?: boolean;
}

export interface SubscriptionPlanSelectorProps {
  selectedPlan: string;
  onSelectPlan: (planId: string) => void;
  plans?: SubscriptionPlan[];
  billingPeriod?: 'monthly' | 'yearly';
  onChangeBillingPeriod?: (period: 'monthly' | 'yearly') => void;
  /**
   * En el alta el paso mide 1000 px: los planes van en columnas.
   * En un diálogo angosto se dejan en una sola columna.
   */
  enColumnas?: boolean;
  /** Filas de `plans` ya cargadas por quien usa el selector (evita otra consulta). */
  catalogo?: FilaPlan[] | null;
}

/** Contacto de Enterprise: `features.contact_url` de la fila o el correo de ventas. */
const CONTACTO_ENTERPRISE_RESPALDO = 'mailto:servicio@goadmin.io?subject=GO%20Admin%20Enterprise';

const numero = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Filas de `plans` → tarjetas. PURO (se prueba sin red). */
export function tarjetasDesdeCatalogo(filas: FilaPlan[]): { planes: SubscriptionPlan[]; enterprise: FilaPlan[] } {
  const planes: SubscriptionPlan[] = [];
  for (const plan of planesElegibles(filas)) {
    const descripcion = typeof plan.features?.description === 'string' ? (plan.features.description as string) : '';
    const comun = {
      name: plan.name ?? plan.code,
      description: descripcion,
      features: rasgosDelPlan(plan),
      isPopular: esPopular(plan),
      trialDays: plan.trial_days ?? undefined,
      anioGratis: anioGratisSinTarjeta(plan),
    };
    const anual = numero(plan.price_usd_year);
    if (esPlanSoloAnual(plan)) {
      if (anual != null) planes.push({ ...comun, id: `${plan.code}-yearly`, price: anual, billingPeriod: 'yearly', soloAnual: true });
      continue;
    }
    const mensual = numero(plan.price_usd_month);
    if (mensual != null) planes.push({ ...comun, id: plan.code, price: mensual, billingPeriod: 'monthly' });
    if (anual != null) planes.push({ ...comun, id: `${plan.code}-yearly`, name: `${comun.name} (Anual)`, price: anual, billingPeriod: 'yearly' });
  }
  const enterprise = filas.filter((p) => esEnterpriseAMedida(p));
  return { planes, enterprise };
}

export default function SubscriptionPlanSelector({
  selectedPlan,
  onSelectPlan,
  billingPeriod = 'monthly',
  onChangeBillingPeriod,
  plans,
  enColumnas = false,
  catalogo,
}: SubscriptionPlanSelectorProps) {
  const [filas, setFilas] = useState<FilaPlan[] | null>(catalogo ?? null);
  const [loading, setLoading] = useState(!plans && !catalogo);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);

  useEffect(() => {
    if (plans) {
      setLoading(false);
      return;
    }
    if (catalogo) {
      setFilas(catalogo);
      setLoading(false);
      return;
    }
    let vivo = true;
    (async () => {
      try {
        setLoading(true);
        setErrorCarga(null);
        const { data, error } = await supabase
          .from('plans')
          .select('*')
          .or('is_active.eq.true,is_custom_enterprise.eq.true')
          .order('price_usd_month', { ascending: true, nullsFirst: false });
        if (error) throw error;
        if (vivo) setFilas((data ?? []) as FilaPlan[]);
      } catch (error) {
        console.error('Error loading plans:', error);
        if (vivo) setErrorCarga('No pudimos cargar los planes. Recarga la página o inténtalo de nuevo en un momento.');
      } finally {
        if (vivo) setLoading(false);
      }
    })();
    return () => {
      vivo = false;
    };
  }, [plans, catalogo]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="size-8 animate-spin rounded-full border-b-2 border-brand" />
        <span className="ml-2 text-sm text-fg-secondary">Cargando planes...</span>
      </div>
    );
  }

  if (errorCarga) {
    return (
      <div role="alert" className="rounded-xl border border-line-danger bg-danger-subtle p-4 text-sm text-danger-text">
        {errorCarga}
      </div>
    );
  }

  const { planes: desdeCatalogo, enterprise } = plans ? { planes: plans, enterprise: [] as FilaPlan[] } : tarjetasDesdeCatalogo(filas ?? []);
  const hayDosPeriodos = desdeCatalogo.some((p) => !p.soloAnual && p.billingPeriod === 'monthly');
  const filteredPlans = desdeCatalogo.filter((plan) => plan.soloAnual || plan.billingPeriod === billingPeriod);
  const columnas = filteredPlans.length + enterprise.length;

  if (columnas === 0) {
    return (
      <div role="alert" className="rounded-xl border border-line p-4 text-sm text-fg-secondary">
        No hay planes disponibles en este momento.
      </div>
    );
  }

  return (
    <div className="space-y-4 w-full">
      {onChangeBillingPeriod && hayDosPeriodos && (
        <div className="flex justify-center">
          <div className="inline-flex items-center gap-1 rounded-lg bg-subtle p-1" role="group" aria-label="Periodo de facturación">
            <button
              type="button"
              onClick={() => onChangeBillingPeriod('monthly')}
              aria-pressed={billingPeriod === 'monthly'}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium sm:px-4 sm:py-2 sm:text-sm',
                billingPeriod === 'monthly' ? 'bg-surface text-fg shadow-sm' : 'text-fg-secondary hover:text-fg',
              )}
            >
              Mensual
            </button>
            <button
              type="button"
              onClick={() => onChangeBillingPeriod('yearly')}
              aria-pressed={billingPeriod === 'yearly'}
              className={cn(
                'rounded-md px-3 py-1.5 text-xs font-medium sm:px-4 sm:py-2 sm:text-sm',
                billingPeriod === 'yearly' ? 'bg-surface text-fg shadow-sm' : 'text-fg-secondary hover:text-fg',
              )}
            >
              Anual
            </button>
          </div>
        </div>
      )}

      <div className={cn('grid grid-cols-1 gap-3', enColumnas && (columnas >= 3 ? 'lg:grid-cols-3' : columnas === 2 ? 'lg:grid-cols-2' : ''))}>
        {filteredPlans.map((plan) => {
          const elegido = selectedPlan === plan.id;
          const periodo = plan.soloAnual ? 'yearly' : billingPeriod;
          return (
            <button
              key={plan.id}
              type="button"
              onClick={() => onSelectPlan(plan.id)}
              aria-pressed={elegido}
              className={cn(
                'flex h-full w-full flex-col rounded-xl border p-4 text-left transition-colors',
                !enColumnas && 'sm:flex-row sm:items-center sm:gap-4',
                elegido ? 'border-brand bg-brand-tint ring-1 ring-brand' : 'border-line bg-canvas hover:border-line-strong',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-fg">{plan.name}</h3>
                  {plan.isPopular && (
                    <span className="rounded-full bg-brand px-2 py-0.5 text-[11px] font-medium text-fg-on-brand">Popular</span>
                  )}
                </div>
                {plan.anioGratis ? (
                  <p className="mt-1 text-base font-semibold tracking-tight text-fg">
                    Gratis el primer año
                    <span className="block text-sm font-medium text-fg-muted">
                      luego {formatMoneda(plan.price, MONEDA_PLAN_SAAS)}/año
                    </span>
                  </p>
                ) : (
                  <p className="mt-1 text-xl font-semibold tracking-tight text-fg">
                    {plan.price ? formatMoneda(plan.price, MONEDA_PLAN_SAAS) : 'Personalizado'}
                    <span className="ml-1 text-sm font-medium text-fg-muted">{periodo === 'monthly' ? '/mes' : '/año'}</span>
                  </p>
                )}
                {plan.description ? <p className="mt-1 text-sm text-fg-secondary">{plan.description}</p> : null}
                {!plan.anioGratis && plan.trialDays ? (
                  <p className="mt-2 text-xs font-medium text-brand-deep">Incluye {plan.trialDays} días de prueba</p>
                ) : null}
                <ul className={cn('mt-3 flex gap-1.5', enColumnas ? 'flex-col' : 'flex-wrap gap-x-3')}>
                  {plan.features.map((feature, index) => (
                    <li key={index} className="inline-flex items-start gap-1 text-xs text-fg-secondary">
                      <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <span
                className={cn(
                  'mt-4 inline-flex shrink-0 items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold',
                  enColumnas ? 'w-full' : 'w-full sm:mt-0 sm:w-auto',
                  elegido ? 'bg-brand-action text-fg-on-brand' : 'bg-surface text-brand-deep ring-1 ring-inset ring-line-brand',
                )}
              >
                {elegido ? '✓ Seleccionado' : 'Seleccionar'}
              </span>
            </button>
          );
        })}

        {enterprise.map((plan) => {
          const contacto = typeof plan.features?.contact_url === 'string' ? (plan.features.contact_url as string) : CONTACTO_ENTERPRISE_RESPALDO;
          return (
            <div
              key={`enterprise-${plan.code}`}
              className={cn(
                'flex h-full w-full flex-col rounded-xl border border-line bg-canvas p-4 text-left',
                !enColumnas && 'sm:flex-row sm:items-center sm:gap-4',
              )}
            >
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-semibold text-fg">Enterprise — hablemos</h3>
                <p className="mt-1 text-sm text-fg-secondary">
                  A la medida de tu empresa: usuarios, sucursales, módulos e integraciones según lo que necesites.
                </p>
              </div>
              <a
                href={contacto}
                target={contacto.startsWith('http') ? '_blank' : undefined}
                rel={contacto.startsWith('http') ? 'noopener noreferrer' : undefined}
                className={cn(
                  'mt-4 inline-flex shrink-0 items-center justify-center rounded-lg px-4 py-2 text-sm font-semibold',
                  'bg-surface text-brand-deep ring-1 ring-inset ring-line-brand',
                  enColumnas ? 'w-full' : 'w-full sm:mt-0 sm:w-auto',
                )}
              >
                Hablar con ventas
              </a>
            </div>
          );
        })}
      </div>
    </div>
  );
}
