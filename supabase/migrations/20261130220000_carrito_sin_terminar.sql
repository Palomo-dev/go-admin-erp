-- GO-tienda · Carritos de la tienda y «Carrito sin terminar» (Figma «Analítica en vivo y
-- recuperación de compras — para aprobar (2026-11-30)», página «16 Sitio web», nodo 3336:98648;
-- aprobado por el dueño). Fase 3, con el ajuste del dueño para la futura página «Ventas › Carritos».
--
-- 1. `carts` (existía vacía y sin uso en el código) guarda el carrito de cada visita al checkout o al
--    carrito de la tienda: productos con cantidad y precio, total, último paso y último movimiento,
--    con el id de sesión de la analítica. ANÓNIMO por defecto. Correo, celular y nombre SOLO si la
--    persona marcó «Recuérdame mi carrito si no termino» (sin marcar por defecto, Ley 1581), con la
--    evidencia del consentimiento (CHECK). La tienda escribe por su servidor con
--    `fn_guardar_carrito_web` (service role; nunca anon). Al crearse el pedido, el carrito queda
--    «recuperado» con el id del pedido (`fn_carrito_recuperado`).
-- 2. `web_reminder_clicks`: el primer clic en el enlace de un recordatorio (pedido vencido o
--    carrito). «Compra recuperada» = pedido pagado del mismo correo dentro de 7 días del clic.
-- 3. `fn_reclamar_carritos_recordatorio` y `fn_carritos_segundo`: los carritos con contacto a los
--    que toca escribir (ajustes, espera, horario de la tienda y baja con las funciones de
--    20261130210000). No sale si ya hizo un pedido con ese correo o celular, si el carrito ya se
--    recuperó, si se dio de baja o si ya recibió un recordatorio de esta tienda en las últimas 24 h.
-- 4. `fn_compras_recuperadas`: la tarjeta «Compras recuperadas» del reporte Pedidos online.
-- 5. Limpieza diaria (pg_cron) de los carritos ANÓNIMOS de más de 30 días que no se recuperaron.
--
-- Aditiva: columnas NULL-ables, tabla, funciones y un trabajo de pg_cron nuevos. No cambia filas.

-- 1 ─ Carrito de la tienda ────────────────────────────────────────────────────────────────────
alter table public.carts
  add column if not exists source text,
  add column if not exists cart_key text,
  add column if not exists session_id text,
  add column if not exists step text,
  add column if not exists item_count integer,
  add column if not exists total numeric,
  add column if not exists recovered_order_id uuid references public.web_orders(id) on delete set null,
  add column if not exists recovered_at timestamptz,
  add column if not exists contact_email text,
  add column if not exists contact_phone text,
  add column if not exists contact_name text,
  add column if not exists reminder_consent_at timestamptz,
  add column if not exists consent_evidence jsonb,
  add column if not exists reminder_sent_at timestamptz,
  add column if not exists second_reminder_sent_at timestamptz,
  add column if not exists reminder_clicked_at timestamptz,
  add column if not exists closed_reason text;

alter table public.carts drop constraint if exists carts_source_check;
alter table public.carts add constraint carts_source_check check (source is null or source = 'website');
alter table public.carts drop constraint if exists carts_step_check;
alter table public.carts add constraint carts_step_check check (step is null or step in ('carrito', 'datos', 'entrega', 'pago'));
alter table public.carts drop constraint if exists carts_closed_reason_check;
alter table public.carts add constraint carts_closed_reason_check
  check (closed_reason is null or closed_reason in ('compro', 'baja', 'duplicado', 'vacio', 'agotado'));
alter table public.carts drop constraint if exists carts_contact_email_normal;
alter table public.carts add constraint carts_contact_email_normal
  check (contact_email is null or (contact_email = lower(btrim(contact_email)) and length(contact_email) between 3 and 254));
alter table public.carts drop constraint if exists carts_contact_phone_digitos;
alter table public.carts add constraint carts_contact_phone_digitos check (contact_phone is null or contact_phone ~ '^[0-9]{7,15}$');
-- Datos personales SOLO con la casilla marcada.
alter table public.carts drop constraint if exists carts_contacto_solo_con_consentimiento;
alter table public.carts add constraint carts_contacto_solo_con_consentimiento
  check (reminder_consent_at is not null or (contact_email is null and contact_phone is null and contact_name is null));
