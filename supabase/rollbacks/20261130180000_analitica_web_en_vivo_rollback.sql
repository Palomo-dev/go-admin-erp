-- Reversión de 20261130180000_analitica_web_en_vivo.sql.
-- La función es nueva y de solo lectura: quitarla no toca datos. La pantalla de
-- analítica tolera su ausencia (las cifras «en vivo» simplemente no aparecen).
drop function if exists public.fn_analitica_web_en_vivo(integer, integer, date, date, integer);
