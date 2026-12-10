-- SG-38 · Precios de extras desde una sola fuente — PASO 1: respaldo.
-- PREPARADO, SIN APLICAR. Solo se corre con el OK explícito de Juan.
-- Copia exacta de addon_pricing antes de insertar las filas nuevas.
-- Hoy (9-dic-2026, SELECT en producción) la tabla tiene 3 filas, todas de 'esencial'.
BEGIN;
CREATE TABLE IF NOT EXISTS public.bak_addon_pricing_20261209 AS
  SELECT * FROM public.addon_pricing;
-- La copia queda cerrada como las demás bak_* (sin acceso desde la API).
ALTER TABLE public.bak_addon_pricing_20261209 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bak_addon_pricing_20261209 FROM anon, authenticated;
COMMIT;

-- Comprobación: debe devolver 3.
SELECT count(*) AS filas_respaldadas FROM public.bak_addon_pricing_20261209;
