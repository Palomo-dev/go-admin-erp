import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase/config';
import { getOrganizationId } from '@/lib/hooks/useOrganization';
import { stockMovementService, type SaleItemForStock } from '@/lib/services/stockMovementService';
import { serialTrackingService } from '@/lib/services/serialTrackingService';
import { porcentajeATiempo } from '@/lib/pos/pedidosWeb/listadoPedidos';
import { leerEnLotes } from '@/lib/supabase/leerEnLotes';

export type WebOrderStatus = 'pending' | 'confirmed' | 'preparing' | 'ready' | 'in_delivery' | 'delivered' | 'cancelled' | 'rejected' | 'expired';
// 'dine_in' = «Comer aquí» (QR de mesa), migración E1 (20261006124644_web_orders_dine_in).
export type DeliveryType = 'pickup' | 'delivery_own' | 'delivery_third_party' | 'dine_in';
export type PaymentStatus = 'pending' | 'paid' | 'partial' | 'refunded' | 'failed';
export type OrderSource = 'website' | 'mobile_app' | 'whatsapp' | 'phone';

/** Modificador de un ítem («Extra queso»): la tienda guarda al menos el nombre. */
export interface ModificadorPedidoWeb {
  name?: string;
  [clave: string]: unknown;
}

export interface WebOrderItem {
  id: string;
  web_order_id: string;
  product_id: number | null;
  product_name: string;
  product_sku?: string;
  quantity: number;
  unit_price: number;
  tax_amount: number;
  discount_amount: number;
  total: number;
  modifiers?: ModificadorPedidoWeb[];
  notes?: string;
  /** Carta QR: quién pidió el plato (web_order_items.diner_label, ≤40). */
  diner_label?: string | null;
  /** Le quitaron la promoción. El recálculo del pedido no se la devuelve. */
  promo_excluded?: boolean;
  promo_excluded_by?: string | null;
  promo_excluded_at?: string | null;
  promo_excluded_reason?: string | null;
  status: 'pending' | 'preparing' | 'ready' | 'cancelled';
  created_at: string;
}

export interface WebOrder {
  id: string;
  organization_id: number;
  branch_id: number;
  customer_id?: string;
  order_number: string;
  status: WebOrderStatus;
  source: OrderSource;
  subtotal: number;
  tax_total: number;
  discount_total: number;
  delivery_fee: number;
  tip_amount: number;
  total: number;
  delivery_type: DeliveryType;
  delivery_partner?: string;
  delivery_address?: {
    address?: string;
    city?: string;
    country?: string;
    state?: string;
    state_code?: string;
    department?: string;
    neighborhood?: string;
    instructions?: string;
    lat?: number;
    lng?: number;
  };
  is_scheduled: boolean;
  scheduled_at?: string;
  estimated_ready_at?: string;
  estimated_delivery_at?: string;
  payment_status: PaymentStatus;
  payment_method?: string;
  payment_method_detail?: string;
  payment_reference?: string;
  customer_name?: string;
  customer_email?: string;
  customer_phone?: string;
  customer_notes?: string;
  internal_notes?: string;
  sale_id?: string;
  confirmed_at?: string;
  confirmed_by?: string;
  ready_at?: string;
  delivered_at?: string;
  cancelled_at?: string;
  cancelled_by?: string;
  cancellation_reason?: string;
  coupon_code?: string;
  /** Mesa del «Comer aquí» (E1). La resuelve el servidor del sitio. */
  restaurant_table_id?: string | null;
  /** Sesión de mesa del POS a la que se agregó el pedido (E3). */
  table_session_id?: string | null;
  /** Contraentrega con anticipo (20261124230000): valor que se paga en línea; NULL = sin anticipo. */
  advance_amount?: number | string | null;
  advance_status?: 'pending' | 'paid' | 'expired' | null;
  advance_due_at?: string | null;
  advance_reference?: string | null;
  advance_gateway?: string | null;
  /** Factura electrónica pedida en el checkout (20261125061424) y su revisión (20261125150000). */
  billing_data?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  // Relaciones
  items?: WebOrderItem[];
  customer?: {
    id: string;
    full_name: string;
    email: string;
    phone: string;
    doc_type?: string | null;
    doc_number?: string | null;
  };
  branch?: {
    id: number;
    name: string;
  };
  /** Mesa enlazada (solo si la consulta la pide: `restaurant_table:restaurant_tables(name, zone)`). */
  restaurant_table?: { name: string; zone?: string | null } | null;
}