alter table public.carts drop constraint if exists carts_recordatorio_con_contacto;
alter table public.carts add constraint carts_recordatorio_con_contacto
  check (reminder_consent_at is null or contact_email is not null or contact_phone is not null);

comment on column public.carts.cart_key is 'Clave del carrito en el navegador (sessionStorage de la tienda, parte de la sesión de la analítica). Una fila por clave y tienda.';
comment on column public.carts.session_id is 'Id de sesión de la analítica (`website_visits.session_id`).';
comment on column public.carts.step is 'Último paso: carrito, datos, entrega o pago.';
comment on column public.carts.reminder_consent_at is
  'Cuándo marcó «Recuérdame mi carrito si no termino» (sin marcar por defecto). Sin esto no hay correo, celular ni nombre.';
comment on column public.carts.consent_evidence is
  'Evidencia del consentimiento: texto mostrado, versión y página (Ley 1581). Sin IP.';

-- Una fila por carrito del navegador (NO parcial: el upsert de la tienda la usa como conflicto).
create unique index if not exists uq_carts_cart_key on public.carts (organization_id, cart_key);
create index if not exists idx_carts_org_movimiento on public.carts (organization_id, updated_at desc);
create index if not exists idx_carts_recordatorio_pendiente on public.carts (updated_at)
  where reminder_consent_at is not null and reminder_sent_at is null and closed_reason is null and recovered_order_id is null;
create index if not exists idx_carts_recordatorio_enviado on public.carts (reminder_sent_at)
  where reminder_sent_at is not null and second_reminder_sent_at is null and closed_reason is null and recovered_order_id is null;
create index if not exists idx_carts_recuperado on public.carts (recovered_order_id) where recovered_order_id is not null;

-- Guardar o actualizar el carrito: un solo viaje por llamada. Lo recuperado no se vuelve a tocar.
create or replace function public.fn_guardar_carrito_web(
  p_org integer,
  p_branch integer,
  p_cart_key text,
  p_session_id text,
  p_step text,
  p_items jsonb,
  p_item_count integer,
  p_total numeric,
  p_email text default null,
  p_phone text default null,
  p_name text default null,
  p_consent boolean default false,
  p_evidence jsonb default null
)
returns uuid
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_id uuid;
  v_consent boolean := coalesce(p_consent, false)
    and (nullif(btrim(coalesce(p_email, '')), '') is not null or nullif(btrim(coalesce(p_phone, '')), '') is not null);
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  if p_cart_key is null or p_cart_key !~ '^[A-Za-z0-9_.-]{8,80}$' then
    raise exception 'clave invalida' using errcode = '22023';
  end if;
  if not exists (select 1 from public.branches b where b.id = p_branch and b.organization_id = p_org) then
    raise exception 'sede invalida' using errcode = '22023';
  end if;
  insert into public.carts as c (
    organization_id, branch_id, cart_key, session_id, source, step, cart_data, item_count, total,
    contact_email, contact_phone, contact_name, reminder_consent_at, consent_evidence,
    created_at, updated_at, expires_at)
  values (
    p_org, p_branch, p_cart_key, left(p_session_id, 80), 'website', p_step,
    jsonb_build_object('items', coalesce(p_items, '[]'::jsonb)), p_item_count, p_total,
    case when v_consent then lower(btrim(nullif(p_email, ''))) end,
    case when v_consent then nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), '') end,
    case when v_consent then left(nullif(btrim(coalesce(p_name, '')), ''), 120) end,
    case when v_consent then now() end,
    case when v_consent then p_evidence end,
    now(), now(), now() + interval '7 days')
  on conflict (organization_id, cart_key) do update
     set branch_id = excluded.branch_id,
         session_id = coalesce(excluded.session_id, c.session_id),
         step = coalesce(excluded.step, c.step),
         cart_data = excluded.cart_data,
         item_count = excluded.item_count,
         total = excluded.total,
         contact_email = excluded.contact_email,
         contact_phone = excluded.contact_phone,
         contact_name = excluded.contact_name,
         -- La primera vez que marcó la casilla se conserva; si la desmarca, se borra todo el contacto.
         reminder_consent_at = case when v_consent then coalesce(c.reminder_consent_at, now()) end,
         consent_evidence = case when v_consent then coalesce(c.consent_evidence, excluded.consent_evidence) end,
         updated_at = now(),
         expires_at = now() + interval '7 days'
   where c.recovered_order_id is null
  returning c.id into v_id;
  return v_id;
