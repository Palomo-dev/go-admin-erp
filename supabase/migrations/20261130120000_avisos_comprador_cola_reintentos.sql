-- GO-pos · Correos al comprador: cola de Logística, reintentos e idempotencia (encargo «Correos al
-- comprador — arreglo», Figma 3316:304595, aprobado 2026-11-25; retomado 2026-11-30: «si las guías
-- de despacho cambian de estado, que le lleguen correos a la persona»).
--
-- 1. `web_order_notices` gana lo que necesita una cola con reintentos:
--    - estado `retrying` (el proveedor pidió esperar: exceso de envíos o caída);
--    - `attempts` (reintentos hechos), `next_retry_at` (cuándo toca), `payload` (el correo ya armado
--      para reintentar SIN cambiarlo), `idempotency_key` y `shipment_id`.
--    - Llave ÚNICA entre los avisos vivos (encolado, reintentando, enviado, entregado): un aviso
--      automático sale una vez por pedido y momento (la novedad, una por intento de entrega). Un
--      `failed` o `no_data` no bloquea un nuevo intento.
-- 2. Disparadores que ENCOLAN el correo (no lo mandan: lo manda el cron /api/cron/avisos-comprador
--    cada minuto con la plantilla de la tienda):
--    - `trg_web_orders_aviso_comprador`: el pedido pasa a listo, en camino o entregado (también
--      cuando lo mueve Logística por la sincronización envío ↔ pedido, 20261124233000).
--    - `trg_shipments_aviso_comprador`: el envío de un pedido web pasa a `failed_attempt`
--      (novedad / intento de entrega fallido).
--    Solo pedidos con correo y que no son de mesa. Nunca tumban el cambio de estado.
-- 3. «En camino» por correo, PRENDIDO por defecto para las tiendas que nunca guardaron sus avisos
--    (decisión 1). La fila que ya existe no cambia (las mejoras suman, no quitan).

alter table public.web_order_notices
  add column if not exists attempts integer not null default 0,
  add column if not exists next_retry_at timestamptz,
  add column if not exists payload jsonb,
  add column if not exists idempotency_key text,
  add column if not exists shipment_id uuid;

alter table public.web_order_notices drop constraint if exists web_order_notices_status_check;
alter table public.web_order_notices add constraint web_order_notices_status_check
  check (status = any (array['queued'::text, 'sent'::text, 'delivered'::text, 'failed'::text, 'no_data'::text, 'retrying'::text]));

alter table public.web_order_notices drop constraint if exists web_order_notices_attempts_check;
alter table public.web_order_notices add constraint web_order_notices_attempts_check check (attempts between 0 and 20);

create unique index if not exists web_order_notices_idempotencia_uidx
  on public.web_order_notices (idempotency_key)
  where idempotency_key is not null and status in ('queued', 'retrying', 'sent', 'delivered');

create index if not exists web_order_notices_cola_idx
  on public.web_order_notices (next_retry_at)
  where status in ('queued', 'retrying');

comment on column public.web_order_notices.attempts is 'Reintentos hechos de un correo rechazado por el proveedor (espera 1, 2, 5, 15 y 60 min; 5 como máximo).';
comment on column public.web_order_notices.next_retry_at is 'Cuándo lo toma la cola de avisos (encolado o reintentando). NULL = ya no está en la cola.';
comment on column public.web_order_notices.payload is 'Correo ya armado (remitente, mensaje y llave) para reintentar sin cambiarlo. Se borra al enviarse o al agotarse.';
comment on column public.web_order_notices.idempotency_key is 'aviso:<pedido>:<momento>:email (la novedad lleva envío e intento). Única entre los avisos vivos y la misma que recibe el proveedor.';
comment on column public.web_order_notices.shipment_id is 'Envío que originó el aviso (novedad de Logística).';

-- «En camino» por correo prendido para quien nunca guardó sus avisos.
alter table public.web_order_notice_settings alter column moments set default jsonb_build_object(
  'recibido', jsonb_build_object('email', true, 'whatsapp', false),
  'confirmado', jsonb_build_object('email', true, 'whatsapp', true),
  'listo', jsonb_build_object('email', true, 'whatsapp', true),
  'en_camino', jsonb_build_object('email', true, 'whatsapp', true),
  'entregado', jsonb_build_object('email', true, 'whatsapp', false),
  'rechazado', jsonb_build_object('email', true, 'whatsapp', true));

-- Encola un correo al comprador. Sin correo, de mesa o repetido: nada. Nunca lanza.
create or replace function public.fn_aviso_comprador_encolar(p_org integer, p_order uuid, p_moment text, p_key text, p_shipment uuid)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  insert into public.web_order_notices (organization_id, web_order_id, moment, channel, status, recipient, idempotency_key, shipment_id, next_retry_at)
  select wo.organization_id, wo.id, p_moment, 'email', 'queued', btrim(wo.customer_email), p_key, p_shipment, now()
    from public.web_orders wo
   where wo.id = p_order
     and wo.organization_id = p_org
     and wo.table_session_id is null
     and nullif(btrim(coalesce(wo.customer_email, '')), '') is not null
  on conflict (idempotency_key) where idempotency_key is not null and status in ('queued', 'retrying', 'sent', 'delivered') do nothing;
exception when others then
  raise warning 'fn_aviso_comprador_encolar: %', sqlerrm;
end;
$function$;

revoke all on function public.fn_aviso_comprador_encolar(integer, uuid, text, text, uuid) from public, anon, authenticated;

create or replace function public.fn_web_orders_aviso_comprador()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_momento text;
begin
  v_momento := case new.status
    when 'ready' then 'listo'
    when 'in_delivery' then 'en_camino'
    when 'delivered' then 'entregado'
  end;
  if v_momento is not null then
    perform public.fn_aviso_comprador_encolar(new.organization_id, new.id, v_momento,
      'aviso:' || new.id::text || ':' || v_momento || ':email', null);
  end if;
  return new;
end;
$function$;

revoke all on function public.fn_web_orders_aviso_comprador() from public, anon, authenticated;

drop trigger if exists trg_web_orders_aviso_comprador on public.web_orders;
create trigger trg_web_orders_aviso_comprador
  after update of status on public.web_orders
  for each row when (new.status is distinct from old.status)
  execute function public.fn_web_orders_aviso_comprador();

create or replace function public.fn_shipments_aviso_comprador()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_order uuid;
  v_intento integer;
begin
  v_order := new.source_id;
  select count(*) + 1 into v_intento
    from public.web_order_notices
   where web_order_id = v_order and moment = 'novedad' and shipment_id = new.id and channel = 'email';
  perform public.fn_aviso_comprador_encolar(new.organization_id, v_order, 'novedad',
    'aviso:' || v_order::text || ':novedad:' || new.id::text || ':' || v_intento::text || ':email', new.id);
  return new;
end;
$function$;

revoke all on function public.fn_shipments_aviso_comprador() from public, anon, authenticated;

drop trigger if exists trg_shipments_aviso_comprador on public.shipments;
create trigger trg_shipments_aviso_comprador
  after update of status on public.shipments
  for each row when (new.source_type = 'web_order' and new.source_id is not null
                     and new.status = 'failed_attempt' and new.status is distinct from old.status)
  execute function public.fn_shipments_aviso_comprador();
