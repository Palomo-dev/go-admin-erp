-- Analítica web «en vivo» (Figma «Analítica en vivo y recuperación de compras»,
-- página 16 Sitio web, nodo 3336:98648; aprobado 2026-11-30). Fase 1.
--
-- UNA función nueva de lectura, sin tablas ni columnas nuevas. Nada se guarda.
--
--   fn_analitica_web_en_vivo(org, minutos = 5, desde = null, hasta = null, sucursal = null)
--
-- «Ahora» = sesiones con alguna visita en los últimos `minutos` (5 por defecto,
-- entre 1 y 60), por el reloj del SERVIDOR: el mismo criterio que
-- `website_live_visitors` (el «N visitantes en vivo» de Inicio). Cada sesión
-- cuenta UNA vez, en su ÚLTIMA página:
--
--   - paginas:  sesiones activas agrupadas por la ruta de su última página, con
--               la MISMA normalización de ruta que `fn_analitica_web_trafico`
--               («Páginas más vistas»), para cruzarlas fila a fila.
--   - pasos:    de esas, cuántas están en /carrito («en carrito»),
--               /checkout/datos o /checkout/entrega («llenando datos») y
--               /checkout/pago («pagando»). La tienda registra los pasos del
--               checkout como páginas en website_visits (misma vía que el resto
--               de páginas). Se admite el prefijo de sede (/sede/carrito).
--   - ciudades: sesiones activas por país, región y ciudad de su última visita
--               (cabeceras de Vercel; nunca coordenadas del visitante: el mapa
--               ubica la ciudad con un catálogo fijo en el código).
--
-- Con `desde` y `hasta` (el periodo de la pantalla, cortado en la zona de
-- `fn_timezone_for`, como las demás funciones de analítica) devuelve además
-- `ciudades_periodo`: las 300 ciudades con más visitantes del periodo en todos
-- los países, para los puntos azules del mapa del mundo. Sin fechas, solo lo de
-- «ahora» (la pantalla lo refresca cada 30 s).
--
-- Rendimiento (org con más visitas, 2026-11-30, ~213 000 visitas en 30 días):
--   - «ahora»: index-only scan de idx_website_visits_org_created_cubre en una
--     ventana de 5 minutos (+ heap solo por page_path de esas filas): < 1 ms.
--   - ciudades_periodo de 30 días: index-only scan del mismo índice
--     (country, region, city, ip_hash y session_id van en su INCLUDE), ≈ 290 ms.
--
-- SECURITY INVOKER: lee con la RLS de la sesión, y `fn_assert_acceso_org`
-- rechaza a quien no es de la organización. Sin permiso para anon.
--
-- Reversión: supabase/rollbacks/20261130180000_analitica_web_en_vivo_rollback.sql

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
    (select jsonb_build_object(
       'carrito', count(*) filter (where ruta ~ '(^|/)carrito$'),
       'datos',   count(*) filter (where ruta ~ '(^|/)checkout/(datos|entrega)$'),
       'pago',    count(*) filter (where ruta ~ '(^|/)checkout/pago$'))
     from r),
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

comment on function public.fn_analitica_web_en_vivo(integer, integer, date, date, integer) is
  'Analítica web en vivo: sesiones activas (últimos N min, reloj del servidor) por última página, paso del checkout y ciudad; con fechas, además las 300 ciudades con más visitantes del periodo. Solo lectura, SECURITY INVOKER.';

revoke all on function public.fn_analitica_web_en_vivo(integer, integer, date, date, integer) from public, anon;
grant execute on function public.fn_analitica_web_en_vivo(integer, integer, date, date, integer) to authenticated, service_role;
