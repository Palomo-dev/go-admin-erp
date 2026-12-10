-- SG-38 · addon_pricing del plan Enterprise — PASO 1: respaldo.
-- PREPARADO, SIN APLICAR. Necesita un OK nuevo y explícito de Juan (decisión 10-dic-2026, punto 7).
-- Copia exacta de addon_pricing antes de insertar las 3 filas de 'enterprise'.
-- Hoy (10-dic-2026, SELECT en producción) la tabla tiene 15 filas (esencial, free, pro,
-- business, ultimate × extra_users/extra_branches/phone_number) y ninguna de 'enterprise'.
BEGIN;
CREATE TABLE IF NOT EXISTS public.bak_addon_pricing_enterprise_20261210 AS
  SELECT * FROM public.addon_pricing;
ALTER TABLE public.bak_addon_pricing_enterprise_20261210 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bak_addon_pricing_enterprise_20261210 FROM anon, authenticated;
COMMIT;

-- Comprobación: debe devolver 15.
SELECT count(*) AS filas_respaldadas FROM public.bak_addon_pricing_enterprise_20261210;
