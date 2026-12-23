'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useToast } from '@/components/ui/use-toast';
import { supabase } from '@/lib/supabase/config';
import { getOrganizationId, useOrganization } from '@/lib/hooks/useOrganization';
import { deliveryIntegrationService } from '@/lib/services/deliveryIntegrationService';
import { claveAvisoCobro, claveAvisoMarcarPagado, claveAvisoPendiente, CobroEnCajaError, codigoErrorPagoLink, PagoLinkError, webOrderConfirmationService, type CodigoErrorPagoLink, type PagoLinkElegido } from '@/lib/services/webOrderConfirmationService';
import { diasCanceladoQuePidenConfirmacion, esMetodoCobroEnCaja, metodoDeCobroEnCaja, pedidoEsDePasarela, type MetodoCobroEnCaja } from '@/lib/pos/pedidosWeb/metodosCaja';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import { webOrdersService, type WebOrder, type WebOrderStatus } from '@/lib/services/webOrdersService';
import { esDomicilio } from '@/lib/pos/pedidosWeb/tipoEntrega';
import { type EstimatedTime, timeToMs, formatEstimatedTime } from '../components';
import { useTiemposPedidos } from '@/components/pos/pedidos-online/tiempos/useTiemposPedidos';
import { sincronizarFechaEstimada } from '@/lib/logistica/fechaEstimadaApi';
import { aTiempoDialogo, FABRICA_ENTREGA_COMERCIO, resolverTiempos, verticalDeTipo } from '@/lib/pos/pedidosWeb/tiemposPedidos';
import { claveRubro } from '@/lib/pos/pedidosWeb/rubroPedidos';
import { useRubroPedidos } from '@/components/pos/pedidos-online/rubroPedidosUi';

/** Mensaje de un error de Supabase o de JS, sin suponer su forma. */
function mensajeDeError(error: unknown): string | undefined {
  return (error as { message?: string } | null)?.message;
}

/** Resultado de «Verificar pago»: el diálogo muestra el error (`mercadoPagoLink.verificar.errores.<codigo>`). */
export type ResultadoVerificarPago = { ok: true } | { ok: false; codigo: CodigoErrorPagoLink; pedido: string | null };

interface UseWebOrderDetailReturn {
  order: WebOrder | null;
  loading: boolean;
  actionLoading: boolean;
  organizationId: number | null;
  // Dialog states
  confirmDialogOpen: boolean;
  setConfirmDialogOpen: (open: boolean) => void;
  cancelDialogOpen: boolean;
  setCancelDialogOpen: (open: boolean) => void;
  assignDeliveryOpen: boolean;
  setAssignDeliveryOpen: (open: boolean) => void;
  cancelReason: string;
  setCancelReason: (reason: string) => void;
  prepTime: EstimatedTime;
  setPrepTime: (time: EstimatedTime) => void;
  transitTime: EstimatedTime;
  setTransitTime: (time: EstimatedTime) => void;
  markAsPaid: boolean;
  setMarkAsPaid: (value: boolean) => void;
  // Actions
  handleConfirmOrder: () => Promise<void>;
  handleRejectOrder: () => Promise<void>;
  handleStartPreparing: () => Promise<void>;
  handleMarkReady: () => Promise<void>;
  handleStartDelivery: () => Promise<void>;
  handleMarkDelivered: () => Promise<void>;
  handleCancelOrder: () => Promise<void>;
  handleConvertToSale: () => Promise<void>;
  handleCreateShipment: () => Promise<void>;
  /**
   * Cobra en la caja de la sede (E4); con `entregar`, además marca el pedido
   * entregado. `metodo` y `referencia` llegan del diálogo «Cobrar y entregar»;
   * sin ellos, el método del pedido. Devuelve true si el cobro quedó hecho.
   */
  handleCobrar: (entregar: boolean, valor?: { metodo?: string | null; referencia?: string | null }) => Promise<boolean>;
  /**
   * «Marcar como pagado» de UN CLIC para pedidos de pasarela (también vencidos):
   * sin caja, sin referencia ni comprobante. Si no está confirmado lo confirma
   * primero (sin cobro) y luego registra el pago de la pasarela.
   */
  handleMarcarPagadoPasarela: () => Promise<boolean>;
  /** Pago con link de Mercado Pago: lo registra con su número de operación (pagado, o abono si falta). */
  handleVerificarPagoLink: (pago: PagoLinkElegido, avisar: boolean) => Promise<ResultadoVerificarPago>;
  /** Permiso de «Marcar como pagado» (pos.pedidos_web.marcar_pagado o pos.void): sin él no hay botón. */
  puedeMarcarPagado: boolean;
  /** Diálogo «Cobrar y entregar» (Figma 1982:946157): abierto y si entrega al cobrar. */
  cobroDialogo: { abierto: boolean; entregar: boolean };
  abrirCobro: (entregar: boolean) => void;
  cerrarCobro: () => void;
  /** Líneas sin stock de receta de la última confirmación: aviso persistente (Figma 1982:903). */
  avisoStock: string[];
  /** Último cobro rechazado porque la sede no tiene caja abierta. */
  sinCajaAbierta: boolean;
  /** «Vienen de Configuración › Punto de venta › Pedidos online (Sede X)…»; null = tiempos de siempre. */
  avisoTiempos: string | null;
  loadOrder: () => Promise<void>;
}

