-- Rollback de 20261130120000_avisos_comprador_cola_reintentos.
--
-- Quita los disparadores que encolan los correos al comprador, las columnas de la cola y el estado
-- `retrying`, y vuelve «En camino» por correo a apagado por defecto.
--
-- OJO con los datos: las filas en `retrying` pasan a `failed` (su correo no salió) y las `queued`
-- que la cola no alcanzó a mandar se borran (no hay quien las mande sin la cola). Lo guardado en
-- `payload`, `attempts`, `idempotency_key` y `shipment_id` se pierde. Los avisos ya enviados quedan.

drop trigger if exists trg_shipments_aviso_comprador on public.shipments;
drop trigger if exists trg_web_orders_aviso_comprador on public.web_orders;
drop function if exists public.fn_shipments_aviso_comprador();
drop function if exists public.fn_web_orders_aviso_comprador();
drop function if exists public.fn_aviso_comprador_encolar(integer, uuid, text, text, uuid);

update public.web_order_notices set status = 'failed', detail = coalesce(detail, 'reintento_cancelado') where status = 'retrying';
delete from public.web_order_notices where status = 'queued' and channel = 'email' and idempotency_key is not null;

alter table public.web_order_notices drop constraint if exists web_order_notices_status_check;
alter table public.web_order_notices add constraint web_order_notices_status_check
  check (status = any (array['queued'::text, 'sent'::text, 'delivered'::text, 'failed'::text, 'no_data'::text]));

drop index if exists public.web_order_notices_cola_idx;
drop index if exists public.web_order_notices_idempotencia_uidx;
alter table public.web_order_notices drop constraint if exists web_order_notices_attempts_check;
alter table public.web_order_notices
  drop column if exists shipment_id,
  drop column if exists idempotency_key,
  drop column if exists payload,
  drop column if exists next_retry_at,
  drop column if exists attempts;

alter table public.web_order_notice_settings alter column moments set default jsonb_build_object(
  'recibido', jsonb_build_object('email', true, 'whatsapp', false),
  'confirmado', jsonb_build_object('email', true, 'whatsapp', true),
  'listo', jsonb_build_object('email', true, 'whatsapp', true),
  'en_camino', jsonb_build_object('email', false, 'whatsapp', true),
  'entregado', jsonb_build_object('email', true, 'whatsapp', false),
  'rechazado', jsonb_build_object('email', true, 'whatsapp', true));
