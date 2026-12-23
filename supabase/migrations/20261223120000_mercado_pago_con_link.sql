-- Mercado Pago «con link» (diseño aprobado 2026-12-23): segunda forma de cobrar con Mercado Pago.
-- La organización pega un link genérico creado a mano; el comprador escribe el valor, avisa «Ya
-- pagué» y una persona verifica el pago con el número de operación. `mp_checkout`/`mp` (con
-- credenciales) no cambian.
--
-- 1. Conector `mp_link` (proveedor mercadopago) y método global `mp_link`.
-- 2. fn_web_order_metodo_nativo: `mp_link` se confirma a mano → avisa al crear y vence en 24 h.
-- 3. fn_web_order_pago_link_avisar (tienda, service_role): «Ya pagué» → intento `pending`, stock
--    apartado 24 h más y campana al equipo. Idempotente.
-- 4. fn_marcar_pedido_web_pagado_pasarela: igual que antes salvo para `mp_link`, que exige número
--    de operación, descuenta los abonos y los pasa a la factura.
-- 5. fn_web_order_pago_link_verificar (ERP): pago completo o abono, a mano; queda auditado.
--    El abono es un anticipo hasta facturar (Dr 13802004 / Cr 2805), con el mismo cruce de siempre.
-- 6. web_order_link_operations: cada operación de Mercado Pago sirve para UN pedido. La clave es
--    global (no por organización) porque dos organizaciones pueden compartir la misma cuenta.
-- 7. fn_web_order_pago_link_tomar (tienda, service_role): con Access Token de la misma cuenta, la
--    tienda consulta el pago y pide usarlo. Solo se concede sin dudas: pedido pendiente, valor
--    exacto, pago posterior al pedido y ningún otro pedido por el mismo valor (salvo que el
--    comprador haya dado el número de operación). Lo demás queda para una persona.

insert into public.integration_connectors (provider_id, code, name, is_active, capabilities, required_scopes, supported_countries, metadata)
select c.provider_id, 'mp_link', 'Mercado Pago (link)', true,
       jsonb_build_object('pull', true, 'push', false, 'realtime', false, 'webhooks', false),
       c.required_scopes, c.supported_countries, jsonb_build_object('seeded_by', '20261223120000')
  from public.integration_connectors c
 where c.code = 'mp_checkout'
   and not exists (select 1 from public.integration_connectors x where x.code = 'mp_link');

insert into public.payment_methods (code, name, requires_reference, is_active, is_system, organization_id)
select 'mp_link', 'Mercado Pago (link)', false, true, false, null
 where not exists (select 1 from public.payment_methods where code = 'mp_link');

create or replace function public.fn_web_order_metodo_nativo(p_organization_id integer, p_metodo text)
returns boolean
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  -- 'mesa' = «Pagar en la mesa» de la Carta QR: no pasa por pasarela, igual
  -- que efectivo y transferencia (avisa al insertar y no expira a los 30 min).
  -- 'mp_link' = link de Mercado Pago creado a mano: lo confirma una persona (24 h de plazo).
  select coalesce(p_metodo, '') in ('cash', 'transfer', 'mesa', 'mp_link')
      or exists (
           select 1
             from public.organization_payment_methods opm
            where opm.organization_id = p_organization_id
              and opm.payment_method_code = p_metodo
              and opm.integration_connection_id is null
         );
$function$;