export function useWebOrderDetail(orderId: string): UseWebOrderDetailReturn {
  const router = useRouter();
  const { toast } = useToast();
  const t = useTranslations('pedidoWeb');
  const tLink = useTranslations('mercadoPagoLink.verificar');
  const organizationId = getOrganizationId();
  const { organization } = useOrganization();
  const orgTypeId = organization?.type_id ?? 3;
  const isRetail = orgTypeId === 3;
  // Textos: restaurante «prepara» y manda la comanda a cocina; una tienda «alista».
  const rubro = useRubroPedidos();
  const [puedeMarcarPagado, setPuedeMarcarPagado] = useState(false);
  useEffect(() => {
    let vivo = true;
    void webOrderConfirmationService.puedeMarcarPagado(organizationId).then((ok) => vivo && setPuedeMarcarPagado(ok));
    return () => { vivo = false; };
  }, [organizationId]);

  const [order, setOrder] = useState<WebOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  // Dialog states
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [assignDeliveryOpen, setAssignDeliveryOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [prepTime, setPrepTime] = useState<EstimatedTime>(
    isRetail ? { value: 1, unit: 'days' } : { value: 30, unit: 'minutes' }
  );
  const [transitTime, setTransitTime] = useState<EstimatedTime>(
    isRetail ? aTiempoDialogo(FABRICA_ENTREGA_COMERCIO) : { value: 30, unit: 'minutes' }
  );
  const [markAsPaid, setMarkAsPaid] = useState(false);
  // Tiempos de Configuración › Punto de venta › Pedidos online: los de la sede y el tipo de
  // entrega del pedido. Sin fila guardada no se toca nada (los de siempre, arriba).
  const tiemposConfig = useTiemposPedidos();
  const tTiempos = useTranslations('pedidosOnlineTiempos');
  const [avisoTiempos, setAvisoTiempos] = useState<string | null>(null);
  const tiemposAplicados = useRef<string | null>(null);
  const [sinCajaAbierta, setSinCajaAbierta] = useState(false);
  const [cobroDialogo, setCobroDialogo] = useState<{ abierto: boolean; entregar: boolean }>({ abierto: false, entregar: false });
  const [avisoStock, setAvisoStock] = useState<string[]>([]);
  const { formatear } = useMonedaOrganizacion();

  // Una vez por pedido (una recarga no pisa lo que la persona ya escribió en el diálogo).
  const ordenId = order?.id ?? null;
  const ordenSede = order?.branch_id ?? null;
  const ordenTipo = order?.delivery_type ?? null;
  const ordenSedeNombre = (order as { branch?: { name?: string | null } | null } | null)?.branch?.name ?? null;
  useEffect(() => {
    if (!ordenId || !tiemposConfig.ajustes || tiemposAplicados.current === ordenId) {
      // Sin pedido o sin configuración guardada: los tiempos de siempre.
      return;
    }
    tiemposAplicados.current = ordenId;
    const r = resolverTiempos(tiemposConfig.ajustes, { sedeId: ordenSede, deliveryType: ordenTipo, vertical: verticalDeTipo(orgTypeId) });
    setPrepTime(aTiempoDialogo(r.alistar));
    if (r.entrega) setTransitTime(aTiempoDialogo(r.entrega));
    const sede = ordenSedeNombre ?? tiemposConfig.sedes.find((s) => s.id === ordenSede)?.nombre ?? null;
    setAvisoTiempos(sede ? tTiempos('confirmar.origen', { sede }) : tTiempos('confirmar.origenSinSede'));
  }, [ordenId, ordenSede, ordenTipo, ordenSedeNombre, tiemposConfig.ajustes, tiemposConfig.sedes, orgTypeId, tTiempos]);

  const loadOrder = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('web_orders')
        .select(`
          *,
          items:web_order_items(*),
          customer:customers(id, full_name, email, phone, address, city, doc_type, doc_number),
          branch:branches(id, name, address, phone)
        `)
        .eq('id', orderId)
        .eq('organization_id', organizationId)
        .single();

      if (error) throw error;
      setOrder(data);
    } catch (error) {
      console.error('Error loading order:', error);
      toast({
        title: t('useWebOrderDetail.error'),
        description: t('useWebOrderDetail.noPudoCargarPedido'),
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }, [orderId, organizationId, toast]);

  useEffect(() => {
    loadOrder();
  }, [loadOrder]);

  const updateOrderStatus = async (
    status: WebOrderStatus,
    extraData?: Record<string, unknown>
  ) => {
    const updateData: Record<string, unknown> = { status, ...extraData };
    const now = new Date().toISOString();

    switch (status) {
      case 'confirmed':
        updateData.confirmed_at = now;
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
        break;
    }

    const { error } = await supabase
      .from('web_orders')
      .update(updateData)
      .eq('id', orderId)
      .eq('organization_id', organizationId);

    if (error) throw error;
    // «En reparto»: fecha estimada contada desde este despacho, igual en pedido y envío, antes del aviso.
    if (status === 'in_delivery' && !extraData?.estimated_delivery_at) {
      await sincronizarFechaEstimada({ pedidos: [orderId], momento: 'despacho' });
    }
    // Correo al cliente con el nuevo estado (best-effort, en el servidor).
    void webOrdersService.avisarCambioEstado(orderId, status);
  };

  const handleConfirmOrder = async () => {
    if (!order) return;
    setActionLoading(true);
    try {
      const isDelivery = esDomicilio(order.delivery_type);
      const transitMs = isDelivery ? timeToMs(transitTime) : 0;
      const result = await webOrderConfirmationService.confirmOrder(order, {
        prepMs: timeToMs(prepTime),
        transitMs,
        markAsPaid,
      });
      const erroresStock = result.stockErrors ?? [];
      if (result.yaConfirmado) {
        toast({
          title: t('confirmacion.yaConfirmado'),
          description: t('confirmacion.yaConfirmadoDetalle'),
        });
        setConfirmDialogOpen(false);
        setMarkAsPaid(false);
        loadOrder();
        return;
      }
      const listo = t('confirmacion.listo', { tiempo: formatEstimatedTime(prepTime, t) });
      const parts = result.tableSessionId
        ? [t('confirmacion.enLaMesa'), listo]
        : [t('confirmacion.ventaCreada'), t(claveRubro('confirmacion.comandaEnviada', rubro)), listo];
      if (isDelivery && transitMs > 0) parts.push(t('confirmacion.entrega', { tiempo: formatEstimatedTime(transitTime, t) }));
      if (result.cobro) parts.push(t('cobro.hecho'));
      else if (markAsPaid && !result.cobroPendiente) parts.push(t('confirmacion.marcadoPagado'));
      if (result.shipmentId) parts.push(t('confirmacion.envioCreado'));
      toast({
        title: result.completadoAhora ? t('confirmacion.completada') : t('confirmacion.confirmado'),
        description: parts.join(' · '),
      });
      if (result.cobroPendiente) {
        if (result.cobroPendiente === 'NO_OPEN_CASH_SESSION') setSinCajaAbierta(true);
        toast({
          title: result.marcarPagadoPendiente ? t('cobro.pendienteMarcarPagado') : t('cobro.pendienteTrasConfirmar'),
          description: t(`cobro.${claveAvisoPendiente(result.cobroPendiente, result.marcarPagadoPendiente)}`),
          variant: 'destructive',
        });
      }
      // Receta o insumos sin stock: la confirmación sigue, pero el equipo lo ve
      // para decidir (rechazar con motivo o ajustar el inventario). Aviso
      // persistente bajo los chips de la cabecera, no un toast que se va.
      setAvisoStock(erroresStock);
      void webOrdersService.avisarCambioEstado(order.id, 'confirmed');
      setConfirmDialogOpen(false);
      setMarkAsPaid(false);
      loadOrder();
    } catch (error: unknown) {
      console.error('Error confirmando pedido:', error);
      toast({
        title: t('confirmacion.error'),
        description: mensajeDeError(error) || t('confirmacion.error'),
        variant: 'destructive',
      });
    } finally {
      setActionLoading(false);
    }
  };

  const handleRejectOrder = async () => {
    if (!cancelReason.trim()) return;
    setActionLoading(true);
    try {
      await updateOrderStatus('rejected', { cancellation_reason: cancelReason });
      toast({ title: t('useWebOrderDetail.pedidoRechazado') });
      setCancelDialogOpen(false);
      setCancelReason('');
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleStartPreparing = async () => {
    setActionLoading(true);
    try {
      await updateOrderStatus('preparing');
      toast({ title: t(claveRubro('useWebOrderDetail.pedidoPreparacion', rubro)) });
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleMarkReady = async () => {
    setActionLoading(true);
    try {
      await updateOrderStatus('ready');
      toast({ title: t('useWebOrderDetail.pedidoListoEntrega') });
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleStartDelivery = async () => {
    setActionLoading(true);
    try {
      // La fecha estimada de entrega se vuelve a contar desde este despacho con los tiempos de
      // Configuración › Ventas › Pedidos online (`webOrdersService`, 2026-11-28): ya no se reenvía
      // la que se calculó al confirmar, que en un comercio que despacha días después queda vencida.
      await updateOrderStatus('in_delivery', {});
      toast({ title: t('useWebOrderDetail.pedidoCamino') });
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleMarkDelivered = async () => {
    setActionLoading(true);
    try {
      await updateOrderStatus('delivered');
      toast({ title: t('useWebOrderDetail.pedidoEntregado') });
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!cancelReason.trim()) return;
    setActionLoading(true);
    try {
      await webOrdersService.cancelOrder(orderId, cancelReason);
      toast({ title: t('useWebOrderDetail.pedidoCancelado') });
      setCancelDialogOpen(false);
      setCancelReason('');
      loadOrder();
    } catch {
      toast({ title: t('useWebOrderDetail.error'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleConvertToSale = async () => {
    if (!order) return;

    // Si ya tiene sale_id vinculado (creado al confirmar), ir directo a la venta
    if (order.sale_id) {
      router.push(`/app/pos/ventas/${order.sale_id}`);
      return;
    }

    // Fallback: si por alguna razón no tiene sale_id, crear venta vía confirmación
    setActionLoading(true);
    try {
      const result = await webOrderConfirmationService.confirmOrder(order, {
        prepMs: timeToMs(prepTime),
        transitMs: esDomicilio(order.delivery_type) ? timeToMs(transitTime) : 0,
        markAsPaid: false,
      });
      toast({ title: t('useWebOrderDetail.ventaCreadaExitosamente') });
      router.push(`/app/pos/ventas/${result.saleId}`);
    } catch (error: unknown) {
      console.error('Error convirtiendo a venta:', error);
      toast({ title: t('useWebOrderDetail.errorCrearVenta'), description: mensajeDeError(error), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleCreateShipment = async () => {
    if (!order || order.delivery_type !== 'delivery_own') return;
    setActionLoading(true);
    try {
      await deliveryIntegrationService.createShipmentFromWebOrder(order);
      toast({ title: t('confirmacion.envioCreado'), description: t('useWebOrderDetail.ahoraPuedesAsignarConductor') });
      setAssignDeliveryOpen(true);
    } catch (error) {
      console.error('Error creating shipment:', error);
      toast({ title: t('useWebOrderDetail.errorCrearEnvio'), variant: 'destructive' });
    } finally {
      setActionLoading(false);
    }
  };

  const handleCobrar = async (
    entregar: boolean,
    valor?: { metodo?: string | null; referencia?: string | null },
  ): Promise<boolean> => {
    if (!order) return false;
    setActionLoading(true);
    setSinCajaAbierta(false);
    // Pedido de pasarela (pagado o no, también vencido): NUNCA en caja. El detalle
    // ofrece «Marcar como pagado»; esto es la red por si llega aquí igual.
    if (pedidoEsDePasarela(order)) {
      toast({ title: t('cobro.error'), description: t('cobro.dePasarela'), variant: 'destructive' });
      setActionLoading(false);
      return false;
    }
    // Método elegido en el diálogo (datáfono incluido) o el del pedido.
    const metodo: MetodoCobroEnCaja | null = esMetodoCobroEnCaja(valor?.metodo)
      ? valor.metodo
      : metodoDeCobroEnCaja(order.payment_method, order.payment_reference);
    if (!metodo) {
      toast({ title: t('cobro.error'), description: t('cobro.metodoInvalido'), variant: 'destructive' });
      setActionLoading(false);
      return false;
    }
    try {
      const cobro = await webOrderConfirmationService.cobrarEnCaja(order, {
        metodo,
        referencia: valor?.referencia?.trim() || order.payment_reference || null,
      });
      if (entregar && order.status !== 'delivered') await updateOrderStatus('delivered');
      const datos = {
        numero: order.order_number,
        monto: formatear(order.total),
        metodo: t(`cobro.metodoEn.${metodo}`),
        caja: cobro.cashSessionId,
        sede: order.branch?.name ?? '',
      };
      toast({
        title: cobro.yaCobrado ? t('cobro.yaCobrado') : entregar ? t('cobro.exitoEntregar', datos) : t('cobro.exito', datos),
        description: cobro.invoiceNumber ? t('cobro.factura', { numero: cobro.invoiceNumber }) : undefined,
      });
      setCobroDialogo((d) => ({ ...d, abierto: false }));
      loadOrder();
      return true;
    } catch (error: unknown) {
      if (error instanceof CobroEnCajaError && error.codigo === 'NO_OPEN_CASH_SESSION') {
        setSinCajaAbierta(true);
        toast({ title: t('cobro.sinCaja'), description: t('cobro.sinCajaDetalle'), variant: 'destructive' });
      } else if (error instanceof CobroEnCajaError && error.codigo === 'FUNCION_AUSENTE') {
        // Migración E4 pendiente: el comportamiento anterior de «Marcar como pagado».
        try {
          const { sinFactura } = await webOrderConfirmationService.marcarPagadoSinCaja(order);
          if (entregar && order.status !== 'delivered') await updateOrderStatus('delivered');
          toast({
            title: t('cobro.marcadoPagado'),
            description: sinFactura ? t('cobro.sinFacturaDetalle') : undefined,
          });
          setCobroDialogo((d) => ({ ...d, abierto: false }));
          loadOrder();
          return true;
        } catch (fallbackError: unknown) {
          console.error('Error marking as paid:', fallbackError);
          toast({ title: t('useWebOrderDetail.error'), description: mensajeDeError(fallbackError) || 'No se pudo marcar como pagado', variant: 'destructive' });
        }
      } else if (error instanceof CobroEnCajaError && error.codigo !== 'OTRO') {
        toast({ title: t('cobro.error'), description: t(`cobro.${claveAvisoCobro(error.codigo)}`), variant: 'destructive' });
      } else {
        console.error('Error cobrando el pedido:', error);
        toast({ title: t('cobro.error'), description: mensajeDeError(error), variant: 'destructive' });
      }
    } finally {
      setActionLoading(false);
    }
    return false;
  };

  const handleMarcarPagadoPasarela = async (): Promise<boolean> => {
    if (!order || !pedidoEsDePasarela(order)) return false;
    // Opción apagada (CONFIRMAR_CANCELADOS_ANTIGUOS): confirmación de un clic para cancelados viejos.
    const dias = diasCanceladoQuePidenConfirmacion(order);
    if (dias !== null && !window.confirm(t('cobro.confirmarCanceladoAntiguo', { numero: order.order_number, dias }))) return false;
    setActionLoading(true);
    try {
      let pedido: WebOrder = order;
      if (!pedido.sale_id) {
        // Pendiente, vencido o cancelado por pago fallido: confirmar primero (re-reserva el
        // stock todo o nada), SIN cobro (markAsPaid=false).
        const r = await webOrderConfirmationService.confirmOrder(pedido, {
          prepMs: timeToMs(prepTime),
          transitMs: esDomicilio(pedido.delivery_type) ? timeToMs(transitTime) : 0,
          markAsPaid: false,
        });
        pedido = { ...pedido, sale_id: r.saleId };
      }
      const pago = await webOrderConfirmationService.marcarPagadoPasarela(pedido);
      const datos = { numero: order.order_number, pasarela: order.payment_method ?? '' };
      toast({
        title: pago.yaPagado ? t('cobro.yaPagadoPasarela', datos) : t('cobro.marcadoPagadoPasarela', datos),
        description: pago.invoiceNumber ? t('cobro.factura', { numero: pago.invoiceNumber }) : undefined,
      });
      loadOrder();
      return true;
    } catch (error: unknown) {
      if (error instanceof CobroEnCajaError && error.codigo !== 'OTRO' && error.codigo !== 'FUNCION_AUSENTE') {
        toast({ title: t('cobro.errorMarcarPagado'), description: t(`cobro.${claveAvisoMarcarPagado(error.codigo)}`), variant: 'destructive' });
      } else if (/^STOCK_INSUFICIENTE/.test(error instanceof Error ? error.message : '')) {
        // Vencido o cancelado por pago fallido sin stock para re-reservar: no cambió nada.
        toast({ title: t('cobro.errorMarcarPagado'), description: t('cobro.sinStockReactivar'), variant: 'destructive' });
      } else {
        console.error('Error marcando pagado por pasarela:', error);
        toast({ title: t('cobro.errorMarcarPagado'), description: mensajeDeError(error), variant: 'destructive' });
      }
      loadOrder();
      return false;
    } finally {
      setActionLoading(false);
    }
  };

  const handleVerificarPagoLink = async (pago: PagoLinkElegido, avisar: boolean): Promise<ResultadoVerificarPago> => {
    if (!order) return { ok: false, codigo: 'OTRO', pedido: null };
    setActionLoading(true);
    try {
      // Se revisa antes de confirmar: con una operación ya usada, el pedido no debe cambiar.
      const revision = await webOrderConfirmationService.revisarPagoLink(order, pago);
      let pedido: WebOrder = order;
      if (!revision.yaPagado && revision.completo && revision.faltaConfirmar) {
        const r = await webOrderConfirmationService.confirmOrder(pedido, {
          prepMs: timeToMs(prepTime),
          transitMs: esDomicilio(pedido.delivery_type) ? timeToMs(transitTime) : 0,
          markAsPaid: false,
        });
        pedido = { ...pedido, sale_id: r.saleId };
      }
      const hecho = revision.yaPagado
        ? { yaPagado: true, completo: true, saldo: 0, invoiceNumber: null }
        : await webOrderConfirmationService.verificarPagoLink(pedido, pago, revision.completo);
      toast({
        title: hecho.yaPagado
          ? t('cobro.yaPagadoPasarela', { numero: order.order_number })
          : tLink(hecho.completo ? 'hecho' : 'abonoHecho', { numero: order.order_number }),
        description: hecho.completo
          ? hecho.invoiceNumber ? t('cobro.factura', { numero: hecho.invoiceNumber }) : undefined
          : tLink('abonoFalta', { monto: formatear(hecho.saldo) }),
      });
      if (avisar && hecho.completo && !hecho.yaPagado) void webOrdersService.avisarCambioEstado(order.id);
      loadOrder();
      return { ok: true };
    } catch (error: unknown) {
      const codigo = error instanceof PagoLinkError ? error.codigo : codigoErrorPagoLink(error);
      if (codigo === 'OTRO') console.error('Error verificando el pago con link:', error);
      loadOrder();
      return { ok: false, codigo, pedido: error instanceof PagoLinkError ? error.pedido : null };
    } finally {
      setActionLoading(false);
    }
  };

  const abrirCobro = useCallback((entregar: boolean) => setCobroDialogo({ abierto: true, entregar }), []);
  const cerrarCobro = useCallback(() => setCobroDialogo((d) => ({ ...d, abierto: false })), []);

  return {
    order,
    loading,
    actionLoading,
    organizationId,
    confirmDialogOpen,
    setConfirmDialogOpen,
    cancelDialogOpen,
    setCancelDialogOpen,
    assignDeliveryOpen,
    setAssignDeliveryOpen,
    cancelReason,
    setCancelReason,
    prepTime,
    setPrepTime,
    transitTime,
    setTransitTime,
    markAsPaid,
    setMarkAsPaid,
    handleConfirmOrder,
    handleRejectOrder,
    handleStartPreparing,
    handleMarkReady,
    handleStartDelivery,
    handleMarkDelivered,
    handleCancelOrder,
    handleConvertToSale,
    handleCreateShipment,
    handleCobrar,
    handleMarcarPagadoPasarela,
    handleVerificarPagoLink,
    puedeMarcarPagado,
    cobroDialogo,
    abrirCobro,
    cerrarCobro,
    avisoStock,
    sinCajaAbierta,
    avisoTiempos,
    loadOrder,
  };
}
