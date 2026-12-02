-- Módulos por tipo de organización (decisión del dueño, 2026-12-01).
--
-- Al crear una organización con `type_id`, quedan activos los módulos básicos
-- (`modules.is_core`) MÁS los de su tipo, sin importar el plan. La lista vive en
-- la tabla `organization_type_modules`, no en el código.
--
-- Reglas:
-- 1. Insert de la organización: básicos + los del tipo (is_active true).
-- 2. Cambio real de `type_id`: solo se SUMAN los del tipo nuevo que falten. Una
--    fila que ya existe (aunque esté apagada) no se toca: ON CONFLICT DO NOTHING.
--    Nunca se apaga nada. Otros UPDATE de la organización no hacen nada.
-- 3. Los módulos del tipo NO cuentan contra el cupo del plan y se pueden
--    encender aunque el plan no tenga cupo. Punto único de verdad:
--    `fn_modulos_del_tipo(org)`; lo usan `validate_module_activation` (la que
--    hace cumplir el cupo), `validate_module_limit`, `get_module_usage` y, desde
--    la app, `moduleManagementService.getTypeModules`.
-- 4. El cliente los puede apagar igual que hoy.
-- 5. Organizaciones existentes: sin backfill.

-- ─── 1. Catálogo ──────────────────────────────────────────────────────────
create table if not exists public.organization_type_modules (
  type_id     integer     not null references public.organization_types(id) on delete cascade,
  module_code text        not null references public.modules(code) on update cascade on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (type_id, module_code)
);

comment on table public.organization_type_modules is
  'Módulos que se activan por defecto según el tipo de organización (además de los básicos). No cuentan contra el cupo del plan. Se aplican al crear la organización y al cambiar su type_id (solo suman).';

create index if not exists organization_type_modules_module_code_idx
  on public.organization_type_modules (module_code);

alter table public.organization_type_modules enable row level security;

revoke all on table public.organization_type_modules from public, anon, authenticated;
grant select, insert, update, delete on table public.organization_type_modules to authenticated;
grant all on table public.organization_type_modules to service_role;

drop policy if exists organization_type_modules_select_authenticated on public.organization_type_modules;
create policy organization_type_modules_select_authenticated
  on public.organization_type_modules for select to authenticated
  using (true);

drop policy if exists organization_type_modules_all_for_superadmins on public.organization_type_modules;
create policy organization_type_modules_all_for_superadmins
  on public.organization_type_modules for all to authenticated
  using ((select public.fn_is_platform_admin()))
  with check ((select public.fn_is_platform_admin()));

-- Siembra (por nombre del tipo, no por id). `integrations` va en todos.
insert into public.organization_type_modules (type_id, module_code)
select t.id, v.module_code
from (values
  ('retail',     'pos'), ('retail',     'inventory'), ('retail',     'finance'), ('retail',     'reports'), ('retail',     'integrations'),
  ('restaurant', 'pos'), ('restaurant', 'inventory'), ('restaurant', 'finance'), ('restaurant', 'reports'), ('restaurant', 'integrations'),
  ('hotel',      'pms_hotel'), ('hotel', 'pos'), ('hotel', 'finance'), ('hotel', 'reports'), ('hotel', 'integrations'),
  ('services',   'crm'), ('services', 'calendar'), ('services', 'pos'), ('services', 'finance'), ('services', 'reports'), ('services', 'integrations'),
  ('gym',        'memberships'), ('gym', 'pos'), ('gym', 'finance'), ('gym', 'reports'), ('gym', 'integrations'),
  ('transport',  'transport'), ('transport', 'logistica'), ('transport', 'finance'), ('transport', 'reports'), ('transport', 'integrations'),
  ('parking',    'parking'), ('parking', 'pos'), ('parking', 'finance'), ('parking', 'reports'), ('parking', 'integrations')
) as v(type_name, module_code)
join public.organization_types t on t.name = v.type_name
join public.modules m on m.code = v.module_code
on conflict (type_id, module_code) do nothing;

