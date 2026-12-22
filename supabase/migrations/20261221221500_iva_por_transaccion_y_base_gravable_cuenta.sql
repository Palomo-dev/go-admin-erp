-- =============================================================================
-- 5 cuentas de IVA por tipo de transacción, base gravable por cuenta/línea,
-- UVT 2026 ($52.374) y bases mínimas por defecto 2026 en catálogo de retenciones
--
-- Reglas clave:
-- 1) Sin hardcodeos por organización ni nombres de clientes.
-- 2) Si la empresa solo configura 2 cuentas de IVA (ventas y compras), las 3
--    cuentas adicionales (devoluciones ventas, gastos/servicios, devoluciones
--    compras) hacen respaldo automático hacia ventas o compras según corresponda.
-- 3) En chart_of_accounts se agrega requiere_base, tarifa_impuesto y
--    base_minima_uvt (editables por la empresa). Al contabilizar/publicar un
--    asiento manual en una cuenta con requiere_base = true, se exige
--    journal_lines.base_gravable > 0 (en borrador se permite guardar sin base).
-- 4) UVT 2026 = 52374 en fiscal_uvt (sin tocar años anteriores) y backfill de
--    min_base_uvt 2026 únicamente cuando min_base_uvt IS NULL (sin pisar
--    configuraciones personalizadas de ninguna empresa).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Columnas adicionales de IVA por transacción en tax_account_mapping
-- -----------------------------------------------------------------------------
alter table public.tax_account_mapping
  add column if not exists sales_return_account_code text,
  add column if not exists expense_account_code text,
  add column if not exists purchase_return_account_code text;

comment on column public.tax_account_mapping.sales_return_account_code is
  'Cuenta de IVA devoluciones en ventas / notas crédito de cliente (débito, ej. 240855xx). Opcional; si es NULL usa account_code.';
comment on column public.tax_account_mapping.expense_account_code is
  'Cuenta de IVA descontable en gastos y servicios (débito, ej. 240860xx). Opcional; si es NULL usa purchase_account_code.';
comment on column public.tax_account_mapping.purchase_return_account_code is
  'Cuenta de IVA devoluciones en compras / notas crédito de proveedor (crédito, ej. 240810xx). Opcional; si es NULL usa purchase_account_code.';

-- -----------------------------------------------------------------------------
-- 2. Trigger de validación actualizado para las 5 columnas de tax_account_mapping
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
  v_col text;
  v_codigo text;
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

  -- Normalizar y validar columnas opcionales de pasivo (IVA compras, dev. ventas, gastos/servicios, dev. compras)
  new.purchase_account_code := nullif(btrim(new.purchase_account_code), '');
  new.sales_return_account_code := nullif(btrim(new.sales_return_account_code), '');
  new.expense_account_code := nullif(btrim(new.expense_account_code), '');
  new.purchase_return_account_code := nullif(btrim(new.purchase_return_account_code), '');

  foreach v_col in array array[
    'purchase_account_code',
    'sales_return_account_code',
    'expense_account_code',
    'purchase_return_account_code'
  ] loop
    v_codigo := case v_col
      when 'purchase_account_code' then new.purchase_account_code
      when 'sales_return_account_code' then new.sales_return_account_code
      when 'expense_account_code' then new.expense_account_code
      when 'purchase_return_account_code' then new.purchase_return_account_code
    end;

    if v_codigo is not null then
      select c.type, c.es_movimiento, c.is_active
        into v_tipo, v_mov, v_activa
        from public.chart_of_accounts c
       where c.organization_id = new.organization_id
         and c.account_code = v_codigo;

      if not found then
        raise exception 'cuenta_no_existe: % no está en el plan de la organización', v_codigo
          using errcode = '22023';
      end if;
      if not coalesce(v_activa, true) then
        raise exception 'cuenta_inactiva: % está inactiva', v_codigo
          using errcode = '22023';
      end if;
      if v_tipo is distinct from 'liability' then
        raise exception 'cuenta_no_es_pasivo: % debe ser una cuenta de pasivo', v_codigo
          using errcode = '22023';
      end if;
      if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(new.organization_id, v_codigo) then
        raise exception 'cuenta_de_titulo: % agrupa otras cuentas o no es de movimiento', v_codigo
          using errcode = '22023';
      end if;
    end if;
  end loop;

  -- Validar cuenta de ventas / contrapartida activo (sales_account_code, opcional: 1355xx)
  new.sales_account_code := nullif(btrim(new.sales_account_code), '');
  if new.sales_account_code is not null then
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
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 3. RPC fn_impuesto_vincular_cuenta (7 argumentos con valores por defecto)
-- -----------------------------------------------------------------------------
drop function if exists public.fn_impuesto_vincular_cuenta(integer, uuid, text, text);
drop function if exists public.fn_impuesto_vincular_cuenta(integer, uuid, text, text, text, text, text);