end;
$$;

-- El pedido salió de este carrito: queda «recuperado» con su id. Solo un pedido de la misma tienda
-- creado en las últimas 6 horas.
create or replace function public.fn_carrito_recuperado(p_org integer, p_cart_key text, p_order uuid)
returns boolean
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_n integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  update public.carts c
     set recovered_order_id = p_order,
         recovered_at = now(),
         updated_at = now()
   where c.organization_id = p_org
     and c.cart_key = p_cart_key
     and c.recovered_order_id is null
     and exists (
       select 1 from public.web_orders o
        where o.id = p_order and o.organization_id = p_org and o.created_at >= now() - interval '6 hours');
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- 2 ─ Clic en el enlace del recordatorio ──────────────────────────────────────────────────────
create table if not exists public.web_reminder_clicks (
  id uuid primary key default gen_random_uuid(),
  organization_id integer not null references public.organizations(id) on delete cascade,
  tipo text not null check (tipo in ('compra_pendiente', 'carrito')),
  web_order_id uuid references public.web_orders(id) on delete cascade,
  cart_id uuid references public.carts(id) on delete cascade,
  email text check (email is null or email = lower(btrim(email))),
  clicked_at timestamptz not null default now(),
  constraint web_reminder_clicks_origen check (web_order_id is not null or cart_id is not null)
);
comment on table public.web_reminder_clicks is
  'Primer clic en el enlace de un recordatorio de la tienda (pedido vencido o carrito sin terminar). Base de «Compras recuperadas». Solo la escribe la tienda con service role.';
create unique index if not exists uq_web_reminder_clicks_pedido on public.web_reminder_clicks (web_order_id) where web_order_id is not null;
create unique index if not exists uq_web_reminder_clicks_carrito on public.web_reminder_clicks (cart_id) where cart_id is not null;
create index if not exists idx_web_reminder_clicks_org on public.web_reminder_clicks (organization_id, clicked_at desc);
alter table public.web_reminder_clicks enable row level security;
revoke all on public.web_reminder_clicks from anon;
drop policy if exists web_reminder_clicks_miembros on public.web_reminder_clicks;
create policy web_reminder_clicks_miembros on public.web_reminder_clicks
  for select to authenticated
  using (organization_id in (
    select om.organization_id from public.organization_members om
     where om.user_id = (select auth.uid()) and om.is_active = true
  ));

-- 3 ─ Cola del carrito sin terminar ───────────────────────────────────────────────────────────
-- ¿Hizo un pedido con ese correo o celular desde que empezó el carrito?
create or replace function public.fn_carrito_ya_compro(p_cart public.carts)
returns boolean
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select p_cart.recovered_order_id is not null
      or exists (
    select 1 from public.web_orders o
     where o.organization_id = p_cart.organization_id
       and o.created_at >= p_cart.created_at
       and (
         (p_cart.contact_email is not null and o.customer_email is not null
           and lower(btrim(o.customer_email)) = p_cart.contact_email)
         or (p_cart.contact_phone is not null and o.customer_phone is not null
           and regexp_replace(o.customer_phone, '[^0-9]', '', 'g') = p_cart.contact_phone)
       ));
$$;

