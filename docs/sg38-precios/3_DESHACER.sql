-- SG-38 · Precios de extras — DESHACER exacto del paso 2.
-- Borra SOLO las filas que no estaban en el respaldo bak_addon_pricing_20261209
-- (las de free, pro, business y ultimate). Las 3 de Esencial no se tocan.
BEGIN;
DELETE FROM public.addon_pricing a
WHERE a.plan_code IN ('free', 'pro', 'business', 'ultimate')
  AND a.addon_type IN ('extra_users', 'extra_branches', 'phone_number')
  AND NOT EXISTS (
    SELECT 1 FROM public.bak_addon_pricing_20261209 b
    WHERE b.plan_code = a.plan_code AND b.addon_type = a.addon_type
  );
COMMIT;

-- Comprobación: la tabla vuelve a ser igual al respaldo (debe devolver 0 y 0).
SELECT
  (SELECT count(*) FROM (SELECT plan_code, addon_type, unit_price_monthly_cents FROM public.addon_pricing
                         EXCEPT SELECT plan_code, addon_type, unit_price_monthly_cents FROM public.bak_addon_pricing_20261209) x) AS sobran,
  (SELECT count(*) FROM (SELECT plan_code, addon_type, unit_price_monthly_cents FROM public.bak_addon_pricing_20261209
                         EXCEPT SELECT plan_code, addon_type, unit_price_monthly_cents FROM public.addon_pricing) y) AS faltan;
-- Cuando Juan lo confirme, el respaldo se puede borrar: DROP TABLE public.bak_addon_pricing_20261209;