create or replace function public.fn_impuesto_vincular_cuenta(
  p_organization_id integer,
  p_id uuid,
  p_cuenta text,
  p_cuenta_compras text default null,
  p_cuenta_dev_ventas text default null,
  p_cuenta_gastos text default null,
  p_cuenta_dev_compras text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_tax record;
  v_cuenta text := nullif(btrim(coalesce(p_cuenta, '')), '');
  v_cuenta_compras text := nullif(btrim(coalesce(p_cuenta_compras, '')), '');
  v_cuenta_dev_ventas text := nullif(btrim(coalesce(p_cuenta_dev_ventas, '')), '');
  v_cuenta_gastos text := nullif(btrim(coalesce(p_cuenta_gastos, '')), '');
  v_cuenta_dev_compras text := nullif(btrim(coalesce(p_cuenta_dev_compras, '')), '');
  v_codigo text;
  v_tipo text;
  v_activa boolean;
  v_mov boolean;
begin
  perform public.fn_impuestos_exigir_gestion(p_organization_id);

  select ot.id, ot.template_id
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

  foreach v_codigo in array array[
    v_cuenta,
    v_cuenta_compras,
    v_cuenta_dev_ventas,
    v_cuenta_gastos,
    v_cuenta_dev_compras
  ] loop
    if v_codigo is not null then
      select c.type, c.is_active, c.es_movimiento into v_tipo, v_activa, v_mov
        from public.chart_of_accounts c
       where c.organization_id = p_organization_id
         and c.account_code = v_codigo;
      if not found then
        raise exception 'cuenta_no_existe' using errcode = '22023';
      end if;
      if not coalesce(v_activa, true) then
        raise exception 'cuenta_inactiva' using errcode = '22023';
      end if;
      if v_tipo is distinct from 'liability' then
        raise exception 'cuenta_no_es_pasivo' using errcode = '22023';
      end if;
      if coalesce(v_mov, true) is false or public.fn_es_cuenta_de_titulo(p_organization_id, v_codigo) then
        raise exception 'cuenta_de_titulo' using errcode = '22023';
      end if;
    end if;
  end loop;

  if v_tax.template_id is not null then
    insert into public.tax_account_mapping (
      organization_id, tax_template_id, organization_tax_id,
      account_code, purchase_account_code,
      sales_return_account_code, expense_account_code, purchase_return_account_code,
      account_type, is_active
    ) values (
      p_organization_id, v_tax.template_id, p_id,
      v_cuenta, v_cuenta_compras,
      v_cuenta_dev_ventas, v_cuenta_gastos, v_cuenta_dev_compras,
      'tax_payable', true
    )
    on conflict on constraint tax_account_mapping_organization_id_tax_template_id_key
    do update set account_code = excluded.account_code,
                  purchase_account_code = excluded.purchase_account_code,
                  sales_return_account_code = excluded.sales_return_account_code,
                  expense_account_code = excluded.expense_account_code,
                  purchase_return_account_code = excluded.purchase_return_account_code,
                  organization_tax_id = excluded.organization_tax_id,
                  account_type = excluded.account_type,
                  is_active = true,
                  updated_at = now();
  else
    insert into public.tax_account_mapping (
      organization_id, organization_tax_id,
      account_code, purchase_account_code,
      sales_return_account_code, expense_account_code, purchase_return_account_code,
      account_type, is_active
    ) values (
      p_organization_id, p_id,
      v_cuenta, v_cuenta_compras,
      v_cuenta_dev_ventas, v_cuenta_gastos, v_cuenta_dev_compras,
      'tax_payable', true
    )
    on conflict on constraint tax_account_mapping_organization_id_organization_tax_id_key
    do update set account_code = excluded.account_code,
                  purchase_account_code = excluded.purchase_account_code,
                  sales_return_account_code = excluded.sales_return_account_code,
                  expense_account_code = excluded.expense_account_code,
                  purchase_return_account_code = excluded.purchase_return_account_code,
                  account_type = excluded.account_type,
                  is_active = true,
                  updated_at = now();
  end if;

  return jsonb_build_object(
    'id', p_id,
    'cuenta', v_cuenta,
    'cuenta_compras', v_cuenta_compras,
    'cuenta_dev_ventas', v_cuenta_dev_ventas,
    'cuenta_gastos', v_cuenta_gastos,
    'cuenta_dev_compras', v_cuenta_dev_compras
  );
end;
$$;

revoke all on function public.fn_impuesto_vincular_cuenta(integer, uuid, text, text, text, text, text) from public, anon;
grant execute on function public.fn_impuesto_vincular_cuenta(integer, uuid, text, text, text, text, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 4. Resolver de cuenta IVA por tarifa y tipo de operación con respaldo seguro
-- -----------------------------------------------------------------------------
create or replace function public.fn_cuenta_iva_transaccion(
  p_organization_id integer,
  p_tarifa numeric,
  p_operacion text default 'venta'
)
returns text
language plpgsql
stable
set search_path to 'public', 'pg_temp'
as $$
declare
  v_tarifa numeric := round(nullif(p_tarifa, 0), 2);
  v_op text := lower(coalesce(btrim(p_operacion), 'venta'));
  v_cta text;
begin
  if p_organization_id is null or v_tarifa is null then
    return null;
  end if;

  select case v_op
           when 'devolucion_venta' then coalesce(nullif(btrim(tam.sales_return_account_code), ''), tam.account_code)
           when 'compra' then coalesce(nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
           when 'gasto' then coalesce(nullif(btrim(tam.expense_account_code), ''), nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
           when 'servicio' then coalesce(nullif(btrim(tam.expense_account_code), ''), nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
           when 'devolucion_compra' then coalesce(nullif(btrim(tam.purchase_return_account_code), ''), nullif(btrim(tam.purchase_account_code), ''), tam.account_code)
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
   order by (tam.organization_tax_id is not null) desc, tam.created_at, tam.id
   limit 1;

  if v_cta is not null and exists (
    select 1 from public.chart_of_accounts c
     where c.organization_id = p_organization_id
       and c.account_code = v_cta
       and coalesce(c.is_active, true)
       and coalesce(c.es_movimiento, true) is true
       and not public.fn_es_cuenta_de_titulo(p_organization_id, c.account_code)
  ) then
    return v_cta;
  end if;

  return public.fn_cuenta_iva_tarifa(
    p_organization_id,
    null,
    case when v_op in ('compra', 'gasto', 'servicio', 'devolucion_compra') then 'purchase' else 'sale' end,
    null,
    v_tarifa,
    case when v_op in ('compra', 'gasto', 'servicio', 'devolucion_compra') then 'descontable' else 'generado' end
  );
end;
$$;

revoke all on function public.fn_cuenta_iva_transaccion(integer, numeric, text) from public, anon;
grant execute on function public.fn_cuenta_iva_transaccion(integer, numeric, text) to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Protección en chart_of_accounts extendida a las 3 nuevas columnas de IVA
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
  if tg_op = 'DELETE' then
    v_accion := 'eliminar';
  elsif tg_op = 'UPDATE' then
    if coalesce(old.is_active, true) is true and coalesce(new.is_active, true) is false then
      v_accion := 'desactivar';
    elsif coalesce(old.es_movimiento, true) is true and coalesce(new.es_movimiento, true) is false then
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
         or m.sales_return_account_code = old.account_code
         or m.expense_account_code = old.account_code
         or m.purchase_return_account_code = old.account_code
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

-- -----------------------------------------------------------------------------
-- 6. Base gravable por cuenta en chart_of_accounts (editable por empresa)
-- -----------------------------------------------------------------------------
alter table public.chart_of_accounts
  add column if not exists requiere_base boolean not null default false,
  add column if not exists tarifa_impuesto numeric(7, 4),
  add column if not exists base_minima_uvt numeric(10, 2);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'chart_of_accounts_tarifa_impuesto_check') then
    alter table public.chart_of_accounts
      add constraint chart_of_accounts_tarifa_impuesto_check
      check (tarifa_impuesto is null or (tarifa_impuesto >= 0 and tarifa_impuesto <= 100));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'chart_of_accounts_base_minima_uvt_check') then
    alter table public.chart_of_accounts
      add constraint chart_of_accounts_base_minima_uvt_check
      check (base_minima_uvt is null or base_minima_uvt >= 0);
  end if;
end $$;

comment on column public.chart_of_accounts.requiere_base is
  'Si es true, exige registrar base_gravable > 0 en journal_lines al publicar asientos sobre esta cuenta.';
comment on column public.chart_of_accounts.tarifa_impuesto is
  'Tarifa porcentual sugerida opcional para calcular el importe desde la base gravable (ej. 19, 5, 4, 0.55).';
comment on column public.chart_of_accounts.base_minima_uvt is
  'Base mínima referencial en UVT para la cuenta (opcional, editable por la empresa).';

-- Backfill idempotente por defecto para auxiliares de movimiento de impuestos y retenciones
update public.chart_of_accounts c
   set requiere_base = true,
       updated_at = now()
 where coalesce(c.is_active, true) is true
   and coalesce(c.es_movimiento, true) is true
   and length(c.account_code) > 4
   and c.requiere_base is false
   and (
     c.account_code like '2408%'
     or c.account_code like '2365%'
     or c.account_code like '2366%'
     or c.account_code like '2367%'
     or c.account_code like '2368%'
     or c.account_code like '1355%'
     or c.account_code like '2495%'
   );

-- -----------------------------------------------------------------------------
-- 7. Asientos manuales: guardar base_gravable y exigirla al contabilizar
--    cuando chart_of_accounts.requiere_base = true (borradores permitidos)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_asiento_manual_crear(
  p_organization_id integer,
  p_branch_id integer,
  p_fecha timestamp with time zone,
  p_memo text,
  p_lineas jsonb,
  p_publicar boolean DEFAULT true,
  p_currency_code text DEFAULT 'COP'::text,
  p_exchange_rate numeric DEFAULT 1,
  p_base_currency_code text DEFAULT 'COP'::text
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_entry_id integer;
  v_linea jsonb;
  v_debe numeric := 0;
  v_haber numeric := 0;
  v_d numeric;
  v_c numeric;
  v_base numeric;
  v_cuenta text;
  v_tasa numeric := coalesce(nullif(p_exchange_rate, 0), 1);
  v_dia date;
  v_nit text;
  v_cc text;
  v_exige record;
  v_requiere_base boolean;
begin
  if v_uid is null then
    raise exception 'SESION_REQUERIDA' using errcode = '42501';
  end if;
  perform public.fn_assert_acceso_org(p_organization_id);
  if not public.fn_tiene_permiso(p_organization_id, 'finance.create') then
    raise exception 'SIN_PERMISO: crear asientos manuales requiere el permiso finance.create' using errcode = '42501';
  end if;
  if p_branch_id is null or not exists (
    select 1 from public.branches b
     where b.id = p_branch_id and b.organization_id = p_organization_id
  ) then
    raise exception 'SUCURSAL_INVALIDA' using errcode = '22023';
  end if;
  if p_fecha is null then
    raise exception 'FECHA_REQUERIDA' using errcode = '22023';
  end if;
  if jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) < 2 then
    raise exception 'LINEAS_INSUFICIENTES: un asiento necesita al menos dos líneas' using errcode = '22023';
  end if;

  for v_linea in select * from jsonb_array_elements(p_lineas) loop
    v_cuenta := v_linea->>'account_code';
    v_d := coalesce((v_linea->>'debit')::numeric, 0);
    v_c := coalesce((v_linea->>'credit')::numeric, 0);
    v_base := nullif(v_linea->>'base_gravable', '')::numeric;
    v_nit := nullif(btrim(v_linea->>'tercero_nit'), '');
    v_cc := nullif(v_linea->>'cost_center_id', '');
    if v_d < 0 or v_c < 0 or (v_d > 0 and v_c > 0) or (v_d = 0 and v_c = 0) then
      raise exception 'LINEA_INVALIDA: cada línea va al débito o al crédito, con importe positivo (cuenta %)', v_cuenta
        using errcode = '22023';
    end if;
    if v_base is not null and v_base < 0 then
      raise exception 'BASE_GRAVABLE_INVALIDA: la base gravable no puede ser negativa (cuenta %)', v_cuenta
        using errcode = '22023';
    end if;
    perform public.fn_exigir_cuenta_movimiento(p_organization_id, v_cuenta);
    select * into v_exige from public.fn_exigencias_cuenta(p_organization_id, v_cuenta);
    select coalesce(c.requiere_base, false)
      into v_requiere_base
      from public.chart_of_accounts c
     where c.organization_id = p_organization_id
       and c.account_code = v_cuenta;

    if p_publicar and public.fn_cuenta_retencion_exige_nit(v_cuenta) and public.fn_tercero_vacio(v_nit) then
      raise exception 'TERCERO_RETENCION_REQUERIDO: la cuenta % (retención) exige el NIT o la cédula del tercero para contabilizar', v_cuenta
        using errcode = '22023';
    end if;
    if p_publicar and coalesce(v_exige.requiere_tercero, false) and v_nit is null and nullif(btrim(v_linea->>'tercero_nombre'), '') is null then
      raise exception 'TERCERO_REQUERIDO: la cuenta % exige el nombre del tercero', v_cuenta
        using errcode = '22023';
    end if;
    if p_publicar and coalesce(v_requiere_base, false) and (v_base is null or v_base <= 0) then
      raise exception 'BASE_GRAVABLE_REQUERIDA: la cuenta % exige registrar la base gravable para contabilizar', v_cuenta
        using errcode = '22023';
    end if;
    if coalesce(v_exige.requiere_centro_costo, false) and v_cc is null then
      v_cc := public.fn_centro_defecto(p_organization_id, p_branch_id)::text;
      if v_cc is null then
        raise warning 'centro_costo_omitido: la cuenta % no tiene centro y la organización no tiene uno activo', v_cuenta;
      end if;
    end if;
    if v_cc is not null and not exists (
      select 1 from public.cost_centers cc
       where cc.id = v_cc::uuid and cc.organization_id = p_organization_id and cc.is_active
    ) then
      raise exception 'CENTRO_INVALIDO: el centro de costo no pertenece a la organización' using errcode = '22023';
    end if;
    v_debe := v_debe + v_d;
    v_haber := v_haber + v_c;
  end loop;

  if round(v_debe, 2) <> round(v_haber, 2) then
    raise exception 'ASIENTO_DESCUADRADO: débitos % y créditos %', v_debe, v_haber using errcode = '22023';
  end if;

  v_dia := (p_fecha at time zone public.fn_timezone_for(p_organization_id, p_branch_id))::date;
  if p_publicar and not public.fn_is_period_open(p_organization_id, v_dia) then
    raise exception 'PERIODO_CERRADO: el periodo del % está cerrado', v_dia using errcode = '22023';
  end if;

  insert into public.journal_entries (
    organization_id, branch_id, entry_date, memo, source, source_id, posted,
    created_by, currency_code, exchange_rate, base_currency_code, fact_key
  ) values (
    p_organization_id, p_branch_id, p_fecha, nullif(trim(p_memo), ''), 'manual', null, p_publicar,
    v_uid, coalesce(p_currency_code, 'COP'), v_tasa, coalesce(p_base_currency_code, 'COP'),
    'manual:' || gen_random_uuid()
  ) returning id into v_entry_id;

  insert into public.journal_lines (
    journal_entry_id, account_code, description, debit, credit,
    organization_id, currency_code, exchange_rate, debit_base, credit_base,
    cost_center_id, tercero_nit, tercero_nombre, base_gravable
  )
  select v_entry_id, l->>'account_code', nullif(l->>'description', ''),
         r.debito, r.credito,
         p_organization_id, coalesce(p_currency_code, 'COP'), v_tasa,
         r.debito_base, r.credito_base,
         r.cost_center_id,
         nullif(btrim(l->>'tercero_nit'), ''),
         nullif(btrim(l->>'tercero_nombre'), ''),
         nullif(l->>'base_gravable', '')::numeric
    from jsonb_array_elements(p_lineas) l
    cross join lateral public.fn_repartir_monto(
      p_organization_id,
      p_branch_id,
      l->>'account_code',
      nullif(l->>'cost_center_id', '')::uuid,
      nullif(l->>'distribucion_id', '')::uuid,
      coalesce((l->>'debit')::numeric, 0),
      coalesce((l->>'credit')::numeric, 0),
      coalesce((l->>'debit')::numeric, 0) * v_tasa,
      coalesce((l->>'credit')::numeric, 0) * v_tasa
    ) r;

  return v_entry_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.fn_asiento_manual_publicar(p_entry_id integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_je public.journal_entries%rowtype;
  v_d numeric;
  v_c numeric;
  v_num integer;
  v_pref text;
  v_cuenta text;
begin
  select * into v_je from public.journal_entries where id = p_entry_id for update;
  if not found then
    raise exception 'ASIENTO_INEXISTENTE' using errcode = 'P0002';
  end if;
  perform public.fn_assert_acceso_org(v_je.organization_id);
  if not public.fn_tiene_permiso(v_je.organization_id, 'finance.create') then
    raise exception 'SIN_PERMISO' using errcode = '42501';
  end if;
  if v_je.source is distinct from 'manual' then
    raise exception 'NO_ES_MANUAL' using errcode = '22023';
  end if;
  if coalesce(v_je.posted, false) then
    return;
  end if;
  select sum(debit), sum(credit) into v_d, v_c from public.journal_lines where journal_entry_id = p_entry_id;
  if coalesce(v_d, 0) = 0 or round(v_d, 2) <> round(v_c, 2) then
    raise exception 'ASIENTO_DESCUADRADO' using errcode = '22023';
  end if;
  if not public.fn_is_period_open(
    v_je.organization_id,
    (v_je.entry_date at time zone public.fn_timezone_for(v_je.organization_id, v_je.branch_id))::date
  ) then
    raise exception 'PERIODO_CERRADO' using errcode = '22023';
  end if;

  select l.account_code into v_cuenta
    from public.journal_lines l
   where l.journal_entry_id = p_entry_id
     and public.fn_cuenta_retencion_exige_nit(l.account_code)
     and public.fn_tercero_vacio(l.tercero_nit)
   limit 1;
  if v_cuenta is not null then
    raise exception 'TERCERO_RETENCION_REQUERIDO: la cuenta % (retención) exige el NIT o la cédula del tercero para contabilizar', v_cuenta
      using errcode = '22023';
  end if;

  select l.account_code into v_cuenta
    from public.journal_lines l
    cross join lateral public.fn_exigencias_cuenta(v_je.organization_id, l.account_code) x
   where l.journal_entry_id = p_entry_id
     and coalesce(x.requiere_tercero, false)
     and nullif(btrim(l.tercero_nit), '') is null
     and nullif(btrim(l.tercero_nombre), '') is null
   limit 1;
  if v_cuenta is not null then
    raise exception 'TERCERO_REQUERIDO: la cuenta % exige el tercero para contabilizar', v_cuenta
      using errcode = '22023';
  end if;

  select l.account_code into v_cuenta
    from public.journal_lines l
    join public.chart_of_accounts c
      on c.organization_id = v_je.organization_id
     and c.account_code = l.account_code
   where l.journal_entry_id = p_entry_id
     and coalesce(c.requiere_base, false) is true
     and (l.base_gravable is null or l.base_gravable <= 0)
   limit 1;
  if v_cuenta is not null then
    raise exception 'BASE_GRAVABLE_REQUERIDA: la cuenta % exige registrar la base gravable para contabilizar', v_cuenta
      using errcode = '22023';
  end if;

  if v_je.comprobante_numero is null then
    select c.numero, c.prefijo into v_num, v_pref
      from public.fn_tomar_consecutivo_comprobante(v_je.organization_id, 'nota_contable', 'NA') c;
  end if;

  update public.journal_entries
     set posted = true,
         comprobante_tipo = coalesce(comprobante_tipo, 'nota_contable'),
         comprobante_prefijo = coalesce(comprobante_prefijo, v_pref),
         comprobante_numero = coalesce(comprobante_numero, v_num),
         updated_at = now()
   where id = p_entry_id;
end;
$function$;

-- -----------------------------------------------------------------------------
-- 8. UVT 2026 ($52.374) y bases mínimas en UVT vigentes 2026 por defecto
--    (siempre editables por empresa; nunca sobrescribe min_base_uvt existentes)
-- -----------------------------------------------------------------------------
insert into public.fiscal_uvt (country_code, year, value, norma)
values ('COL', 2026, 52374, 'Resolución DIAN 000238 de 2025')
on conflict (country_code, year) do update
  set value = excluded.value,
      norma = excluded.norma;

-- Backfill seguro de min_base_uvt 2026 solo cuando min_base_uvt IS NULL
update public.organization_taxes ot
   set min_base_uvt = case
         when (ot.name ilike '%reteiva%' or ot.name ilike '%rete%iva%')
              and ot.name ilike '%serv%' then 2
         when (ot.name ilike '%reteiva%' or ot.name ilike '%rete%iva%') then 10
         when ot.name ilike '%agr%' then 70
         when ot.name ilike '%honorario%'
              or ot.name ilike '%comisi%'
              or ot.name ilike '%software%'
              or ot.name ilike '%licenc%' then 0
         when ot.name ilike '%arrend%' and ot.name ilike '%mueble%' and ot.name not ilike '%inmueble%' then 0
         when ot.name ilike '%arrend%' then 10
         when ot.name ilike '%serv%'
              or ot.name ilike '%hotel%'
              or ot.name ilike '%restaur%'
              or ot.name ilike '%transporte%carga%' then 2
         when ot.name ilike '%compra%' then 10
         else ot.min_base_uvt
       end,
       updated_at = now()
 where ot.kind = 'withholding'
   and ot.min_base_uvt is null;