create or replace function public.fn_reclamar_carritos_recordatorio(p_lote integer default 20)
returns table(cart_id uuid, organization_id integer, accion text)
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
#variable_conflict use_column
declare
  v_ahora timestamptz := clock_timestamp();
  v_lote integer := least(greatest(coalesce(p_lote, 20), 1), 50);
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  perform set_config('lock_timeout', '4s', true);
  perform set_config('statement_timeout', '8s', true);

  drop table if exists pg_temp.cola_carritos;
  create temporary table cola_carritos (
    id uuid primary key,
    organization_id integer not null,
    email text not null,
    updated_at timestamptz not null,
    accion text not null
  ) on commit drop;

  -- Solo con correo: el WhatsApp necesita el canal y la plantilla de Meta (ver ERP, Avisos al cliente).
  insert into cola_carritos (id, organization_id, email, updated_at, accion)
  select c.id, c.organization_id, c.contact_email, c.updated_at, 'enviar'
    from public.carts c
   where c.source = 'website'
     and c.reminder_consent_at is not null
     and c.reminder_sent_at is null
     and c.closed_reason is null
     and c.recovered_order_id is null
     and c.contact_email is not null
     and c.updated_at >= v_ahora - interval '24 hours'
     and (c.expires_at is null or c.expires_at > v_ahora)
     and public.fn_recordatorio_listo(c.organization_id, c.branch_id, 'carrito', c.updated_at, v_ahora, false)
   order by c.updated_at desc
   limit 100
     for update of c skip locked;

  update cola_carritos q
     set accion = case
       when public.fn_carrito_ya_compro(c) then 'compro'
       when public.fn_recordatorio_baja(c.organization_id, c.contact_email, c.contact_phone) then 'baja'
       -- Ya recibió un recordatorio de esta tienda (carrito o pedido vencido) en las últimas 24 h.
       when exists (
         select 1 from public.carts o
          where o.organization_id = c.organization_id
            and o.id <> c.id
            and o.contact_email = c.contact_email
            and greatest(o.reminder_sent_at, o.second_reminder_sent_at) > v_ahora - interval '24 hours')
         or exists (
         select 1 from public.web_orders w
          where w.organization_id = c.organization_id
            and w.abandoned_email_sent_at > v_ahora - interval '24 hours'
            and w.customer_email is not null
            and lower(btrim(w.customer_email)) = c.contact_email) then 'duplicado'
       -- Varios carritos del mismo correo: solo el más reciente.
       when q.id is distinct from (
         select y.id from cola_carritos y
          where y.organization_id = q.organization_id and y.email = q.email
          order by y.updated_at desc, y.id desc limit 1) then 'duplicado'
       else 'enviar'
     end
    from public.carts c
   where c.id = q.id;

  with ranked as (
    select cola_carritos.id, row_number() over (order by cola_carritos.updated_at desc, cola_carritos.id desc) as n
      from cola_carritos
     where cola_carritos.accion = 'enviar'
  )
  update cola_carritos q set accion = 'esperar' from ranked r where q.id = r.id and r.n > v_lote;

  update public.carts c
     set reminder_sent_at = case when q.accion = 'enviar' then v_ahora else c.reminder_sent_at end,
         closed_reason = case when q.accion in ('compro', 'baja', 'duplicado') then q.accion else c.closed_reason end
    from cola_carritos q
   where c.id = q.id
     and q.accion in ('enviar', 'compro', 'baja', 'duplicado');

  return query select q.id, q.organization_id, q.accion from cola_carritos q where q.accion <> 'esperar';
end;
$$;

-- Segundo recordatorio a las 24 h del primero (apagado por defecto; nunca más de dos).
create or replace function public.fn_carritos_segundo(p_lote integer default 20)
returns table(cart_id uuid, organization_id integer)
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
#variable_conflict use_column
declare
  v_ahora timestamptz := clock_timestamp();
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  return query
  with elegidos as (
    select c.id
      from public.carts c
     where c.reminder_sent_at is not null
       and c.reminder_sent_at >= v_ahora - interval '48 hours'
       and c.reminder_sent_at <= v_ahora - interval '24 hours'
       and c.second_reminder_sent_at is null
       and c.closed_reason is null
       and c.recovered_order_id is null
       and c.contact_email is not null
       and (c.expires_at is null or c.expires_at > v_ahora)
       and public.fn_recordatorio_listo(c.organization_id, c.branch_id, 'carrito', c.reminder_sent_at, v_ahora, true)
       and not public.fn_carrito_ya_compro(c)
       and not public.fn_recordatorio_baja(c.organization_id, c.contact_email, c.contact_phone)
     order by c.reminder_sent_at
     limit least(greatest(coalesce(p_lote, 20), 1), 50)
       for update of c skip locked
  )
  update public.carts c
     set second_reminder_sent_at = v_ahora
    from elegidos e
   where c.id = e.id
  returning c.id, c.organization_id;
