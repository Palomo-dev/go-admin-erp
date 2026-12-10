-- SG-38 · Precios de extras — verificación (solo lectura). Se puede correr antes y después.
-- Antes de aplicar: total 3. Después: total 15, y cada plan activo con sus 3 precios.
SELECT count(*) AS total FROM public.addon_pricing;

SELECT p.code AS plan,
       max(a.unit_price_monthly_cents) FILTER (WHERE a.addon_type = 'extra_users')    AS usuario_cents,
       max(a.unit_price_monthly_cents) FILTER (WHERE a.addon_type = 'extra_branches') AS sucursal_cents,
       max(a.unit_price_monthly_cents) FILTER (WHERE a.addon_type = 'phone_number')   AS numero_cents
FROM public.plans p
LEFT JOIN public.addon_pricing a ON a.plan_code = p.code AND a.is_active
GROUP BY p.code ORDER BY p.code;
-- Esperado después: free/pro/business/ultimate/esencial = 500 / 2000 / 4900; enterprise sin filas.

-- Nada comprado todavía (los precios nuevos no cambian cobros existentes): debe ser 0.
SELECT count(*) AS complementos_existentes FROM public.subscription_addons;
