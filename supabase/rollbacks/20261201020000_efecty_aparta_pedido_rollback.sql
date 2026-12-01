-- Rollback de 20261201020000_efecty_aparta_pedido.sql
--
-- Deshace: aviso de pago de pedido vencido, apartado por código Efecty y plazo con payment_hold_until.
-- OJO: borra web_orders.payment_hold_until. Los pedidos apartados por un código Efecty vuelven al
-- plazo de siempre y el siguiente cron los vence si ya pasó (la fecha del apartado no se recupera).
-- Antes de aplicar la tienda tiene que dejar de llamar a fn_web_order_apartar_por_codigo (la ruta
-- lo tolera: si la función no existe, sigue sin apartar).

drop trigger if exists trg_web_orders_aviso_pago_vencido on public.web_orders;
drop function if exists public.fn_web_order_aviso_pago_vencido();
drop function if exists public.fn_web_order_apartar_por_codigo(integer, uuid, timestamptz);

-- La definición anterior (sin payment_hold_until). Antes de borrar la columna: la función la nombra.
create or replace function public.fn_web_order_vence_pago_en(p_order web_orders, p_por_defecto integer)
 returns timestamp with time zone
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select case
           -- Contraentrega con anticipo pendiente: vence a la hora límite del anticipo.
           when p_order.advance_status = 'pending' and p_order.advance_due_at is not null
             then p_order.advance_due_at
           else p_order.created_at + make_interval(
                  mins => public.fn_web_order_plazo_minutos(p_order.organization_id, p_order.payment_method, p_por_defecto)
                )
         end;
$function$;

alter table public.web_orders drop column if exists payment_hold_until;