export interface WebOrderFilters {
  status?: WebOrderStatus[];
  delivery_type?: DeliveryType;
  source?: OrderSource;
  payment_status?: PaymentStatus[];
  date_from?: string;
  date_to?: string;
  search?: string;
  branch_id?: number;
  is_scheduled?: boolean;
}

/** Filtro extra de la búsqueda del listado: por datos del pedido o por ids (producto). */
type FiltroBusquedaPedidos = { tipo: 'texto'; termino: string } | { tipo: 'ids'; ids: string[] };

/** Ids por consulta `in`: así la URL queda muy por debajo del límite. */
const IDS_POR_CONSULTA = 100;

/**
 * Valor para un filtro dentro de `or(...)` de PostgREST: entre comillas dobles,
 * con `\` y `"` escapados, para que comas, puntos y paréntesis sean texto.
 */
export function valorFiltroPostgrest(valor: string): string {
  return `"${valor.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Más reciente primero; `id` desempata, igual que la consulta. */
function ordenPedidosRecientes(a: WebOrder, b: WebOrder): number {
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** Las columnas de `web_orders` de las que salen las tarjetas del listado. */
export type PedidoParaEstadisticas = Pick<
  WebOrder,
  'status' | 'total' | 'delivery_type' | 'source' | 'payment_status'
> & Parameters<typeof porcentajeATiempo>[0][number];

export interface EstadisticasPedidos {
  total_orders: number;
  pending_orders: number;
  completed_orders: number;
  cancelled_orders: number;
  total_revenue: number;
  avg_order_value: number;
  by_delivery_type: { type: string; count: number; revenue: number }[];
  by_source: { source: string; count: number }[];
  /** Sin confirmar (status `pending`): el «Pendientes» del Figma 447:195914. */
  unconfirmed_orders: number;
  /** % de pedidos que cumplieron la hora prometida, sobre los medidos (null sin medidos). */
  on_time_pct: number | null;
}

/**
 * Tarjetas del listado a partir de los pedidos del periodo. Es el cálculo de `getOrderStats`,
 * sin consulta: la pantalla lo usa con los pedidos que ya trajo cuando no hay filtros (son las
 * mismas filas), y se ahorra pedirlos otra vez cada 30 s.
 */
export function estadisticasDePedidos(orders: readonly PedidoParaEstadisticas[]): EstadisticasPedidos {
  const stats = {
    total_orders: orders.length,
    pending_orders: 0,
    completed_orders: 0,
    cancelled_orders: 0,
    total_revenue: 0,
    avg_order_value: 0,
    by_delivery_type: [] as { type: string; count: number; revenue: number }[],
    by_source: [] as { source: string; count: number }[],
    unconfirmed_orders: orders.filter((o) => o.status === 'pending').length,
    on_time_pct: porcentajeATiempo(orders).pct,
  };

  const deliveryTypeMap = new Map<string, { count: number; revenue: number }>();
  const sourceMap = new Map<string, number>();
  let paidOrderCount = 0;

  orders.forEach(order => {
    // Conteo por estado
    if (['pending', 'confirmed', 'preparing', 'ready', 'in_delivery'].includes(order.status)) {
      stats.pending_orders++;
    } else if (order.status === 'delivered') {
      stats.completed_orders++;
    } else if (['cancelled', 'rejected', 'expired'].includes(order.status)) {
      stats.cancelled_orders++;
    }

    // Ingresos: sumar pedidos pagados o entregados (no cancelados)
    if (order.payment_status === 'paid' || order.status === 'delivered') {
      stats.total_revenue += Number(order.total) || 0;
      paidOrderCount++;
    }

    // Por tipo de entrega
    const dt = deliveryTypeMap.get(order.delivery_type) || { count: 0, revenue: 0 };
    dt.count++;
    if (order.payment_status === 'paid' || order.status === 'delivered') {
      dt.revenue += Number(order.total) || 0;
    }
    deliveryTypeMap.set(order.delivery_type, dt);

    // Por origen
    sourceMap.set(order.source, (sourceMap.get(order.source) || 0) + 1);
  });

  stats.avg_order_value = paidOrderCount > 0 
    ? stats.total_revenue / paidOrderCount 
    : 0;

  stats.by_delivery_type = Array.from(deliveryTypeMap.entries()).map(([type, data]) => ({
    type,
    ...data,
  }));

  stats.by_source = Array.from(sourceMap.entries()).map(([source, count]) => ({
    source,
    count,
  }));

  return stats;
}

/** ¿El evento de `web_orders` es de esa sede? Sin `branch_id` en la fila, se deja pasar. */
export function eventoDeLaSede(
  payload: { new?: unknown; old?: unknown },
  sede: number,
): boolean {
  const de = (fila: unknown): number | null | undefined =>
    fila && typeof fila === 'object' && 'branch_id' in fila ? (fila as { branch_id: number | null }).branch_id : undefined;
  const actual = de(payload.new);
  const anterior = de(payload.old);
  if (actual === undefined && anterior === undefined) return true;
  // Un pedido que se MUEVE de sede interesa a las dos: la que lo pierde y la que lo recibe.
  return actual === sede || anterior === sede;
}

class WebOrdersService {
  private ordersChannel: ReturnType<typeof supabase.channel> | null = null;

  private get organizationId() {
    return getOrganizationId();
  }

  /**
   * Obtener todos los pedidos web con filtros
   */
  async getOrders(filters?: WebOrderFilters): Promise<WebOrder[]> {
    try {
      // En lotes: PostgREST corta en 1.000 filas y el listado, el tablero y el CSV necesitan
      // todos los pedidos del periodo. `id` desempata el orden para que ningún lote repita ni salte.
      const construir = (desde: number, hasta: number, extra?: FiltroBusquedaPedidos) => {
        let query = supabase
          .from('web_orders')
          .select(`
            *,
            items:web_order_items(*),
            customer:customers(id, full_name, email, phone),
            branch:branches(id, name),
            restaurant_table:restaurant_tables(name, zone)
          `)
          .eq('organization_id', this.organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });

        if (filters?.status) {
          if (Array.isArray(filters.status)) {
            query = query.in('status', filters.status);
          } else {
            query = query.eq('status', filters.status);
          }
        }

        if (filters?.delivery_type === 'dine_in') {
          // «Comer aquí»: dine_in real (E1) o el mapeo temporal del sitio (pickup
          // con la marca «[Comer aquí]» en internal_notes; ver tipoEntrega.ts).
          query = query.or('delivery_type.eq.dine_in,and(delivery_type.eq.pickup,internal_notes.ilike.*Comer aquí*)');
        } else if (filters?.delivery_type) {
          query = query.eq('delivery_type', filters.delivery_type);
        }

        if (filters?.source) {
          query = query.eq('source', filters.source);
        }

        if (filters?.payment_status && filters.payment_status.length > 0) {
          query = query.in('payment_status', filters.payment_status);
        }

        if (filters?.branch_id != null) {
          query = query.eq('branch_id', filters.branch_id);
        }

        if (filters?.date_from) {
          query = query.gte('created_at', filters.date_from);
        }

        if (filters?.date_to) {
          query = query.lte('created_at', filters.date_to);
        }

        if (filters?.is_scheduled !== undefined) {
          query = query.eq('is_scheduled', filters.is_scheduled);
        }

        if (extra?.tipo === 'texto') {
          // Número, nombre (incluye apellido), teléfono, correo y dirección (JSONB). El valor va
          // entre comillas: una coma o un paréntesis en lo que se escribe ya no rompe el filtro.
          const valor = valorFiltroPostgrest(`%${extra.termino}%`);
          query = query.or(
            [
              'order_number',
              'customer_name',
              'customer_phone',
              'customer_email',
              'delivery_address->>address',
              'delivery_address->>city',
              'delivery_address->>neighborhood',
            ]
              .map((campo) => `${campo}.ilike.${valor}`)
              .join(','),
          );
        } else if (extra?.tipo === 'ids') {
          query = query.in('id', extra.ids);
        }

        return query.range(desde, hasta);
      };

      const termino = filters?.search?.trim();
      if (!termino) return await leerEnLotes<WebOrder>((desde, hasta) => construir(desde, hasta));

      // Con búsqueda, dos consultas que se unen aquí: por los datos del pedido y por el
      // nombre de un producto. Antes los ids por producto iban todos en la misma URL
      // (`id.in.(…)`) y con una palabra común la URL pasaba del límite: 400 (2026-11-11).
      const porTexto = await leerEnLotes<WebOrder>((desde, hasta) =>
        construir(desde, hasta, { tipo: 'texto', termino }),
      );
      const yaTraidos = new Set(porTexto.map((o) => o.id));
      const faltan = (await this.idsPedidosPorProducto(termino, filters)).filter((id) => !yaTraidos.has(id));
      const porProducto: WebOrder[] = [];
      for (let i = 0; i < faltan.length; i += IDS_POR_CONSULTA) {
        const ids = faltan.slice(i, i + IDS_POR_CONSULTA);
        porProducto.push(...(await leerEnLotes<WebOrder>((desde, hasta) => construir(desde, hasta, { tipo: 'ids', ids }))));
      }
      return [...porTexto, ...porProducto].sort(ordenPedidosRecientes);
    } catch (error) {
      console.error('Error fetching web orders:', error);
      throw error;
    }
  }

  /**
   * Ids de los pedidos de la organización con un ítem cuyo producto contiene el
   * término, dentro del mismo periodo y sede del listado. Antes se buscaba en los
   * ítems de todas las organizaciones visibles y sin fecha.
   */
  private async idsPedidosPorProducto(termino: string, filters?: WebOrderFilters): Promise<string[]> {
    const filas = await leerEnLotes<{ web_order_id: string }>((desde, hasta) => {
      let query = supabase
        .from('web_order_items')
        .select('web_order_id, pedido:web_orders!inner(organization_id, branch_id, created_at)')
        .eq('pedido.organization_id', this.organizationId)
        .ilike('product_name', `%${termino}%`)
        .order('id', { ascending: true });
      if (filters?.branch_id != null) query = query.eq('pedido.branch_id', filters.branch_id);
      if (filters?.date_from) query = query.gte('pedido.created_at', filters.date_from);
      if (filters?.date_to) query = query.lte('pedido.created_at', filters.date_to);
      return query.range(desde, hasta);
    });
    return [...new Set(filas.map((f) => f.web_order_id))];
  }

  /**
   * Obtener pedidos pendientes (para notificaciones en tiempo real)
   */
  async getPendingOrders(): Promise<WebOrder[]> {
    return this.getOrders({ status: ['pending', 'confirmed', 'preparing', 'ready', 'in_delivery'] });
  }

  /**
   * Obtener un pedido por ID
   */
  async getOrderById(orderId: string): Promise<WebOrder | null> {
    try {
      const { data, error } = await supabase
        .from('web_orders')
        .select(`
          *,
          items:web_order_items(*),
          customer:customers(id, full_name, email, phone, address, city),
          branch:branches(id, name, address, phone)
        `)
        .eq('id', orderId)
        .eq('organization_id', this.organizationId)
        .single();

      if (error) throw error;
      return data;
    } catch (error) {
      console.error('Error fetching web order:', error);
      throw error;
    }
  }

  /**
   * Actualizar estado del pedido
   */
  async updateOrderStatus(
    orderId: string, 
    status: WebOrderStatus, 
    options?: { 
      cancellation_reason?: string;
      internal_notes?: string;
      estimated_ready_at?: string;
      estimated_delivery_at?: string;
    }
  ): Promise<WebOrder> {
    try {
      await this.aplicarCambioEstado(orderId, status, options);
      return this.getOrderById(orderId) as Promise<WebOrder>;
    } catch (error) {
      console.error('Error updating order status:', error);
      throw error;
    }
  }

  /**
   * Cambia el estado de varios pedidos a la vez («En preparación», «Listos»,
   * «Entregados» del listado). De `concurrencia` en `concurrencia`, sin volver a
   * leer cada pedido, y con el aviso al cliente dentro del mismo turno.
   *
   * Antes eran cientos de `updateOrderStatus` en paralelo, cada uno releyendo el
   * pedido con sus ítems y disparando su aviso: la conexión se saturaba, las
   * lecturas pasaban de 15 s y se cancelaban (AbortError, 2026-11-11).
   * Un pedido que falla no detiene a los demás: vuelve en `fallidos`.
   */
  async cambiarEstadoVarios(
    orderIds: readonly string[],
    status: WebOrderStatus,
    opciones: { concurrencia?: number; onProgreso?: (hechos: number, total: number) => void } = {},
  ): Promise<{ cambiados: string[]; fallidos: { id: string; error: unknown }[] }> {
    const cambiados: string[] = [];
    const fallidos: { id: string; error: unknown }[] = [];
    const pendientes = [...orderIds];
    const total = pendientes.length;
    const trabajador = async () => {
      for (let id = pendientes.shift(); id !== undefined; id = pendientes.shift()) {
        try {
          await this.aplicarCambioEstado(id, status, undefined, { esperarAviso: true });
          cambiados.push(id);
        } catch (error) {
          console.error('Error cambiando el estado del pedido:', id, error);
          fallidos.push({ id, error });
        }
        opciones.onProgreso?.(cambiados.length + fallidos.length, total);
      }
    };
    const hilos = Math.max(1, Math.min(opciones.concurrencia ?? 4, total));
    await Promise.all(Array.from({ length: hilos }, trabajador));
    return { cambiados, fallidos };
  }

  /** El UPDATE del cambio de estado y el aviso al cliente. Lo comparten el uno a uno y el lote. */
  private async aplicarCambioEstado(
    orderId: string,
    status: WebOrderStatus,
    options?: {
      cancellation_reason?: string;
      internal_notes?: string;
      estimated_ready_at?: string;
      estimated_delivery_at?: string;
    },
    control: { esperarAviso?: boolean } = {},
  ): Promise<void> {
    const updateData: Record<string, unknown> = { status };
    const now = new Date().toISOString();

    // Campos específicos según el estado
    switch (status) {
      case 'confirmed':
        updateData.confirmed_at = now;
        if (options?.estimated_ready_at) {
          updateData.estimated_ready_at = options.estimated_ready_at;
        }
        break;
      case 'ready':
        updateData.ready_at = now;
        break;
      case 'delivered':
        updateData.delivered_at = now;
        break;
      case 'cancelled':
      case 'rejected':
        updateData.cancelled_at = now;
        updateData.cancellation_reason = options?.cancellation_reason;
        break;
    }

    if (options?.internal_notes) {
      updateData.internal_notes = options.internal_notes;
    }

    if (options?.estimated_delivery_at) {
      updateData.estimated_delivery_at = options.estimated_delivery_at;
    }

    const { error } = await supabase
      .from('web_orders')
      .update(updateData)
      .eq('id', orderId)
      .eq('organization_id', this.organizationId);

    if (error) throw error;

    // «En reparto»: la fecha estimada se cuenta desde este despacho (tiempos de Configuración ›
    // Ventas › Pedidos online) y queda igual en el pedido y en su envío, ANTES del aviso. Si el
    // operario mandó su propia hora de entrega (`estimated_delivery_at`), esa manda.
    if (status === 'in_delivery' && !options?.estimated_delivery_at && typeof window !== 'undefined') {
      const { sincronizarFechaEstimada } = await import('@/lib/logistica/fechaEstimadaApi');
      await sincronizarFechaEstimada({ pedidos: [orderId], momento: 'despacho' });
    }

    if (control.esperarAviso) await this.avisarCambioEstado(orderId, status);
    else void this.avisarCambioEstado(orderId, status);
  }

  /**
   * Nota del equipo (`internal_notes`): conserva la marca que deja el sitio
   * («[Comer aquí] Mesa: …») y reemplaza el resto. Filtra por la organización
   * activa; la RLS del usuario hace el resto.
   */
  async actualizarNotaInterna(orderId: string, texto: string): Promise<boolean> {
    const { notasInternasConMarca } = await import('@/components/pos/pedidos-online/notasPedido');
    const { data: actual, error: errLeer } = await supabase
      .from('web_orders')
      .select('internal_notes')
      .eq('id', orderId)
      .eq('organization_id', this.organizationId)
      .maybeSingle();
    if (errLeer || !actual) return false;
    const { error } = await supabase
      .from('web_orders')
      .update({ internal_notes: notasInternasConMarca(actual.internal_notes, texto.slice(0, 1000)) })
      .eq('id', orderId)
      .eq('organization_id', this.organizationId);
    return !error;
  }

  /**
   * Avisa al cliente por correo del estado actual del pedido
   * (`POST /api/web-orders/[id]/aviso-estado`, organización de la sesión).
   * Best-effort: nunca lanza ni bloquea el cambio de estado.
   */
  async avisarCambioEstado(orderId: string, estadoEsperado?: WebOrderStatus): Promise<void> {
    try {
      const org = this.organizationId;
      const r = await fetch(`/api/web-orders/${encodeURIComponent(orderId)}/aviso-estado`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(org > 0 ? { 'x-organization-id': String(org) } : {}) },
        body: JSON.stringify(estadoEsperado ? { estado: estadoEsperado } : {}),
      });
      if (!r.ok) console.warn('[webOrders] aviso de estado sin enviar', { orderId, estado: r.status });
    } catch (err) {
      console.warn('[webOrders] aviso de estado sin enviar', { orderId, err });
    }
  }

  /**
   * Confirmar pedido
   */
  async confirmOrder(orderId: string, estimatedReadyMinutes?: number): Promise<WebOrder> {
    const estimatedReadyAt = estimatedReadyMinutes 
      ? new Date(Date.now() + estimatedReadyMinutes * 60000).toISOString()
      : undefined;

    return this.updateOrderStatus(orderId, 'confirmed', { estimated_ready_at: estimatedReadyAt });
  }

  /**
   * Marcar como en preparación
   */
  async startPreparing(orderId: string): Promise<WebOrder> {
    return this.updateOrderStatus(orderId, 'preparing');
  }

  /**
   * Marcar como listo
   */
  async markAsReady(orderId: string): Promise<WebOrder> {
    return this.updateOrderStatus(orderId, 'ready');
  }

  /**
   * Marcar como en camino (delivery)
   */
  async startDelivery(orderId: string, estimatedDeliveryMinutes?: number): Promise<WebOrder> {
    const estimatedDeliveryAt = estimatedDeliveryMinutes
      ? new Date(Date.now() + estimatedDeliveryMinutes * 60000).toISOString()
      : undefined;

    return this.updateOrderStatus(orderId, 'in_delivery', { estimated_delivery_at: estimatedDeliveryAt });
  }

  /**
   * Marcar como entregado
   */
  async markAsDelivered(orderId: string): Promise<WebOrder> {
    return this.updateOrderStatus(orderId, 'delivered');
  }

  /**
   * Cancelar pedido
   */
  async cancelOrder(orderId: string, reason: string): Promise<WebOrder> {
    await this.releaseOrderStock(orderId);
    return this.updateOrderStatus(orderId, 'cancelled', { cancellation_reason: reason });
  }

  /**
   * Rechazar pedido
   */
  async rejectOrder(orderId: string, reason: string): Promise<WebOrder> {
    await this.releaseOrderStock(orderId);
    return this.updateOrderStatus(orderId, 'rejected', { cancellation_reason: reason });
  }

  /**
   * Liberar stock reservado de un pedido (al cancelar/rechazar)
   */
  private async releaseOrderStock(orderId: string): Promise<void> {
    try {
      const { data: order } = await supabase
        .from('web_orders')
        .select('branch_id')
        .eq('id', orderId)
        .single();

      if (!order) return;

      const { data: items } = await supabase
        .from('web_order_items')
        .select('product_id, quantity')
        .eq('web_order_id', orderId);

      if (!items || items.length === 0) return;

      const stockResult = await stockMovementService.releaseStockReservation(
        order.branch_id,
        orderId,
        items.map((item: { product_id: SaleItemForStock['product_id']; quantity: number | string }) => ({ product_id: item.product_id, quantity: Number(item.quantity) }))
      );

      if (stockResult.errors.length > 0) {
        console.warn('⚠️ Error liberando reservas:', stockResult.errors);
      }
      console.log(`📦 Reservas liberadas (web order ${orderId}): ${items.length - stockResult.skipped} items`);

      // Liberar seriales reservados asociados al pedido
      try {
        const serialsResult = await serialTrackingService.releaseReservedSerials(orderId);
        if (!serialsResult.success) {
          console.warn('⚠️ Error liberando seriales reservados:', serialsResult.errors);
        }
      } catch (serialError) {
        console.warn('⚠️ Error liberando seriales reservados (no bloquea cancelación):', serialError);
      }
    } catch (error) {
      console.warn('⚠️ Error liberando stock reservado (no bloquea cancelación):', error);
    }
  }

  /**
   * Actualizar estado de pago
   */
  async updatePaymentStatus(
    orderId: string, 
    paymentStatus: PaymentStatus, 
    paymentReference?: string
  ): Promise<WebOrder> {
    try {
      // `payment_reference` solo se escribe si llega: mandarlo `undefined`
      // hacía que PostgREST guardara `null` y BORRABA la referencia que ya
      // tuviera el pedido (p. ej. al usar «Marcar pagados» en lote desde el
      // listado). Auditoría de pedidos online, 2026-09-22.
      const cambios: Record<string, unknown> = { payment_status: paymentStatus };
      if (paymentReference !== undefined) {
        cambios.payment_reference = paymentReference;
      }

      const { error } = await supabase
        .from('web_orders')
        .update(cambios)
        .eq('id', orderId)
        .eq('organization_id', this.organizationId);

      if (error) throw error;

      return this.getOrderById(orderId) as Promise<WebOrder>;
    } catch (error) {
      console.error('Error updating payment status:', error);
      throw error;
    }
  }

  /**
   * Obtener estadísticas de pedidos
   */
  async getOrderStats(dateFrom?: string, dateTo?: string, branchId?: number): Promise<EstadisticasPedidos> {
    try {
      // En lotes: con más de 1.000 pedidos en el periodo, PostgREST cortaba y la tarjeta
      // «Pedidos» se quedaba en 1.000 (org 333, 2026-11-11).
      const orders = await leerEnLotes((desde, hasta) => {
        let query = supabase
          .from('web_orders')
          .select('id, status, total, delivery_type, source, payment_status, internal_notes, created_at, estimated_ready_at, estimated_delivery_at, ready_at, delivered_at')
          .eq('organization_id', this.organizationId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false });

        if (dateFrom) query = query.gte('created_at', dateFrom);
        if (dateTo) query = query.lte('created_at', dateTo);
        if (branchId != null) query = query.eq('branch_id', branchId);

        return query.range(desde, hasta);
      });

      return estadisticasDePedidos(orders ?? []);
    } catch (error) {
      console.error('Error fetching order stats:', error);
      throw error;
    }
  }

  /**
   * Suscribirse a cambios en pedidos (tiempo real)
   */
  subscribeToOrders(callback: (payload: RealtimePostgresChangesPayload<WebOrder>) => void, branchId?: number | null) {
    // Cancelar suscripción previa si existe para evitar fugas de canal
    this.unsubscribeFromOrders();
    // Realtime admite UN solo filtro por suscripción: va el de la organización. Antes, con una
    // sede elegida, se mandaban dos unidos por coma y el canal no recibía nada (el pedido nuevo
    // solo aparecía con el sondeo de 30 s). La sede se filtra aquí, con la fila del evento; un
    // evento sin `branch_id` legible (un borrado) pasa: como mucho provoca una recarga de más.
    const sede = typeof branchId === 'number' ? branchId : null;
    this.ordersChannel = supabase
      .channel('web_orders_changes')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'web_orders',
          filter: `organization_id=eq.${this.organizationId}`,
        },
        (payload: RealtimePostgresChangesPayload<WebOrder>) => {
          if (sede !== null && !eventoDeLaSede(payload, sede)) return;
          callback(payload);
        }
      )
      .subscribe();
    return this.ordersChannel;
  }

  /**
   * Cancelar suscripción
   */
  unsubscribeFromOrders() {
    if (this.ordersChannel) {
      supabase.removeChannel(this.ordersChannel);
      this.ordersChannel = null;
    }
  }
}

export const webOrdersService = new WebOrdersService();
