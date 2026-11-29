-- Reversión de 20261129110000_website_redirects.sql.
-- ADVERTENCIA: borra la tabla y con ella las redirecciones configuradas por las
-- organizaciones (no se restauran). El sitio sigue funcionando: sin la tabla no
-- redirige y muestra el 404 de la tienda.

set lock_timeout = '5s';

drop trigger if exists website_redirects_validar on public.website_redirects;
drop table if exists public.website_redirects;
drop function if exists public.trg_website_redirects_validar();
