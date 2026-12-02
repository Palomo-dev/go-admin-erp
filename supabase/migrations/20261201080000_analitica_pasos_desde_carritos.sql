-- Analítica web › Conversión a pedido › «Ahora: N en carrito · N llenando datos · N pagando»:
-- los pasos salen de los carritos guardados (public.carts), con el mismo criterio de
-- «● N carritos en vivo ahora» de Ventas › Carritos. Antes salían de la última página vista de
-- cada sesión y no cuadraban con Carritos (quien llena el formulario no abre páginas nuevas).
-- Lo demás de fn_analitica_web_en_vivo no cambia.
--
-- Reversión: supabase/rollbacks/20261201080000_analitica_pasos_desde_carritos_rollback.sql

create or replace function public.fn_analitica_web_en_vivo(
  p_organization_id integer,
  p_minutos integer default 5,
  p_desde date default null,
  p_hasta date default null,
  p_branch_id integer default null
)
returns jsonb
language plpgsql
stable
set search_path to 'public', 'pg_temp'
set work_mem to '64MB'
as $function$
declare
  v_min       integer := least(greatest(coalesce(p_minutos, 5), 1), 60);
  v_tz        text;
  v_ini       timestamptz;
  v_fin       timestamptz;
  v_total     integer;
  v_paginas   jsonb;
  v_pasos     jsonb;
  v_ciudades  jsonb;
  v_periodo   jsonb := null;
begin
  perform public.fn_assert_acceso_org(p_organization_id);

  if (p_desde is null) <> (p_hasta is null) then
    raise exception 'Rango de fechas inválido' using errcode = '22023';
  end if;
  if p_desde is not null then
    if p_hasta < p_desde then
      raise exception 'Rango de fechas inválido' using errcode = '22023';
    end if;
    if (p_hasta - p_desde) + 1 > 400 then
      raise exception 'El rango no puede superar 400 días' using errcode = '22023';
    end if;
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches b where b.id = p_branch_id and b.organization_id = p_organization_id
  ) then
    raise exception 'La sucursal no es de la organización' using errcode = '42501';
  end if;

  -- «Ahora»: la última visita de cada sesión activa.
  with ult as materialized (
    select distinct on (w.session_id)
           w.session_id, w.page_path, w.country, w.region, w.city
    from public.website_visits w
    where w.organization_id = p_organization_id
      and w.created_at >= now() - make_interval(mins => v_min)
    order by w.session_id, w.created_at desc
  ),
  r as materialized (
    select u.session_id, u.country, u.region, u.city,
           case
             when split_part(u.page_path, '?', 1) in ('', '/') then '/'
             else regexp_replace(lower(split_part(split_part(u.page_path, '?', 1), '#', 1)), '/+$', '')
           end as ruta
    from ult u
  ),
  por_ruta as (
    select coalesce(nullif(ruta, ''), '/') as ruta, count(*) as sesiones
    from r
    group by 1
    order by count(*) desc, 1
    limit 100
  ),
  por_ciudad as (
    select country, region, city, count(*) as sesiones
    from r
    where country is not null and city is not null
    group by country, region, city
    order by count(*) desc, city
    limit 300
  )
  select
    (select count(*) from r),
    (select coalesce(jsonb_agg(jsonb_build_object('ruta', ruta, 'sesiones', sesiones) order by sesiones desc, ruta), '[]'::jsonb) from por_ruta),
    -- Pasos «Ahora» (en carrito · llenando datos · pagando): de los carritos guardados, con el
    -- MISMO criterio que «● N carritos en vivo ahora» de Ventas › Carritos (fn_carritos_listar):
    -- tienda web, sin pedido, movimiento en los últimos minutos. Así las dos pantallas cuadran.
    (select jsonb_build_object(
       'carrito', count(*) filter (where coalesce(c.step, 'carrito') not in ('datos', 'entrega', 'pago')),
       'datos',   count(*) filter (where c.step in ('datos', 'entrega')),
       'pago',    count(*) filter (where c.step = 'pago'))
     from public.carts c
     where c.organization_id = p_organization_id
       and c.source = 'website'
       and c.recovered_order_id is null
       and c.updated_at >= now() - make_interval(mins => v_min)
       and (p_branch_id is null or c.branch_id = p_branch_id)),
    (select coalesce(jsonb_agg(jsonb_build_object('pais', country, 'region', region, 'ciudad', city, 'sesiones', sesiones) order by sesiones desc, city), '[]'::jsonb) from por_ciudad)
  into v_total, v_paginas, v_pasos, v_ciudades;

  -- Puntos azules del mapa del mundo: ciudades con más visitantes del periodo.
  if p_desde is not null then
    v_tz  := public.fn_timezone_for(p_organization_id, p_branch_id);
    v_ini := p_desde::timestamp at time zone v_tz;
    v_fin := (p_hasta + 1)::timestamp at time zone v_tz;

    with x as (
      select w.country, w.city, max(w.region) as region
      from public.website_visits w
      where w.organization_id = p_organization_id
        and w.created_at >= v_ini and w.created_at < v_fin
        and w.country is not null and w.city is not null
      group by w.country, w.city, (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C"
    ),
    c as (
      select country, city, max(region) as region, count(*) as visitantes
      from x
      group by country, city
      order by count(*) desc, city
      limit 300
    )
    select coalesce(jsonb_agg(jsonb_build_object('pais', country, 'region', region, 'ciudad', city, 'visitantes', visitantes) order by visitantes desc, city), '[]'::jsonb)
    into v_periodo
    from c;
  end if;

  return jsonb_build_object(
    'minutos', v_min,
    'total', coalesce(v_total, 0),
    'paginas', v_paginas,
    'pasos', v_pasos,
    'ciudades', v_ciudades,
    'ciudades_periodo', v_periodo
  );
end;
$function$;
