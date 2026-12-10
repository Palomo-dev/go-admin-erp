-- SG-38 · addon_pricing del plan Enterprise — verificar (solo lectura).
-- Esperado tras 2_APLICAR: 18 filas en total; Enterprise con 500 / 2000 / 4900 usd activas.
SELECT count(*) AS filas_total FROM public.addon_pricing;
SELECT plan_code, addon_type, unit_price_monthly_cents, currency, min_quantity, max_quantity, is_active
FROM public.addon_pricing
WHERE plan_code = 'enterprise'
ORDER BY addon_type;
-- Nadie con Enterprise tiene complementos comprados que cambien de precio (esperado 0).
SELECT count(*) AS complementos_enterprise
FROM public.subscription_addons sa
WHERE EXISTS (
  SELECT 1 FROM public.subscriptions s JOIN public.plans p ON p.id = s.plan_id
  WHERE s.organization_id = sa.organization_id AND p.code = 'enterprise'
    AND s.status IN ('active', 'trialing', 'past_due')
);
