-- SG-38 · addon_pricing del plan Enterprise — deshacer.
-- Borra SOLO las filas de 'enterprise' que no estaban en el respaldo (no toca las otras 15).
BEGIN;
DELETE FROM public.addon_pricing a
WHERE a.plan_code = 'enterprise'
  AND NOT EXISTS (
    SELECT 1 FROM public.bak_addon_pricing_enterprise_20261210 b
    WHERE b.plan_code = a.plan_code AND b.addon_type = a.addon_type
  );
COMMIT;

-- Comprobación: debe devolver 15 y 0.
SELECT count(*) AS filas, count(*) FILTER (WHERE plan_code = 'enterprise') AS enterprise FROM public.addon_pricing;
-- Cuando ya no haga falta: DROP TABLE public.bak_addon_pricing_enterprise_20261210;
