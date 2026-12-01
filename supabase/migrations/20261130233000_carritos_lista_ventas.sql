-- GO-pos · «Ventas › Carritos» (Figma «Ventas › Carritos — para aprobar (2026-11-30)», página
-- «05 POS y ventas», sección 3353:212911; aprobado por el dueño). Lista hermana de Pedidos online.
--
-- Decisiones aprobadas que viven aquí:
-- - Un solo reloj: un carrito pasa a «Abandonado» tras 1 h sin movimiento (`updated_at`), el
--   mismo reloj del recordatorio «Tu carrito te espera» (espera de fábrica de 60 min).
-- - Un carrito que compra ANTES de quedar abandonado sale de la lista (ya es un Pedido online).
--   Si se recuperó DESPUÉS de abandonado, queda «Recuperado» con el pedido.
-- - «● N activos ahora» cuenta los mismos carritos que la lista marca «Activo».
--
-- 1. `carts.abandoned_at`: cuándo el carrito cumplió 1 h sin movimiento. Lo pone un trigger la
--    primera vez que la fila se toca después de esa hora (la persona vuelve, sale el recordatorio
--    o el pedido la marca recuperada). Sin esta marca no habría forma de saber, una vez
--    recuperado (`fn_carrito_recuperado` mueve `updated_at`), si el carrito estuvo abandonado.
--    Las filas recuperadas de antes se completan con el recordatorio o el clic, si los hubo.
-- 2. `fn_carritos_listar`: la página en un solo viaje (filas, total y activos ahora), con la
--    sesión del usuario (SECURITY INVOKER: RLS `carts_miembros`) y la guarda de organización.
--
-- Aditiva: una columna NULL-able, un trigger y una función nuevos. Solo completa la columna nueva.

-- 1 ─ Marca de abandono ───────────────────────────────────────────────────────────────────────
alter table public.carts add column if not exists abandoned_at timestamptz;
comment on column public.carts.abandoned_at is
  'Cuándo el carrito cumplió 1 h sin movimiento (estado «Abandonado»). La pone trg_carts_marcar_abandonado. Un carrito recuperado sin esta marca compró antes de abandonarse y no sale en Ventas › Carritos.';

create or replace function public.fn_carts_marcar_abandonado()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.abandoned_at is null
     and old.abandoned_at is null
     and old.recovered_order_id is null
     and old.updated_at is not null
     and old.updated_at < now() - interval '1 hour' then
    new.abandoned_at := old.updated_at + interval '1 hour';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_carts_marcar_abandonado() from public, anon, authenticated;

drop trigger if exists trg_carts_marcar_abandonado on public.carts;
create trigger trg_carts_marcar_abandonado
  before update on public.carts
  for each row execute function public.fn_carts_marcar_abandonado();

-- Recuperados de antes: si les salió el recordatorio o hicieron clic, estuvieron abandonados.
update public.carts
   set abandoned_at = least(reminder_sent_at, coalesce(reminder_clicked_at, reminder_sent_at))
 where recovered_order_id is not null
   and abandoned_at is null
   and (reminder_sent_at is not null or reminder_clicked_at is not null);