create or replace function public.fn_marcar_pedido_web_pagado_pasarela(p_order_id uuid, p_factura jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid uuid := auth.uid();
  v_wo public.web_orders%rowtype;
  v_inv public.invoice_sales%rowtype;
  v_pago uuid;
  v_metodo text;
  v_crudo text;
  v_moneda text;
  v_ahora timestamptz := now();
  v_marca text;
  -- Mercado Pago con link (20261223120000): número de operación verificado por
  -- fn_web_order_pago_link_verificar y abonos anteriores del mismo pedido.
  v_op text := nullif(btrim(coalesce(current_setting('app.pago_link_operacion', true), '')), '');
  v_abonos numeric := 0;
begin
  if v_uid is null then
    raise exception 'SESION_REQUERIDA' using errcode = '42501';
  end if;
  select * into v_wo from public.web_orders where id = p_order_id for update;
  if not found then
    raise exception 'WEB_ORDER_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.fn_assert_acceso_org(v_wo.organization_id);
  if not public.app_branch_access(v_wo.branch_id) then
    raise exception 'sin_acceso_sucursal' using errcode = '42501';
  end if;
  if not (public.fn_tiene_permiso(v_wo.organization_id, 'pos.pedidos_web.marcar_pagado')
          or public.fn_tiene_permiso(v_wo.organization_id, 'pos.void')) then
    raise exception 'SIN_PERMISO' using errcode = '42501';
  end if;
  v_crudo := lower(btrim(coalesce(v_wo.payment_method, '')));
  if not public.fn_pedido_web_es_pasarela(v_crudo, v_wo.payment_reference) then
    raise exception 'NO_ES_PASARELA' using errcode = '22023',
      detail = 'Método ' || coalesce(nullif(v_crudo, ''), '-') || ': se cobra en caja.';
  end if;
  -- Con link nadie confirma por GO Admin: se marca pagado solo con el número de operación.
  if v_crudo = 'mp_link' and v_op is null and v_wo.payment_status is distinct from 'paid' then
    raise exception 'VERIFICAR_PAGO_LINK' using errcode = '22023',
      detail = 'Pedido ' || v_wo.order_number || ': pagado con link de Mercado Pago.',
      hint = 'Usa «Verificar pago» y registra el número de operación.';
  end if;
  if v_wo.status in ('cancelled', 'rejected', 'refunded') then
    raise exception 'PEDIDO_NO_CONFIRMABLE' using errcode = '22023';
  end if;
  if v_wo.table_session_id is not null then
    raise exception 'COBRAR_EN_LA_MESA' using errcode = '22023';
  end if;
  if v_wo.sale_id is null then
    raise exception 'PEDIDO_SIN_CONFIRMAR' using errcode = '22023';
  end if;

  -- Método de la pasarela tal como existe (activo) en payment_methods.
  -- Cualquier pasarela (Wompi, Mercado Pago, PayU, Stripe, PayPal, Bold…): fn_pasarela_metodo_pago.
  v_metodo := public.fn_pasarela_metodo_pago(v_wo.organization_id, v_crudo);
  if not exists (select 1 from public.payment_methods pm where pm.code = v_metodo and coalesce(pm.is_active, true)) then
    raise exception 'METODO_INVALIDO' using errcode = '22023',
      detail = 'La pasarela ' || v_crudo || ' no tiene método activo (' || coalesce(v_metodo, '-') || ').';
  end if;

  select * into v_inv from public.invoice_sales i
   where i.sale_id = v_wo.sale_id and i.organization_id = v_wo.organization_id
     and coalesce(i.document_type, 'invoice') = 'invoice' and i.status <> 'void'
   order by i.created_at asc limit 1;
  if v_inv.id is null then
    if jsonb_typeof(p_factura) is distinct from 'object' or coalesce(p_factura->>'number', '') = '' then
      raise exception 'FACTURA_REQUERIDA' using errcode = '22023';
    end if;
    insert into public.invoice_sales (organization_id, branch_id, customer_id, sale_id, number, issue_date, due_date,
                                      currency, subtotal, tax_total, total, balance, status, payment_method,
                                      payment_terms, tax_included, created_by, notes)
    values (v_wo.organization_id, v_wo.branch_id, public.fn_web_order_cliente_factura(v_wo.id), v_wo.sale_id, p_factura->>'number', v_ahora, v_ahora,
            null,
            coalesce((p_factura->>'subtotal')::numeric, v_wo.subtotal, 0),
            coalesce((p_factura->>'tax_total')::numeric, v_wo.tax_total, 0),
            coalesce((p_factura->>'total')::numeric, v_wo.total, 0),
            coalesce((p_factura->>'total')::numeric, v_wo.total, 0),
            'issued', v_metodo, 0,
            coalesce((p_factura->>'tax_included')::boolean, false), v_uid,
            'Factura del pedido web ' || v_wo.order_number || ' pagado por pasarela (' || v_crudo || ')')
    returning * into v_inv;
    if jsonb_typeof(p_factura->'lineas') = 'array' then
      insert into public.invoice_items (invoice_id, invoice_sales_id, invoice_type, product_id, description, qty,
                                        unit_price, total_line, tax_rate, tax_code, tax_included, discount_amount,
                                        note, impuestos_linea)
      select v_inv.id, v_inv.id, 'sale',
             nullif(l.value->>'product_id', '')::integer,
             left(coalesce(nullif(l.value->>'description', ''), 'Producto'), 255),
             coalesce((l.value->>'qty')::numeric, 1),
             coalesce((l.value->>'unit_price')::numeric, 0),
             coalesce((l.value->>'total_line')::numeric, 0),
             coalesce((l.value->>'tax_rate')::numeric, 0),
             nullif(l.value->>'tax_code', ''),
             coalesce((l.value->>'tax_included')::boolean, false),
             coalesce((l.value->>'discount_amount')::numeric, 0),
             nullif(l.value->>'note', ''),
             case when jsonb_typeof(l.value->'impuestos_linea') in ('array', 'object') then l.value->'impuestos_linea' end
        from jsonb_array_elements(p_factura->'lineas') with ordinality as l(value, ord)
       order by l.ord;
    end if;
    select * into v_inv from public.invoice_sales where id = v_inv.id;
  end if;

  -- Idempotencia: un pago completed en la factura = ya pagado (cualquier método).
  select p.id into v_pago from public.payments p
   where p.source = 'invoice_sales' and p.source_id = v_inv.id::text and p.status = 'completed'
   order by p.created_at limit 1;
  if v_pago is not null then
    update public.sales set
      status = 'paid', payment_status = 'paid', balance = 0, include_in_cash_register = false, updated_at = v_ahora
     where id = v_wo.sale_id
       and (status is distinct from 'paid' or payment_status is distinct from 'paid' or balance is distinct from 0);
    update public.web_orders set payment_status = 'paid', updated_at = v_ahora
     where id = p_order_id and payment_status is distinct from 'paid';
    return jsonb_build_object('ok', true, 'ya_pagado', true, 'order_id', v_wo.id, 'invoice_id', v_inv.id,
                              'invoice_number', v_inv.number, 'payment_id', v_pago, 'sale_id', v_wo.sale_id);
  end if;

  v_moneda := coalesce(
    nullif(btrim(v_inv.currency), ''),
    (select oc.currency_code from public.organization_currencies oc
      where oc.organization_id = v_wo.organization_id order by oc.is_base desc, oc.currency_code limit 1),
    'COP');
  if v_crudo = 'mp_link' then
    select coalesce(sum(p.amount), 0) into v_abonos from public.payments p
     where p.organization_id = v_wo.organization_id
       and p.source = 'web_order' and p.source_id = v_wo.id::text and p.status = 'completed'
       and p.processor_response->>'tipo' = 'abono_link';
  end if;
  v_marca := '[PAGO PASARELA MANUAL ' || to_char(v_ahora at time zone 'America/Bogota', 'YYYY-MM-DD HH24:MI')
             || ' COT] (' || v_crudo || ' → ' || v_metodo || ')' || coalesce(' operación ' || v_op, '') || ' por ' || v_uid::text;
  insert into public.payments (organization_id, branch_id, source, source_id, method, amount, currency,
                               reference, status, created_by, processor_response, idempotency_key)
  values (v_wo.organization_id, v_wo.branch_id, 'invoice_sales', v_inv.id::text, v_metodo,
          greatest(coalesce(v_inv.total, v_wo.total, 0) - v_abonos, 0), v_moneda, coalesce(v_op, 'MANUAL'), 'completed', v_uid,
          jsonb_build_object('confirmacion', 'manual', 'pasarela', v_crudo, 'marcado_por', v_uid,
                             'marcado_en', v_ahora, 'web_order_id', v_wo.id,
                             'referencia_pasarela', v_wo.payment_reference)
            || case when v_op is null then '{}'::jsonb else jsonb_build_object('operacion', v_op) end,
          case when v_op is null then null else 'mp_op:' || v_op end)
  returning id into v_pago;

  if v_abonos > 0 then
    -- Los abonos pasan a la factura (fn_trg_anticipo_pedido_web_aplicado cruza 2805 contra 1305).
    update public.payments set source = 'invoice_sales', source_id = v_inv.id::text
     where organization_id = v_wo.organization_id
       and source = 'web_order' and source_id = v_wo.id::text and status = 'completed'
       and processor_response->>'tipo' = 'abono_link';
  end if;

  update public.sales set
    include_in_cash_register = false,
    status = 'paid', payment_status = 'paid', balance = 0, updated_at = v_ahora
   where id = v_wo.sale_id;
  update public.web_orders set
    payment_status = 'paid',
    payment_reference = coalesce(nullif(btrim(payment_reference), ''), v_op, 'MANUAL'),
    internal_notes = concat_ws(E'\n', nullif(internal_notes, ''), v_marca),
    updated_at = v_ahora
   where id = p_order_id;

  insert into public.ops_audit_log (
    organization_id, branch_id, user_id, entity_type, entity_id, action, previous_data, new_data, metadata
  ) values (
    v_wo.organization_id, v_wo.branch_id, v_uid, 'web_orders', v_wo.id::text, 'MARK_PAID_GATEWAY_MANUAL',
    jsonb_build_object('status', v_wo.status, 'payment_status', v_wo.payment_status,
                       'payment_method', v_wo.payment_method, 'payment_reference', v_wo.payment_reference),
    jsonb_build_object('payment_status', 'paid', 'payment_id', v_pago, 'method', v_metodo, 'reference', coalesce(v_op, 'MANUAL')),
    jsonb_build_object('order_number', v_wo.order_number, 'invoice_id', v_inv.id, 'marcado_en', v_ahora,
                       'cancelado_por_pago_fallido', exists (
                         select 1 from public.ops_audit_log a
                          where a.entity_type = 'web_orders' and a.entity_id = v_wo.id::text
                            and a.action = 'REACTIVATE_FAILED_PAYMENT'))
  );

  return jsonb_build_object('ok', true, 'ya_pagado', false, 'order_id', v_wo.id, 'invoice_id', v_inv.id,
                            'invoice_number', v_inv.number, 'payment_id', v_pago, 'metodo', v_metodo,
                            'sale_id', v_wo.sale_id);
end;
$function$;

create table if not exists public.web_order_link_operations (
  operation text primary key check (operation ~ '^[0-9]{6,20}$'),
  organization_id integer not null references public.organizations(id) on delete cascade,
  web_order_id uuid not null references public.web_orders(id) on delete cascade,
  amount numeric(14,2) not null check (amount > 0),
  origin text not null check (origin in ('automatico', 'busqueda', 'manual')),
  created_by uuid,
  created_at timestamptz not null default now()
);
comment on table public.web_order_link_operations is
  'Operaciones de Mercado Pago (pago con link) ya usadas en un pedido web. Clave global: una operación, un pedido.';
create index if not exists idx_web_order_link_operations_order on public.web_order_link_operations (web_order_id);
create index if not exists idx_web_order_link_operations_org on public.web_order_link_operations (organization_id);
alter table public.web_order_link_operations enable row level security;
drop policy if exists web_order_link_operations_select on public.web_order_link_operations;
create policy web_order_link_operations_select on public.web_order_link_operations for select to authenticated
  using (organization_id in (select om.organization_id from public.organization_members om
                              where om.user_id = (select auth.uid()) and om.is_active));
revoke all on public.web_order_link_operations from public, anon, authenticated;
grant select on public.web_order_link_operations to authenticated;
grant all on public.web_order_link_operations to service_role;

create index if not exists idx_payments_mp_reference on public.payments (reference) where processor = 'mercadopago';

-- Pedido que ya usó la operación (por link o por credenciales), o null si está libre.
create or replace function public.fn_mp_operacion_usada(p_operacion text)
returns table (organization_id integer, web_order_id uuid, order_number text)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  (select o.organization_id, o.web_order_id, w.order_number::text
     from public.web_order_link_operations o join public.web_orders w on w.id = o.web_order_id
    where o.operation = p_operacion)
  union all
  (select p.organization_id::integer, w.id, coalesce(w.order_number, '')::text
     from public.payments p
     left join public.web_orders w on w.organization_id = p.organization_id and w.payment_reference = p_operacion
    where p.reference = p_operacion and p.processor = 'mercadopago' and p.status in ('completed', 'paid'))
  limit 1;
$function$;
revoke all on function public.fn_mp_operacion_usada(text) from public, anon, authenticated;
grant execute on function public.fn_mp_operacion_usada(text) to service_role;

create or replace function public.fn_web_order_pago_link_avisar(p_organization_id integer, p_order_id uuid, p_operacion text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_wo public.web_orders%rowtype;
  v_ultimo record;
  v_abonado numeric := 0;
  v_saldo numeric;
  v_op text := regexp_replace(coalesce(p_operacion, ''), '[\s#]', '', 'g');
  v_r jsonb;
begin
  if v_op !~ '^[0-9]{6,20}$' then
    v_op := null;
  end if;
  select * into v_wo from public.web_orders
   where id = p_order_id and organization_id = p_organization_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'pedido_no_encontrado');
  end if;
  if lower(btrim(coalesce(v_wo.payment_method, ''))) <> 'mp_link' then
    return jsonb_build_object('ok', false, 'motivo', 'no_aplica');
  end if;
  if v_wo.payment_status in ('paid', 'refunded') then
    return jsonb_build_object('ok', true, 'estado', 'ya_pagado');
  end if;
  if v_wo.status in ('cancelled', 'rejected', 'refunded') then
    return jsonb_build_object('ok', false, 'motivo', 'pedido_cerrado');
  end if;

  -- Doble toque, recarga o segunda pestaña: el mismo aviso.
  select a.event, a.created_at, a.reference into v_ultimo
    from public.web_order_payment_attempts a
   where a.web_order_id = v_wo.id and a.concept = 'order' and a.event <> 'expired'
   order by a.created_at desc limit 1;
  if v_ultimo.event = 'pending' and (v_op is null or v_op is not distinct from v_ultimo.reference) then
    return jsonb_build_object('ok', true, 'estado', 'ya_avisado', 'avisado_en', v_ultimo.created_at);
  end if;

  select coalesce(sum(p.amount), 0) into v_abonado from public.payments p
   where p.organization_id = v_wo.organization_id and p.source = 'web_order' and p.source_id = v_wo.id::text
     and p.status = 'completed' and p.processor_response->>'tipo' = 'abono_link';
  v_saldo := greatest(coalesce(v_wo.total, 0) - v_abonado, 0);

  v_r := public.fn_web_order_intento_registrar(
    p_organization_id := v_wo.organization_id, p_web_order_id := v_wo.id, p_concepto := 'order',
    p_pasarela := 'mp_link', p_evento := 'pending', p_referencia := v_op, p_monto := v_saldo);

  -- Tiempo para que alguien lo verifique; nunca acorta el plazo ni revive un pedido vencido.
  if v_wo.status = 'pending' and v_wo.stock_released_at is null then
    update public.web_orders
       set payment_hold_until = greatest(payment_hold_until, now() + interval '24 hours')
     where id = v_wo.id;
  end if;

  perform public.fn_web_order_anticipo_campana(
    v_wo, 'web_order_link_payment_claimed', 'Pago por verificar · ' || v_wo.order_number,
    coalesce(nullif(btrim(v_wo.customer_name), ''), 'El cliente') || ' avisó que pagó ' || public.fn_pesos_texto(v_saldo)
      || ' con el link de Mercado Pago' || coalesce(' (operación ' || v_op || ')', '') || '. Verifica el pago antes de preparar el pedido.',
    null, true);
  return jsonb_build_object('ok', true, 'estado', 'avisado', 'avisado_en', now());
end;
$function$;

create or replace function public.fn_web_order_pago_link_verificar(
  p_order_id uuid,
  p_operacion text,
  p_monto numeric,
  p_origen text default 'manual',
  p_factura jsonb default null,
  p_solo_revisar boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_uid uuid := auth.uid();
  v_wo public.web_orders%rowtype;
  v_op text := regexp_replace(coalesce(p_operacion, ''), '[\s#]', '', 'g');
  v_monto numeric := round(coalesce(p_monto, 0), 2);
  v_origen text := case when p_origen = 'busqueda' then 'busqueda' else 'manual' end;
  v_abonado numeric := 0;
  v_saldo numeric;
  v_completo boolean;
  v_metodo text;
  v_moneda text;
  v_pago uuid;
  v_uso record;
  v_ahora timestamptz := now();
  v_r jsonb;
begin
  if v_uid is null then
    raise exception 'SESION_REQUERIDA' using errcode = '42501';
  end if;
  select * into v_wo from public.web_orders where id = p_order_id for update;
  if not found then
    raise exception 'WEB_ORDER_NOT_FOUND' using errcode = 'P0002';
  end if;
  perform public.fn_assert_acceso_org(v_wo.organization_id);
  if not public.app_branch_access(v_wo.branch_id) then
    raise exception 'sin_acceso_sucursal' using errcode = '42501';
  end if;
  if not (public.fn_tiene_permiso(v_wo.organization_id, 'pos.pedidos_web.marcar_pagado')
          or public.fn_tiene_permiso(v_wo.organization_id, 'pos.void')) then
    raise exception 'SIN_PERMISO' using errcode = '42501';
  end if;
  if lower(btrim(coalesce(v_wo.payment_method, ''))) <> 'mp_link' then
    raise exception 'NO_ES_PAGO_CON_LINK' using errcode = '22023';
  end if;
  if v_wo.payment_status = 'paid' then
    return jsonb_build_object('ok', true, 'ya_pagado', true, 'completo', true, 'saldo', 0);
  end if;
  if v_wo.status in ('cancelled', 'rejected', 'refunded') then
    raise exception 'PEDIDO_NO_CONFIRMABLE' using errcode = '22023';
  end if;
  if v_op !~ '^[0-9]{6,20}$' then
    raise exception 'OPERACION_INVALIDA' using errcode = '22023';
  end if;
  if v_monto <= 0 then
    raise exception 'MONTO_INVALIDO' using errcode = '22023';
  end if;

  -- Un mismo pago no se usa en dos pedidos (tampoco uno que ya entró por credenciales, ni en otra
  -- organización con la misma cuenta: en ese caso no se dice cuál).
  select u.organization_id, u.web_order_id, u.order_number into v_uso from public.fn_mp_operacion_usada(v_op) u;
  if found then
    raise exception 'OPERACION_YA_USADA' using errcode = '23505',
      detail = case when v_uso.organization_id = v_wo.organization_id then coalesce(v_uso.order_number, '') else '' end;
  end if;

  select coalesce(sum(p.amount), 0) into v_abonado from public.payments p
   where p.organization_id = v_wo.organization_id and p.source = 'web_order' and p.source_id = v_wo.id::text
     and p.status = 'completed' and p.processor_response->>'tipo' = 'abono_link';
  v_saldo := greatest(coalesce(v_wo.total, 0) - v_abonado, 0);
  v_completo := v_monto + 0.5 >= v_saldo;

  if p_solo_revisar then
    return jsonb_build_object('ok', true, 'ya_pagado', false, 'completo', v_completo, 'saldo', v_saldo,
                              'abonado', v_abonado, 'falta_confirmar', v_wo.sale_id is null);
  end if;

  if v_completo and v_wo.sale_id is null then
    raise exception 'PEDIDO_SIN_CONFIRMAR' using errcode = '22023';
  end if;
  begin
    insert into public.web_order_link_operations (operation, organization_id, web_order_id, amount, origin, created_by)
    values (v_op, v_wo.organization_id, v_wo.id, v_monto, v_origen, v_uid);
  exception when unique_violation then
    raise exception 'OPERACION_YA_USADA' using errcode = '23505', detail = '';
  end;

  if v_completo then
    perform set_config('app.pago_link_operacion', v_op, true);
    v_r := public.fn_marcar_pedido_web_pagado_pasarela(p_order_id, p_factura);
    perform set_config('app.pago_link_operacion', '', true);
    v_pago := (v_r->>'payment_id')::uuid;
  else
    v_metodo := public.fn_pasarela_metodo_pago(v_wo.organization_id, 'mp_link');
    if v_metodo is null then
      raise exception 'METODO_INVALIDO' using errcode = '22023';
    end if;
    v_moneda := coalesce((select oc.currency_code from public.organization_currencies oc
                           where oc.organization_id = v_wo.organization_id
                           order by oc.is_base desc, oc.currency_code limit 1), 'COP');
    insert into public.payments (organization_id, branch_id, source, source_id, method, amount, currency,
                                 reference, status, created_by, processor_response, idempotency_key)
    values (v_wo.organization_id, v_wo.branch_id, 'web_order', v_wo.id::text, v_metodo, v_monto, v_moneda,
            v_op, 'completed', v_uid,
            -- `concepto` = el del anticipo que ya conoce la contabilidad (2805 hasta facturar).
            jsonb_build_object('concepto', 'anticipo_contraentrega', 'tipo', 'abono_link', 'confirmacion', 'manual',
                               'pasarela', 'mp_link', 'operacion', v_op, 'web_order_id', v_wo.id,
                               'marcado_por', v_uid, 'marcado_en', v_ahora),
            'mp_op:' || v_op)
    returning id into v_pago;
    update public.web_orders set
      payment_status = 'partial',
      internal_notes = concat_ws(E'\n', nullif(internal_notes, ''),
        '[ABONO POR LINK ' || to_char(v_ahora at time zone 'America/Bogota', 'YYYY-MM-DD HH24:MI')
        || ' COT] ' || v_monto::text || ' operación ' || v_op || ' por ' || v_uid::text),
      updated_at = v_ahora
     where id = v_wo.id;
    v_r := '{}'::jsonb;
  end if;

  perform public.fn_web_order_intento_registrar(
    p_organization_id := v_wo.organization_id, p_web_order_id := v_wo.id, p_concepto := 'order',
    p_pasarela := 'mp_link', p_evento := 'approved', p_referencia := v_op, p_monto := v_monto);

  insert into public.ops_audit_log (organization_id, branch_id, user_id, entity_type, entity_id, action,
                                    previous_data, new_data, metadata)
  values (v_wo.organization_id, v_wo.branch_id, v_uid, 'web_orders', v_wo.id::text, 'LINK_PAYMENT_VERIFIED',
          jsonb_build_object('payment_status', v_wo.payment_status, 'saldo', v_saldo),
          jsonb_build_object('payment_status', case when v_completo then 'paid' else 'partial' end,
                             'operacion', v_op, 'monto', v_monto, 'payment_id', v_pago),
          jsonb_build_object('order_number', v_wo.order_number, 'origen', v_origen,
                             'sobra', greatest(v_monto - v_saldo, 0)));

  return v_r || jsonb_build_object('ok', true, 'ya_pagado', false, 'completo', v_completo, 'payment_id', v_pago,
                                   'saldo', greatest(v_saldo - v_monto, 0), 'sobra', greatest(v_monto - v_saldo, 0));
end;
$function$;

create or replace function public.fn_web_order_pago_link_tomar(
  p_organization_id integer,
  p_order_id uuid,
  p_operacion text,
  p_monto numeric,
  p_pagado_en timestamptz,
  p_con_numero boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_wo public.web_orders%rowtype;
  v_uso record;
begin
  if coalesce(p_operacion, '') !~ '^[0-9]{6,20}$' or coalesce(p_monto, 0) <= 0 or p_pagado_en is null then
    return jsonb_build_object('ok', false, 'motivo', 'datos_invalidos');
  end if;
  -- Dos pedidos por el mismo valor no se deciden a la vez.
  perform pg_advisory_xact_lock(hashtext('pago_link'), hashtext(round(p_monto, 2)::text));
  select * into v_wo from public.web_orders
   where id = p_order_id and organization_id = p_organization_id
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'pedido_no_encontrado');
  end if;
  if lower(btrim(coalesce(v_wo.payment_method, ''))) <> 'mp_link' then
    return jsonb_build_object('ok', false, 'motivo', 'no_aplica');
  end if;
  if v_wo.payment_status = 'paid' then
    return jsonb_build_object('ok', false, 'motivo', 'ya_pagado');
  end if;
  -- Con abonos, ya confirmado por una persona o vencido: lo revisa alguien.
  if v_wo.status <> 'pending' or v_wo.stock_released_at is not null
     or coalesce(v_wo.payment_status, 'pending') not in ('pending', 'failed') then
    return jsonb_build_object('ok', false, 'motivo', 'requiere_persona');
  end if;
  if abs(p_monto - coalesce(v_wo.total, 0)) >= 0.5 then
    return jsonb_build_object('ok', false, 'motivo', 'valor_distinto');
  end if;
  if p_pagado_en < v_wo.created_at then
    return jsonb_build_object('ok', false, 'motivo', 'pago_anterior');
  end if;
  select u.organization_id, u.web_order_id into v_uso from public.fn_mp_operacion_usada(p_operacion) u;
  if found then
    -- Reintento del mismo pedido (la tienda se cayó después de tomarla): se concede de nuevo.
    if v_uso.web_order_id = v_wo.id then
      return jsonb_build_object('ok', true, 'repetido', true);
    end if;
    return jsonb_build_object('ok', false, 'motivo', 'operacion_usada');
  end if;
  -- Otro pedido con link, sin pagar, por el mismo valor y creado antes del pago: no se adivina.
  if not coalesce(p_con_numero, false) and exists (
    select 1 from public.web_orders w
     where w.id <> v_wo.id and w.payment_method = 'mp_link'
       and coalesce(w.payment_status, 'pending') in ('pending', 'failed', 'partial')
       and abs(coalesce(w.total, 0) - p_monto) < 0.5
       and w.created_at <= p_pagado_en and w.created_at > p_pagado_en - interval '7 days'
  ) then
    return jsonb_build_object('ok', false, 'motivo', 'varios_pedidos');
  end if;

  insert into public.web_order_link_operations (operation, organization_id, web_order_id, amount, origin)
  values (p_operacion, v_wo.organization_id, v_wo.id, round(p_monto, 2), 'automatico')
  on conflict (operation) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'operacion_usada');
  end if;
  insert into public.ops_audit_log (organization_id, branch_id, user_id, entity_type, entity_id, action,
                                    previous_data, new_data, metadata)
  values (v_wo.organization_id, v_wo.branch_id, null, 'web_orders', v_wo.id::text, 'LINK_PAYMENT_AUTO_MATCHED',
          jsonb_build_object('payment_status', v_wo.payment_status),
          jsonb_build_object('operacion', p_operacion, 'monto', p_monto, 'pagado_en', p_pagado_en),
          jsonb_build_object('order_number', v_wo.order_number, 'con_numero', coalesce(p_con_numero, false)));
  return jsonb_build_object('ok', true, 'repetido', false);
end;
$function$;

comment on function public.fn_web_order_pago_link_tomar(integer, uuid, text, numeric, timestamptz, boolean) is
  'Reserva una operación de Mercado Pago (ya consultada por la tienda) para un pedido con link, solo si no hay dudas. Solo service_role.';
comment on function public.fn_web_order_pago_link_verificar(uuid, text, numeric, text, jsonb, boolean) is
  'Verifica a mano un pago hecho con el link de Mercado Pago: completo (marca pagado) o abono. Una operación solo sirve para un pedido.';
comment on function public.fn_web_order_pago_link_avisar(integer, uuid, text) is
  '«Ya pagué» de la tienda para un pedido con link de Mercado Pago: intento pendiente, stock apartado y campana. Solo service_role.';

revoke all on function public.fn_web_order_pago_link_avisar(integer, uuid, text) from public, anon, authenticated;
grant execute on function public.fn_web_order_pago_link_avisar(integer, uuid, text) to service_role;
revoke all on function public.fn_web_order_pago_link_tomar(integer, uuid, text, numeric, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.fn_web_order_pago_link_tomar(integer, uuid, text, numeric, timestamptz, boolean) to service_role;
revoke all on function public.fn_web_order_pago_link_verificar(uuid, text, numeric, text, jsonb, boolean) from public, anon;
grant execute on function public.fn_web_order_pago_link_verificar(uuid, text, numeric, text, jsonb, boolean) to authenticated, service_role;
