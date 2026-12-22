-- =============================================================================
-- Cuentas contables de impuestos, retenciones y Autorretención en Renta
-- (Art. 114-1 E.T. / Decreto 2201)
--
-- Preparada en repositorio (NO aplicada automáticamente en producción).
-- Idempotente y general para todas las organizaciones (cero hardcodeos por org).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Esquema: doble cuenta IVA, cuenta ventas (1355), base_calculo,
--    autorretención y base_gravable en líneas contables
-- -----------------------------------------------------------------------------
alter table public.tax_account_mapping
  add column if not exists purchase_account_code character varying(20),
  add column if not exists sales_account_code character varying(20);

comment on column public.tax_account_mapping.purchase_account_code is
  'Cuenta de detalle en compras para impuestos con doble lado (p. ej. IVA descontable 240810xx).';
comment on column public.tax_account_mapping.sales_account_code is
  'Cuenta de detalle de activo en ventas (1355xx) para retenciones practicadas por clientes o contrapartida débito de autorretención en renta.';

alter table public.organization_taxes
  add column if not exists base_calculo text not null default 'subtotal',
  add column if not exists es_autorretencion boolean not null default false;

alter table public.organization_taxes
  drop constraint if exists organization_taxes_base_calculo_chk;
alter table public.organization_taxes
  add constraint organization_taxes_base_calculo_chk
  check (base_calculo in ('subtotal', 'iva'));

comment on column public.organization_taxes.base_calculo is
  'Base sobre la cual se liquida la retención: subtotal (ReteFuente/ReteICA/Autorretención) o iva (ReteIVA). La base mínima en UVT siempre se evalúa sobre el subtotal.';
comment on column public.organization_taxes.es_autorretencion is
  'Autorretención Especial en Renta (Art. 114-1 E.T. / Dec. 2201): asiento interno Débito 1355xx / Crédito 2366xx o 2365xx sobre el subtotal gravado antes de IVA, sin descontar del total a cobrar al cliente.';

-- Backfill seguro: retenciones existentes de clase reteiva liquidan sobre el IVA
update public.organization_taxes ot
   set base_calculo = 'iva'
  from public.tax_templates tt
 where ot.template_id = tt.id
   and ot.kind = 'withholding'
   and ot.es_autorretencion = false
   and ot.base_calculo = 'subtotal'
   and public.fn_clase_retencion(tt.code, ot.name) = 'reteiva';

update public.organization_taxes ot
   set base_calculo = 'iva'
 where ot.template_id is null
   and ot.kind = 'withholding'
   and ot.es_autorretencion = false
   and ot.base_calculo = 'subtotal'
   and public.fn_clase_retencion(null, ot.name) = 'reteiva';

-- Base gravable en líneas contables para exógena y certificados
-- (tercero_nit y tercero_nombre ya existen en public.journal_lines)
alter table public.journal_lines
  add column if not exists base_gravable numeric(14, 2);

comment on column public.journal_lines.base_gravable is
  'Base gravable asociada a la línea de impuesto, retención o autorretención (para exógena y certificados).';

-- -----------------------------------------------------------------------------
-- 2. Trigger de validación en tax_account_mapping: exige cuentas activas y de
--    movimiento (nunca cuentas de título) en account_code, purchase_account_code
--    y sales_account_code
-- -----------------------------------------------------------------------------
create or replace function public.fn_tax_account_mapping_validar()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tipo text;
  v_mov boolean;
  v_activa boolean;
begin
  -- Validar cuenta principal (account_code)
  select c.type, c.es_movimiento, c.is_active
    into v_tipo, v_mov, v_activa
    from public.chart_of_accounts c
   where c.organization_id = new.organization_id
     and c.account_code = new.account_code;

  if not found then
    raise exception 'cuenta_no_existe: % no está en el plan de la organización', new.account_code
      using errcode = '22023';
  end if;
  if not coalesce(v_activa, true) then
    raise exception 'cuenta_inactiva: % está inactiva', new.account_code
      using errcode = '22023';
  end if;
  if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(new.organization_id, new.account_code) then
    raise exception 'cuenta_de_titulo: % agrupa otras cuentas o no es de movimiento', new.account_code
      using errcode = '22023';
  end if;

  -- Validar cuenta de compras (purchase_account_code, opcional: IVA descontable)
  if new.purchase_account_code is not null and btrim(new.purchase_account_code) <> '' then
    new.purchase_account_code := btrim(new.purchase_account_code);
    select c.type, c.es_movimiento, c.is_active
      into v_tipo, v_mov, v_activa
      from public.chart_of_accounts c
     where c.organization_id = new.organization_id
       and c.account_code = new.purchase_account_code;

    if not found then
      raise exception 'cuenta_no_existe: % no está en el plan de la organización', new.purchase_account_code
        using errcode = '22023';
    end if;
    if not coalesce(v_activa, true) then
      raise exception 'cuenta_inactiva: % está inactiva', new.purchase_account_code
        using errcode = '22023';
    end if;
    if v_tipo is distinct from 'liability' then
      raise exception 'cuenta_no_es_pasivo: % debe ser una cuenta de pasivo', new.purchase_account_code
        using errcode = '22023';
    end if;
    if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(new.organization_id, new.purchase_account_code) then
      raise exception 'cuenta_de_titulo: % agrupa otras cuentas o no es de movimiento', new.purchase_account_code
        using errcode = '22023';
    end if;
  else
    new.purchase_account_code := null;
  end if;

  -- Validar cuenta de ventas / contrapartida activo (sales_account_code, opcional: 1355xx)
  if new.sales_account_code is not null and btrim(new.sales_account_code) <> '' then
    new.sales_account_code := btrim(new.sales_account_code);
    select c.type, c.es_movimiento, c.is_active
      into v_tipo, v_mov, v_activa
      from public.chart_of_accounts c
     where c.organization_id = new.organization_id
       and c.account_code = new.sales_account_code;

    if not found then
      raise exception 'cuenta_no_existe: % no está en el plan de la organización', new.sales_account_code
        using errcode = '22023';
    end if;
    if not coalesce(v_activa, true) then
      raise exception 'cuenta_inactiva: % está inactiva', new.sales_account_code
        using errcode = '22023';
    end if;
    if v_tipo is distinct from 'asset' then
      raise exception 'cuenta_ventas_no_es_activo: % debe ser una cuenta de activo', new.sales_account_code
        using errcode = '22023';
    end if;
    if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(new.organization_id, new.sales_account_code) then
      raise exception 'cuenta_de_titulo: % agrupa otras cuentas o no es de movimiento', new.sales_account_code
        using errcode = '22023';
    end if;
  else
    new.sales_account_code := null;
  end if;

  return new;
end;
$$;

