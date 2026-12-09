'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { supabase } from '@/lib/supabase/config';
import { Clock, AlertTriangle, XCircle, X, CreditCard, ArrowRight, Ban } from 'lucide-react';

interface TrialBannerProps {
  orgId: string | null;
}

/** Fila de `subscriptions` con el nombre del plan, tal como la pide el banner. */
interface FilaSuscripcion {
  status: string;
  trial_start: string | null;
  trial_end: string | null;
  stripe_subscription_id: string | null;
  stripe_customer_id: string | null;
  current_period_end: string | null;
  metadata?: Record<string, unknown> | null;
  plans: { name: string | null } | { name: string | null }[] | null;
}

type BannerState = 'trial_active' | 'trial_warning' | 'trial_expired' | 'payment_past_due' | 'subscription_canceled' | 'hidden';

const DISMISS_KEY = 'trial_banner_dismissed_at';

export function TrialBanner({ orgId }: TrialBannerProps) {
  const t = useTranslations('header.trialBanner');
  const tHeader = useTranslations('header');
  const pathname = usePathname();
  const [bannerState, setBannerState] = useState<BannerState>('hidden');
  const [daysLeft, setDaysLeft] = useState(0);
  const [planName, setPlanName] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!orgId) return;

    const fetchSubscription = async () => {
      const { data, error } = await supabase
        .from('subscriptions')
        .select(`
          status,
          trial_start,
          trial_end,
          stripe_subscription_id,
          stripe_customer_id,
          current_period_end,
          metadata,
          plans ( name )
        `)
        .eq('organization_id', orgId)
        // La más reciente: con dos filas (prueba + pagada) `.single()` daba 406 PGRST116
        // en cada carga de /app. `maybeSingle` tampoco falla con 0 filas.
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error || !data) {
        setLoaded(true);
        return;
      }

      const sub = data as unknown as FilaSuscripcion & { metadata?: Record<string, unknown> | null };
      const plan = Array.isArray(sub.plans) ? sub.plans[0] : sub.plans;
      setPlanName(plan?.name || '');

      // Verificar si debe estar exenta de congelamiento (pago anual vigente o cortesía)
      const { isExemptFromFreezing } = await import('@/lib/utils/subscriptionUtils');
      const estaExenta = isExemptFromFreezing(sub);

      // Si está exenta, no mostrar banners de prueba vencida ni días restantes
      if (estaExenta) {
        setBannerState('hidden');
        setLoaded(true);
        return;
      }

      // Determinar estado del banner
      const now = new Date();

      // Caso 1: Tiene trial_end definido
      if (sub.trial_end) {
        const trialEnd = new Date(sub.trial_end);
        const diffMs = trialEnd.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays <= 0) {
          // Trial vencido
          const hasPaymentMethod = !!sub.stripe_customer_id && !!sub.stripe_subscription_id;
          if (!hasPaymentMethod || sub.status === 'trialing') {
            setBannerState('trial_expired');
            setDaysLeft(0);
          }
        } else if (diffDays <= 3) {
          // Trial por vencer (≤3 días)
          setBannerState('trial_warning');
          setDaysLeft(diffDays);
        } else {
          // Trial activo con días restantes
          setBannerState('trial_active');
          setDaysLeft(diffDays);
        }
      }
      // Caso 2: Pago pendiente (past_due)
      else if (sub.status === 'past_due') {
        setBannerState('payment_past_due');
      }
      // Caso 3: Suscripción cancelada
      else if (sub.status === 'canceled') {
        setBannerState('subscription_canceled');
      }
      // Caso 4: Status trialing sin trial_end explícito
      else if (sub.status === 'trialing' && sub.current_period_end) {
        const periodEnd = new Date(sub.current_period_end);
        const diffMs = periodEnd.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays <= 0) {
          setBannerState('trial_expired');
          setDaysLeft(0);
        } else if (diffDays <= 3) {
          setBannerState('trial_warning');
          setDaysLeft(diffDays);
        } else {
          setBannerState('trial_active');
          setDaysLeft(diffDays);
        }
      }

      // Verificar si fue descartado recientemente (solo para trial_active)
      const dismissedAt = localStorage.getItem(DISMISS_KEY);
      if (dismissedAt) {
        const dismissDate = new Date(dismissedAt);
        const hoursSinceDismiss = (now.getTime() - dismissDate.getTime()) / (1000 * 60 * 60);
        // Re-mostrar después de 24h para trial_active, siempre mostrar warning/expired
        if (hoursSinceDismiss < 24) {
          setDismissed(true);
        }
      }

      setLoaded(true);
    };

    fetchSubscription();
  }, [orgId]);

  // No mostrar en la página de cuenta congelada, ni si está oculto, sin
  // cargar o descartado temporalmente.
  if (pathname?.startsWith('/app/cuenta-congelada')) return null;
  if (!loaded || bannerState === 'hidden') return null;
  if (dismissed) return null;

  const handleDismiss = () => {
    localStorage.setItem(DISMISS_KEY, new Date().toISOString());
    setDismissed(true);
  };

  // Sin nombre de plan se habla de «tu plan» en lugar de dejar un hueco.
  const plan = planName || t('yourPlan');

  const config = {
    trial_active: {
      bg: 'bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800',
      text: 'text-blue-700 dark:text-blue-300',
      subtext: 'text-blue-600 dark:text-blue-400',
      icon: Clock,
      iconColor: 'text-blue-500 dark:text-blue-400',
      message: t('trialActive', { plan }),
      detail: t('trialActiveDetail', { days: daysLeft }),
      canDismiss: true,
      showCTA: false,
    },
    trial_warning: {
      bg: 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800',
      text: 'text-amber-700 dark:text-amber-300',
      subtext: 'text-amber-600 dark:text-amber-400',
      icon: AlertTriangle,
      iconColor: 'text-amber-500 dark:text-amber-400',
      message: t('trialWarning', { plan }),
      detail: t('trialWarningDetail', { days: daysLeft }),
      canDismiss: true,
      showCTA: true,
    },
    trial_expired: {
      bg: 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800',
      text: 'text-red-700 dark:text-red-300',
      subtext: 'text-red-600 dark:text-red-400',
      icon: XCircle,
      iconColor: 'text-red-500 dark:text-red-400',
      message: t('trialExpired', { plan }),
      detail: t('trialExpiredDetail'),
      canDismiss: true,
      showCTA: true,
    },
    payment_past_due: {
      bg: 'bg-orange-50 dark:bg-orange-900/20 border-orange-200 dark:border-orange-800',
      text: 'text-orange-700 dark:text-orange-300',
      subtext: 'text-orange-600 dark:text-orange-400',
      icon: AlertTriangle,
      iconColor: 'text-orange-500 dark:text-orange-400',
      message: t('pastDue'),
      detail: t('pastDueDetail'),
      canDismiss: true,
      showCTA: true,
    },
    subscription_canceled: {
      bg: 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800',
      text: 'text-red-700 dark:text-red-300',
      subtext: 'text-red-600 dark:text-red-400',
      icon: Ban,
      iconColor: 'text-red-500 dark:text-red-400',
      message: t('canceled'),
      detail: t('canceledDetail'),
      canDismiss: true,
      showCTA: true,
    },
    hidden: null,
  };

  const c = config[bannerState];
  if (!c) return null;

  const Icon = c.icon;

  return (
    <div className={`border-b ${c.bg} px-3 sm:px-4 py-2`}>
      <div className="flex flex-row items-center justify-between gap-2 sm:gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <Icon className={`h-4 w-4 shrink-0 mt-0.5 ${c.iconColor}`} />
          <p className={`text-xs sm:text-sm font-medium ${c.text} break-words min-w-0`}>
            {c.message}
            <span className={`font-normal ml-1 ${c.subtext}`}>
              — {c.detail}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {c.showCTA && (
            <Link href="/app/plan">
              <button className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white transition-colors">
                <CreditCard className="h-3 w-3" />
                <span className="hidden sm:inline">{t('managePlan')}</span>
                <span className="sm:hidden">{t('plan')}</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </Link>
          )}

          {c.canDismiss && (
            <button
              onClick={handleDismiss}
              className={`p-1 rounded hover:bg-black/5 dark:hover:bg-white/10 transition-colors ${c.subtext}`}
              aria-label={tHeader('close')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