-- ─── 2. Punto único de verdad: módulos del tipo de una organización ───────
-- SECURITY INVOKER a propósito: con la sesión de un usuario, RLS de
-- `organizations` solo deja ver las suyas (otra organización → '{}').
create or replace function public.fn_modulos_del_tipo(p_organization_id integer)
returns text[]
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(otm.module_code order by otm.module_code), '{}'::text[])
  from public.organizations o
  join public.organization_type_modules otm on otm.type_id = o.type_id
  where o.id = p_organization_id;
$$;

comment on function public.fn_modulos_del_tipo(integer) is
  'Módulos del tipo de la organización (organization_type_modules). No cuentan contra el cupo del plan. Única definición de la regla.';

revoke all on function public.fn_modulos_del_tipo(integer) from public, anon;
grant execute on function public.fn_modulos_del_tipo(integer) to authenticated, service_role;

-- ─── 3. Alta y cambio de tipo: se amplía la función existente ─────────────
create or replace function public.assign_core_modules_to_organization()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
BEGIN
  -- Al crear la organización: todos los módulos core activos.
  IF TG_OP = 'INSERT' THEN
    INSERT INTO organization_modules (organization_id, module_code, is_active, enabled_at)
    SELECT NEW.id, m.code, true, NOW()
    FROM modules m
    WHERE m.is_core = true
      AND m.is_active = true
    ON CONFLICT (organization_id, module_code) DO NOTHING;
  END IF;

  -- Al crear o al cambiar de tipo: los módulos del tipo que falten. Una fila que
  -- ya existe (también apagada a propósito) se deja como está: solo se suma.
  IF NEW.type_id IS NOT NULL THEN
    INSERT INTO organization_modules (organization_id, module_code, is_active, enabled_at)
    SELECT NEW.id, otm.module_code, true, NOW()
    FROM organization_type_modules otm
    JOIN modules m ON m.code = otm.module_code
    WHERE otm.type_id = NEW.type_id
      AND m.is_active = true
    ON CONFLICT (organization_id, module_code) DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

revoke all on function public.assign_core_modules_to_organization() from public, anon;

drop trigger if exists trigger_assign_type_modules on public.organizations;
create trigger trigger_assign_type_modules
  after update of type_id on public.organizations
  for each row
  when (old.type_id is distinct from new.type_id)
  execute function public.assign_core_modules_to_organization();

-- ─── 4. Cupo del plan: los del tipo no cuentan ────────────────────────────
CREATE OR REPLACE FUNCTION public.validate_module_activation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  org_plan_limit INTEGER;
  current_paid_modules INTEGER;
  is_module_core BOOLEAN;
  core_modules_count INTEGER;
  modulos_del_tipo TEXT[];
