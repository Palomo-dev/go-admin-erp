-- SG-38 · Bonificación de créditos de IA (+10/15/20 %) — PASO 1: respaldo.
-- PREPARADO, SIN APLICAR. Solo se corre con el OK explícito de Juan.
-- Copia el catálogo de paquetes y las compras antes de agregar columnas.
-- Hoy (10-dic-2026): 4 paquetes activos (ia_25, ia_50, ia_100, ia_250) y 0 compras.
-- La definición actual de las funciones queda escrita en 3_DESHACER.sql.
BEGIN;
CREATE TABLE IF NOT EXISTS public.bak_ai_credit_pack_catalog_20261210 AS
  SELECT * FROM public.ai_credit_pack_catalog;
CREATE TABLE IF NOT EXISTS public.bak_ai_credit_purchases_20261210 AS
  SELECT * FROM public.ai_credit_purchases;
ALTER TABLE public.bak_ai_credit_pack_catalog_20261210 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bak_ai_credit_purchases_20261210 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bak_ai_credit_pack_catalog_20261210 FROM anon, authenticated;
REVOKE ALL ON public.bak_ai_credit_purchases_20261210 FROM anon, authenticated;
COMMIT;

SELECT (SELECT count(*) FROM public.bak_ai_credit_pack_catalog_20261210) AS paquetes,  -- 4
       (SELECT count(*) FROM public.bak_ai_credit_purchases_20261210)   AS compras;   -- 0 hoy