revoke all on function public.fn_tax_account_mapping_validar() from public, anon, authenticated;

drop trigger if exists trg_tax_account_mapping_validar on public.tax_account_mapping;
create trigger trg_tax_account_mapping_validar
  before insert or update of account_code, purchase_account_code, sales_account_code on public.tax_account_mapping
  for each row execute function public.fn_tax_account_mapping_validar();

-- -----------------------------------------------------------------------------
-- 3. fn_cuenta_retencion_compra: NUNCA devuelve cuentas de título (2365/2367/2368)
-- -----------------------------------------------------------------------------
create or replace function public.fn_cuenta_retencion_compra(
  p_organization_id integer,
  p_tax_code text,
  p_concept text
)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_cuenta text;
  v_codigo text := upper(coalesce(btrim(p_tax_code), ''));
  v_concepto text := upper(coalesce(btrim(p_concept), ''));
  v_clase text;
  v_prefijo text;
  v_sugerida text;
begin
  -- 1) Mapeo propio activo y válido (debe existir, estar activo y ser de movimiento, nunca título)
  if v_codigo <> '' or v_concepto <> '' then
    select m.account_code into v_cuenta
      from public.tax_account_mapping m
      left join public.tax_templates tt on tt.id = m.tax_template_id
      left join public.organization_taxes ot on ot.id = m.organization_tax_id and ot.organization_id = p_organization_id
      left join public.tax_templates tt2 on tt2.id = ot.template_id
      join public.chart_of_accounts c
        on c.organization_id = p_organization_id
       and c.account_code = m.account_code
     where m.organization_id = p_organization_id
       and m.is_active
       and coalesce(c.is_active, true)
       and coalesce(c.es_movimiento, true) is true
       and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
       and ((v_codigo <> '' and v_codigo in (upper(tt.code), upper(tt2.code)))
            or (v_concepto <> '' and upper(btrim(ot.name)) = v_concepto))
     order by coalesce(v_concepto <> '' and upper(btrim(ot.name)) = v_concepto, false) desc,
              (m.organization_tax_id is not null) desc,
              m.created_at, m.id
     limit 1;

    if v_cuenta is not null then
      return v_cuenta;
    end if;
  end if;

  -- 2) Auxiliar estándar de movimiento según clase y concepto (NUNCA cuenta de título 2365/2367/2368)
  v_clase := public.fn_clase_retencion(p_tax_code, p_concept);
  v_prefijo := case v_clase
    when 'reteica' then '2368'
    when 'reteiva' then '2367'
    else '2365'
  end;

  v_sugerida := case v_clase
    when 'reteica' then '23680501'
    when 'reteiva' then '23670501'
    else case
      when v_concepto ~ 'COMISI' or v_codigo ~ 'COMISI' then '23652001'
      when v_concepto ~ 'HONORARIO' or v_codigo ~ 'HONORARIO' or v_codigo = 'RETE_11' then '23651501'
      when v_codigo = 'RETE_4' then '23652501'
      when v_concepto ~ 'ARREND|ARRIEND' or v_codigo ~ 'ARREND|ARRIEND' then '23653001'
      when v_concepto ~ 'SERVICIO' or v_codigo ~ 'SERVICIO' then '23652501'
      when v_concepto ~ 'SALARI|LABORAL|NOMINA|NÓMINA' then '23650501'
      else '23654001'
    end
  end;

  -- Intentar la auxiliar sugerida si es de movimiento
  select c.account_code into v_cuenta
    from public.chart_of_accounts c
   where c.organization_id = p_organization_id
     and c.account_code = v_sugerida
     and coalesce(c.is_active, true)
     and coalesce(c.es_movimiento, true) is true
     and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
   limit 1;
  if v_cuenta is not null then
    return v_cuenta;
  end if;

  -- Si no existe la auxiliar sugerida, buscar la primera auxiliar activa de movimiento bajo el prefijo
  select c.account_code into v_cuenta
    from public.chart_of_accounts c
   where c.organization_id = p_organization_id
     and c.type = 'liability'
     and c.account_code like v_prefijo || '%'
     and length(c.account_code) > 4
     and coalesce(c.is_active, true)
     and coalesce(c.es_movimiento, true) is true
     and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
   order by c.account_code
   limit 1;
  if v_cuenta is not null then
    return v_cuenta;
  end if;

  -- Nunca devolver una cuenta de título (2365/2367/2368)
  raise exception 'cuenta_retencion_sin_detalle: no existe una cuenta auxiliar de movimiento activa bajo % en el plan de cuentas', v_prefijo
    using errcode = '22023';
end;
$function$;

