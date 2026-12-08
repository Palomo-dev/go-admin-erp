'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslations } from 'next-intl';
import SubscriptionPlanSelector from '../subscription/SubscriptionPlanSelector';
import CouponInput, { ValidatedCoupon } from './CouponInput';
import { codigoDeSeleccion } from '@/lib/planes/catalogoPlanes';

interface ChangePlanModalProps {
  isOpen: boolean;
  onClose: () => void;
  organizationId: number;
  organizationName: string;
  currentPlanId: string;
  onPlanChanged: () => void;
  /**
   * SG-38: en prueba (p. ej. el año gratis sin tarjeta) o con la prueba vencida
   * se puede pagar el MISMO plan; no es un «cambio de plan».
   */
  permitirMismoPlan?: boolean;
  /** Periodo contratado del plan actual (`mensual` | `anual`), para mostrar su precio real. */
  periodoActual?: 'mensual' | 'anual' | null;
}

export default function ChangePlanModal({
  isOpen,
  onClose,
  organizationId,
  organizationName,
  currentPlanId,
  onPlanChanged,
  permitirMismoPlan = false,
  periodoActual,
}: ChangePlanModalProps) {
  const periodoPlanActual: 'monthly' | 'yearly' = periodoActual === 'anual' ? 'yearly' : 'monthly';
  const [selectedPlan, setSelectedPlan] = useState(currentPlanId);
  // Sin interruptor mensual/anual en este modal: el periodo sale de la tarjeta elegida
  // (`code-yearly`) o del periodo contratado; un plan solo anual lo fuerza el servidor.
  const billingPeriod: 'monthly' | 'yearly' = /-yearly$/i.test(selectedPlan)
    ? 'yearly'
    : currentPlanId.includes('yearly')
      ? 'yearly'
      : periodoPlanActual;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [validatedCoupon, setValidatedCoupon] = useState<ValidatedCoupon | null>(null);
  const t = useTranslations('org.changePlan');
  

  const handleSelectPlan = (planId: string) => {
    setSelectedPlan(planId);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    const planCode = selectedPlan.replace('-yearly', '');
    
    if (!permitirMismoPlan && planCode === currentPlanId.replace('-yearly', '')) {
      setError(t('samePlan'));
      return;
    }
    
    try {
      setLoading(true);
      setError(null);
      setSuccess(null);
      
      
      // Para planes de pago, crear Stripe Checkout Session
      const response = await fetch('/api/stripe/create-checkout-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          organizationId,
          planCode,
          billingPeriod,
          couponCode: validatedCoupon?.code,
        }),
      });
      
      const result = await response.json();
      
      if (!response.ok) {
        throw new Error(result.error || t('errorCheckout'));
      }
      
      // Redirigir a Stripe Checkout
      if (result.url) {
        window.location.href = result.url;
      } else {
        throw new Error(t('noCheckoutUrl'));
      }
      
    } catch (err: any) {
      console.error('Error al cambiar el plan:', err);
      setError(err.message || t('errorChanging'));
      setLoading(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(abierto) => { if (!abierto) onClose(); }}>
      {/* Dialog del kit (Radix, portal a <body>, z-50): queda por encima del
          encabezado (z-30) y del menú lateral (z-30 en escritorio). Antes era un
          Dialog de Headless UI con `relative z-10` y se veía por debajo. */}
      <DialogContent className="max-w-5xl gap-0 rounded-2xl p-4 sm:rounded-2xl sm:p-6">
        <DialogTitle className="pr-8 text-lg font-medium leading-6 text-gray-900 dark:text-gray-50">
          {t('title')}
        </DialogTitle>
        <DialogDescription className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          {t('description')} <span className="font-medium">{organizationName}</span>.
        </DialogDescription>
                {error && (
                  <div className="mt-4 bg-red-50 border-l-4 border-red-500 p-4 dark:bg-red-900/30 dark:border-red-400">
                    <div className="flex">
                      <div className="flex-shrink-0">
                        <svg className="h-5 w-5 text-red-500 dark:text-red-400" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                        </svg>
                      </div>
                      <div className="ml-3">
                        <p className="text-sm text-red-700 dark:text-red-200">{error}</p>
                      </div>
                    </div>
                  </div>
                )}
                
                {success && (
                  <div className="mt-4 bg-green-50 border-l-4 border-green-500 p-4 dark:bg-green-900/30 dark:border-green-400">
                    <div className="flex">
                      <div className="flex-shrink-0">
                        <svg className="h-5 w-5 text-green-500 dark:text-green-400" viewBox="0 0 20 20" fill="currentColor">
                          <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                        </svg>
                      </div>
                      <div className="ml-3">
                        <p className="text-sm text-green-700 dark:text-green-200">{success}</p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="mt-6">
                  <form onSubmit={handleSubmit}>
                    <SubscriptionPlanSelector
                      selectedPlan={selectedPlan}
                      onSelectPlan={handleSelectPlan}
                      billingPeriod={billingPeriod}
                      alcance="cambio-plan"
                      planActualCodigo={currentPlanId}
                      periodoPlanActual={periodoPlanActual}
                    />

                    <CouponInput onCouponValidated={setValidatedCoupon} />

                    <div className="mt-8 flex justify-end space-x-4">
                      <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex justify-center rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 shadow-sm hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-900 dark:focus:ring-blue-400"
                      >
                        {t('cancel')}
                      </button>
                      <button
                        type="submit"
                        disabled={
                          loading ||
                          (!permitirMismoPlan && codigoDeSeleccion(selectedPlan) === codigoDeSeleccion(currentPlanId))
                        }
                        className="inline-flex justify-center rounded-md border border-transparent bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-50 dark:focus:ring-blue-400"
                      >
                        {loading ? t('processing') : t('changePlan')}
                      </button>
                    </div>
                  </form>
                </div>
      </DialogContent>
    </Dialog>
  );
}
