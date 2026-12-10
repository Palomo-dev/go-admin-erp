-- SG-38 · Bonificación de créditos de IA (+10/15/20 %) — PASO 2: aplicar.
-- PREPARADO, SIN APLICAR. Correr SOLO con el OK explícito de Juan y después de 1_RESPALDO.sql.
--
-- 1) ai_credit_pack_catalog.bonus_pct: % de regalo por paquete (fuente única; la pantalla lo
--    lee por /api/organizacion/compras/precio). Valores del Figma 421:176765 por orden de
--    tamaño: el más chico sin bono, luego +10, +15 y +20 %.
-- 2) ai_credit_purchases.bonus_credits: el regalo de ESA compra, fijado al crearla (si el
--    catálogo cambia después, la compra conserva lo que se mostró).
-- 3) fn_aplicar_creditos_compra_ia: suma credits_amount + bonus_credits UNA sola vez.
-- 4) Quita el trigger viejo trg_sync_ai_credits (sync_ai_credits_to_settings): también
--    sumaba credits_amount al pasar a 'completed', así que hoy la primera compra se
--    acreditaría DOS veces. Hay 0 compras, nadie quedó con créditos de más.
--
-- No cambia el cobro: Stripe sigue cobrando credits_amount × precio (la ruta
-- /api/stripe/purchase-ai-credits y su metadata no cambian).
BEGIN;

ALTER TABLE public.ai_credit_pack_catalog
  ADD COLUMN IF NOT EXISTS bonus_pct numeric(5,2) NOT NULL DEFAULT 0
  CONSTRAINT ai_credit_pack_catalog_bonus_pct_check CHECK (bonus_pct >= 0 AND bonus_pct <= 100);

UPDATE public.ai_credit_pack_catalog SET bonus_pct = 0,  updated_at = now() WHERE code = 'ia_25';
UPDATE public.ai_credit_pack_catalog SET bonus_pct = 10, updated_at = now() WHERE code = 'ia_50';
UPDATE public.ai_credit_pack_catalog SET bonus_pct = 15, updated_at = now() WHERE code = 'ia_100';
UPDATE public.ai_credit_pack_catalog SET bonus_pct = 20, updated_at = now() WHERE code = 'ia_250';

ALTER TABLE public.ai_credit_purchases
  ADD COLUMN IF NOT EXISTS bonus_credits integer NOT NULL DEFAULT 0
  CONSTRAINT ai_credit_purchases_bonus_credits_check CHECK (bonus_credits >= 0);

CREATE OR REPLACE FUNCTION public.fn_aplicar_creditos_compra_ia()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_pct numeric;
begin
  if TG_OP = 'INSERT' then
    -- Nadie decide al insertar que los créditos "ya se sumaron".
    NEW.credits_applied_at := null;
    -- El regalo lo fija la base con el catálogo vigente (paquete activo con esos créditos),
    -- nunca quien inserta. Entero hacia abajo (igual que creditosDeBono en el ERP).
    select c.bonus_pct into v_pct
    from public.ai_credit_pack_catalog c
    where c.is_active and c.credits = NEW.credits_amount
    order by c.sort_order, c.code
    limit 1;
    NEW.bonus_credits := coalesce(floor(NEW.credits_amount * coalesce(v_pct, 0) / 100), 0)::integer;
  else
    -- El regalo de una compra no cambia después de creada.
    NEW.bonus_credits := OLD.bonus_credits;
    if OLD.credits_applied_at is not null then
      -- Una vez sumados, la marca no se borra ni se mueve.
      NEW.credits_applied_at := OLD.credits_applied_at;
    end if;
  end if;

  if NEW.status = 'completed' and NEW.credits_applied_at is null then
    insert into public.ai_settings (organization_id, credits_remaining, purchased_credits, updated_at)
    values (NEW.organization_id, NEW.credits_amount + NEW.bonus_credits, NEW.credits_amount + NEW.bonus_credits, now())
    on conflict (organization_id)
    do update set
      credits_remaining = coalesce(ai_settings.credits_remaining, 0) + NEW.credits_amount + NEW.bonus_credits,
      purchased_credits = coalesce(ai_settings.purchased_credits, 0) + NEW.credits_amount + NEW.bonus_credits,
      updated_at = now();
    NEW.credits_applied_at := now();
  end if;

  return NEW;
end;
$function$;

-- Doble acreditación: el trigger viejo se quita (la función queda, sin uso, para deshacer).
DROP TRIGGER IF EXISTS trg_sync_ai_credits ON public.ai_credit_purchases;

COMMIT;