-- 2 ─ Lista de la página ──────────────────────────────────────────────────────────────────────
-- p_estados: activo, abandonado, recuperado. p_pasos: carrito, datos (incluye entrega), pago.
-- p_contacto: true = marcó «Recuérdame mi carrito»; false = anónimo; null = todos.
-- p_q: producto, nombre o celular (dígitos). El celular sale completo SOLO hacia el servidor:
-- la ruta de la API lo enmascara antes de responder al navegador.
create or replace function public.fn_carritos_listar(
  p_org integer,
  p_estados text[] default null,
  p_pasos text[] default null,
  p_desde timestamptz default null,
  p_hasta timestamptz default null,
  p_branch integer default null,
  p_contacto boolean default null,
  p_q text default null,
  p_limite integer default 25,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
set search_path to 'public', 'pg_temp'
as $$
declare
  v_corte timestamptz := now() - interval '1 hour';
  v_lim integer := least(greatest(coalesce(p_limite, 25), 1), 100);
  v_off integer := greatest(coalesce(p_offset, 0), 0);
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_patron text;
  v_digitos text;
  v_total integer;
  v_activos integer;
  v_filas jsonb;
begin
  perform public.fn_assert_acceso_org(p_org);
  if p_branch is not null and not exists (
    select 1 from public.branches b where b.id = p_branch and b.organization_id = p_org
  ) then
    raise exception 'La sucursal no es de la organización' using errcode = '22023';
  end if;
  if v_q is not null then
    v_q := left(v_q, 80);
    v_patron := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_digitos := regexp_replace(v_q, '[^0-9]', '', 'g');
    if length(v_digitos) < 3 then
      v_digitos := null;
    end if;
  end if;

  with base as materialized (
    select c.id, c.branch_id,
           case when c.recovered_order_id is not null then 'recuperado'
                when c.updated_at >= v_corte then 'activo'
                else 'abandonado' end as estado,
           case when c.step = 'entrega' then 'datos' else c.step end as paso,
           c.item_count, c.total, c.cart_data, c.updated_at, c.created_at, c.recovered_order_id,
           c.recovered_at, c.abandoned_at, c.contact_name, c.contact_phone, c.contact_email,
           c.reminder_consent_at
      from public.carts c
     where c.organization_id = p_org
       and c.source = 'website'
       -- Compró antes de abandonarse: ya es un Pedido online.
       and (c.recovered_order_id is null or c.abandoned_at is not null)
       and (p_branch is null or c.branch_id = p_branch)
  ),
  f as (
    select b.*
      from base b
     where (p_estados is null or cardinality(p_estados) = 0 or b.estado = any (p_estados))
       and (p_pasos is null or cardinality(p_pasos) = 0 or coalesce(b.paso, 'carrito') = any (p_pasos))
       and (p_desde is null or b.updated_at >= p_desde)
       and (p_hasta is null or b.updated_at <= p_hasta)
       and (p_contacto is null or (b.reminder_consent_at is not null) = p_contacto)
       and (v_q is null
            or b.contact_name ilike v_patron
            or (v_digitos is not null and b.contact_phone like '%' || v_digitos || '%')
            or exists (
              select 1
                from jsonb_array_elements(case when jsonb_typeof(b.cart_data -> 'items') = 'array' then b.cart_data -> 'items' else '[]'::jsonb end) i
               where i ->> 'name' ilike v_patron))
  ),
  pagina as (
    select f.* from f order by f.updated_at desc, f.id limit v_lim offset v_off
  )
  select (select count(*)::integer from f),
         (select count(*)::integer from base where base.estado = 'activo'),
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', p.id,
                    'branch_id', p.branch_id,
                    'estado', p.estado,
                    'paso', p.paso,
                    'item_count', p.item_count,
                    'total', p.total,
                    'lineas', case when jsonb_typeof(p.cart_data -> 'items') = 'array' then jsonb_array_length(p.cart_data -> 'items') else 0 end,
                    'items', (
                      select coalesce(jsonb_agg(jsonb_build_object('name', i ->> 'name', 'imageUrl', i ->> 'imageUrl', 'quantity', i -> 'quantity') order by n), '[]'::jsonb)
                        from jsonb_array_elements(case when jsonb_typeof(p.cart_data -> 'items') = 'array' then p.cart_data -> 'items' else '[]'::jsonb end) with ordinality as x(i, n)
                       where n <= 3),
                    'updated_at', p.updated_at,
                    'created_at', p.created_at,
                    'recovered_order_id', p.recovered_order_id,
                    'recovered_at', p.recovered_at,
                    'abandoned_at', p.abandoned_at,
                    'order_number', (select o.order_number from public.web_orders o where o.id = p.recovered_order_id and o.organization_id = p_org),
                    'consentimiento', p.reminder_consent_at is not null,
                    'contact_name', p.contact_name,
                    'contact_phone', p.contact_phone,
                    'tiene_correo', p.contact_email is not null
                  ) order by p.updated_at desc, p.id)
             from pagina p), '[]'::jsonb)
    into v_total, v_activos, v_filas;

  return jsonb_build_object('filas', v_filas, 'total', coalesce(v_total, 0), 'activos', coalesce(v_activos, 0));
end;
$$;

revoke all on function public.fn_carritos_listar(integer, text[], text[], timestamptz, timestamptz, integer, boolean, text, integer, integer) from public, anon;
grant execute on function public.fn_carritos_listar(integer, text[], text[], timestamptz, timestamptz, integer, boolean, text, integer, integer) to authenticated, service_role;
