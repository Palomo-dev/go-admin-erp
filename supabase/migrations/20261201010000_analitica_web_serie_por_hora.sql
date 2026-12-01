-- Analítica web: con un solo día («Hoy», «Ayer») la serie de «Visitantes y pedidos»
-- va por hora (24 puntos) en lugar de un único punto. Con varios días no cambia nada.
--
-- Solo cambia el bloque de la serie de public.fn_analitica_web; el resto es idéntico a
-- 20261126160000_analitica_web_sin_timeout. Cada punto horario lleva 'hora' (0–23) y la
-- misma 'fecha'; el periodo anterior es el día anterior, hora a hora.
--
-- Reversión: supabase/rollbacks/20261201010000_analitica_web_serie_por_hora_rollback.sql

create or replace function public.fn_analitica_web(
  p_organization_id integer,
  p_desde date,
  p_hasta date,
  p_branch_id integer default null::integer,
  p_pais text default null::text
)
returns jsonb
language plpgsql
stable
set search_path to 'public', 'pg_temp'
set work_mem to '64MB'
as $function$
declare
  v_tz        text;
  v_dias      integer;
  v_ini       timestamptz;
  v_fin       timestamptz;
  v_ini_ant   timestamptz;
  v_pais      text := upper(nullif(btrim(p_pais), ''));
  v_periodos  jsonb;
  v_serie     jsonb;
  v_paises    jsonb;
  v_ciudades  jsonb := '[]'::jsonb;
  v_ciudades_total integer := 0;
  v_regiones  jsonb := '[]'::jsonb;
  v_ciudades_region jsonb := '[]'::jsonb;
  v_con_pais  bigint;
  v_sin_ubic  bigint := null;
