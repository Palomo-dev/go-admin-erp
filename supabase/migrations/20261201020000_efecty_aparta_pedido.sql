-- Efecty de Mercado Pago: el pedido dura lo mismo que su código (decisión del dueño 2026-11-30, opción B).
--
-- Antes: un pedido web pendiente vencía a los 30 min (`expire_pending_web_orders`) y liberaba el stock,
-- aunque el comprador tuviera un código Efecty válido por varios días. Si pagaba después, el webhook
-- revivía el pedido como pagado con el stock ya liberado.
--
-- Ahora:
-- 1. `web_orders.payment_hold_until` (NULL-able, sin default): hasta cuándo el pedido sigue apartado
--    por un pago pendiente con vencimiento propio (el código Efecty). NULL = el plazo de siempre.
-- 2. `fn_web_order_vence_pago_en` toma el mayor entre el plazo de siempre y `payment_hold_until`. La
--    usan el cron (`expire_pending_web_orders`) y el resumen del ERP (`fn_web_orders_resumen_pago`):
--    el pedido no vence y su reserva de stock sigue activa hasta entonces.
-- 3. `fn_web_order_apartar_por_codigo` (solo service_role, la llama la tienda): con la fecha del código
--    aparta el pedido hasta esa fecha + 1 h (por si el aviso de Mercado Pago llega tarde); sin fecha
--    (el comprador eligió otro medio y el Efecty se canceló) vuelve al plazo normal, contado desde ese
--    momento si el original ya pasó (para no vencer el pedido mientras paga con el otro medio).
-- 4. Aviso en la campana cuando llega un pago (cualquier pasarela) de un pedido cuyo stock ya se
--    liberó: «Pago recibido de un pedido vencido: revisa el stock». No cambia cómo se marca pagado.

alter table public.web_orders
  add column if not exists payment_hold_until timestamptz;

comment on column public.web_orders.payment_hold_until is
  'Hasta cuándo el pedido sigue apartado por un pago pendiente con vencimiento propio (código Efecty de Mercado Pago, + 1 h de margen). El pedido no vence antes (fn_web_order_vence_pago_en). NULL = plazo normal. Lo escribe fn_web_order_apartar_por_codigo.';

-- 2. Plazo único: el mayor entre el de siempre y el apartado por el código (greatest ignora NULL).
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
           -- Si un pago pendiente tiene su propio vencimiento (código Efecty), el pedido dura lo mismo.
           else greatest(
                  p_order.created_at + make_interval(
                    mins => public.fn_web_order_plazo_minutos(p_order.organization_id, p_order.payment_method, p_por_defecto)
                  ),
                  p_order.payment_hold_until
                )
         end;
$function$;

-- 3. Apartar el pedido por el código (o volver al plazo normal).
create or replace function public.fn_web_order_apartar_por_codigo(
  p_organization_id integer,
  p_order_id uuid,
  p_vence timestamptz
)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_wo public.web_orders%rowtype;
  v_plazo integer;
  v_hasta timestamptz;
begin
  select * into v_wo
    from public.web_orders
   where id = p_order_id and organization_id = p_organization_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'resultado', 'no_encontrado');
  end if;
  -- Solo un pedido que sigue apartado esperando el pago: nunca revive uno vencido, pagado o cerrado,
  -- ni toca una contraentrega con anticipo (tiene su propia hora límite).
  if v_wo.status <> 'pending'
     or coalesce(v_wo.payment_status, 'pending') not in ('pending', 'failed')
     or v_wo.stock_released_at is not null
     or coalesce(v_wo.advance_status, '') = 'pending' then
    return jsonb_build_object('ok', false, 'resultado', 'no_aplica');
  end if;

  if p_vence is null then
    -- El código se canceló: plazo normal. Si ya pasó, se cuenta desde ahora.
    if v_wo.payment_hold_until is null then
      return jsonb_build_object('ok', true, 'resultado', 'normal', 'apartado_hasta', null);
    end if;
    v_plazo := public.fn_web_order_plazo_minutos(v_wo.organization_id, v_wo.payment_method, 30);
    v_hasta := case
                 when v_wo.created_at + make_interval(mins => v_plazo) > now() then null
                 else now() + make_interval(mins => v_plazo)
               end;
    update public.web_orders set payment_hold_until = v_hasta where id = v_wo.id;
    return jsonb_build_object('ok', true, 'resultado', 'normal', 'apartado_hasta', v_hasta);
  end if;

  -- Fecha del código: futura y razonable (Efecty da días; nada de años).
  if p_vence <= now() or p_vence > now() + interval '31 days' then
    return jsonb_build_object('ok', false, 'resultado', 'fecha_fuera_de_rango');
  end if;
  v_hasta := p_vence + interval '1 hour';
  if v_wo.payment_hold_until is distinct from v_hasta then
    update public.web_orders set payment_hold_until = v_hasta where id = v_wo.id;
  end if;
  return jsonb_build_object('ok', true, 'resultado', 'apartado', 'apartado_hasta', v_hasta);
end;
$function$;

revoke all on function public.fn_web_order_apartar_por_codigo(integer, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.fn_web_order_apartar_por_codigo(integer, uuid, timestamptz) to service_role;

comment on function public.fn_web_order_apartar_por_codigo(integer, uuid, timestamptz) is
  'Tienda (service_role): aparta un pedido web pendiente hasta el vencimiento del código Efecty + 1 h, o con p_vence NULL lo devuelve al plazo normal. Nunca revive un pedido vencido, pagado o con anticipo.';

-- 4. Aviso: pago recibido de un pedido cuyo stock ya se liberó (vencido o cancelado).
create or replace function public.fn_web_order_aviso_pago_vencido()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_cliente text;
begin
  begin
    v_cliente := coalesce(nullif(btrim(new.customer_name), ''), 'El cliente');
    perform public.fn_web_order_anticipo_campana(
      new,
      'web_order_paid_after_expiry',
      'Pago recibido de un pedido vencido · ' || coalesce(new.order_number, ''),
      'Pago recibido de un pedido vencido: revisa el stock. ' || v_cliente || ' pagó '
        || public.fn_pesos_texto(coalesce(new.total, 0))
        || ' después de que el pedido venció y se liberó su stock. Confirma que hay unidades antes de despacharlo o devuelve el pago.',
      null,
      true
    );
  exception when others then
    -- Un aviso nunca tumba el pago.
    raise warning 'fn_web_order_aviso_pago_vencido: %', sqlerrm;
  end;
  return new;
end;
$function$;

revoke all on function public.fn_web_order_aviso_pago_vencido() from public, anon, authenticated;

drop trigger if exists trg_web_orders_aviso_pago_vencido on public.web_orders;
create trigger trg_web_orders_aviso_pago_vencido
  after update of payment_status on public.web_orders
  for each row
  when (new.payment_status = 'paid'
        and old.payment_status is distinct from 'paid'
        and new.stock_released_at is not null)
  execute function public.fn_web_order_aviso_pago_vencido();
