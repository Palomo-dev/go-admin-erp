import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { generateInvoiceNumberWithClient } from '@/lib/utils/invoiceUtils';
import type { WebOrder } from './webOrdersService';
import {
  avisarSiNoCuadra,
  facturaWebConImpuestoIncluido,
  lineasFacturaWebConImpuesto,
  lineasVentaPedidoWeb,
  repartirTotalesPedidoWeb,
} from './webOrderTotals';
import {
  confirmacionCompletaActiva,
  confirmarPedidoWebCompleto,
  erroresDeStock,
  type ResultadoConfirmacionCompleta,
} from './webOrderConfirmacionCompleta';
import { esDomicilio } from '@/lib/pos/pedidosWeb/tipoEntrega';
import { anticipoCubreTotal, confirmacionPorAnticipo } from '@/lib/pos/pedidosWeb/contraentregaPedido';
import { marcarPagadoPorAnticipoTotal } from './pedidoWebAnticipoTotal';
import { clienteFacturaPedidoWebId } from '@/lib/pos/pedidosWeb/adquirientePedido';
import { getOrganizationTimezone } from './organizationTimezoneService';
import { formatDateTimeInTz } from '@/lib/utils/dateDisplay';
import { tiemposAutoConfirmacion } from './webOrders/tiemposPedidosServer';
import { aMinutos, FABRICA_ENTREGA_COMERCIO } from '@/lib/pos/pedidosWeb/tiemposPedidos';
import { resolveLineTaxWith } from './taxResolverCore';
import { resolveOrgCurrency } from './monedaOrganizacion';
import { redimirCuponPedidoWeb } from './cuponPedidoWeb';
import { normalizarCodigoMoneda } from '@/lib/utils/moneda';
import { esMetodoPagoLink } from '@/lib/pagos/pagoLinkMercadoPago';
import {
  ERROR_MEMBRESIA_SIN_CLIENTE,
  esErrorMembresiaSinCliente,
  leerMembresiasVendidas,
  type MembresiaVendida,
} from '@/lib/pos/venta/membresias';

/**
 * Sub-métodos de Wompi (pasarela de pago del website).
 * El campo `web_orders.payment_method` guarda el sub-método elegido por el cliente
 * (nequi, pse, card, etc.), pero `invoice_sales.payment_method` tiene FK a
 * `payment_methods` que solo contiene la pasarela real. Mapeamos todos los
 * sub-métodos de Wompi a 'wompi'.
 */
const WOMPI_SUB_METHODS = new Set([
  'nequi',
  'card',
  'pse',
  'bancolombia_transfer',
  'bancolombia_collect',
  'daviplata',
  'wompi',
  'wompi_co',
]);

function mapWebPaymentMethodToInvoice(method: string | null | undefined): string {
  if (!method) return 'wompi';
  if (WOMPI_SUB_METHODS.has(method)) return 'wompi';
  if (esMetodoPagoLink(method)) return 'mp'; // igual que fn_pasarela_metodo_pago
  return method;
}

/**
 * Servicio server-side para auto-confirmar pedidos web pagados.
 *
 * A diferencia de `webOrderConfirmationService` (que usa el cliente browser con anon key),
 * este servicio usa la service_role key para funcionar desde API routes / webhooks
 * sin necesidad de sesión de usuario.
 *
 * Al confirmar un pedido pagado crea automáticamente:
 * 1. sale + sale_items (venta POS)
 * 2. Decremento de stock (RPC decrement_stock_with_recipe)
 * 3. Liberación de reserva (qty_reserved)
 * 4. invoice_sales + invoice_items (factura de venta)
 * 5. payment (registro de pago)
 * 6. accounts_receivable (cuenta por cobrar, si hay customer_id)
 * 7. shipment (envío, si es delivery_own o delivery_third_party)
 * 8. Actualiza web_orders con sale_id, status, timestamps
 */

export interface ServerConfirmResult {
  saleId: string;
  invoiceId?: string;
  invoiceNumber?: string;
  paymentId?: string;
  accountReceivableId?: string;
  shipmentId?: string;
  stockErrors: string[];
  /** Membresías que creó/activó/renovó el pedido (`fn_membresias_activar_venta`). */
  membresias?: MembresiaVendida[];
  /**
   * La venta se confirmó pero sus membresías NO se activaron: código estable
   * (`membresia_sin_cliente`) o `error_activacion`. Queda en el log del servidor.
   */
  membresiaError?: string;
  /**
   * El anticipo llegó con el pedido vencido y la base no lo reactivó (sin stock o más de 24 h):
   * «Anticipo pagado · vencido». No se confirmó nada; decide una persona (20261125121000).
   */
  anticipoVencido?: boolean;
}

/**
 * Activa las membresías de una venta web ya confirmada (`creada=true`,
 * `sale_items` insertados) con la RPC `fn_membresias_activar_venta`, concedida
 * solo a service_role: se llama con el cliente service role de este servidor,
 * y la venta la creó `fn_confirmar_pedido_web` a partir del pedido (la
 * organización sale del pedido, nunca de un body).
 *
 * Comportamiento ante errores (documentado): NO lanza. El dinero ya lo cobró
 * la pasarela y la venta ya está ligada al pedido; si esto lanzara, el resto
 * de la cadena (stock, factura, pago, cartera, envío, estado del pedido) no se
 * haría y un reintento no la completaría. Se registra en el log y se devuelve
 * el código: `membresia_sin_cliente` cuando el pedido no trae email y no se
 * pudo resolver un cliente (la membresía queda sin crear: la venta existe y la
 * base es idempotente por `sale_item_id`, así que se puede activar después
 * llamando la misma RPC cuando la venta tenga cliente).
 */
export async function activarMembresiasVentaWeb(
  supabase: Pick<SupabaseClient, 'rpc'>,
  saleId: string,
  referenciaPedido?: string | null,
  /**
   * `true` (pagado en línea, lo de siempre) o `null` (contraentrega con anticipo: aún falta lo de
   * la puerta), el mismo valor que pasa la confirmación manual (`/api/web-orders/[id]/membresias`).
   */
  pagado: true | null = true,
): Promise<{ membresias: MembresiaVendida[]; error: string | null }> {
  try {
    const { data, error } = await supabase.rpc('fn_membresias_activar_venta', {
      p_sale_id: saleId,
      p_invoice_id: null,
      p_source: 'web',
      p_pagado: pagado,
    });
    if (error) {
      const codigo = esErrorMembresiaSinCliente(error) ? ERROR_MEMBRESIA_SIN_CLIENTE : 'error_activacion';
      console.error(
        `[webOrderServerConfirmation] Membresías del pedido ${referenciaPedido ?? saleId} sin activar (${codigo}):`,
        (error as { message?: string }).message,
      );
      return { membresias: [], error: codigo };
    }
    return { membresias: leerMembresiasVendidas(data), error: null };
  } catch (err) {
    console.error(`[webOrderServerConfirmation] Error activando membresías del pedido ${referenciaPedido ?? saleId}:`, err);
    return { membresias: [], error: 'error_activacion' };
  }
}