BEGIN
  -- Solo validar en INSERT o UPDATE que active un módulo
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND NEW.is_active = true AND (OLD.is_active IS NULL OR OLD.is_active = false)) THEN

    -- Alias gym -> memberships (20260929000200): con «gym» activo es un cambio de nombre, no un módulo nuevo.
    IF NEW.module_code = 'memberships' AND EXISTS (
         SELECT 1 FROM organization_modules g
          WHERE g.organization_id = NEW.organization_id AND g.module_code = 'gym' AND g.is_active) THEN
      IF NEW.enabled_at IS NULL THEN
        NEW.enabled_at := NOW();
      END IF;
      RETURN NEW;
    END IF;

    -- Verificar si el módulo es core
    SELECT is_core INTO is_module_core
    FROM modules
    WHERE code = NEW.module_code;

    -- Si es core, permitir siempre
    IF is_module_core THEN
      -- Asegurar que enabled_at esté establecido
      IF NEW.enabled_at IS NULL THEN
        NEW.enabled_at := NOW();
      END IF;
      RETURN NEW;
    END IF;

    -- Módulos del tipo de la organización (20261201070000): se permiten sin
    -- importar el plan y no cuentan contra su cupo.
    modulos_del_tipo := public.fn_modulos_del_tipo(NEW.organization_id);
    IF NEW.module_code = ANY (modulos_del_tipo) THEN
      IF NEW.enabled_at IS NULL THEN
        NEW.enabled_at := NOW();
      END IF;
      RETURN NEW;
    END IF;

    -- Obtener límite del plan (filtrar por suscripción activa o en trial)
    SELECT p.max_modules INTO org_plan_limit
    FROM subscriptions s
    JOIN plans p ON s.plan_id = p.id
    WHERE s.organization_id = NEW.organization_id
      AND s.status IN ('active', 'trialing')
    ORDER BY s.created_at DESC
    LIMIT 1;

    -- Si no hay límite definido (NULL = ilimitado), permitir
    IF org_plan_limit IS NULL THEN
      IF NEW.enabled_at IS NULL THEN
        NEW.enabled_at := NOW();
      END IF;
      RETURN NEW;
    END IF;

    -- Contar módulos core DINÁMICAMENTE en vez de hardcodear
    SELECT COUNT(*) INTO core_modules_count
    FROM modules
    WHERE is_core = true AND is_active = true;

    -- Calcular módulos pagados permitidos (total - core)
    org_plan_limit := org_plan_limit - core_modules_count;

    -- Asegurar que no sea negativo
    IF org_plan_limit < 0 THEN
      org_plan_limit := 0;
    END IF;

    -- Contar módulos pagados activos actuales (sin los del tipo)
    SELECT COUNT(*) INTO current_paid_modules
    FROM organization_modules om
    JOIN modules m ON om.module_code = m.code
    WHERE om.organization_id = NEW.organization_id
    AND om.is_active = true
    AND m.is_core = false
    AND m.is_active = true -- alias gym -> memberships (20260929000200): el código viejo no cuenta dos veces
    AND om.module_code <> ALL (modulos_del_tipo) -- 20261201070000: los del tipo no cuentan
    AND (TG_OP = 'INSERT' OR om.module_code != NEW.module_code); -- Excluir el módulo actual en UPDATE

    -- Validar límite
    IF current_paid_modules >= org_plan_limit THEN
      RAISE EXCEPTION 'Cannot activate module %. Organization has reached the limit of % paid modules allowed by their plan.',
        NEW.module_code, org_plan_limit;
    END IF;

    -- Asegurar que enabled_at esté establecido
    IF NEW.enabled_at IS NULL THEN
      NEW.enabled_at := NOW();
    END IF;
  END IF;

  -- Si se está desactivando, establecer disabled_at
  IF TG_OP = 'UPDATE' AND NEW.is_active = false AND OLD.is_active = true THEN
    NEW.disabled_at := NOW();
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_module_limit(org_id integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  max_allowed INTEGER;
  current_count INTEGER;
BEGIN
  perform public.fn_assert_acceso_org(org_id::integer);
  -- Obtener límite del plan actual
  SELECT p.max_modules INTO max_allowed
  FROM subscriptions s
  JOIN plans p ON s.plan_id = p.id
  WHERE s.organization_id = org_id
    AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;

  -- Si no se encontró plan o es NULL (ilimitado), permitir
  IF max_allowed IS NULL THEN
    RETURN true;
  END IF;

  -- Contar módulos activos actuales (los del tipo no cuentan, 20261201070000)
  SELECT COUNT(*) INTO current_count
  FROM organization_modules
  WHERE organization_id = org_id
    AND is_active = true
    AND module_code <> ALL (public.fn_modulos_del_tipo(org_id));

  -- Retornar si aún hay espacio
  RETURN current_count < max_allowed;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_module_usage(org_id integer)
 RETURNS TABLE(current_modules integer, max_modules integer, remaining_modules integer, is_unlimited boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  usados INTEGER;
BEGIN
  perform public.fn_assert_acceso_org(org_id::integer);
  -- Los módulos del tipo de la organización no cuentan (20261201070000).
  SELECT COUNT(*)::INTEGER INTO usados
  FROM organization_modules
  WHERE organization_id = org_id
    AND is_active = true
    AND module_code <> ALL (public.fn_modulos_del_tipo(org_id));

  RETURN QUERY
  SELECT
    usados as current_modules,
    p.max_modules,
    CASE
      WHEN p.max_modules IS NULL THEN NULL
      ELSE p.max_modules - usados
    END as remaining_modules,
    (p.max_modules IS NULL) as is_unlimited
  FROM subscriptions s
  JOIN plans p ON s.plan_id = p.id
  WHERE s.organization_id = org_id
    AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;
END;
$function$;
