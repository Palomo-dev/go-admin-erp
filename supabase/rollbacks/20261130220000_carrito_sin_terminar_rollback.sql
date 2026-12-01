-- Rollback de 20261130220000_carrito_sin_terminar.
-- 1. Limpieza diaria y funciones nuevas.
select cron.unschedule('limpiar-carritos-anonimos') where exists (select 1 from cron.job where jobname = 'limpiar-carritos-anonimos');
drop function if exists public.fn_limpiar_carritos_anonimos();
drop function if exists public.fn_compras_recuperadas(integer, timestamptz, timestamptz);
drop function if exists public.fn_carritos_segundo(integer);
drop function if exists public.fn_reclamar_carritos_recordatorio(integer);
drop function if exists public.fn_carrito_ya_compro(public.carts);
drop function if exists public.fn_carrito_recuperado(integer, text, uuid);
drop function if exists public.fn_guardar_carrito_web(integer, integer, text, text, text, jsonb, integer, numeric, text, text, text, boolean, jsonb);

-- 2. Restricciones e índices de `carts` (la tabla vuelve a admitir lo de antes).
alter table public.carts drop constraint if exists carts_source_check;
alter table public.carts drop constraint if exists carts_step_check;
alter table public.carts drop constraint if exists carts_closed_reason_check;
alter table public.carts drop constraint if exists carts_contact_email_normal;
alter table public.carts drop constraint if exists carts_contact_phone_digitos;
alter table public.carts drop constraint if exists carts_contacto_solo_con_consentimiento;
alter table public.carts drop constraint if exists carts_recordatorio_con_contacto;
drop index if exists public.uq_carts_cart_key;
drop index if exists public.idx_carts_org_movimiento;
drop index if exists public.idx_carts_recordatorio_pendiente;
drop index if exists public.idx_carts_recordatorio_enviado;
drop index if exists public.idx_carts_recuperado;

-- 3. OJO con los datos: los carritos guardados, sus consentimientos y los clics son datos de
--    compradores. Antes de borrar columnas o la tabla, exportarlos; un consentimiento o una baja
--    no se pueden reconstruir.
-- drop table if exists public.web_reminder_clicks;
-- alter table public.carts
--   drop column if exists source, drop column if exists cart_key, drop column if exists session_id,
--   drop column if exists step, drop column if exists item_count, drop column if exists total,
--   drop column if exists recovered_order_id, drop column if exists recovered_at,
--   drop column if exists contact_email, drop column if exists contact_phone, drop column if exists contact_name,
--   drop column if exists reminder_consent_at, drop column if exists consent_evidence,
--   drop column if exists reminder_sent_at, drop column if exists second_reminder_sent_at,
--   drop column if exists reminder_clicked_at, drop column if exists closed_reason;
