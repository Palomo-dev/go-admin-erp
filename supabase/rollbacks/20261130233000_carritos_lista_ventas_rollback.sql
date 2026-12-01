-- Reversión de 20261130233000_carritos_lista_ventas.sql (Ventas › Carritos).
-- La página deja de cargar (usa fn_carritos_listar); la tienda sigue guardando carritos igual.
drop function if exists public.fn_carritos_listar(integer, text[], text[], timestamptz, timestamptz, integer, boolean, text, integer, integer);
drop trigger if exists trg_carts_marcar_abandonado on public.carts;
drop function if exists public.fn_carts_marcar_abandonado();
alter table public.carts drop column if exists abandoned_at;
