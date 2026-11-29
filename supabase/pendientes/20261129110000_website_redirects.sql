-- ============================================================================
-- Sitio web · redirecciones de URLs viejas de la tienda (website_redirects)
--
-- Problema: al desactivar una categoría (sin borrarla), su URL /categorias/<slug>
-- dejaba de existir y la tienda mostraba el 404 genérico de Next en inglés. El
-- sitio (goadmin-websites) ya pinta el 404 de la tienda en español; con esta tabla
-- además puede responder una redirección permanente a una URL vigente cuando la
-- organización la configura en el ERP (Inventario › Categorías › detalle).
--
-- PENDIENTE: NO aplicada. Requiere el OK de Juan. Reversión en
-- 20261129110000_website_redirects_rollback.sql (misma carpeta).
--
-- Aditiva: tabla nueva. No toca filas existentes ni otras tablas. No crea filas.
-- - Lectura del sitio: service role (salta RLS). Sin acceso para anon.
-- - ERP (authenticated): miembros activos leen; escriben quienes editan el sitio
--   (website.sites.edit / organization_settings) o el catálogo (los mismos que
--   pueden desactivar la categoría, fn_categorias_puede_editar).
-- - Sin fila, o sin esta tabla: el sitio no redirige y muestra el 404 de la tienda.
-- ============================================================================

set lock_timeout = '5s';

create table if not exists public.website_redirects (
  id uuid primary key default gen_random_uuid(),
  organization_id integer not null references public.organizations(id) on delete cascade,
  -- NULL = todas las sedes; con valor, solo esa sede (gana a la general).
  branch_id integer references public.branches(id) on delete cascade,
  -- Ruta del sitio sin host ni prefijo de sede: '/categorias/slug-viejo'.
  from_path text not null,
  -- Ruta interna de la misma tienda: '/categorias/slug-nuevo' (nunca otro host).
  to_path text not null,
  is_active boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint website_redirects_from_path_check check (
    from_path ~ '^/[^/\\]' or from_path = '/'
  ),
  constraint website_redirects_from_path_largo check (char_length(from_path) <= 512),
  constraint website_redirects_to_path_check check (
    (to_path ~ '^/[^/\\]' or to_path = '/') and to_path !~ '\s' and char_length(to_path) <= 1024
  ),
  constraint website_redirects_sin_bucle check (
    regexp_replace(split_part(to_path, '?', 1), '/+$', '') is distinct from regexp_replace(from_path, '/+$', '')
  ),
  constraint website_redirects_unica unique nulls not distinct (organization_id, branch_id, from_path)
);

comment on table public.website_redirects is
  'Redirecciones permanentes del sitio público por organización (y opcionalmente por sede): from_path (URL vieja, sin host ni prefijo de sede) → to_path (ruta interna vigente). Las edita el ERP; el sitio solo las lee. Sin fila, el sitio muestra su 404.';

create index if not exists idx_website_redirects_busqueda
  on public.website_redirects (organization_id, from_path)
  where is_active;

-- La sede, si viene, es de la misma organización; from_path normalizado (sin '/' final).
create or replace function public.trg_website_redirects_validar()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.from_path := case when new.from_path = '/' then '/' else regexp_replace(trim(new.from_path), '/+$', '') end;
  new.to_path := trim(new.to_path);
  if new.branch_id is not null and not exists (
    select 1 from public.branches b where b.id = new.branch_id and b.organization_id = new.organization_id
  ) then
    raise exception 'La sede no pertenece a la organización' using errcode = '23503';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.trg_website_redirects_validar() from public, anon, authenticated;

drop trigger if exists website_redirects_validar on public.website_redirects;
create trigger website_redirects_validar
  before insert or update on public.website_redirects
  for each row execute function public.trg_website_redirects_validar();

alter table public.website_redirects enable row level security;

drop policy if exists website_redirects_miembros_select on public.website_redirects;
create policy website_redirects_miembros_select on public.website_redirects
  for select to authenticated
  using (exists (
    select 1 from public.organization_members om
    where om.organization_id = website_redirects.organization_id
      and om.user_id = (select auth.uid())
      and om.is_active
  ));

drop policy if exists website_redirects_editores_insert on public.website_redirects;
create policy website_redirects_editores_insert on public.website_redirects
  for insert to authenticated
  with check (
    public.fn_website_tiene_permiso(organization_id, 'website.sites.edit')
    or public.fn_categorias_puede_editar(organization_id)
  );

drop policy if exists website_redirects_editores_update on public.website_redirects;
create policy website_redirects_editores_update on public.website_redirects
  for update to authenticated
  using (
    public.fn_website_tiene_permiso(organization_id, 'website.sites.edit')
    or public.fn_categorias_puede_editar(organization_id)
  )
  with check (
    public.fn_website_tiene_permiso(organization_id, 'website.sites.edit')
    or public.fn_categorias_puede_editar(organization_id)
  );

drop policy if exists website_redirects_editores_delete on public.website_redirects;
create policy website_redirects_editores_delete on public.website_redirects
  for delete to authenticated
  using (
    public.fn_website_tiene_permiso(organization_id, 'website.sites.edit')
    or public.fn_categorias_puede_editar(organization_id)
  );

revoke all on public.website_redirects from anon, authenticated;
grant select, insert, update, delete on public.website_redirects to authenticated;
grant all on public.website_redirects to service_role;

-- Verificación (dentro de begin; … rollback; antes de aplicar):
--   select count(*) from public.website_redirects;                       -- 0
--   select policyname from pg_policies where tablename = 'website_redirects';  -- 4 políticas
--   select has_table_privilege('anon', 'public.website_redirects', 'select');  -- false
