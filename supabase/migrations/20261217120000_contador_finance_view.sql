-- SG-57: el cargo CONTADOR nace también con `finance.view`.
--
-- `fn_conceder_permisos_contador` (última versión en
-- 20261022144327_permisos_cierre_contable.sql) entrega al cargo CONTADOR
-- `accounting.reverse`, `finance.create` y los cuatro permisos de cierre, pero
-- no `finance.view`. Sin él, un contador con un rol que tampoco lo tenga no
-- puede leer pantallas de Contabilidad: `fn_plan_saldos` y
-- `fn_salud_contable` responden 42501 SIN_PERMISO.
--
-- Esta migración solo redefine la función con la misma firma, lenguaje,
-- SECURITY DEFINER, search_path y `on conflict do nothing`, agregando
-- `finance.view`. El disparador `trg_job_positions_permisos_por_defecto`
-- (20260923223116) sigue llamándola al crear un cargo CONTADOR, así que toda
-- organización o cargo Contador nuevo nace con el permiso.
--
-- No toca los cargos CONTADOR existentes: el permiso de los ya creados se
-- entrega aparte, con respaldo, y solo con autorización.
--
-- PENDIENTE: no aplicar en producción sin el OK de Juan.

create or replace function public.fn_conceder_permisos_contador(p_job_position_id uuid)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.job_position_permissions (job_position_id, permission_id, allowed)
  select p_job_position_id, p.id, true
    from public.permissions p
   where p.code in (
     'finance.view',
     'accounting.reverse',
     'finance.create',
     'accounting.period.close',
     'accounting.period.reopen',
     'accounting.fiscal_year.close',
     'accounting.fiscal_year.reopen'
   )
  on conflict (job_position_id, permission_id) do nothing;
$$;

revoke all on function public.fn_conceder_permisos_contador(uuid) from public, anon, authenticated;
