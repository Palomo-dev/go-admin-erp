-- ============================================================================
-- Reversión de 20261206150000_feed_meta_seleccion_productos.sql
--
-- Borra la tabla de marcas del feed de Meta. El feed vuelve a salir con todos
-- los productos que cumplen las reglas (el código cae solo al modo por defecto
-- si la tabla no existe). No toca productos, tienda web ni pedidos.
--
-- Opcional (comentado): quitar la clave del modo en organization_preferences.
-- No hace falta: sin la tabla, el código ignora el modo guardado.
-- ============================================================================

drop policy if exists product_feed_selections_gestores_escriben on public.product_feed_selections;
drop policy if exists product_feed_selections_miembros_leen on public.product_feed_selections;
drop table if exists public.product_feed_selections;

-- update public.organization_preferences
--    set settings = settings - 'facebook_feed_seleccion_modo'
--  where settings ? 'facebook_feed_seleccion_modo';