revoke all on function public.fn_cuenta_retencion_compra(integer, text, text) from public, anon, authenticated;
grant execute on function public.fn_cuenta_retencion_compra(integer, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 4. fn_cuenta_retencion_venta: resuelve cuenta de activo (1355xx) en ventas
-- -----------------------------------------------------------------------------
create or replace function public.fn_cuenta_retencion_venta(
  p_organization_id integer,
  p_tax_code text,
  p_concept text
)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_cuenta text;
  v_codigo text := upper(coalesce(btrim(p_tax_code), ''));
  v_concepto text := upper(coalesce(btrim(p_concept), ''));
begin
  if v_codigo <> '' or v_concepto <> '' then
    select m.sales_account_code into v_cuenta
      from public.tax_account_mapping m
      left join public.tax_templates tt on tt.id = m.tax_template_id
      left join public.organization_taxes ot on ot.id = m.organization_tax_id and ot.organization_id = p_organization_id
      left join public.tax_templates tt2 on tt2.id = ot.template_id
      join public.chart_of_accounts c
        on c.organization_id = p_organization_id
       and c.account_code = m.sales_account_code
     where m.organization_id = p_organization_id
       and m.is_active
       and m.sales_account_code is not null
       and c.type = 'asset'
       and coalesce(c.is_active, true)
       and coalesce(c.es_movimiento, true) is true
       and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
       and ((v_codigo <> '' and v_codigo in (upper(tt.code), upper(tt2.code)))
            or (v_concepto <> '' and upper(btrim(ot.name)) = v_concepto))
     order by coalesce(v_concepto <> '' and upper(btrim(ot.name)) = v_concepto, false) desc,
              (m.organization_tax_id is not null) desc,
              m.created_at, m.id
     limit 1;

    if v_cuenta is not null then
      return v_cuenta;
    end if;
  end if;

  -- Respaldo: primera auxiliar activa de movimiento bajo 1355 (nunca título)
  select c.account_code into v_cuenta
    from public.chart_of_accounts c
   where c.organization_id = p_organization_id
     and c.type = 'asset'
     and c.account_code like '1355%'
     and length(c.account_code) > 4
     and coalesce(c.is_active, true)
     and coalesce(c.es_movimiento, true) is true
     and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
   order by c.account_code
   limit 1;

  return v_cuenta;
end;
$function$;

revoke all on function public.fn_cuenta_retencion_venta(integer, text, text) from public, anon, authenticated;
grant execute on function public.fn_cuenta_retencion_venta(integer, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 5. fn_retenciones_configuracion: expone cuenta_guardada aunque no exista o sea
--    de título, más cuenta_ventas, base_calculo y es_autorretencion
-- -----------------------------------------------------------------------------
create or replace function public.fn_cuenta_retencion_compra_segura(
  p_organization_id integer,
  p_tax_code text,
  p_concept text
)
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  return public.fn_cuenta_retencion_compra(p_organization_id, p_tax_code, p_concept);
exception
  when others then
    return null;
end;
$$;

revoke all on function public.fn_cuenta_retencion_compra_segura(integer, text, text) from public, anon, authenticated;
grant execute on function public.fn_cuenta_retencion_compra_segura(integer, text, text) to service_role;

create or replace function public.fn_retenciones_configuracion(p_organization_id integer)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_pais text;
  v_pais_nombre text;
  v_anio integer;
  v_uvt jsonb;
  v_pendientes integer;
  v_filas jsonb;
begin
  perform public.fn_assert_acceso_org(p_organization_id);

  select coalesce(nullif(btrim(o.country_code), ''), 'COL') into v_pais
    from public.organizations o where o.id = p_organization_id;
  select c.name into v_pais_nombre from public.countries c where c.code = v_pais;

  v_anio := extract(year from now() at time zone coalesce(public.fn_timezone_for(p_organization_id, null), 'America/Bogota'))::integer;
  select jsonb_build_object('anio', u.year, 'valor', u.value, 'norma', u.norma) into v_uvt
    from public.fiscal_uvt u
   where u.country_code = v_pais and u.year <= v_anio
   order by u.year desc
   limit 1;

  select count(*) into v_pendientes
    from public.tax_templates tt
   where tt.country = v_pais and tt.kind = 'withholding'
     and (tt.valid_to is null or tt.valid_to > now())
     and not exists (select 1 from public.organization_taxes t
                      where t.organization_id = p_organization_id and t.template_id = tt.id);

  select coalesce(jsonb_agg(s.fila order by s.nombre, s.id), '[]'::jsonb) into v_filas
  from (
    select ot.id, ot.name as nombre,
           jsonb_build_object(
             'id', ot.id,
             'nombre', ot.name,
             'tarifa', ot.rate,
             'activo', ot.is_active,
             'descripcion', ot.description,
             'plantilla_id', ot.template_id,
             'codigo', tt.code,
             'clase', public.fn_clase_retencion(tt.code, ot.name),
             'base_minima_uvt', ot.min_base_uvt,
             'base_calculo', ot.base_calculo,
             'es_autorretencion', ot.es_autorretencion,
             'cuenta', coalesce(m.account_code, r.cuenta, ''),
             'cuenta_guardada', m.account_code,
             'cuenta_nombre', c_final.name,
             'cuenta_propia', (m.account_code is not null),
             'cuenta_existe', (c_final.account_code is not null),
             'cuenta_es_movimiento', (
               c_final.account_code is not null
               and coalesce(c_final.is_active, true)
               and coalesce(c_final.es_movimiento, true) is true
               and not public.fn_es_cuenta_de_titulo(p_organization_id, c_final.account_code)
             ),
             'cuenta_ventas', m.sales_account_code,
             'cuenta_ventas_nombre', cv.name,
             'cuenta_ventas_es_movimiento', (
               m.sales_account_code is null
               or (
                 cv.account_code is not null
                 and coalesce(cv.is_active, true)
                 and coalesce(cv.es_movimiento, true) is true
                 and not public.fn_es_cuenta_de_titulo(p_organization_id, cv.account_code)
               )
             )
           ) as fila
    from public.organization_taxes ot
    left join public.tax_templates tt on tt.id = ot.template_id
    left join lateral (
      select tam.account_code, tam.sales_account_code
        from public.tax_account_mapping tam
       where tam.organization_id = p_organization_id
         and tam.organization_tax_id = ot.id
         and tam.is_active
       order by tam.updated_at desc nulls last, tam.id desc
       limit 1
    ) m on true
    cross join lateral (
      select public.fn_cuenta_retencion_compra_segura(p_organization_id, tt.code, ot.name) as cuenta
    ) r
    left join public.chart_of_accounts c_final
      on c_final.organization_id = p_organization_id
     and c_final.account_code = coalesce(m.account_code, r.cuenta)
    left join public.chart_of_accounts cv
      on cv.organization_id = p_organization_id
     and cv.account_code = m.sales_account_code
    where ot.organization_id = p_organization_id and ot.kind = 'withholding'
  ) s;

  return jsonb_build_object(
    'pais', v_pais,
    'pais_nombre', v_pais_nombre,
    'uvt', v_uvt,
    'plantillas_pendientes', v_pendientes,
    'retenciones', v_filas
  );
end;
$$;

revoke all on function public.fn_retenciones_configuracion(integer) from public, anon;
grant execute on function public.fn_retenciones_configuracion(integer) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 6. fn_retencion_configurar: rechaza cuentas de título/inactivas y soporta
--    cuenta_ventas (1355), base_calculo (subtotal/iva) y es_autorretencion
-- -----------------------------------------------------------------------------
drop function if exists public.fn_retencion_configurar(integer, uuid, text, numeric);

create or replace function public.fn_retencion_configurar(
  p_organization_id integer,
  p_id uuid,
  p_cuenta text,
  p_base_minima_uvt numeric,
  p_cuenta_ventas text default null,
  p_base_calculo text default 'subtotal',
  p_es_autorretencion boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_cuenta text := nullif(btrim(coalesce(p_cuenta, '')), '');
  v_cuenta_ventas text := nullif(btrim(coalesce(p_cuenta_ventas, '')), '');
  v_base_calculo text := lower(btrim(coalesce(p_base_calculo, 'subtotal')));
  v_autorret boolean := coalesce(p_es_autorretencion, false);
  v_ret record;
  v_tipo text;
  v_activa boolean;
  v_mov boolean;
begin
  perform public.fn_impuestos_exigir_gestion(p_organization_id);

  select ot.id, ot.name, tt.code into v_ret
    from public.organization_taxes ot
    left join public.tax_templates tt on tt.id = ot.template_id
   where ot.id = p_id and ot.organization_id = p_organization_id and ot.kind = 'withholding';
  if v_ret.id is null then
    raise exception 'retencion_no_encontrada' using errcode = 'P0002';
  end if;

  if p_base_minima_uvt is not null and p_base_minima_uvt < 0 then
    raise exception 'base_minima_invalida' using errcode = '22023';
  end if;

  if v_autorret then
    v_base_calculo := 'subtotal';
  end if;

  if v_base_calculo not in ('subtotal', 'iva') then
    raise exception 'base_calculo_invalida' using errcode = '22023';
  end if;

  if v_autorret and v_cuenta is null then
    raise exception 'cuenta_requerida' using errcode = '22023';
  end if;
  if v_autorret and v_cuenta_ventas is null then
    raise exception 'cuenta_ventas_requerida' using errcode = '22023';
  end if;

  if v_cuenta is not null then
    select c.type, c.is_active, c.es_movimiento into v_tipo, v_activa, v_mov
      from public.chart_of_accounts c
     where c.organization_id = p_organization_id and c.account_code = v_cuenta;
    if not found then
      raise exception 'cuenta_no_existe' using errcode = '22023';
    end if;
    if v_tipo is distinct from 'liability' then
      raise exception 'cuenta_no_es_pasivo' using errcode = '22023';
    end if;
    if not coalesce(v_activa, true) then
      raise exception 'cuenta_inactiva' using errcode = '22023';
    end if;
    if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(p_organization_id, v_cuenta) then
      raise exception 'cuenta_de_titulo' using errcode = '22023';
    end if;
  end if;

  if v_cuenta_ventas is not null then
    select c.type, c.is_active, c.es_movimiento into v_tipo, v_activa, v_mov
      from public.chart_of_accounts c
     where c.organization_id = p_organization_id and c.account_code = v_cuenta_ventas;
    if not found then
      raise exception 'cuenta_no_existe' using errcode = '22023';
    end if;
    if v_tipo is distinct from 'asset' then
      raise exception 'cuenta_ventas_no_es_activo' using errcode = '22023';
    end if;
    if not coalesce(v_activa, true) then
      raise exception 'cuenta_inactiva' using errcode = '22023';
    end if;
    if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(p_organization_id, v_cuenta_ventas) then
      raise exception 'cuenta_de_titulo' using errcode = '22023';
    end if;
  end if;

  if v_cuenta is not null then
    insert into public.tax_account_mapping (
      organization_id, organization_tax_id, account_code, sales_account_code, account_type, is_active
    ) values (
      p_organization_id,
      p_id,
      v_cuenta,
      v_cuenta_ventas,
      case when v_autorret then 'self_withholding' else 'withholding_payable' end,
      true
    )
    on conflict (organization_id, organization_tax_id)
    do update set account_code = excluded.account_code,
                  sales_account_code = excluded.sales_account_code,
                  account_type = excluded.account_type,
                  is_active = true,
                  updated_at = now();
  else
    update public.tax_account_mapping
       set is_active = false, updated_at = now()
     where organization_id = p_organization_id and organization_tax_id = p_id and is_active;
  end if;

  update public.organization_taxes
     set min_base_uvt = p_base_minima_uvt,
         base_calculo = v_base_calculo,
         es_autorretencion = v_autorret,
         updated_at = now()
   where id = p_id and organization_id = p_organization_id;

  return jsonb_build_object(
    'id', p_id,
    'cuenta', coalesce(v_cuenta, public.fn_cuenta_retencion_compra_segura(p_organization_id, v_ret.code, v_ret.name)),
    'cuenta_ventas', v_cuenta_ventas,
    'base_minima_uvt', p_base_minima_uvt,
    'base_calculo', v_base_calculo,
    'es_autorretencion', v_autorret
  );
end;
$$;

revoke all on function public.fn_retencion_configurar(integer, uuid, text, numeric, text, text, boolean) from public, anon;
grant execute on function public.fn_retencion_configurar(integer, uuid, text, numeric, text, text, boolean) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. fn_impuesto_vincular_cuenta: rechaza título/inactivas y soporta doble
--    cuenta IVA (ventas generado + compras descontable) e INC/otros impuestos
-- -----------------------------------------------------------------------------
drop function if exists public.fn_impuesto_vincular_cuenta(integer, uuid, text);

create or replace function public.fn_impuesto_vincular_cuenta(
  p_organization_id integer,
  p_id uuid,
  p_cuenta text,
  p_cuenta_compras text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cuenta text := nullif(btrim(coalesce(p_cuenta, '')), '');
  v_cuenta_compras text := nullif(btrim(coalesce(p_cuenta_compras, '')), '');
  v_tax record;
  v_tipo text;
  v_activa boolean;
  v_mov boolean;
begin
  perform public.fn_impuestos_exigir_gestion(p_organization_id);

  select ot.id, ot.template_id, ot.kind
    into v_tax
    from public.organization_taxes ot
   where ot.id = p_id
     and ot.organization_id = p_organization_id
     and ot.kind = 'tax';
  if v_tax.id is null then
    raise exception 'impuesto_no_encontrado' using errcode = 'P0002';
  end if;
  if v_cuenta is null then
    raise exception 'cuenta_requerida' using errcode = '22023';
  end if;

  select c.type, c.is_active, c.es_movimiento into v_tipo, v_activa, v_mov
    from public.chart_of_accounts c
   where c.organization_id = p_organization_id
     and c.account_code = v_cuenta;
  if not found then
    raise exception 'cuenta_no_existe' using errcode = '22023';
  end if;
  if not coalesce(v_activa, true) then
    raise exception 'cuenta_inactiva' using errcode = '22023';
  end if;
  if v_tipo is distinct from 'liability' then
    raise exception 'cuenta_no_es_pasivo' using errcode = '22023';
  end if;
  if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(p_organization_id, v_cuenta) then
    raise exception 'cuenta_de_titulo' using errcode = '22023';
  end if;

  if v_cuenta_compras is not null then
    select c.type, c.is_active, c.es_movimiento into v_tipo, v_activa, v_mov
      from public.chart_of_accounts c
     where c.organization_id = p_organization_id
       and c.account_code = v_cuenta_compras;
    if not found then
      raise exception 'cuenta_no_existe' using errcode = '22023';
    end if;
    if not coalesce(v_activa, true) then
      raise exception 'cuenta_inactiva' using errcode = '22023';
    end if;
    if v_tipo is distinct from 'liability' then
      raise exception 'cuenta_no_es_pasivo' using errcode = '22023';
    end if;
    if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(p_organization_id, v_cuenta_compras) then
      raise exception 'cuenta_de_titulo' using errcode = '22023';
    end if;
  end if;

  if v_tax.template_id is not null then
    insert into public.tax_account_mapping (
      organization_id, tax_template_id, organization_tax_id, account_code, purchase_account_code, account_type, is_active
    ) values (
      p_organization_id, v_tax.template_id, p_id, v_cuenta, v_cuenta_compras, 'tax_payable', true
    )
    on conflict on constraint tax_account_mapping_organization_id_tax_template_id_key
    do update set account_code = excluded.account_code,
                  purchase_account_code = coalesce(excluded.purchase_account_code, tax_account_mapping.purchase_account_code),
                  organization_tax_id = excluded.organization_tax_id,
                  account_type = excluded.account_type,
                  is_active = true,
                  updated_at = now();
  else
    insert into public.tax_account_mapping (
      organization_id, organization_tax_id, account_code, purchase_account_code, account_type, is_active
    ) values (
      p_organization_id, p_id, v_cuenta, v_cuenta_compras, 'tax_payable', true
    )
    on conflict on constraint tax_account_mapping_organization_id_organization_tax_id_key
    do update set account_code = excluded.account_code,
                  purchase_account_code = coalesce(excluded.purchase_account_code, tax_account_mapping.purchase_account_code),
                  account_type = excluded.account_type,
                  is_active = true,
                  updated_at = now();
  end if;

  return jsonb_build_object('id', p_id, 'cuenta', v_cuenta, 'cuenta_compras', v_cuenta_compras);
end;
$$;

revoke all on function public.fn_impuesto_vincular_cuenta(integer, uuid, text, text) from public, anon;
grant execute on function public.fn_impuesto_vincular_cuenta(integer, uuid, text, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. fn_cuenta_iva_tarifa: respeta doble cuenta IVA (generado ventas / descontable compras)
-- -----------------------------------------------------------------------------
create or replace function public.fn_cuenta_iva_tarifa(
  p_organization_id integer,
  p_branch_id integer,
  p_source text,
  p_cuenta_regla text,
  p_tarifa numeric default null,
  p_lado text default null
)
returns text
language plpgsql
stable
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_regla text := nullif(btrim(p_cuenta_regla), '');
  v_lado text := public.fn_iva_lado(p_source, p_cuenta_regla, p_lado);
  v_titulo text;
  v_tarifa numeric := round(nullif(p_tarifa, 0), 2);
  v_cta text;
begin
  if p_organization_id is null then
    return null;
  end if;

  -- a) INC (2495…) no es IVA: si la regla trae un auxiliar de INC de movimiento, se usa tal cual.
  if v_regla like '2495%' and exists (
    select 1 from public.chart_of_accounts c
     where c.organization_id = p_organization_id and c.account_code = v_regla
       and c.es_movimiento is true and coalesce(c.is_active, true)) then
    return v_regla;
  end if;

  v_titulo := case v_lado when 'descontable' then '240810' else '240805' end;
  if v_tarifa is null then
    return null;
  end if;

  -- b) Mapeo del impuesto de esa tarifa: en compras usa purchase_account_code si existe; en ventas usa account_code.
  select case
           when v_lado = 'descontable' then coalesce(nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
           else tam.account_code
         end
    into v_cta
    from public.tax_account_mapping tam
    left join public.organization_taxes ot
      on ot.id = tam.organization_tax_id
     and ot.organization_id = p_organization_id
    left join public.tax_templates tt
      on tt.id = tam.tax_template_id
   where tam.organization_id = p_organization_id
     and coalesce(tam.is_active, true)
     and (
       (ot.id is not null and coalesce(ot.is_active, true) and ot.kind = 'tax'
         and ot.name ilike '%iva%' and ot.name not ilike '%rete%')
       or (tt.id is not null and coalesce(tt.kind, 'tax') = 'tax'
         and (coalesce(tt.code, '') ilike '%iva%' or coalesce(tt.name, '') ilike '%iva%')
         and coalesce(tt.code, '') not ilike '%rete%'
         and coalesce(tt.name, '') not ilike '%rete%')
     )
     and round(coalesce(ot.rate, tt.rate), 2) = v_tarifa
     and (
       (v_lado = 'descontable' and coalesce(nullif(btrim(tam.purchase_account_code), ''), '') <> '')
       or (case
             when v_lado = 'descontable' then coalesce(nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
             else tam.account_code
           end) like v_titulo || '%'
     )
     and exists (
       select 1 from public.chart_of_accounts c
        where c.organization_id = p_organization_id
          and c.account_code = (
            case
              when v_lado = 'descontable' then coalesce(nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
              else tam.account_code
            end
          )
          and c.es_movimiento is true
          and coalesce(c.is_active, true)
          and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
     )
   order by (ot.id is not null) desc,
            (v_lado = 'descontable' and tam.purchase_account_code is not null) desc,
            tam.updated_at desc nulls last,
            tam.id desc
   limit 1;
  if v_cta is not null then
    return v_cta;
  end if;

  -- c) Tarifa general (19 %): configuración contable del lado o cuenta de la regla.
  if v_tarifa = 19 then
    select c.account_code into v_cta
      from public.configuracion_contable c
     where c.organization_id = p_organization_id
       and c.clave = case v_lado when 'descontable' then 'iva_descontable' else 'iva_generado' end
       and (c.branch_id = p_branch_id or c.branch_id is null)
     order by c.branch_id nulls last
     limit 1;
    if v_cta like v_titulo || '%' and exists (
      select 1 from public.chart_of_accounts c
       where c.organization_id = p_organization_id and c.account_code = v_cta
         and c.es_movimiento is true and coalesce(c.is_active, true)) then
      return v_cta;
    end if;
    if v_regla like v_titulo || '%' and exists (
      select 1 from public.chart_of_accounts c
       where c.organization_id = p_organization_id and c.account_code = v_regla
         and c.es_movimiento is true and coalesce(c.is_active, true)) then
      return v_regla;
    end if;
  end if;

  -- d) Respaldo documentado (fn_cuenta_auxiliar_de_titulo): solo conoce 19 % y 5 %.
  if v_tarifa in (19, 5) then
    v_cta := public.fn_cuenta_auxiliar_de_titulo(p_organization_id, p_branch_id, v_titulo, v_tarifa, v_lado);
    if v_cta like v_titulo || '%' and exists (
      select 1 from public.chart_of_accounts c
       where c.organization_id = p_organization_id and c.account_code = v_cta
         and c.es_movimiento is true and coalesce(c.is_active, true)) then
      return v_cta;
    end if;
  end if;

  return null;
end;
$function$;

revoke all on function public.fn_cuenta_iva_tarifa(integer, integer, text, text, numeric, text) from public, anon;
grant execute on function public.fn_cuenta_iva_tarifa(integer, integer, text, text, numeric, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 9. fn_resolver_cuenta_configurada y fn_asiento_compra_aplicar_retenciones:
--    respetar SIEMPRE la cuenta propia de detalle elegida en la retención y
--    conservar tercero_nit, tercero_nombre y base_gravable en las líneas
-- -----------------------------------------------------------------------------
drop function if exists public.fn_resolver_cuenta_configurada(integer, integer, text, text, text);

create or replace function public.fn_resolver_cuenta_configurada(
  p_organization_id integer,
  p_branch_id integer,
  p_source text,
  p_lado text,
  p_codigo text,
  out cuenta text,
  out fallo text,
  p_tiene_cuenta_propia boolean default false
)
language plpgsql
volatile
set search_path to public, pg_temp
as $fn$
declare
  v_clave text;
  v_nombre text;
  v_conf text;
begin
  cuenta := nullif(btrim(p_codigo), '');
  fallo := null;

  if cuenta is null then
    return;
  end if;

  -- Si la retención o impuesto tiene cuenta propia elegida por la organización,
  -- se respeta SIEMPRE esa cuenta auxiliar de detalle sin sobreescribirla con
  -- la clave genérica (retefuente / reteiva / reteica) de configuracion_contable.
  if coalesce(p_tiene_cuenta_propia, false) then
    if not exists (
      select 1 from public.chart_of_accounts
       where organization_id = p_organization_id
         and account_code = cuenta
         and coalesce(is_active, true)
    ) then
      fallo := 'La cuenta propia ' || cuenta || ' no está activa en el plan contable';
      return;
    end if;
    if exists (
      select 1 from public.chart_of_accounts
       where organization_id = p_organization_id
         and account_code = cuenta
         and es_movimiento is false
    ) or public.fn_es_cuenta_de_titulo(p_organization_id, cuenta) then
      fallo := 'La cuenta propia ' || cuenta || ' no es de movimiento';
      return;
    end if;
    return;
  end if;

  v_clave := public.fn_clave_cuenta_configurable(p_source, p_lado, cuenta);
  if v_clave is null then
    return;
  end if;

  select c.account_code into v_conf
    from public.configuracion_contable c
   where c.organization_id = p_organization_id
     and c.clave = v_clave
     and (c.branch_id = p_branch_id or c.branch_id is null)
   order by c.branch_id nulls last
   limit 1;

  if v_conf is null then
    return;
  end if;

  v_nombre := public.fn_nombre_clave_contable(v_clave);

  if not exists (
    select 1 from public.chart_of_accounts
     where organization_id = p_organization_id and account_code = v_conf
  ) then
    fallo := 'La cuenta configurada ' || v_conf || ' (' || v_nombre || ') no está en el plan contable';
    cuenta := v_conf;
    return;
  end if;

  if exists (
    select 1 from public.chart_of_accounts
     where organization_id = p_organization_id
       and account_code = v_conf
       and es_movimiento is false
  ) or public.fn_es_cuenta_de_titulo(p_organization_id, v_conf) then
    fallo := 'La cuenta configurada ' || v_conf || ' (' || v_nombre || ') no es de movimiento';
    cuenta := v_conf;
    return;
  end if;

  cuenta := v_conf;
end;
$fn$;

create or replace function public.fn_asiento_compra_aplicar_retenciones(
  p_entry_id integer,
  p_invoice_id uuid,
  p_credit_account text
) returns void
language plpgsql
security definer
set search_path to public, pg_temp
as $fn$
declare
  v_inv record;
  v_ret numeric;
  v_linea integer;
  v_memo text;
  v_prev text;
  v_w record;
  v_descuadre numeric;
  v_cuenta text;
  v_fallo text;
  v_tercero_nit text;
  v_tercero_nombre text;
begin
  if p_entry_id is null then
    return;
  end if;

  select id, organization_id, branch_id, supplier_id, issue_date, total into v_inv
    from public.invoice_purchase where id = p_invoice_id;

  select coalesce(sum(w.amount), 0) into v_ret
    from public.invoice_purchase_withholdings w
   where w.invoice_id = p_invoice_id and w.amount > 0;

  if v_inv.id is null or v_ret <= 0 then
    return;
  end if;

  select coalesce(nullif(btrim(s.nit), ''), nullif(btrim(s.tax_id), '')),
         nullif(btrim(s.name), '')
    into v_tercero_nit, v_tercero_nombre
    from public.suppliers s
   where s.id = v_inv.supplier_id
     and s.organization_id = v_inv.organization_id;

  select r.cuenta, r.fallo into v_cuenta, v_fallo
    from public.fn_resolver_cuenta_configurada(
      v_inv.organization_id, v_inv.branch_id, 'invoice_purchase', 'credito', p_credit_account, false
    ) r;

  if v_fallo is not null then
    perform public.fn_log_journal_failure(
      v_inv.organization_id, v_inv.branch_id, coalesce(v_inv.issue_date, now()),
      'invoice_purchase', p_invoice_id::text, 'accrual:purchase:' || p_invoice_id,
      null, p_credit_account, v_ret,
      'cuenta_no_configurada', v_fallo);
    return;
  end if;

  select jl.id, e.memo into v_linea, v_memo
    from public.journal_entries e
    join public.journal_lines jl on jl.journal_entry_id = e.id
   where e.id = p_entry_id
     and e.organization_id = v_inv.organization_id
     and e.source = 'invoice_purchase'
     and e.source_id = p_invoice_id::text
     and e.created_at = now()
     and jl.account_code = v_cuenta
     and jl.debit = 0
     and jl.credit = v_inv.total
   order by jl.id
   limit 1;

  if v_linea is null then
    select jl.id, e.memo into v_linea, v_memo
      from public.journal_entries e
      join public.journal_lines jl on jl.journal_entry_id = e.id
     where e.id = p_entry_id
       and e.organization_id = v_inv.organization_id
       and e.source = 'invoice_purchase'
       and e.source_id = p_invoice_id::text
       and e.created_at = now()
       and jl.account_code = p_credit_account
       and jl.debit = 0
       and jl.credit = v_inv.total
     order by jl.id
     limit 1;
  end if;

  if v_linea is null then
    raise exception 'RETENCIONES_SIN_LINEA_PROVEEDOR: el asiento % de la compra % no tiene la línea del proveedor por el total (cuenta % / resuelta %); las retenciones (%) no se pueden aplicar',
      p_entry_id, p_invoice_id, p_credit_account, v_cuenta, v_ret
      using errcode = '22023',
            hint = 'Revise la configuración contable de la clave del crédito de compras (invoice_purchase/credito).';
  end if;

  if v_ret >= v_inv.total then
    perform public.fn_log_journal_failure(
      v_inv.organization_id, v_inv.branch_id, coalesce(v_inv.issue_date, now()),
      'invoice_purchase', p_invoice_id::text, 'accrual:purchase:' || p_invoice_id, null, p_credit_account, v_ret,
      'withholding_exceeds_total', 'Las retenciones igualan o superan el total de la factura; el asiento queda por el total');
    return;
  end if;

  -- Validar cada retención respetando su cuenta propia si tiene mapeo activo
  for v_w in
    select w.concept, w.amount, w.base, w.tax_code,
           public.fn_cuenta_retencion_compra(v_inv.organization_id, w.tax_code, w.concept) as cuenta,
           exists (
             select 1
               from public.tax_account_mapping m
               left join public.tax_templates tt on tt.id = m.tax_template_id
               left join public.organization_taxes ot on ot.id = m.organization_tax_id and ot.organization_id = v_inv.organization_id
               left join public.tax_templates tt2 on tt2.id = ot.template_id
              where m.organization_id = v_inv.organization_id
                and m.is_active
                and ((coalesce(btrim(w.tax_code), '') <> '' and upper(btrim(w.tax_code)) in (upper(tt.code), upper(tt2.code)))
                     or (coalesce(btrim(w.concept), '') <> '' and upper(btrim(ot.name)) = upper(btrim(w.concept))))
           ) as tiene_cuenta_propia
      from public.invoice_purchase_withholdings w
     where w.invoice_id = p_invoice_id and w.amount > 0
     order by 5, w.concept, w.id
  loop
    select r.cuenta, r.fallo into v_cuenta, v_fallo
      from public.fn_resolver_cuenta_configurada(
        v_inv.organization_id, v_inv.branch_id, 'invoice_purchase', 'credito', v_w.cuenta, v_w.tiene_cuenta_propia
      ) r;

    if v_fallo is not null then
      perform public.fn_log_journal_failure(
        v_inv.organization_id, v_inv.branch_id, coalesce(v_inv.issue_date, now()),
        'invoice_purchase', p_invoice_id::text, 'accrual:purchase:' || p_invoice_id,
        null, p_credit_account, v_w.amount,
        'cuenta_no_configurada', v_fallo);
      return;
    end if;
  end loop;

  perform public.fn_asegurar_cuentas_retencion(v_inv.organization_id);

  v_prev := current_setting('app.contabilidad_mantenimiento', true);
  perform set_config('app.contabilidad_mantenimiento', 'on', true);
  update public.journal_lines
     set credit = v_inv.total - v_ret, updated_at = now()
   where id = v_linea;
  perform set_config('app.contabilidad_mantenimiento', coalesce(v_prev, ''), true);

  for v_w in
    select w.concept, w.amount, w.base, w.tax_code,
           public.fn_cuenta_retencion_compra(v_inv.organization_id, w.tax_code, w.concept) as cuenta,
           exists (
             select 1
               from public.tax_account_mapping m
               left join public.tax_templates tt on tt.id = m.tax_template_id
               left join public.organization_taxes ot on ot.id = m.organization_tax_id and ot.organization_id = v_inv.organization_id
               left join public.tax_templates tt2 on tt2.id = ot.template_id
              where m.organization_id = v_inv.organization_id
                and m.is_active
                and ((coalesce(btrim(w.tax_code), '') <> '' and upper(btrim(w.tax_code)) in (upper(tt.code), upper(tt2.code)))
                     or (coalesce(btrim(w.concept), '') <> '' and upper(btrim(ot.name)) = upper(btrim(w.concept))))
           ) as tiene_cuenta_propia
      from public.invoice_purchase_withholdings w
     where w.invoice_id = p_invoice_id and w.amount > 0
     order by 5, w.concept, w.id
  loop
    select r.cuenta into v_cuenta
      from public.fn_resolver_cuenta_configurada(
        v_inv.organization_id, v_inv.branch_id, 'invoice_purchase', 'credito', v_w.cuenta, v_w.tiene_cuenta_propia
      ) r;

    insert into public.journal_lines (
      journal_entry_id, organization_id, account_code, description, debit, credit,
      tercero_nit, tercero_nombre, base_gravable
    ) values (
      p_entry_id, v_inv.organization_id, v_cuenta, v_w.concept || ' - ' || v_memo, 0, v_w.amount,
      v_tercero_nit, v_tercero_nombre, v_w.base
    );
  end loop;

  select round(coalesce(sum(debit), 0) - coalesce(sum(credit), 0), 2) into v_descuadre
    from public.journal_lines where journal_entry_id = p_entry_id;
  if v_descuadre <> 0 then
    raise exception 'ASIENTO_DESCUADRADO: el asiento % de la compra % queda descuadrado en %', p_entry_id, p_invoice_id, v_descuadre
      using errcode = '22023';
  end if;
end;
$fn$;

revoke all on function public.fn_asiento_compra_aplicar_retenciones(integer, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_asiento_compra_aplicar_retenciones(integer, uuid, text) to service_role;

-- -----------------------------------------------------------------------------
-- 10. Autorretención Especial en Renta (Art. 114-1 E.T. / Decreto 2201):
--     - En ventas: Débito 1355xx / Crédito 2366xx o 2365xx sobre subtotal gravado
--       antes de IVA, SIN descontar del total a cobrar al cliente.
--     - En notas crédito / devoluciones: asiento espejo (Débito 2366/2365 / Crédito 1355).
--     - Tercero en ambas líneas: la propia empresa (su NIT y razón social).
-- -----------------------------------------------------------------------------
create or replace function public.fn_asiento_venta_aplicar_autorretencion(
  p_entry_id integer,
  p_organization_id integer,
  p_subtotal numeric,
  p_memo text default ''
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_sub numeric := round(coalesce(p_subtotal, 0), 2);
  v_nit text;
  v_nombre text;
  v_r record;
  v_valor numeric;
begin
  if p_entry_id is null or p_organization_id is null or v_sub <= 0 then
    return;
  end if;

  select coalesce(nullif(btrim(o.nit), ''), nullif(btrim(o.tax_id), '')),
         coalesce(nullif(btrim(o.legal_name), ''), nullif(btrim(o.name), ''))
    into v_nit, v_nombre
    from public.organizations o
   where o.id = p_organization_id;

  for v_r in
    select ot.name, ot.rate, m.account_code as cuenta_credito, m.sales_account_code as cuenta_debito
      from public.organization_taxes ot
      join public.tax_account_mapping m
        on m.organization_id = ot.organization_id
       and m.organization_tax_id = ot.id
       and m.is_active
     where ot.organization_id = p_organization_id
       and ot.kind = 'withholding'
       and ot.es_autorretencion is true
       and ot.is_active is true
       and ot.rate > 0
       and m.account_code is not null
       and m.sales_account_code is not null
     order by ot.name, ot.id
  loop
    v_valor := round(v_sub * (v_r.rate / 100.0), 2);
    if v_valor <= 0 then
      continue;
    end if;

    -- Débito: anticipo / autorretención a favor (activo 1355xx)
    insert into public.journal_lines (
      journal_entry_id, organization_id, account_code, description, debit, credit,
      tercero_nit, tercero_nombre, base_gravable
    ) values (
      p_entry_id, p_organization_id, v_r.cuenta_debito,
      v_r.name || case when coalesce(btrim(p_memo), '') <> '' then ' - ' || p_memo else '' end,
      v_valor, 0,
      v_nit, v_nombre, v_sub
    );

    -- Crédito: autorretención por pagar (pasivo 2366xx / 2365xx)
    insert into public.journal_lines (
      journal_entry_id, organization_id, account_code, description, debit, credit,
      tercero_nit, tercero_nombre, base_gravable
    ) values (
      p_entry_id, p_organization_id, v_r.cuenta_credito,
      v_r.name || case when coalesce(btrim(p_memo), '') <> '' then ' - ' || p_memo else '' end,
      0, v_valor,
      v_nit, v_nombre, v_sub
    );
  end loop;
end;
$$;

revoke all on function public.fn_asiento_venta_aplicar_autorretencion(integer, integer, numeric, text) from public, anon, authenticated;
grant execute on function public.fn_asiento_venta_aplicar_autorretencion(integer, integer, numeric, text) to service_role;

create or replace function public.fn_asiento_nota_credito_aplicar_autorretencion(
  p_entry_id integer,
  p_organization_id integer,
  p_subtotal_devuelto numeric,
  p_memo text default ''
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_sub numeric := round(abs(coalesce(p_subtotal_devuelto, 0)), 2);
  v_nit text;
  v_nombre text;
  v_r record;
  v_valor numeric;
begin
  if p_entry_id is null or p_organization_id is null or v_sub <= 0 then
    return;
  end if;

  select coalesce(nullif(btrim(o.nit), ''), nullif(btrim(o.tax_id), '')),
         coalesce(nullif(btrim(o.legal_name), ''), nullif(btrim(o.name), ''))
    into v_nit, v_nombre
    from public.organizations o
   where o.id = p_organization_id;

  for v_r in
    select ot.name, ot.rate, m.account_code as cuenta_pasivo, m.sales_account_code as cuenta_activo
      from public.organization_taxes ot
      join public.tax_account_mapping m
        on m.organization_id = ot.organization_id
       and m.organization_tax_id = ot.id
       and m.is_active
     where ot.organization_id = p_organization_id
       and ot.kind = 'withholding'
       and ot.es_autorretencion is true
       and ot.is_active is true
       and ot.rate > 0
       and m.account_code is not null
       and m.sales_account_code is not null
     order by ot.name, ot.id
  loop
    v_valor := round(v_sub * (v_r.rate / 100.0), 2);
    if v_valor <= 0 then
      continue;
    end if;

    -- Asiento espejo en nota crédito: Débito pasivo (2366xx / 2365xx)
    insert into public.journal_lines (
      journal_entry_id, organization_id, account_code, description, debit, credit,
      tercero_nit, tercero_nombre, base_gravable
    ) values (
      p_entry_id, p_organization_id, v_r.cuenta_pasivo,
      'Reversión ' || v_r.name || case when coalesce(btrim(p_memo), '') <> '' then ' - ' || p_memo else '' end,
      v_valor, 0,
      v_nit, v_nombre, v_sub
    );

    -- Crédito activo (1355xx)
    insert into public.journal_lines (
      journal_entry_id, organization_id, account_code, description, debit, credit,
      tercero_nit, tercero_nombre, base_gravable
    ) values (
      p_entry_id, p_organization_id, v_r.cuenta_activo,
      'Reversión ' || v_r.name || case when coalesce(btrim(p_memo), '') <> '' then ' - ' || p_memo else '' end,
      0, v_valor,
      v_nit, v_nombre, v_sub
    );
  end loop;
end;
$$;

revoke all on function public.fn_asiento_nota_credito_aplicar_autorretencion(integer, integer, numeric, text) from public, anon, authenticated;
grant execute on function public.fn_asiento_nota_credito_aplicar_autorretencion(integer, integer, numeric, text) to service_role;

-- -----------------------------------------------------------------------------
-- 11. Protección en chart_of_accounts: impedir borrar, desactivar o volver
--     cuenta de título una cuenta que tenga mapeos activos de impuestos,
--     retenciones o reglas contables apuntando a ella
-- -----------------------------------------------------------------------------
create or replace function public.fn_puc_proteger_cuentas_en_uso()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_accion text;
  v_en_impuestos boolean := false;
  v_en_reglas boolean := false;
begin
  if current_setting('app.contabilidad_mantenimiento', true) = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    v_accion := 'eliminar';
  elsif tg_op = 'UPDATE' then
    if coalesce(old.is_active, true) is true and new.is_active is false then
      v_accion := 'desactivar';
    elsif coalesce(old.es_movimiento, true) is true and new.es_movimiento is false then
      v_accion := 'marcar como cuenta de título';
    else
      return new;
    end if;
  else
    return new;
  end if;

  select exists (
    select 1
      from public.tax_account_mapping m
     where m.organization_id = old.organization_id
       and coalesce(m.is_active, true)
       and (
         m.account_code = old.account_code
         or m.purchase_account_code = old.account_code
         or m.sales_account_code = old.account_code
       )
  ) into v_en_impuestos;

  if v_en_impuestos then
    raise exception 'cuenta_en_uso_impuestos: no se puede % la cuenta % porque está vinculada a impuestos o retenciones activos. Reasigna primero esos mapeos.',
      v_accion, old.account_code
      using errcode = '22023';
  end if;

  select exists (
    select 1
      from public.accounting_rules ar
     where ar.organization_id = old.organization_id
       and coalesce(ar.is_active, true)
       and (
         ar.debit_account_code = old.account_code
         or ar.credit_account_code = old.account_code
         or ar.tax_account_code = old.account_code
       )
  ) or exists (
    select 1
      from public.configuracion_contable cc
     where cc.organization_id = old.organization_id
       and cc.account_code = old.account_code
  ) into v_en_reglas;

  if v_en_reglas then
    raise exception 'cuenta_en_uso_reglas: no se puede % la cuenta % porque está referenciada por reglas o configuración contable activa.',
      v_accion, old.account_code
      using errcode = '22023';
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function public.fn_puc_proteger_cuentas_en_uso() from public, anon, authenticated;

drop trigger if exists trg_puc_proteger_cuentas_en_uso on public.chart_of_accounts;
create trigger trg_puc_proteger_cuentas_en_uso
  before delete or update of is_active, es_movimiento on public.chart_of_accounts
  for each row execute function public.fn_puc_proteger_cuentas_en_uso();
