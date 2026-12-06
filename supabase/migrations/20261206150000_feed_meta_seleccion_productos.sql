-- ============================================================================
-- Meta y canales · qué productos entran al feed de Meta (product_feed_selections)
--
-- Problema: la única forma de sacar un producto del feed de Commerce Manager era
-- ponerlo inactivo, y eso también lo saca de la tienda web (se pierde el
-- seguimiento de pedidos y pagos en curso). Con esta tabla cada organización
-- marca qué productos entran o no al feed, sin tocar el producto.
--
-- APLICADA en producción el 6-dic-2026 con el OK de Juan (versión 20261206214620,
-- feed_meta_seleccion_productos). Antes se probó migración + reversión + migración
-- en un bloque que terminó en excepción (todo revertido). Reversión en
-- supabase/rollbacks/20261206150000_feed_meta_seleccion_productos_rollback.sql.
-- Si la tabla no existiera (otro entorno), el ERP funciona igual que antes: el feed sale con
-- «Todos menos los excluidos» y sin marcas (el de siempre), y la pantalla avisa
-- que la selección todavía no está activa.
--
-- Aditiva: tabla nueva. No toca filas existentes ni otras tablas. No crea filas.
--
-- Diseño:
-- - Una fila por (organización, canal, modo, producto) con `included` true/false.
--   Cada modo («todos_menos_excluidos» / «solo_seleccionados») tiene su propia
--   lista: desmarcar en uno no cambia el otro.
-- - Sin fila = la marca del ancestro más cercano o, si no hay, la del modo.
-- - El modo vigente de la organización vive en organization_preferences.settings
--   (`facebook_feed_seleccion_modo`), junto al token y la moneda del feed.
-- - Pensada para miles de productos por organización: índice único por la clave
--   (sirve a la lectura del feed, que filtra organización + canal + modo) e índice
--   por product_id para el borrado en cascada.
-- - El feed (público por token) y el ERP leen/escriben con service role, siempre
--   filtrando por la organización de la sesión o del token.
-- - ERP (authenticated): miembros activos leen; escriben quienes gestionan el feed
--   (super admin, rol 1-2 o permiso integrations.edit / inventory.edit /
--   inventory_management / product_management), y el producto debe ser de la
--   MISMA organización. Sin acceso para anon.
-- ============================================================================

create table if not exists public.product_feed_selections (
  id bigint generated always as identity primary key,
  organization_id integer not null references public.organizations(id) on delete cascade,
  product_id integer not null references public.products(id) on delete cascade,
  channel text not null default 'meta' check (channel in ('meta')),
  mode text not null check (mode in ('todos_menos_excluidos', 'solo_seleccionados')),
  included boolean not null,
  updated_by uuid null references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_feed_selections_unica unique (organization_id, channel, mode, product_id)
);

comment on table public.product_feed_selections is
  'Qué productos entran al feed de Meta por organización y modo. Solo afecta al feed: no cambia el producto, su estado ni la tienda web.';

create index if not exists product_feed_selections_product_idx on public.product_feed_selections (product_id);
create index if not exists product_feed_selections_updated_by_idx on public.product_feed_selections (updated_by) where updated_by is not null;

alter table public.product_feed_selections enable row level security;

revoke all on public.product_feed_selections from anon;
grant select, insert, update, delete on public.product_feed_selections to authenticated;
grant all on public.product_feed_selections to service_role;

drop policy if exists product_feed_selections_miembros_leen on public.product_feed_selections;
create policy product_feed_selections_miembros_leen on public.product_feed_selections for select to authenticated
  using (organization_id in (select om.organization_id from public.organization_members om
                             where om.user_id = (select auth.uid()) and om.is_active = true));

drop policy if exists product_feed_selections_gestores_escriben on public.product_feed_selections;
create policy product_feed_selections_gestores_escriben on public.product_feed_selections for all to authenticated
  using (organization_id in (select om.organization_id from public.organization_members om
                             where om.user_id = (select auth.uid()) and om.is_active = true
                               and (om.is_super_admin = true or om.role_id = any (array[1, 2])
                                    or public.check_user_permission((select auth.uid()), om.organization_id, 'integrations.edit')
                                    or public.check_user_permission((select auth.uid()), om.organization_id, 'inventory.edit')
                                    or public.check_user_permission((select auth.uid()), om.organization_id, 'inventory_management')
                                    or public.check_user_permission((select auth.uid()), om.organization_id, 'product_management'))))
  with check (organization_id in (select om.organization_id from public.organization_members om
                                  where om.user_id = (select auth.uid()) and om.is_active = true
                                    and (om.is_super_admin = true or om.role_id = any (array[1, 2])
                                         or public.check_user_permission((select auth.uid()), om.organization_id, 'integrations.edit')
                                         or public.check_user_permission((select auth.uid()), om.organization_id, 'inventory.edit')
                                         or public.check_user_permission((select auth.uid()), om.organization_id, 'inventory_management')
                                         or public.check_user_permission((select auth.uid()), om.organization_id, 'product_management')))
              and exists (select 1 from public.products p
                          where p.id = product_feed_selections.product_id
                            and p.organization_id = product_feed_selections.organization_id));
