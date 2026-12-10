-- SG-38 · Bonificación de créditos de IA — verificar (solo lectura).
-- Esperado: ia_25 0 · ia_50 10 · ia_100 15 · ia_250 20.
SELECT code, credits, price_cents, bonus_pct, is_active FROM public.ai_credit_pack_catalog ORDER BY credits;
-- Esperado: solo trg_aplicar_creditos_compra_ia (ya no trg_sync_ai_credits).
SELECT tgname, pg_get_triggerdef(oid) FROM pg_trigger
WHERE tgrelid = 'public.ai_credit_purchases'::regclass AND NOT tgisinternal;
-- La función suma el regalo (esperado true).
SELECT pg_get_functiondef('public.fn_aplicar_creditos_compra_ia()'::regprocedure) LIKE '%bonus_credits%' AS suma_bono;
-- Compras aplicadas con su regalo (hoy 0 filas).
SELECT id, organization_id, credits_amount, bonus_credits, status, credits_applied_at
FROM public.ai_credit_purchases ORDER BY created_at DESC LIMIT 20;

-- Prueba en seco (no deja nada): una compra de 50 créditos debe sumar 55 una sola vez.
-- BEGIN;
--   SELECT credits_remaining FROM public.ai_settings WHERE organization_id = 2;      -- org de prueba
--   INSERT INTO public.ai_credit_purchases (organization_id, credits_amount, unit_price_cents, total_price_cents, status)
--   VALUES (2, 50, 20, 1000, 'completed') RETURNING bonus_credits;                     -- 5
--   SELECT credits_remaining FROM public.ai_settings WHERE organization_id = 2;      -- antes + 55
-- ROLLBACK;