function getServiceRoleClient(): SupabaseClient {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error('Missing Supabase environment variables (service role)');
  }
  return createClient(supabaseUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Corrige el contenido de la notificación de "pago registrado" que creó el
 * trigger trg_notify_payment_registered al insertarse el payment del website.
 * El trigger usa NEW.method (el submétodo: nequi, daviplata, etc.), pero el
 * método real es la pasarela (wompi). Actualiza el payload de la notificación
 * existente para que muestre el método correcto.
 */
async function fixPaymentNotificationMethod(
  supabase: SupabaseClient,
  organizationId: number,
  paymentId: string,
  correctMethod: string,
): Promise<void> {
  try {
    const { data: notif, error: notifError } = await supabase
      .from('notifications')
      .select('id, payload')
      .eq('organization_id', organizationId)
      .eq('payload->>payment_id', paymentId)
      .eq('payload->>type', 'payment_registered')
      .limit(1)
      .maybeSingle();

    if (notifError || !notif) return;

    const currentPayload = notif.payload as Record<string, unknown>;
    const amount = currentPayload.amount as string | undefined;
    const updatedContent = `Se registró un pago de $${amount ?? '0'} — Método: ${correctMethod}`;

    await supabase
      .from('notifications')
      .update({
        payload: { ...currentPayload, content: updatedContent },
        updated_at: new Date().toISOString(),
      })
      .eq('id', notif.id);
  } catch (err) {
    // No fallar la confirmación si la corrección de notificación falla
    console.warn('[webOrderServerConfirmation] No se pudo corregir la notificación de pago:', err);
  }
}

export const webOrderServerConfirmation = {
  /**
   * Busca o crea un cliente en `customers` a partir del email/teléfono del
   * pedido web, para que la venta entre en cartera (accounts_receivable) y en
   * el CRM aunque el checkout no haya traído `customer_id`.
   *
   * Mismo patrón que usa `/api/restaurant-reservations` (reservas de mesa).
   * Respeta Habeas Data: el cliente web ya consintió al hacer el pedido.
   *
   * @returns id del customer (existente o recién creado) o null si no hay email.
   */
  async findOrCreateCustomerFromOrder(
    supabase: SupabaseClient,
    order: WebOrder & { items?: WebOrder['items'] }
  ): Promise<string | null> {
    // Si ya viene customer_id, no hacer nada
    if (order.customer_id) return order.customer_id;

    const email = (order.customer_email || '').trim().toLowerCase();
    const phone = (order.customer_phone || '').trim() || null;
    const name = (order.customer_name || '').trim() || 'Cliente web';

    // Sin email no podemos vincular de forma fiable (el phone puede repetirse)
    if (!email) return null;

    // 1. Buscar cliente existente por email dentro de la organización
    const { data: existing, error: searchError } = await supabase
      .from('customers')
      .select('id')
      .eq('organization_id', order.organization_id)
      .ilike('email', email)
      .limit(1)
      .maybeSingle();

    if (searchError) {
      console.error('[webOrderServerConfirmation] Error buscando cliente por email:', searchError);
      return null;
    }

    if (existing?.id) {
      // Vincular el pedido al cliente encontrado
      await supabase
        .from('web_orders')
        .update({ customer_id: existing.id })
        .eq('id', order.id);
      return existing.id;
    }

    // 2. Crear cliente nuevo
    // Nota: full_name es GENERATED ALWAYS (first_name || ' ' || last_name),
    // no se puede insertar directamente.
    // La tabla customers no tiene columnas country/state — el país se infiere
    // vía fiscal_municipality_id, pero guardamos la info de envío en metadata.
    const addr = (order.delivery_address || {}) as Record<string, unknown>;
    const { data: newCustomer, error: createError } = await supabase
      .from('customers')
      .insert({
        organization_id: order.organization_id,
        branch_id: order.branch_id || null,
        first_name: name,
        email,
        phone,
        is_registered: false,
        roles: ['cliente'],
        metadata: {
          source: 'web_order',
          web_order_number: order.order_number,
          country: (addr.country || null) as string | null,
          state: (addr.state || addr.department || null) as string | null,
          state_code: (addr.state_code || null) as string | null,
        },
      })
      .select('id')
      .single();

    if (createError || !newCustomer) {
      console.error('[webOrderServerConfirmation] Error creando cliente web:', createError);
      return null;
    }

    // Vincular el pedido al nuevo cliente
    await supabase
      .from('web_orders')
      .update({ customer_id: newCustomer.id })
      .eq('id', order.id);

    return newCustomer.id;
  },

  /**
   * Crea una dirección en `customer_addresses` para el cliente resuelto, pero
   * solo si el cliente aún no tiene ninguna dirección registrada.
   *
   * La tabla `customers` no guarda país/estado directamente (se infiere vía
   * `fiscal_municipality_id`), así que la dirección de envío del pedido web se
   * persiste aquí en `customer_addresses` que sí tiene `country_code`,
   * `department`, `city` y `municipality_id`.
   */
  async ensureCustomerAddressFromOrder(
    supabase: SupabaseClient,
    order: WebOrder & { items?: WebOrder['items'] },
    customerId: string
  ): Promise<void> {
    const addr = (order.delivery_address || {}) as Record<string, unknown>;
    const addressLine = (addr.address || addr.street || '') as string;
    const city = (addr.city || '') as string;

    // Solo proceder si hay datos mínimos de dirección
    if (!addressLine || !city) return;

    try {
      // Verificar si el cliente ya tiene direcciones
      const { data: existingAddresses, error: checkError } = await supabase
        .from('customer_addresses')
        .select('id')
        .eq('organization_id', order.organization_id)
        .eq('customer_id', customerId)
        .limit(1);

      if (checkError) {
        console.error('[webOrderServerConfirmation] Error verificando direcciones del cliente:', checkError);
        return;
      }

      // Si ya tiene al menos una dirección, no crear otra
      if (existingAddresses && existingAddresses.length > 0) return;

      const { error: addrError } = await supabase
        .from('customer_addresses')
        .insert({
          organization_id: order.organization_id,
          customer_id: customerId,
          label: 'Principal',
          recipient_name: order.customer_name || '',
          recipient_phone: order.customer_phone || '',
          address_line1: addressLine,
          city,
          department: (addr.department || addr.state || '') as string,
          country_code: (addr.country || null) as string | null,
          postal_code: (addr.postal_code || null) as string | null,
          latitude: (addr.lat || addr.latitude || null) as number | null,
          longitude: (addr.lng || addr.longitude || null) as number | null,
          delivery_instructions: (addr.instructions || '') as string,
          is_default: true,
          is_active: true,
        });

      if (addrError) {
        console.error('[webOrderServerConfirmation] Error creando customer_address:', addrError);
      }
    } catch (addrErr) {
      console.error('[webOrderServerConfirmation] Error en ensureCustomerAddressFromOrder:', addrErr);
    }
  },

  /**
   * Auto-confirma un pedido web que ya fue pagado.
   * Idempotente: si el pedido ya tiene sale_id, no hace nada.
   *
   * @param orderId - UUID del web_order
   * @returns Resultado de la confirmación
   */
  async autoConfirmPaidOrder(orderId: string): Promise<ServerConfirmResult> {
    const supabase = getServiceRoleClient();

    // 1. Cargar el pedido con items
    const { data: order, error: loadError } = await supabase
      .from('web_orders')
      .select(`*, items:web_order_items(*)`)
      .eq('id', orderId)
      .single();

    if (loadError || !order) {
      throw new Error(`Pedido no encontrado: ${orderId}`);
    }

    // 2. Idempotencia: si ya tiene sale_id, no duplicar. Con la confirmación
    //    completa (E2) se sigue: la RPC termina lo que falte (pedido huérfano
    //    con venta sin líneas ni comanda) o responde que ya estaba completo.
    if (order.sale_id && !confirmacionCompletaActiva()) {
      return {
        saleId: order.sale_id,
        stockErrors: [],
      };
    } else {
      // Sin venta, o confirmación completa activa: se confirma (idempotente).
    }

    // 3. Verificar que esté pagado. Excepción (2026-11-24): contraentrega con el anticipo pagado
    //    (`partial`): se confirma como lo haría el botón «Confirmar pedido», sin factura ni pago
    //    nuevos (el resto se cobra en la puerta con fn_cobrar_pedido_web_en_caja).
    //    SG-40: pagado al 100 % con el anticipo va SIEMPRE por aquí, aunque la base ya lo tenga
    //    `paid`: nunca por confirmOrder (crearía factura y pago al confirmar, antes de la entrega).
    if (order.payment_status !== 'paid' || anticipoCubreTotal(order)) {
      const decision = confirmacionPorAnticipo(order);
      if (decision === 'confirmar') {
        return this.confirmarContraentregaConAnticipo(supabase, order);
      } else if (decision === 'ya_confirmado') {
        // Reintento, o ya lo confirmó una persona: solo se asegura el «pagado» del 100 % (idempotente).
        await marcarPagadoPorAnticipoTotal(supabase, order);
        return { saleId: order.sale_id ?? '', stockErrors: [] };
      } else if (decision === 'anticipo_vencido') {
        // Anticipo pagado con el pedido vencido y sin reactivar: nada que confirmar.
        return { saleId: '', stockErrors: [], anticipoVencido: true };
      } else if (order.payment_status === 'paid') {
        // SG-40: pagado con el anticipo pero cerrado (cancelado, vencido…): no se confirma aquí.
        return { saleId: order.sale_id ?? '', stockErrors: [] };
      } else {
        throw new Error(`El pedido ${order.order_number} no está pagado (status: ${order.payment_status})`);
      }
    }

    return this.confirmOrder(supabase, order);
  },

  /**
   * Confirma SOLO un pedido contraentrega cuyo anticipo acaba de pagarse en línea, con la misma
   * regla que el botón «Confirmar pedido» de Pedidos online para ese pedido
   * (`webOrderConfirmationService.confirmarCompleto` con `markAsPaid=false`):
   *
   * 1. `fn_confirmar_pedido_web_completo` con `p_pagado=false` y `p_marcar_confirmado=true`: venta
   *    pendiente (balance = total), líneas, stock (descuenta y libera la reserva UNA vez: la RPC es
   *    idempotente) y comanda, y el pedido queda «Confirmado» con `payment_status='partial'`. Todo
   *    en una transacción: si algo falla, el pedido sigue «Pendiente» con el anticipo pagado.
   * 2. Membresías (`p_pagado=null`, como la ruta del botón), cupón y envío (cod = total − anticipo,
   *    `contraentregaDePedidoWeb`): los mismos servicios compartidos, idempotentes.
   *
   * NO crea factura, pago ni cartera: el anticipo sigue como pago `web_order` (concepto
   * `anticipo_contraentrega`) y pasa a la factura cuando se cobra el resto en la puerta
   * (`fn_cobrar_pedido_web_en_caja`). Así no hay pagos duplicados ni dos facturas.
   *
   * Sin el interruptor de la confirmación completa (o sin la función en la base) no confirma: el
   * pedido queda «Pendiente» como hoy y se deja la nota para confirmarlo a mano.
   */
  async confirmarContraentregaConAnticipo(
    supabase: SupabaseClient,
    order: WebOrder & { items?: WebOrder['items'] },
  ): Promise<ServerConfirmResult> {
    try {
      if (!confirmacionCompletaActiva()) {
        throw new Error('CONFIRMACION_COMPLETA_INACTIVA');
      } else {
        // Interruptor encendido (producción): sigue abajo.
      }
      const userId = await this.resolveUserId(supabase, order);
      const customerId = order.customer_id ?? null;
      const tiempos = await this.tiemposEstimados(supabase, order);
      const ahora = Date.now();
      const listo = Date.parse(tiempos.estimatedReadyAt);
      const entrega = tiempos.estimatedDeliveryAt ? Date.parse(tiempos.estimatedDeliveryAt) : null;
      const prepMin = Math.max(0, Math.round((listo - ahora) / 60000));
      const transitMin = entrega !== null && esDomicilio(order.delivery_type)
        ? Math.max(0, Math.round((entrega - listo) / 60000))
        : null;
      const reparto = repartirTotalesPedidoWeb(order);
      avisarSiNoCuadra(reparto, order);

      const r = await confirmarPedidoWebCompleto(supabase, order, {
        prepMin,
        transitMin,
        pagado: false,
        customerId,
        userId,
        marcarConfirmado: true,
        reparto,
      });
      if (!r) throw new Error('FUNCION_AUSENTE: fn_confirmar_pedido_web_completo');
      if (!r.sale_id) throw new Error(`El pedido ${order.order_number} no devolvió venta`);
      const saleId = r.sale_id;
      const stockErrors = erroresDeStock(r.stock);
      // SG-40: anticipo = 100 % → pedido pagado y venta sin saldo, sin ingreso ni factura (idempotente).
      await marcarPagadoPorAnticipoTotal(supabase, order);
      if (r.ya_completo) return { saleId, stockErrors };

      const membresias = r.items_creados > 0
        ? await activarMembresiasVentaWeb(supabase, saleId, order.order_number, null)
        : { membresias: [], error: null };
      if (order.coupon_code) {
        await redimirCuponPedidoWeb(supabase, order, saleId);
      }

      let shipmentId: string | undefined;
      if (esDomicilio(order.delivery_type)) {
        try {
          const { deliveryIntegrationService } = await import('./deliveryIntegrationService');
          const shipment = await deliveryIntegrationService.createShipmentFromWebOrder(order, {
            client: supabase,
            customerId,
          });
          shipmentId = shipment.id;
          // La función de la base ya guardó los tiempos del pedido; el envío se creó con el pedido
          // leído antes: si quedó sin fecha estimada, se copia ahora (nunca null por el orden).
          await deliveryIntegrationService.completarFechaEstimadaEnvio(supabase, order.id, order.organization_id);
        } catch (shipError) {
          // Como el botón: el envío nunca tumba la confirmación (queda recuperable).
          console.error('[webOrderServerConfirmation] Envío del pedido contraentrega sin crear:', shipError);
        }
      }

      if (stockErrors.length > 0) {
        await this.anotarPedido(supabase, order, 'CONFIRMADO SOLO CON AVISOS DE STOCK', stockErrors.join('; '));
      } else {
        // Sin avisos: nada que anotar.
      }
      // Membresías sin activar: la venta ya es del pedido y la base es idempotente; quedan en el log
      // (no se devuelven: la tienda solo avisa membresías pagadas).
      if (membresias.error) {
        console.error(`[webOrderServerConfirmation] Pedido ${order.order_number}: membresía sin activar (${membresias.error})`);
      }
      return { saleId, shipmentId, stockErrors };
    } catch (err) {
      const motivo = err instanceof Error ? err.message : String(err);
      await this.anotarPedido(supabase, order, 'CONFIRMACIÓN AUTOMÁTICA FALLIDA', `${motivo}. El anticipo sigue pagado: confirma el pedido a mano`);
      throw err;
    }
  },

  /**
   * Deja constancia en `internal_notes` (la nota del equipo que se ve en el detalle del pedido),
   * como las marcas del anticipo de la base, con la hora en la zona de la organización. No lanza.
   */
  async anotarPedido(
    supabase: SupabaseClient,
    order: Pick<WebOrder, 'id' | 'order_number' | 'organization_id'>,
    titulo: string,
    detalle: string,
  ): Promise<void> {
    try {
      const { data } = await supabase.from('web_orders').select('internal_notes').eq('id', order.id).maybeSingle();
      const previas = ((data as { internal_notes?: string | null } | null)?.internal_notes ?? '').trim();
      const zona = await getOrganizationTimezone(order.organization_id, supabase);
      const linea = `[${titulo} ${formatDateTimeInTz(new Date(), zona)}] ${detalle}`.slice(0, 1000);
      const { error } = await supabase
        .from('web_orders')
        .update({ internal_notes: previas ? `${previas}\n${linea}` : linea })
        .eq('id', order.id);
      if (error) console.error('[webOrderServerConfirmation] No se pudo anotar el pedido', { pedido: order.order_number, code: error.code });
    } catch (err) {
      console.error('[webOrderServerConfirmation] No se pudo anotar el pedido', { pedido: order.order_number, err });
    }
  },

  /**
   * Cuando el pedido ya tenía venta (la confirmó otro camino), la referencia de
   * la pasarela debe quedar en el pago que sobrevive: si el pago de la factura
   * de esa venta no la tiene, se le pone la del pedido. Ver ADR-CC-011.
   */
  async conservarReferenciaPasarela(
    supabase: SupabaseClient,
    order: WebOrder,
    saleId: string
  ): Promise<void> {
    const referencia = order.payment_reference;
    if (!referencia) return;

    const { data: factura } = await supabase
      .from('invoice_sales')
      .select('id')
      .eq('sale_id', saleId)
      .neq('status', 'void')
      .limit(1)
      .maybeSingle();
    if (!factura) return;

    const { error } = await supabase
      .from('payments')
      .update({ reference: referencia })
      .eq('source', 'invoice_sales')
      .eq('source_id', factura.id)
      .eq('status', 'completed')
      .is('reference', null);
    if (error) {
      console.error('[webOrderServerConfirmation] No se pudo conservar la referencia de la pasarela:', error.message);
    }
  },

  /**
   * Minutos de preparación para la comanda del pedido pagado en línea: los
   * mismos defaults del paso 9 (restaurante 30 min; las demás verticales,
   * 1 día de empacado). Si el negocio encendió «Usar estos tiempos al
   * confirmarse solo» (Configuración › Punto de venta › Pedidos online), los
   * de su sede y tipo de entrega.
   */
  async minutosPreparacion(
    supabase: SupabaseClient,
    order: Pick<WebOrder, 'organization_id'> & Partial<Pick<WebOrder, 'branch_id' | 'delivery_type' | 'delivery_address'>>,
  ): Promise<number> {
    const configurados = await tiemposAutoConfirmacion(supabase, order);
    if (configurados) {
      return configurados.prepMin;
    } else {
      // Sin configuración (o apagada): lo de siempre, abajo.
    }
    const { data } = await supabase
      .from('organizations')
      .select('type_id')
      .eq('id', order.organization_id)
      .maybeSingle();
    return (data?.type_id ?? 3) === 1 ? 30 : 24 * 60;
  },

  /**
   * Hora estimada de «listo» y de entrega de un pedido que se confirma solo (paso 9).
   * Dependen del tipo de organización:
   * - Restaurant (type_id=1): 30 min listo, 60 min entrega (mismo ciudad)
   * - Retail (type_id=3): 1 día empacado, N días entrega (según shipping_rates)
   * - Otros: defaults razonables
   * Si el negocio encendió «Usar estos tiempos al confirmarse solo»
   * (Configuración › Punto de venta › Pedidos online), mandan sus tiempos
   * por sede y tipo de entrega (`tiemposPedidos.ts`); si no, lo de siempre.
   * Una sola regla para el pago en línea y para la contraentrega con anticipo pagado.
   */
  async tiemposEstimados(
    supabase: SupabaseClient,
    order: WebOrder,
  ): Promise<{ estimatedReadyAt: string; estimatedDeliveryAt: string | null }> {
    const configurados = await tiemposAutoConfirmacion(supabase, order);
    const { data: orgForType } = configurados
      ? { data: null }
      : await supabase
          .from('organizations')
          .select('type_id')
          .eq('id', order.organization_id)
          .maybeSingle();
    const orgTypeId = orgForType?.type_id ?? 3;

    let estimatedReadyAt: string;
    let estimatedDeliveryAt: string | null = null;

    if (configurados) {
      estimatedReadyAt = configurados.estimatedReadyAt.toISOString();
      if (esDomicilio(order.delivery_type) && configurados.estimatedDeliveryAt) {
        estimatedDeliveryAt = configurados.estimatedDeliveryAt.toISOString();
      }
    } else if (orgTypeId === 1) {
      // Restaurante: minutos
      estimatedReadyAt = new Date(Date.now() + 30 * 60000).toISOString();
      if (esDomicilio(order.delivery_type)) {
        estimatedDeliveryAt = new Date(Date.now() + 60 * 60000).toISOString();
      }
    } else {
      // Retail y otros: días
      // Empacado: 1 día por defecto
      estimatedReadyAt = new Date(Date.now() + 24 * 60 * 60000).toISOString();

      if (esDomicilio(order.delivery_type)) {
        // Buscar tarifa de envío con estimated_transit_days
        // Sin tarifa con días: la entrega de fábrica de comercio (15 días desde el 2026-11-28).
        let transitDays = aMinutos(FABRICA_ENTREGA_COMERCIO) / (24 * 60);
        try {
          const addr = (order.delivery_address || {}) as Record<string, unknown>;
          const destCity = (addr.city || '') as string;

          // Intentar match por destination_city primero
          const rateQuery = supabase
            .from('shipping_rates')
            .select('estimated_transit_days')
            .eq('organization_id', order.organization_id)
            .eq('is_active', true)
            .not('estimated_transit_days', 'is', null)
            .order('created_at', { ascending: false })
            .limit(1);

          if (destCity) {
            const { data: cityRate } = await rateQuery
              .eq('destination_city', destCity)
              .maybeSingle();

            if (cityRate?.estimated_transit_days) {
              transitDays = cityRate.estimated_transit_days;
            } else {
              // Fallback: cualquier tarifa activa con días configurados
              const { data: anyRate } = await rateQuery.maybeSingle();
              if (anyRate?.estimated_transit_days) {
                transitDays = anyRate.estimated_transit_days;
              }
            }
          } else {
            const { data: anyRate } = await rateQuery.maybeSingle();
            if (anyRate?.estimated_transit_days) {
              transitDays = anyRate.estimated_transit_days;
            }
          }
        } catch (rateErr) {
          console.warn('[webOrderServerConfirmation] No se pudo obtener transit days de shipping_rates:', rateErr);
        }

        estimatedDeliveryAt = new Date(Date.now() + transitDays * 24 * 60 * 60000).toISOString();
      }
    }

    return { estimatedReadyAt, estimatedDeliveryAt };
  },

  /**
   * Resuelve un user_id válido para registros que requieren NOT NULL (sales.user_id).
   * Prioriza `confirmed_by` del pedido; si es null (pedido auto-confirmado por
   * webhook del website sin sesión de usuario), usa `organizations.created_by`
   * (el creador/owner de la organización) como fallback.
   */
  async resolveUserId(
    supabase: SupabaseClient,
    order: WebOrder & { items?: WebOrder['items'] }
  ): Promise<string | null> {
    if (order.confirmed_by) return order.confirmed_by;

    try {
      const { data: org, error } = await supabase
        .from('organizations')
        .select('created_by')
        .eq('id', order.organization_id)
        .maybeSingle();

      if (error || !org?.created_by) {
        console.warn('[webOrderServerConfirmation] No se pudo resolver user_id fallback (organizations.created_by):', error?.message);
        return null;
      }
      return org.created_by as string;
    } catch (err) {
      console.warn('[webOrderServerConfirmation] Error resolviendo user_id fallback:', err);
      return null;
    }
  },

  /**
   * Confirma un pedido web creando toda la cadena contable + inventario.
   * Recibe el cliente Supabase ya creado (service role).
   */
  async confirmOrder(
    supabase: SupabaseClient,
    order: WebOrder & { items?: WebOrder['items'] }
  ): Promise<ServerConfirmResult> {
    const now = new Date().toISOString();
    const stockErrors: string[] = [];

    // ── 0. Cliente automático: buscar/crear customer por email ──
    // Si el pedido no trae customer_id, intentamos vincularlo a un cliente
    // existente (por email) o crear uno nuevo, para que la venta entre en
    // cartera (accounts_receivable) y en el CRM. (F11.6)
    let customerId = order.customer_id || null;
    if (!customerId) {
      try {
        customerId = await this.findOrCreateCustomerFromOrder(supabase, order);
        if (customerId) {
          // Actualizar la referencia local para el resto del flujo
          (order as { customer_id?: string | null }).customer_id = customerId;
        }
      } catch (custError) {
        console.error('[webOrderServerConfirmation] Error en cliente automático:', custError);
      }
    }

    // ── 0a. Persistir dirección de envío en customer_addresses ──
    // Si se resolvió un cliente (venga del pedido o se creó/encontró ahora),
    // y el pedido trae dirección de envío con country/state/city, crear el
    // registro de dirección solo si el cliente no tiene ninguna aún.
    if (customerId) {
      try {
        await this.ensureCustomerAddressFromOrder(supabase, order, customerId);
      } catch (addrError) {
        console.error('[webOrderServerConfirmation] Error persistiendo dirección del cliente:', addrError);
      }
    }

    // ── 0b. Resolver user_id (sales.user_id es NOT NULL) ──
    // Para pedidos auto-confirmados por webhook sin sesión de usuario,
    // usar organizations.created_by como fallback.
    const userId = await this.resolveUserId(supabase, order);

    // ── 1-3. Venta, líneas, stock (y, con E2, comanda) ──
    const saleDate = order.created_at || now;
    let saleId: string;
    let membresias: { membresias: MembresiaVendida[]; error: string | null };
    let completo: ResultadoConfirmacionCompleta | null = null;
    // El descuento de pedido (cupón/promoción del sitio) se prorratea en las
    // líneas de venta y de factura: una sola regla (webOrderTotals.ts).
    const reparto = repartirTotalesPedidoWeb(order);
    avisarSiNoCuadra(reparto, order);

    if (confirmacionCompletaActiva()) {
      // Una sola transacción idempotente (fn_confirmar_pedido_web_completo):
      // venta, líneas ya calculadas, stock y comanda de cocina. Sin marcar el
      // estado: la factura va antes (trg_auto_journal_web_order).
      completo = await confirmarPedidoWebCompleto(supabase, order, {
        prepMin: await this.minutosPreparacion(supabase, order),
        pagado: true,
        customerId,
        userId,
        marcarConfirmado: false,
        reparto,
      });
    } else {
      // Interruptor apagado: camino de siempre (abajo).
    }

    if (completo) {
      if (!completo.sale_id) throw new Error(`El pedido ${order.order_number} no devolvió venta`);
      saleId = completo.sale_id;
      stockErrors.push(...erroresDeStock(completo.stock));
      if (completo.ya_completo || completo.table_session_id) {
        await this.conservarReferenciaPasarela(supabase, order, saleId);
        return { saleId, stockErrors };
      }
      membresias = await activarMembresiasVentaWeb(supabase, saleId, order.order_number);
    } else {
      // ── 1. Crear la venta (una sola vez por pedido) ──
      // fn_confirmar_pedido_web toma el pedido con FOR UPDATE: si otro camino
      // (el botón «Confirmar pedido» de Pedidos online) ya creó la venta, la
      // devuelve con creada=false y aquí no se crea nada más. Ver ADR-CC-011.
      // La venta es source='web', fuera de caja POS, con la fecha del pedido.
      const { data: confirmacion, error: saleError } = await supabase.rpc('fn_confirmar_pedido_web', {
        p_order_id: order.id,
        p_customer_id: customerId,
        p_user_id: userId,
        p_pagado: true,
      });

      if (saleError) throw new Error(`Error creando sale: ${saleError.message}`);
      const { sale_id: saleIdCreada, creada } = (confirmacion ?? {}) as { sale_id?: string; creada?: boolean };
      if (!saleIdCreada) throw new Error(`El pedido ${order.order_number} no devolvió venta`);

      if (!creada) {
        await this.conservarReferenciaPasarela(supabase, order, saleIdCreada);
        return { saleId: saleIdCreada, stockErrors };
      }
      saleId = saleIdCreada;

      // ── 2. Crear sale_items ──
      // El descuento de pedido (cupón/promoción del sitio web) se prorratea en
      // las líneas: es la única forma de que factura y cartera lo vean. Ver
      // `webOrderTotals.ts`.
      const saleItems = lineasVentaPedidoWeb(order, reparto).map((l) => ({ sale_id: saleId, ...l }));

      if (saleItems.length > 0) {
        const { error: itemsError } = await supabase
          .from('sale_items')
          .insert(saleItems);
        if (itemsError) throw new Error(`Error creando sale_items: ${itemsError.message}`);
      }

      // ── 2.1. Membresías (docs/design/MEMBRESIAS-FASE-1-2.md §4, «Tienda web») ──
      // El pago ya lo aprobó la pasarela: la base crea/activa las membresías de
      // las líneas del pedido. Nunca lanza: la venta ya quedó ligada al pedido
      // (`fn_confirmar_pedido_web`), y un error aquí dejaría el pedido a medias
      // para siempre (un reintento devuelve creada=false). Ver la función.
      membresias = await activarMembresiasVentaWeb(supabase, saleId, order.order_number);

      // ── 3. Stock: descuento con receta, liberar la reserva y vender seriales ──
      // Una sola RPC (inventario B9, fn_pedido_web_confirmar_stock), la misma del botón «Confirmar
      // pedido». Antes aquí se liberaba la reserva restando qty_reserved a mano (sin receta ni lote) y
      // el evento de los seriales se insertaba con una columna inexistente. No bloquea la confirmación:
      // los errores por línea vuelven en `errores`.
      const { data: stockRes, error: stockRpcError } = await supabase.rpc('fn_pedido_web_confirmar_stock', {
        p_order_id: order.id,
        p_sale_id: saleId,
        p_user_id: userId,
      });
      if (stockRpcError) {
        stockErrors.push(`Stock del pedido: ${stockRpcError.message}`);
      } else {
        const r = (stockRes ?? {}) as { errores?: string[]; seriales?: number };
        stockErrors.push(...(r.errores ?? []));
        if (r.seriales) console.log(`✅ ${r.seriales} seriales vendidos desde pedido web ${order.order_number}`);
      }
    }

    // ── 4. Cupón: la redención se registra contra la venta, la misma regla del
    // botón «Confirmar pedido» (`redimirCuponPedidoWeb`, idempotente por venta).
    // Antes este camino no redimía nunca: el pedido pagado por pasarela no
    // contaba el uso del cupón ni dejaba rastro en coupon_redemptions.
    if (order.coupon_code) {
      await redimirCuponPedidoWeb(supabase, order, saleId);
    }

    // ── 5. Crear factura de venta (invoice_sales + invoice_items) ──
    // Adquiriente (20261125170000): con NIT, la empresa del checkout; si no, el cliente resuelto
    // arriba. La venta y el envío conservan a la persona (customerId) como contacto.
    const clienteFactura = await clienteFacturaPedidoWebId(supabase, order.id, customerId);
    let invoiceId: string | undefined;
    let invoiceNumber: string | undefined;
    let invoiceCurrency: string | null = null;

    // Reintento de la confirmación completa: si la venta ya tiene factura, se
    // reutiliza (no se crea otra ni se consume otro consecutivo).
    if (completo) {
      const { data: facturaPrevia } = await supabase
        .from('invoice_sales')
        .select('id, number, currency')
        .eq('organization_id', order.organization_id)
        .eq('sale_id', saleId)
        .neq('status', 'void')
        .order('created_at', { ascending: true })
        .limit(1)
        .maybeSingle();
      if (facturaPrevia) {
        invoiceId = facturaPrevia.id;
        invoiceNumber = facturaPrevia.number ?? undefined;
        invoiceCurrency = facturaPrevia.currency ?? null;
      }
    } else {
      // Camino de siempre: la venta se acaba de crear y no tiene factura.
    }

    if (!invoiceId) try {
      invoiceNumber = await generateInvoiceNumberWithClient(supabase, order.organization_id, 'FACT');

      const { data: invoice, error: invoiceError } = await supabase
        .from('invoice_sales')
        .insert({
          organization_id: order.organization_id,
          branch_id: order.branch_id,
          customer_id: clienteFactura,
          sale_id: saleId,
          number: invoiceNumber,
          issue_date: saleDate,
          due_date: saleDate,
          // Sin moneda: el pedido web no la trae y el trigger
          // trg_00_moneda_base_por_defecto pone la base de la organización.
          currency: null,
          subtotal: Number(order.subtotal) || 0,
          tax_total: Number(order.tax_total) || 0,
          total: Number(order.total) || 0,
          balance: 0,
          status: 'paid',
          payment_method: mapWebPaymentMethodToInvoice(order.payment_method),
          payment_terms: 0,
          // El trigger fn_recalc_invoice_totals deriva la base con el modo de la
          // cabecera: tiene que ser el mismo de las líneas (F-42).
          tax_included: facturaWebConImpuestoIncluido(reparto),
          created_by: userId,
          notes: `Factura generada automáticamente desde pedido web ${order.order_number}`,
        })
        .select('id, number, currency')
        .single();

      if (invoiceError) {
        console.error('Error creando invoice_sales:', invoiceError);
      } else {
        invoiceId = invoice.id;
        invoiceNumber = invoice.number;
        invoiceCurrency = invoice.currency ?? null;

        // Líneas de la factura. El trigger fn_recalc_invoice_totals pisa
        // invoice_sales.total con SUM(total_line), así que las líneas tienen que
        // reproducir order.total exactamente: productos con el descuento de
        // pedido prorrateado, envío y propina como líneas propias. Si falta
        // cualquiera de esos componentes, la factura queda con saldo fantasma
        // (descuento) o con sobrepago (envío/propina). Ver `webOrderTotals.ts`.
        // Tarifa, código y modo de cada línea salen del resolver único (F-42),
        // con el cliente de servidor de esta confirmación.
        const invoiceItems = await lineasFacturaWebConImpuesto(
          order,
          invoice.id,
          (input) => resolveLineTaxWith(supabase, input),
          reparto,
        );

        if (invoiceItems.length > 0) {
          const { error: invItemsError } = await supabase
            .from('invoice_items')
            .insert(invoiceItems);
          if (invItemsError) {
            console.error('Error creando invoice_items:', invItemsError);
          } else {
            // Comprobación contra la base: lo que el trigger dejó como total de
            // la factura tiene que ser lo que el cliente pagó. Si no, se deja
            // rastro en el log en vez de descubrirlo en cartera semanas después.
            const { data: facturaRecalculada } = await supabase
              .from('invoice_sales')
              .select('total')
              .eq('id', invoice.id)
              .maybeSingle();
            const totalFactura = Number(facturaRecalculada?.total);
            const totalPedido = Number(order.total) || 0;
            if (Number.isFinite(totalFactura) && Math.abs(totalFactura - totalPedido) >= 0.01) {
              console.error(
                `[webOrderServerConfirmation] Factura ${invoice.number} del pedido ${order.order_number} quedó en ${totalFactura} pero el pedido vale ${totalPedido}: revisar líneas.`,
              );
            }
          }
        }

        // Vincular los seriales vendidos en el paso 4.1 con la factura recién creada
        try {
          await supabase
            .from('serial_numbers')
            .update({ invoice_sale_id: invoice.id, updated_at: new Date().toISOString() })
            .eq('sale_id', saleId)
            .eq('status', 'sold')
            .eq('web_order_id', order.id);
        } catch (serialLinkErr) {
          console.warn('⚠️ Error vinculando seriales a factura web:', serialLinkErr);
        }
      }
    } catch (invError) {
      console.error('Error en creación de factura:', invError);
    }

    // ── 6. Crear registro de pago (payments) ──
    let paymentId: string | undefined;

    // Reintento de la confirmación completa con la factura reutilizada: si ya
    // tiene su pago, no se crea otro (el del sitio ya se movió a la factura en
    // la primera pasada y el paso de abajo no lo encontraría).
    if (completo && invoiceId) {
      const { data: pagoPrevio } = await supabase
        .from('payments')
        .select('id')
        .eq('source', 'invoice_sales')
        .eq('source_id', invoiceId)
        .eq('status', 'completed')
        .limit(1)
        .maybeSingle();
      if (pagoPrevio) paymentId = pagoPrevio.id;
    } else {
      // Camino de siempre: la factura es nueva y no tiene pago.
    }

    if (invoiceId && !paymentId) {
      try {
        // Verificar si ya existe un pago del webhook/website de la pasarela.
        // El website inserta el payment con status='paid', mientras que el ERP
        // usa 'completed'. Aceptar ambos para evitar duplicar el pago (y la
        // notificación que dispara el trigger trg_notify_payment_registered).
        const { data: existingPayment } = await supabase
          .from('payments')
          .select('id')
          .eq('source', 'web_order')
          .eq('source_id', order.id)
          .in('status', ['paid', 'completed'])
          .limit(1)
          .maybeSingle();

        if (existingPayment) {
          // Vincular el pago existente a la factura.
          // Mapear el submétodo (nequi, daviplata, pse, card) a la pasarela real
          // (wompi) para que la notificación muestre el método correcto.
          // Normalizar status a 'completed': el website inserta el payment con
          // status='paid', pero fn_invoice_sales_paid (usada por los triggers
          // fn_recalc_invoice_totals / fn_recalc_invoice_balance_from_payments)
          // SOLO cuenta pagos con status='completed'. Sin esta normalización la
          // factura queda con balance=total aunque el pago exista, y se crea una
          // cuenta por cobrar fantasma con saldo.
          const mappedMethod = mapWebPaymentMethodToInvoice(order.payment_method);
          await supabase
            .from('payments')
            .update({
              source: 'invoice_sales',
              source_id: invoiceId,
              method: mappedMethod,
              status: 'completed',
            })
            .eq('id', existingPayment.id);
          paymentId = existingPayment.id;

          // El trigger trg_notify_payment_registered ya creó una notificación con
          // el submétodo (ej: "Método: nequi") al insertarse el payment del website.
          // Corregir el contenido para que muestre la pasarela real (wompi).
          await fixPaymentNotificationMethod(
            supabase,
            order.organization_id,
            existingPayment.id,
            mappedMethod,
          );
        } else {
          // Crear pago nuevo
          const { data: payment, error: paymentError } = await supabase
            .from('payments')
            .insert({
              organization_id: order.organization_id,
              branch_id: order.branch_id,
              source: 'invoice_sales',
              source_id: invoiceId,
              amount: Number(order.total) || 0,
              method: mapWebPaymentMethodToInvoice(order.payment_method),
              // payments.currency es NOT NULL y no tiene trigger: la moneda de
              // la factura que se paga y, si no la trae, la base de la
              // organización del pedido.
              currency:
                normalizarCodigoMoneda(invoiceCurrency) ??
                (await resolveOrgCurrency(supabase, order.organization_id)).code,
              status: 'completed',
              created_by: userId,
            })
            .select('id')
            .single();

          if (paymentError) {
            console.error('Error creando payment:', paymentError);
          } else {
            paymentId = payment.id;
          }
        }
      } catch (payError) {
        console.error('Error en creación de pago:', payError);
      }
    }

    // ── 7. Crear cuenta por cobrar (si hay customer_id) ──
    let accountReceivableId: string | undefined;

    if (clienteFactura && invoiceId) {
      try {
        // Verificar si ya existe
        const { data: existingAR } = await supabase
          .from('accounts_receivable')
          .select('id')
          .eq('sale_id', saleId)
          .maybeSingle();

        if (existingAR) {
          accountReceivableId = existingAR.id;
        } else {
          const { data: ar, error: arError } = await supabase
            .from('accounts_receivable')
            .insert({
              organization_id: order.organization_id,
              customer_id: clienteFactura,
              sale_id: saleId,
              amount: Number(order.total) || 0,
              balance: 0,
              due_date: now,
              status: 'paid',
            })
            .select('id')
            .single();

          if (arError) {
            console.error('Error creando accounts_receivable:', arError);
          } else {
            accountReceivableId = ar.id;
          }
        }
      } catch (arError) {
        console.error('Error en creación de cuenta por cobrar:', arError);
      }
    }

    // ── 8. Crear shipment (envío) si es delivery ──
    // Una sola ruta de creación: la misma que usa la confirmación manual desde el POS.
    // Antes había aquí un INSERT propio con otro formato de guía, sin fecha estimada, sin
    // evento de creación y sin shipment_items; cualquier arreglo en una ruta no llegaba a
    // la otra. Se le pasa el service role y el cliente ya resuelto (customerId), que puede
    // diferir de order.customer_id.
    let shipmentId: string | undefined;

    if (order.delivery_type === 'delivery_own' || order.delivery_type === 'delivery_third_party') {
      try {
        const { deliveryIntegrationService } = await import('./deliveryIntegrationService');
        const shipment = await deliveryIntegrationService.createShipmentFromWebOrder(order, {
          client: supabase,
          customerId: customerId ?? null,
        });
        shipmentId = shipment.id;
      } catch (shipError) {
        // Nunca fallar la confirmación del pedido por el envío: queda recuperable.
        console.error('Error en creación de envío:', shipError);
      }
    }

    // ── 9. Actualizar web_orders ──
    const { estimatedReadyAt, estimatedDeliveryAt } = await this.tiemposEstimados(supabase, order);

    if (completo) {
      // Confirmación completa (E2): el estado y los tiempos van por separado.
      // El sitio ya marca 'confirmed' junto con payment_status='paid' antes de
      // llamar a /auto-confirm, así que exigir 'pending' para todo dejaba el
      // pedido pagado en línea sin hora estimada.
      // a) Estado: solo avanza desde 'pending'; un reintento nunca retrocede
      //    un pedido que ya está en preparing, ready o delivered.
      const { error: estadoError } = await supabase
        .from('web_orders')
        .update({ sale_id: saleId, status: 'confirmed', confirmed_at: now })
        .eq('id', order.id)
        .eq('status', 'pending');
      if (estadoError) {
        console.error('Error actualizando el estado del web_order:', estadoError);
      }
      // b) Tiempos estimados: se escriben si faltan y el pedido sigue en
      //    pending o confirmed (no se pisan los de un pedido ya avanzado).
      const { error: tiemposError } = await supabase
        .from('web_orders')
        .update({
          estimated_ready_at: estimatedReadyAt,
          ...(estimatedDeliveryAt ? { estimated_delivery_at: estimatedDeliveryAt } : {}),
        })
        .eq('id', order.id)
        .in('status', ['pending', 'confirmed'])
        .is('estimated_ready_at', null);
      if (tiemposError) {
        console.error('Error guardando los tiempos estimados del web_order:', tiemposError);
      }
    } else {
      // Camino de siempre: actualización incondicional, como antes.
      const { error: updateError } = await supabase
        .from('web_orders')
        .update({
          sale_id: saleId,
          status: 'confirmed',
          confirmed_at: now,
          estimated_ready_at: estimatedReadyAt,
          ...(estimatedDeliveryAt ? { estimated_delivery_at: estimatedDeliveryAt } : {}),
        })
        .eq('id', order.id);

      if (updateError) {
        console.error('Error actualizando web_order:', updateError);
      }
    }

    // El envío se creó ANTES de guardar los tiempos (paso 8): si quedó sin fecha estimada, se copia
    // ahora la del pedido. Solo llena un null; nunca pisa una fecha que ya tenga el envío.
    if (shipmentId) {
      try {
        const { deliveryIntegrationService } = await import('./deliveryIntegrationService');
        await deliveryIntegrationService.completarFechaEstimadaEnvio(supabase, order.id, order.organization_id);
      } catch (err) {
        console.warn('[webOrderServerConfirmation] fecha estimada del envío sin copiar', { orderId: order.id, err });
      }
    }

    return {
      saleId,
      invoiceId,
      invoiceNumber,
      paymentId,
      accountReceivableId,
      shipmentId,
      stockErrors,
      ...(membresias.membresias.length > 0 ? { membresias: membresias.membresias } : {}),
      ...(membresias.error ? { membresiaError: membresias.error } : {}),
    };
  },
};
