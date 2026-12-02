-- Rollback de 20261201070000_modulos_por_tipo_de_organizacion.
--
-- Restaura las cuatro funciones como estaban, quita el trigger de cambio de
-- tipo, la función fn_modulos_del_tipo y la tabla organization_type_modules.
--
-- OJO: NO revierte datos. Las filas de organization_modules que se crearon
-- por el tipo (organizaciones nuevas o cambios de type_id hechos mientras la
-- migración estuvo aplicada) se quedan como están: son módulos encendidos que
-- el cliente ya ve. Si hay que quitarlos, es una decisión aparte, caso por caso.

drop trigger if exists trigger_assign_type_modules on public.organizations;

CREATE OR REPLACE FUNCTION public.assign_core_modules_to_organization()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Insertar todos los módulos core activos para la nueva organización
  INSERT INTO organization_modules (organization_id, module_code, is_active, enabled_at)
  SELECT NEW.id, m.code, true, NOW()
  FROM modules m
  WHERE m.is_core = true
    AND m.is_active = true
  ON CONFLICT (organization_id, module_code) DO NOTHING;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.validate_module_activation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  org_plan_limit INTEGER;
  current_paid_modules INTEGER;
  is_module_core BOOLEAN;
  core_modules_count INTEGER;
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

    -- Contar módulos pagados activos actuales
    SELECT COUNT(*) INTO current_paid_modules
    FROM organization_modules om
    JOIN modules m ON om.module_code = m.code
    WHERE om.organization_id = NEW.organization_id
    AND om.is_active = true
    AND m.is_core = false
    AND m.is_active = true -- alias gym -> memberships (20260929000200): el código viejo no cuenta dos veces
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

  -- Contar módulos activos actuales
  SELECT COUNT(*) INTO current_count
  FROM organization_modules
  WHERE organization_id = org_id
    AND is_active = true;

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
BEGIN
  perform public.fn_assert_acceso_org(org_id::integer);
  RETURN QUERY
  SELECT
    (SELECT COUNT(*)::INTEGER
     FROM organization_modules
     WHERE organization_id = org_id AND is_active = true
    ) as current_modules,
    p.max_modules,
    CASE
      WHEN p.max_modules IS NULL THEN NULL
      ELSE p.max_modules - (SELECT COUNT(*)::INTEGER
                            FROM organization_modules
                            WHERE organization_id = org_id AND is_active = true)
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

drop function if exists public.fn_modulos_del_tipo(integer);
drop table if exists public.organization_type_modules;
