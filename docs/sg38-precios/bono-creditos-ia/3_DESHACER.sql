-- SG-38 · Bonificación de créditos de IA — deshacer.
-- Deja las funciones, triggers y columnas como estaban el 10-dic-2026 (pg_get_functiondef en producción).
-- OJO: deshacer vuelve a poner trg_sync_ai_credits, que acredita dos veces cada compra.
-- Si solo se quiere quitar el bono, correr hasta el paso B y saltar el C.
BEGIN;

-- A) Función como estaba.
CREATE OR REPLACE FUNCTION public.fn_aplicar_creditos_compra_ia()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if TG_OP = 'INSERT' then
    -- Nadie decide al insertar que los créditos "ya se sumaron".
    NEW.credits_applied_at := null;
  elsif OLD.credits_applied_at is not null then
    -- Una vez sumados, la marca no se borra ni se mueve.
    NEW.credits_applied_at := OLD.credits_applied_at;
  end if;

  if NEW.status = 'completed' and NEW.credits_applied_at is null then
    insert into public.ai_settings (organization_id, credits_remaining, purchased_credits, updated_at)
    values (NEW.organization_id, NEW.credits_amount, NEW.credits_amount, now())
    on conflict (organization_id)
    do update set
      credits_remaining = coalesce(ai_settings.credits_remaining, 0) + NEW.credits_amount,
      purchased_credits = coalesce(ai_settings.purchased_credits, 0) + NEW.credits_amount,
      updated_at = now();
    NEW.credits_applied_at := now();
  end if;

  return NEW;
end;
$function$;

-- B) Columnas nuevas fuera (el ERP vuelve solo a 0 % de bono: lee la columna con respaldo).
ALTER TABLE public.ai_credit_purchases DROP COLUMN IF EXISTS bonus_credits;
ALTER TABLE public.ai_credit_pack_catalog DROP COLUMN IF EXISTS bonus_pct;

-- C) Trigger viejo (acredita otra vez al pasar a completed).
DROP TRIGGER IF EXISTS trg_sync_ai_credits ON public.ai_credit_purchases;
CREATE TRIGGER trg_sync_ai_credits AFTER INSERT OR UPDATE OF status ON public.ai_credit_purchases
  FOR EACH ROW WHEN ((new.status = 'completed'::text)) EXECUTE FUNCTION sync_ai_credits_to_settings();

COMMIT;
-- Cuando ya no hagan falta: DROP TABLE public.bak_ai_credit_pack_catalog_20261210, public.bak_ai_credit_purchases_20261210;
