-- Ventas › Carritos: «● N en vivo ahora» cuenta los carritos con movimiento en los últimos
-- 5 minutos (el mismo criterio de «visitantes en vivo» de Inicio y de la analítica web). Antes
-- contaba todos los «Activo» (menos de 1 h sin movimiento) y no cuadraba con Inicio.
-- Cada fila trae además 'en_vivo'. Lo demás de fn_carritos_listar no cambia.
--
-- Reversión: supabase/rollbacks/20261201060000_carritos_en_vivo_5_min_rollback.sql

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
  -- «En vivo ahora»: movimiento en los últimos 5 minutos, el mismo criterio de «visitantes
  -- en vivo» de Inicio y de la analítica web.
  v_vivo timestamptz := now() - interval '5 minutes';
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
         (select count(*)::integer from base where base.estado = 'activo' and base.updated_at >= v_vivo),
         coalesce((
           select jsonb_agg(jsonb_build_object(
                    'id', p.id,
                    'branch_id', p.branch_id,
                    'estado', p.estado,
                    'en_vivo', p.estado = 'activo' and p.updated_at >= v_vivo,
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
