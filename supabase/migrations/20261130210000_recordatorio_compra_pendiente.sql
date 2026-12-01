-- GO-tienda · «Tu compra quedó pendiente» mejorado (Figma «Analítica en vivo y recuperación de
-- compras — para aprobar (2026-11-30)», página «16 Sitio web», nodo 3336:98648; aprobado por el
-- dueño). Fase 2.
--
-- 1. `web_order_notice_settings.reminders` (jsonb, NULL = valores por defecto): interruptor propio
--    de «Tu compra quedó pendiente» y del carrito sin terminar, espera, horario y segundo
--    recordatorio a las 24 h. Lo guarda Configuración › Ventas › Punto de venta › Avisos al
--    cliente › «Ajustar» (ERP, `src/lib/correo/recordatoriosComprador.ts`).
-- 2. `web_reminder_optouts`: la baja «No quiero recibir más recordatorios», por tienda. La lee la
--    cola del pedido vencido y la del carrito. `contact_consents` exige un cliente del CRM y el
--    comprador de la tienda muchas veces no lo es: se respeta su baja de correo cuando existe
--    (`fn_recordatorio_baja`), pero la baja de recordatorios vive aquí.
-- 3. `fn_recordatorio_listo`: ¿ya toca? Espera elegida, solo de `desde` a `hasta` en la hora local
--    de la sede (o de la organización); fuera de ese horario se corre a la hora de abrir (el cron
--    corre cada 15 min y lo toma a las 8:00).
-- 4. `fn_reclamar_cola_compra_pendiente`: el MISMO cuerpo de 20261021151641 más dos condiciones al
--    escoger candidatos (ajuste + horario, y baja). Sin ajuste guardado, la espera sigue siendo de
--    2 h, como hasta hoy.
-- 5. Segundo recordatorio a las 24 h (apagado por defecto): tipo `compra_pendiente_2` en
--    `web_order_email_log`, único por pedido (el reclamo antes de enviar no puede duplicarse), y
--    `fn_compra_pendiente_segundo` para escoger candidatos.
--
-- Aditiva: columna NULL-able, tabla y funciones nuevas, CHECK ampliado. No cambia ninguna fila.

-- 1 ─ Ajustes ─────────────────────────────────────────────────────────────────────────────────
alter table public.web_order_notice_settings add column if not exists reminders jsonb;
comment on column public.web_order_notice_settings.reminders is
  'Recordatorios al comprador: {"compra_pendiente": {...}, "carrito": {...}} con email, whatsapp, espera_min, desde, hasta y segundo_24h. NULL = valores por defecto (fn_recordatorio_ajuste).';

