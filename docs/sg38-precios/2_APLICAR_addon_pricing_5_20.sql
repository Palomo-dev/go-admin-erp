-- SG-38 · Precios de extras desde una sola fuente — PASO 2: aplicar.
-- PREPARADO, SIN APLICAR. Solo se corre con el OK explícito de Juan (sus propias palabras).
-- Requiere haber corrido 1_RESPALDO_addon_pricing.sql.
--
-- Decisiones de Juan (9-dic-2026): usuario extra US$5/mes y sucursal extra US$20/mes en
-- TODOS los planes; número de celular US$49/mes (+ IVA 19 % aparte, lo suma el cobro) en todos.
-- Inserta 12 filas nuevas (free, pro, business, ultimate × usuario/sucursal/número).
-- Esencial ya tiene sus 3 filas con estos valores: ON CONFLICT DO NOTHING no las toca.
-- Enterprise NO se incluye (oculto, sin suscripciones) salvo que Juan lo pida.
-- No cambia ningún cobro existente: subscription_addons tiene 0 filas; cada compra crea su
-- precio en Stripe en el momento.
BEGIN;
INSERT INTO public.addon_pricing (plan_code, addon_type, unit_price_monthly_cents, currency, min_quantity, max_quantity, is_active)
SELECT p.plan_code, a.addon_type, a.cents, 'usd', 1, NULL, true
FROM (VALUES ('free'), ('pro'), ('business'), ('ultimate'), ('esencial')) AS p(plan_code)
CROSS JOIN (VALUES ('extra_users', 500), ('extra_branches', 2000), ('phone_number', 4900)) AS a(addon_type, cents)
ON CONFLICT (plan_code, addon_type) DO NOTHING;
COMMIT;

-- Verificación (ver también 4_VERIFICAR.sql): 15 filas, 5 planes × 3 tipos.
SELECT plan_code, addon_type, unit_price_monthly_cents, currency, is_active
FROM public.addon_pricing ORDER BY plan_code, addon_type;
