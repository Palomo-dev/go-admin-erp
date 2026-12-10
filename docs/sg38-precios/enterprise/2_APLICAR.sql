-- SG-38 · addon_pricing del plan Enterprise — PASO 2: aplicar.
-- PREPARADO, SIN APLICAR. Correr SOLO con el OK explícito de Juan y después de 1_RESPALDO.sql.
-- Mismos valores que los demás planes (decisión de Juan 9-dic-2026): usuario extra US$5/mes,
-- sucursal extra US$20/mes, número de teléfono US$49/mes (+ IVA lo suma el cobro, no la tabla).
-- No toca pricing_config ni /api/pricing/enterprise (precio del plan a medida).
-- Idempotente: ON CONFLICT (plan_code, addon_type) DO NOTHING.
BEGIN;
INSERT INTO public.addon_pricing (plan_code, addon_type, unit_price_monthly_cents, currency, min_quantity, max_quantity, is_active)
VALUES
  ('enterprise', 'extra_users',     500, 'usd', 1, NULL, true),
  ('enterprise', 'extra_branches', 2000, 'usd', 1, NULL, true),
  ('enterprise', 'phone_number',   4900, 'usd', 1, NULL, true)
ON CONFLICT (plan_code, addon_type) DO NOTHING;
COMMIT;