-- 2 ─ Baja de recordatorios por tienda ────────────────────────────────────────────────────────
create table if not exists public.web_reminder_optouts (
  id uuid primary key default gen_random_uuid(),
  organization_id integer not null references public.organizations(id) on delete cascade,
  email text,
  phone text,
  source text not null check (source in ('compra_pendiente', 'carrito')),
  web_order_id uuid references public.web_orders(id) on delete set null,
  cart_id uuid references public.carts(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint web_reminder_optouts_contacto check (email is not null or phone is not null),
  constraint web_reminder_optouts_email_normal check (email is null or email = lower(btrim(email))),
  constraint web_reminder_optouts_phone_digitos check (phone is null or phone ~ '^[0-9]{7,15}$')
);
comment on table public.web_reminder_optouts is
  'Baja «No quiero recibir más recordatorios» de la tienda (pedido vencido y carrito sin terminar). Una fila por correo o celular y organización. Solo la escribe la tienda con service role.';
create unique index if not exists uq_web_reminder_optouts_email on public.web_reminder_optouts (organization_id, email) where email is not null;
create unique index if not exists uq_web_reminder_optouts_phone on public.web_reminder_optouts (organization_id, phone) where phone is not null;
alter table public.web_reminder_optouts enable row level security;
revoke all on public.web_reminder_optouts from anon;
drop policy if exists web_reminder_optouts_miembros on public.web_reminder_optouts;
create policy web_reminder_optouts_miembros on public.web_reminder_optouts
  for select to authenticated
  using (organization_id in (
    select om.organization_id from public.organization_members om
     where om.user_id = (select auth.uid()) and om.is_active = true
  ));

-- 3 ─ ¿Ya toca? ───────────────────────────────────────────────────────────────────────────────
create or replace function public.fn_recordatorio_ajuste(p_org integer, p_tipo text)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select jsonb_build_object(
           'email', true,
           'whatsapp', true,
           'espera_min', case when p_tipo = 'carrito' then 60 else 120 end,
           'desde', 8,
           'hasta', 20,
           'segundo_24h', false)
         || coalesce((
           select case when jsonb_typeof(s.reminders -> p_tipo) = 'object' then s.reminders -> p_tipo end
             from public.web_order_notice_settings s
            where s.organization_id = p_org), '{}'::jsonb);
$$;

create or replace function public.fn_recordatorio_listo(
  p_org integer,
  p_branch integer,
  p_tipo text,
  p_base timestamptz,
  p_ahora timestamptz,
  p_segundo boolean default false
)
returns boolean
language plpgsql
stable
set search_path to 'public', 'pg_temp'
as $$
declare
  v_aj jsonb;
  v_espera integer;
  v_desde integer;
  v_hasta integer;
  v_zona text;
  v_local timestamp;
  v_hora numeric;
begin
  if p_base is null or p_ahora is null or p_tipo not in ('compra_pendiente', 'carrito') then
    return false;
  end if;
  v_aj := public.fn_recordatorio_ajuste(p_org, p_tipo);
  if coalesce(v_aj ->> 'email', 'true') = 'false' then
    return false;
  end if;
  if p_segundo and coalesce(v_aj ->> 'segundo_24h', 'false') <> 'true' then
    return false;
  end if;
  v_espera := case
    when p_segundo then 1440
    when coalesce(v_aj ->> 'espera_min', '') ~ '^[0-9]{1,4}$' then (v_aj ->> 'espera_min')::integer
    else case when p_tipo = 'carrito' then 60 else 120 end
  end;
  v_espera := least(greatest(v_espera, 30), 1440);
  if p_ahora < p_base + make_interval(mins => v_espera) then
    return false;
  end if;
  v_desde := case when coalesce(v_aj ->> 'desde', '') ~ '^[0-9]{1,2}$' then (v_aj ->> 'desde')::integer else 8 end;
  v_hasta := case when coalesce(v_aj ->> 'hasta', '') ~ '^[0-9]{1,2}$' then (v_aj ->> 'hasta')::integer else 20 end;
  if v_desde < 0 or v_hasta > 24 or v_desde >= v_hasta then
    v_desde := 8;
    v_hasta := 20;
  end if;
  select coalesce(nullif(btrim(b.timezone), ''), nullif(btrim(o.timezone), ''))
    into v_zona
    from public.organizations o
    left join public.branches b on b.id = p_branch and b.organization_id = o.id
   where o.id = p_org;
  if v_zona is null or not exists (select 1 from pg_catalog.pg_timezone_names t where t.name = v_zona) then
    v_zona := 'America/Bogota';
  end if;
  v_local := p_ahora at time zone v_zona;
  v_hora := extract(hour from v_local) + extract(minute from v_local) / 60.0;
  return v_hora >= v_desde and v_hora < v_hasta;
end;
$$;

-- Baja de recordatorios de la tienda, o baja de correo del cliente en el CRM.
create or replace function public.fn_recordatorio_baja(p_org integer, p_email text, p_phone text)
returns boolean
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select exists (
           select 1 from public.web_reminder_optouts b
            where b.organization_id = p_org
              and (
                (nullif(btrim(coalesce(p_email, '')), '') is not null and b.email = lower(btrim(p_email)))
                or (length(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')) >= 7
                    and b.phone = regexp_replace(p_phone, '[^0-9]', '', 'g'))
              ))
      or exists (
           select 1
             from public.contact_consents cc
             join public.customers c on c.id = cc.customer_id and c.organization_id = cc.organization_id
            where cc.organization_id = p_org
              and cc.channel = 'email'
              and cc.status = 'opted_out'
              and nullif(btrim(coalesce(p_email, '')), '') is not null
              and lower(btrim(c.email)) = lower(btrim(p_email)));
$$;

-- 4 ─ Cola del pedido vencido: mismo cuerpo + ajuste, horario y baja ───────────────────────────
create or replace function public.fn_reclamar_cola_compra_pendiente(p_desde timestamp with time zone, p_hasta timestamp with time zone, p_lote integer default 20)
 returns table(web_order_id uuid, organization_id integer, sello timestamp with time zone, accion text)
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
#variable_conflict use_column
declare
  v_sello timestamptz := clock_timestamp();
  v_lote integer;
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  if p_desde is null or p_hasta is null or p_desde > p_hasta then
    raise exception 'ventana invalida' using errcode = '22023';
  end if;
  v_lote := least(greatest(coalesce(p_lote, 20), 1), 50);
  perform set_config('lock_timeout', '4s', true);
  perform set_config('statement_timeout', '8s', true);

  drop table if exists pg_temp.cola_compra_pendiente;
  drop table if exists pg_temp.cola_sellada;
  create temporary table cola_compra_pendiente (
    id uuid primary key,
    organization_id integer not null,
    customer_email text not null,
    cancelled_at timestamptz not null,
    created_at timestamptz,
    accion text not null
  ) on commit drop;
  create temporary table cola_sellada (
    id uuid primary key,
    accion text not null,
    organization_id integer not null,
    customer_email text not null
  ) on commit drop;

  insert into cola_compra_pendiente (id, organization_id, customer_email, cancelled_at, created_at, accion)
  select o.id,
         o.organization_id,
         lower(btrim(o.customer_email)),
         o.cancelled_at,
         o.created_at,
         'esperar'
    from public.web_orders o
   where public.fn_web_order_correo_pendiente_elegible(o, p_desde, p_hasta)
     -- 2026-11-30: interruptor, espera (1 o 2 h) y horario de la tienda; y la baja.
     and public.fn_recordatorio_listo(o.organization_id, o.branch_id, 'compra_pendiente', o.cancelled_at, v_sello, false)
     and not public.fn_recordatorio_baja(o.organization_id, o.customer_email, o.customer_phone)
   order by o.cancelled_at desc nulls last, o.created_at desc nulls last, o.id desc
   limit 100
     for update of o skip locked;

  -- safeupdate rechaza este UPDATE si no hay WHERE.
  update cola_compra_pendiente c
     set accion = case
       when exists (
         select 1
           from public.web_orders s
          where s.organization_id = c.organization_id
            and s.abandoned_email_sent_at is not null
            and s.abandoned_email_sent_at > v_sello - interval '24 hours'
            and s.customer_email is not null
            and lower(btrim(s.customer_email)) = c.customer_email
       ) then 'omitido'
       when exists (
         select 1
           from public.web_orders n
          where public.fn_web_order_correo_pendiente_elegible(n, p_desde, p_hasta)
            and n.organization_id = c.organization_id
            and lower(btrim(n.customer_email)) = c.customer_email
            and not exists (select 1 from cola_compra_pendiente x where x.id = n.id)
            and (n.cancelled_at, coalesce(n.created_at, n.cancelled_at), n.id)
                > (
                  select y.cancelled_at, coalesce(y.created_at, y.cancelled_at), y.id
                    from cola_compra_pendiente y
                   where y.organization_id = c.organization_id
                     and y.customer_email = c.customer_email
                   order by y.cancelled_at desc nulls last, y.created_at desc nulls last, y.id desc
                   limit 1
                )
       ) then 'esperar'
       when c.id is distinct from (
         select y.id
           from cola_compra_pendiente y
          where y.organization_id = c.organization_id
            and y.customer_email = c.customer_email
          order by y.cancelled_at desc nulls last, y.created_at desc nulls last, y.id desc
          limit 1
       ) then 'omitido'
       else 'enviar'
     end
   where c.id is not null;

  with ranked as (
    select cola_compra_pendiente.id,
           row_number() over (
             order by cola_compra_pendiente.cancelled_at desc nulls last,
                      cola_compra_pendiente.created_at desc nulls last,
                      cola_compra_pendiente.id desc
           ) as n
      from cola_compra_pendiente
     where cola_compra_pendiente.accion = 'enviar'
  )
  update cola_compra_pendiente c
     set accion = 'esperar'
    from ranked r
   where c.id = r.id
     and r.n > v_lote;

  with hecho as (
    update public.web_orders o
       set abandoned_email_sent_at = v_sello
      from cola_compra_pendiente c
     where o.id = c.id
       and c.accion in ('enviar', 'omitido')
       and o.abandoned_email_sent_at is null
    returning o.id, c.accion, c.organization_id, c.customer_email
  )
  insert into cola_sellada (id, accion, organization_id, customer_email)
  select h.id, h.accion, h.organization_id, h.customer_email
    from hecho h;

  insert into public.web_order_email_log (web_order_id, organization_id, email, tipo, estado, error)
  select s.id, s.organization_id, s.customer_email, 'compra_pendiente', 'omitido', 'omitido por duplicado'
    from cola_sellada s
   where s.accion = 'omitido';

  return query
  select s.id, s.organization_id, v_sello, s.accion
    from cola_sellada s
   where s.accion in ('enviar', 'omitido');
end;
$function$;

-- 5 ─ Segundo recordatorio a las 24 h (apagado por defecto) ───────────────────────────────────
alter table public.web_order_email_log drop constraint if exists web_order_email_log_tipo_check;
alter table public.web_order_email_log add constraint web_order_email_log_tipo_check
  check (tipo = any (array['pedido_pagado'::text, 'compra_pendiente'::text, 'recordatorio_pago'::text, 'pago_rechazado'::text, 'compra_pendiente_2'::text]));
create unique index if not exists uq_web_order_email_log_compra_pendiente_2
  on public.web_order_email_log (web_order_id) where tipo = 'compra_pendiente_2';

-- Pedidos cuyo primer correo salió hace 24 a 48 h, con el segundo prendido en la tienda, en
-- horario, sin baja, sin segundo correo y sin una compra pagada del mismo correo después.
create or replace function public.fn_compra_pendiente_segundo(p_lote integer default 20)
returns table(web_order_id uuid, organization_id integer)
language plpgsql
stable
set search_path to 'public', 'pg_temp'
as $$
#variable_conflict use_column
begin
  if coalesce(auth.role(), '') is distinct from 'service_role'
     and current_user not in ('service_role', 'postgres', 'supabase_admin') then
    raise exception 'sin_permiso' using errcode = '42501';
  end if;
  return query
  select o.id, o.organization_id
    from public.web_order_email_log l
    join public.web_orders o on o.id = l.web_order_id and o.organization_id = l.organization_id
   where l.tipo = 'compra_pendiente'
     and l.estado = 'enviado'
     and l.created_at >= now() - interval '48 hours'
     and l.created_at <= now() - interval '24 hours'
     and o.source = 'website'
     and o.payment_status = 'failed'
     and o.status in ('expired', 'cancelled')
     and o.cancelled_by is null
     and o.customer_email is not null
     and not exists (
       select 1 from public.web_order_email_log d
        where d.web_order_id = o.id and d.tipo = 'compra_pendiente_2')
     and not exists (
       select 1 from public.web_orders pagado
        where pagado.organization_id = o.organization_id
          and pagado.id <> o.id
          and pagado.payment_status = 'paid'
          and pagado.customer_email is not null
          and lower(btrim(pagado.customer_email)) = lower(btrim(o.customer_email))
          and pagado.created_at > o.created_at)
     and public.fn_recordatorio_listo(o.organization_id, o.branch_id, 'compra_pendiente', l.created_at, now(), true)
     and not public.fn_recordatorio_baja(o.organization_id, o.customer_email, o.customer_phone)
   order by l.created_at
   limit least(greatest(coalesce(p_lote, 20), 1), 50);
end;
$$;

revoke all on function public.fn_recordatorio_ajuste(integer, text) from public, anon, authenticated;
revoke all on function public.fn_recordatorio_listo(integer, integer, text, timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke all on function public.fn_recordatorio_baja(integer, text, text) from public, anon, authenticated;
revoke all on function public.fn_compra_pendiente_segundo(integer) from public, anon, authenticated;
grant execute on function public.fn_recordatorio_ajuste(integer, text) to service_role;
grant execute on function public.fn_recordatorio_listo(integer, integer, text, timestamptz, timestamptz, boolean) to service_role;
grant execute on function public.fn_recordatorio_baja(integer, text, text) to service_role;
grant execute on function public.fn_compra_pendiente_segundo(integer) to service_role;