begin
  perform public.fn_assert_acceso_org(p_organization_id);

  if p_desde is null or p_hasta is null or p_hasta < p_desde then
    raise exception 'Rango de fechas inválido' using errcode = '22023';
  end if;
  v_dias := (p_hasta - p_desde) + 1;
  if v_dias > 400 then
    raise exception 'El rango no puede superar 400 días' using errcode = '22023';
  end if;
  if p_branch_id is not null and not exists (
    select 1 from public.branches b where b.id = p_branch_id and b.organization_id = p_organization_id
  ) then
    raise exception 'La sucursal no es de la organización' using errcode = '42501';
  end if;
  if v_pais is not null and v_pais !~ '^[A-Z]{2}$' then
    raise exception 'País inválido' using errcode = '22023';
  end if;

  v_tz      := public.fn_timezone_for(p_organization_id, p_branch_id);
  v_ini     := p_desde::timestamp at time zone v_tz;
  v_fin     := (p_hasta + 1)::timestamp at time zone v_tz;
  v_ini_ant := (p_desde - v_dias)::timestamp at time zone v_tz;

  -- Totales de los dos periodos.
  with periodos(p, ini, fin) as (
    values ('actual'::text, v_ini, v_fin), ('anterior'::text, v_ini_ant, v_ini)
  ),
  vis as materialized (
    select pe.p, pe.ini,
           (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C" as visitante,
           w.ip_hash,
           w.session_id collate "C" as session_id
    from periodos pe
    join public.website_visits w
      on w.organization_id = p_organization_id
     and w.created_at >= pe.ini and w.created_at < pe.fin
  ),
  -- Un visitante por fila y periodo (equivale al «distinct p, ini, visitante, ip_hash»).
  vis_dist as materialized (
    select p, ini, visitante, ip_hash
    from vis
    group by p, ini, visitante, ip_hash
  ),
  vis_tot as (
    select v.p, v.visitantes, coalesce(s.sesiones, 0) as sesiones
    from (select p, count(visitante) as visitantes from vis_dist group by p) v
    left join (
      select p, count(session_id) as sesiones
      from (select p, session_id from vis group by p, session_id) x
      group by p
    ) s on s.p = v.p
  ),
  vis_nuevos as (
    select d.p, count(*) as nuevos
    from vis_dist d
    where d.ip_hash is null
       or not exists (
         select 1 from public.website_visits w2
         where w2.organization_id = p_organization_id
           and w2.ip_hash = d.ip_hash
           and w2.created_at < d.ini
       )
    group by d.p
  ),
  ped as (
    select pe.p,
      count(o.id) as pedidos,
      count(o.id) filter (where o.payment_status = 'paid' or o.status = 'delivered') as completados,
      count(o.id) filter (where o.status in ('cancelled', 'rejected')) as cancelados,
      count(o.id) filter (
        where not (o.payment_status = 'paid' or o.status = 'delivered')
          and o.status not in ('cancelled', 'rejected')
      ) as pendientes,
      coalesce(sum(o.total) filter (where o.payment_status = 'paid' or o.status = 'delivered'), 0) as ingresos
    from periodos pe
    left join public.web_orders o
      on o.organization_id = p_organization_id
     and (p_branch_id is null or o.branch_id = p_branch_id)
     and o.created_at >= pe.ini and o.created_at < pe.fin
    group by pe.p
  )
  select jsonb_object_agg(pe.p, jsonb_build_object(
           'visitantes', coalesce(vt.visitantes, 0),
           'visitantes_nuevos', coalesce(vn.nuevos, 0),
           'sesiones', coalesce(vt.sesiones, 0),
           'pedidos', coalesce(pd.pedidos, 0),
           'pendientes', coalesce(pd.pendientes, 0),
           'completados', coalesce(pd.completados, 0),
           'cancelados', coalesce(pd.cancelados, 0),
           'ingresos', coalesce(pd.ingresos, 0),
           'venta_media', case when coalesce(pd.completados, 0) > 0
                               then round(pd.ingresos / pd.completados, 2) else null end
         ))
    into v_periodos
  from periodos pe
  left join vis_tot vt on vt.p = pe.p
  left join vis_nuevos vn on vn.p = pe.p
  left join ped pd on pd.p = pe.p;

  -- Serie: un día → por hora (24 puntos, alineados hora a hora con el día anterior);
  -- varios días → por día, alineada día a día con el periodo anterior.
  if v_dias = 1 then
    with horas as (
      select h as hora from generate_series(0, 23) h
    ),
    v_hora as (
      select x.ant, x.hora, count(x.visitante) as n
      from (
        select (w.created_at < v_ini) as ant,
               extract(hour from (w.created_at at time zone v_tz))::int as hora,
               (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C" as visitante
        from public.website_visits w
        where w.organization_id = p_organization_id and w.created_at >= v_ini_ant and w.created_at < v_fin
        group by 1, 2, 3
      ) x
      group by x.ant, x.hora
    ),
    p_hora as (
      select (o.created_at < v_ini) as ant,
             extract(hour from (o.created_at at time zone v_tz))::int as hora,
             count(*) as n
      from public.web_orders o
      where o.organization_id = p_organization_id
        and (p_branch_id is null or o.branch_id = p_branch_id)
        and o.created_at >= v_ini_ant and o.created_at < v_fin
      group by 1, 2
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'fecha', p_desde,
             'hora', h.hora,
             'visitantes', coalesce(va.n, 0),
             'pedidos', coalesce(pa.n, 0),
             'visitantes_anterior', coalesce(vb.n, 0),
             'pedidos_anterior', coalesce(pb.n, 0)
           ) order by h.hora), '[]'::jsonb)
      into v_serie
    from horas h
    left join v_hora va on va.hora = h.hora and not va.ant
    left join p_hora pa on pa.hora = h.hora and not pa.ant
    left join v_hora vb on vb.hora = h.hora and vb.ant
    left join p_hora pb on pb.hora = h.hora and pb.ant;
  else
    -- Serie diaria, alineada día a día con el periodo anterior.
    with dias as (
      select d::date as fecha, (d::date - v_dias) as fecha_ant
      from generate_series(p_desde::timestamp, p_hasta::timestamp, interval '1 day') d
    ),
    v_dia as (
      select x.fecha, count(x.visitante) as n
      from (
        select (w.created_at at time zone v_tz)::date as fecha,
               (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C" as visitante
        from public.website_visits w
        where w.organization_id = p_organization_id and w.created_at >= v_ini_ant and w.created_at < v_fin
        group by 1, 2
      ) x
      group by x.fecha
    ),
    p_dia as (
      select (o.created_at at time zone v_tz)::date as fecha, count(*) as n
      from public.web_orders o
      where o.organization_id = p_organization_id
        and (p_branch_id is null or o.branch_id = p_branch_id)
        and o.created_at >= v_ini_ant and o.created_at < v_fin
      group by 1
    )
    select coalesce(jsonb_agg(jsonb_build_object(
             'fecha', d.fecha,
             'visitantes', coalesce(va.n, 0),
             'pedidos', coalesce(pa.n, 0),
             'visitantes_anterior', coalesce(vb.n, 0),
             'pedidos_anterior', coalesce(pb.n, 0)
           ) order by d.fecha), '[]'::jsonb)
      into v_serie
    from dias d
    left join v_dia va on va.fecha = d.fecha
    left join p_dia pa on pa.fecha = d.fecha
    left join v_dia vb on vb.fecha = d.fecha_ant
    left join p_dia pb on pb.fecha = d.fecha_ant;
  end if;

  -- Países del periodo actual.
  with base as materialized (
    select w.country as pais,
           (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C" as visitante,
           w.session_id collate "C" as session_id
    from public.website_visits w
    where w.organization_id = p_organization_id
      and w.created_at >= v_ini and w.created_at < v_fin
      and w.country is not null
  ),
  pv as (
    select pais, count(visitante) as visitantes, sum(filas) as filas
    from (select pais, visitante, count(*) as filas from base group by pais, visitante) x
    group by pais
  ),
  ps as (
    select pais, count(session_id) as sesiones
    from (select pais, session_id from base group by pais, session_id) x
    group by pais
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.visitantes desc, x.pais), '[]'::jsonb),
         coalesce(sum(x.filas), 0)
    into v_paises, v_con_pais
  from (
    select pv.pais, pv.visitantes, coalesce(ps.sesiones, 0) as sesiones, pv.filas
    from pv
    left join ps on ps.pais = pv.pais
    order by pv.visitantes desc, pv.pais
    limit 60
  ) x;
  v_paises := (select coalesce(jsonb_agg(e - 'filas' order by (e->>'visitantes')::bigint desc, e->>'pais'), '[]'::jsonb)
               from jsonb_array_elements(v_paises) e);

  -- Ciudades y regiones del país pedido, de una sola lectura:
  --   ciudades        las 500 con más visitantes;
  --   ciudades_region las que quedan fuera de esas 500 pero están entre las
  --                   50 primeras de SU región (hasta 1 000 filas);
  --   ciudades_total  ciudades distintas;
  --   regiones        departamentos (en CO), tope de 100 filas.
  if v_pais is not null then
    with base as materialized (
      select w.city, w.region,
             (coalesce(w.ip_hash, 's:' || w.session_id)) collate "C" as visitante,
             w.session_id collate "C" as session_id
      from public.website_visits w
      where w.organization_id = p_organization_id
        and w.created_at >= v_ini and w.created_at < v_fin
        and w.country = v_pais
    ),
    cv as (
      select ciudad, count(visitante) as visitantes, max(region) as region
      from (select city as ciudad, visitante, max(region) as region
              from base where city is not null group by city, visitante) x
      group by ciudad
    ),
    cs as (
      select ciudad, count(session_id) as sesiones
      from (select city as ciudad, session_id from base where city is not null group by city, session_id) x
      group by ciudad
    ),
    c as (
      select cv.ciudad, cv.region, cv.visitantes, coalesce(cs.sesiones, 0) as sesiones
      from cv left join cs on cs.ciudad = cv.ciudad
    ),
    r as (
      select c.*,
             row_number() over (order by c.visitantes desc, c.ciudad) as rn,
             row_number() over (partition by c.region order by c.visitantes desc, c.ciudad) as rn_region
      from c
    ),
    extra as (
      select r.ciudad, r.region, r.visitantes, r.sesiones
      from r
      where r.rn > 500 and r.region is not null and r.rn_region <= 50
      order by r.rn_region, r.visitantes desc, r.ciudad
      limit 1000
    ),
    rv as (
      select region, count(visitante) as visitantes
      from (select region, visitante from base where region is not null group by region, visitante) x
      group by region
    ),
    rs as (
      select region, count(session_id) as sesiones
      from (select region, session_id from base where region is not null group by region, session_id) x
      group by region
    ),
    rc as (
      select region, count(city) as ciudades
      from (select region, city from base where region is not null group by region, city) x
      group by region
    ),
    reg as (
      select rv.region, rv.visitantes, coalesce(rs.sesiones, 0) as sesiones, coalesce(rc.ciudades, 0) as ciudades
      from rv
      left join rs on rs.region = rv.region
      left join rc on rc.region = rv.region
      order by rv.visitantes desc, rv.region
      limit 100
    )
    select coalesce((select jsonb_agg(jsonb_build_object('ciudad', r.ciudad, 'region', r.region, 'visitantes', r.visitantes, 'sesiones', r.sesiones)
                                      order by r.visitantes desc, r.ciudad)
                       from r where r.rn <= 500), '[]'::jsonb),
           coalesce((select jsonb_agg(jsonb_build_object('ciudad', e.ciudad, 'region', e.region, 'visitantes', e.visitantes, 'sesiones', e.sesiones)
                                      order by e.visitantes desc, e.ciudad)
                       from extra e), '[]'::jsonb),
           (select count(*) from r),
           coalesce((select jsonb_agg(to_jsonb(g) order by g.visitantes desc, g.region) from reg g), '[]'::jsonb)
      into v_ciudades, v_ciudades_region, v_ciudades_total, v_regiones;
  end if;

  -- Estado «sin ubicación»: solo se cuenta el histórico cuando el periodo no
  -- trae ninguna visita ubicada (evita recorrer la tabla en cada carga).
  if coalesce(v_con_pais, 0) = 0 then
    select count(*) into v_sin_ubic
    from public.website_visits w
    where w.organization_id = p_organization_id and w.country is null;
  end if;

  return jsonb_build_object(
    'zona', v_tz,
    'desde', p_desde,
    'hasta', p_hasta,
    'dias', v_dias,
    'actual', v_periodos->'actual',
    'anterior', v_periodos->'anterior',
    'serie', v_serie,
    'paises', v_paises,
    'pais', v_pais,
    'ciudades', v_ciudades,
    'ciudades_total', v_ciudades_total,
    'regiones', v_regiones,
    'ciudades_region', v_ciudades_region,
    'visitas_con_pais', coalesce(v_con_pais, 0),
    'visitas_sin_ubicacion_total', v_sin_ubic
  );
end;
$function$;