end;
$$;

-- 4 ─ «Compras recuperadas» (Reportes › Ventas › Pedidos online) ──────────────────────────────
-- Recuperada = pedido pagado dentro de 7 días después del clic en el enlace de un recordatorio
-- (carrito o pedido vencido) del mismo correo y la misma tienda. Lee el registro de correos (solo
-- service role): SECURITY DEFINER con guarda de pertenencia y sin anon.
create or replace function public.fn_compras_recuperadas(p_org integer, p_desde timestamptz, p_hasta timestamptz)
returns table(recuperadas integer, valor numeric, recordatorios integer)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin')
     and not exists (
       select 1 from public.organization_members om
        where om.organization_id = p_org and om.user_id = auth.uid() and om.is_active = true) then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  return query
  with pedidos as (
    select distinct o.id, o.total
      from public.web_orders o
      join public.web_reminder_clicks k
        on k.organization_id = o.organization_id
       and k.email is not null
       and o.customer_email is not null
       and lower(btrim(o.customer_email)) = k.email
       and o.created_at >= k.clicked_at
       and o.created_at <= k.clicked_at + interval '7 days'
     where o.organization_id = p_org
       and o.payment_status = 'paid'
       and o.created_at >= p_desde
       and o.created_at <= p_hasta
  )
  select (select count(*)::integer from pedidos),
         (select coalesce(sum(total), 0) from pedidos),
         ((select count(*) from public.web_order_email_log l
            where l.organization_id = p_org
              and l.tipo in ('compra_pendiente', 'compra_pendiente_2')
              and l.estado = 'enviado'
              and l.created_at >= p_desde and l.created_at <= p_hasta)
          + (select count(*) from public.carts c
              where c.organization_id = p_org and c.reminder_sent_at >= p_desde and c.reminder_sent_at <= p_hasta)
          + (select count(*) from public.carts c
              where c.organization_id = p_org and c.second_reminder_sent_at >= p_desde and c.second_reminder_sent_at <= p_hasta))::integer;
end;
$$;

revoke all on function public.fn_guardar_carrito_web(integer, integer, text, text, text, jsonb, integer, numeric, text, text, text, boolean, jsonb) from public, anon, authenticated;
revoke all on function public.fn_carrito_recuperado(integer, text, uuid) from public, anon, authenticated;
revoke all on function public.fn_carrito_ya_compro(public.carts) from public, anon, authenticated;
revoke all on function public.fn_reclamar_carritos_recordatorio(integer) from public, anon, authenticated;
revoke all on function public.fn_carritos_segundo(integer) from public, anon, authenticated;
revoke all on function public.fn_compras_recuperadas(integer, timestamptz, timestamptz) from public, anon;
grant execute on function public.fn_guardar_carrito_web(integer, integer, text, text, text, jsonb, integer, numeric, text, text, text, boolean, jsonb) to service_role;
grant execute on function public.fn_carrito_recuperado(integer, text, uuid) to service_role;
grant execute on function public.fn_carrito_ya_compro(public.carts) to service_role;
grant execute on function public.fn_reclamar_carritos_recordatorio(integer) to service_role;
grant execute on function public.fn_carritos_segundo(integer) to service_role;
grant execute on function public.fn_compras_recuperadas(integer, timestamptz, timestamptz) to authenticated, service_role;

-- 5 ─ Limpieza diaria de carritos anónimos de más de 30 días (3:30 de Colombia, 08:30 UTC) ─────
-- Por lotes de 5.000 con el índice (organization_id, updated_at): barato aunque haya muchos.
create or replace function public.fn_limpiar_carritos_anonimos()
returns integer
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_n integer;
begin
  delete from public.carts c
   where c.id in (
     select x.id from public.carts x
      where x.source = 'website'
        and x.reminder_consent_at is null
        and x.recovered_order_id is null
        and x.updated_at < now() - interval '30 days'
      limit 5000);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.fn_limpiar_carritos_anonimos() from public, anon, authenticated;
grant execute on function public.fn_limpiar_carritos_anonimos() to service_role;
select cron.schedule('limpiar-carritos-anonimos', '30 8 * * *', $$select public.fn_limpiar_carritos_anonimos()$$);
