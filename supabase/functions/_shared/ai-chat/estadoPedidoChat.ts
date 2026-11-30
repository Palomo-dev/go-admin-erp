/**
 * Estado REAL de un pedido web para el chat de atención (widget, WhatsApp, Instagram, Facebook →
 * `ai-auto-response`), el Laboratorio de IA y el GO Assistant (`consultar_pedido`). Módulo PURO y
 * SIN imports (lo importan Deno con `.ts` y Next/Jest sin extensión), sin acceso a la base: recibe
 * el pedido y su envío ya leídos.
 *
 * Reemplaza a `describirEstadoPedido` (pedidosCliente.ts), que miraba `cancelled_at` ANTES que el
 * estado vigente: 43 pedidos reactivados (pagados y en camino, listos o confirmados) salían como
 * «CANCELADO» y los 7.872 `expired` con `cancelled_at` también (29-nov-2026).
 *
 * Reglas (alineadas con `lib/orders/estados-pedido.ts` de goadmin-websites, solo leído):
 * - Manda `web_orders.status` VIGENTE. `cancelled_at` no decide nada: «cancelado» solo con
 *   `status = 'cancelled'`.
 * - El pago es un dato APARTE (`ETIQUETA_PAGO`), con el medio y, en contraentrega, el anticipo y el
 *   saldo que se cobra en la puerta (`cobroEnPuerta`, copia byte a byte de reglaContraentrega.ts).
 * - El envío sale de `shipments` (`source_type = 'web_order'`); al comprador solo se le da la guía
 *   (`shipment_number`, nunca el TRK interno) y el enlace público `/consultar-pedido?guia=`.
 * - La fecha estimada es la GUARDADA (`estimadoGuia`, copia de consultaGuia.ts): nunca se inventa
 *   ni se escribe. Si ya pasó, se dice que pasó. Sin fecha, los tiempos configurados como rango
 *   orientativo.
 * - Estado y pago contradictorios (cancelado + pagado…) → los dos datos tal cual y
 *   `REVISAR CON ASESOR`: la IA no elige uno.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PedidoEstadoChat {
  order_number: string;
  status: string | null;
  payment_status: string | null;
  payment_method?: string | null;
  total: number | string | null;
  discount_total?: number | string | null;
  advance_amount?: number | string | null;
  advance_status?: string | null;
  delivery_type?: string | null;
  delivery_partner?: string | null;
  created_at: string;
  cancelled_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_delivery_at?: string | null;
  scheduled_at?: string | null;
  /** Sede del pedido (`web_orders.branch_id`): de ahí sale («SALE DE»). */
  branch_id?: number | null;
}

export interface EnvioEstadoChat {
  id?: string | null;
  shipment_number: string | null;
  status: string | null;
  tracking_number?: string | null;
  external_tracking_url?: string | null;
  /** `transport_carriers.name`. */
  carrier_name?: string | null;
  /** `transport_carriers.tracking_url_template` (`{tracking_number}`). */
  carrier_tracking_url_template?: string | null;
  /** `driver_credentials.full_name` (al comprador solo se le da el nombre de pila). */
  driver_name?: string | null;
  expected_delivery_date?: string | null;
  dispatched_at?: string | null;
  delivered_at?: string | null;
  exception_reason?: string | null;
  failed_attempts?: number | string | null;
  /** Sede del envío (`shipments.branch_id`), si el pedido no trae la suya. */
  branch_id?: number | null;
  /** Nuevo intento tras una novedad: `delivery_attempts.reschedule_date` (`date`) del último intento. */
  reschedule_date?: string | null;
}

/** Tiempos configurados, ya en palabras («2 días»), por tipo de entrega. */
export type TiemposOrientativos = Partial<Record<'domicilio' | 'transportadora' | 'recoger', { alistar: string; entrega: string | null }>>;

export interface ContextoEstadoChat {
  /** Zona IANA de la organización. */
  zona?: string | null;
  ahora: Date;
  /** Dominio público de la tienda (`fn_url_publica_org`, sin https://), para el enlace de seguimiento. */
  dominio?: string | null;
  /** Código de medio de pago → nombre visible en la tienda. */
  nombresMetodos?: Record<string, string>;
  tiempos?: TiemposOrientativos | null;
  /**
   * `comprador` (chat de la tienda): sin apellido del domiciliario. `interno` (GO Assistant):
   * nombre completo y número de la transportadora.
   */
  audiencia?: 'comprador' | 'interno';
  /**
   * Sedes activas de la organización con su ciudad (`ubicacionTiendaChat.ts`). Con ellas el pedido
   * dice de qué sede sale («SALE DE: sede X (Medellín, Antioquia)»). Sin ellas, no sale la línea.
   */
  sedes?: Array<{ id: number; nombre: string; lugar: string | null }> | null;
}

export interface EstadoPedidoResuelto {
  /** Texto del estado vigente, p. ej. «EN CAMINO». */
  estado: string;
  /** Línea del pago, sin la palabra «PAGO:». */
  pago: string;
  /** Línea del envío, sin «ENVÍO:». */
  envio: string;
  /** Línea de la fecha estimada, sin «ENTREGA ESTIMADA:»; null en estados finales. */
  fechaEstimada: string | null;
  /** Estado y pago (o envío) contradictorios: que lo revise un asesor. */
  revisar: boolean;
  /** Enlace público de seguimiento para el comprador, si hay guía y dominio. */
  enlaceSeguimiento: string | null;
  /** «sede X (ciudad)» de la que sale el pedido; null si no se conoce. */
  sede: string | null;
}

const ZONA_RESPALDO = 'America/Bogota';
export const MARCA_REVISAR = 'REVISAR CON ASESOR';

/** Estados de `web_orders_status_check` que siguen vivos (el pedido avanza). */
export const ESTADOS_VIVOS: ReadonlySet<string> = new Set(['pending', 'confirmed', 'preparing', 'ready', 'in_delivery', 'delivered']);
/** Cierres sin entrega (`ESTADOS_SIN_ENTREGA` de la tienda). */
const ESTADOS_SIN_ENTREGA: ReadonlySet<string> = new Set(['cancelled', 'rejected', 'refunded', 'expired']);

/** Estado vigente en palabras (alineado con `ESTILO_ESTADO`). Desconocido → «EN PROCESO», nunca el código. */
export function etiquetaEstadoPedido(status: string | null | undefined, paymentStatus: string | null | undefined): string {
  switch (status) {
    case 'pending':
      return paymentStatus === 'paid' ? 'PAGADO, PENDIENTE DE CONFIRMACIÓN' : 'PENDIENTE DE PAGO';
    case 'confirmed':
    case 'preparing':
      return 'CONFIRMADO / EN PREPARACIÓN';
    case 'ready':
      return 'LISTO';
    case 'in_delivery':
      return 'EN CAMINO';
    case 'delivered':
      return 'ENTREGADO';
    case 'cancelled':
      return 'CANCELADO';
    case 'rejected':
      return 'RECHAZADO';
    case 'refunded':
      return 'REEMBOLSADO';
    case 'expired':
      return 'EXPIRADO (el pago no se completó)';
    default:
      return 'EN PROCESO';
  }
}

/** Pago en palabras (alineado con `ETIQUETA_PAGO`). */
export function etiquetaPago(paymentStatus: string | null | undefined): string {
  switch (paymentStatus) {
    case 'paid':
      return 'pagado';
    case 'partial':
      return 'pago parcial';
    case 'refunded':
      return 'reembolsado';
    case 'failed':
      return 'fallido';
    case 'pending':
    default:
      return 'pendiente';
  }
}

// ─── Copias byte a byte ───────────────────────────────────────────────────────────────────────
// Origen: src/lib/contraentrega/reglaContraentrega.ts (= lib/contraentrega/reglaContraentrega.ts de
// goadmin-websites). Si cambian allá, se copian aquí tal cual; la prueba
// `estadoPedidoChat.test.ts` compara los resultados con la original.

/** Redondeo a centavos sin arrastre binario. */
export function aCentavos(valor: number): number {
  return Math.round((Number(valor) || 0) * 100) / 100;
}

/**
 * Lo que el domiciliario o la transportadora cobra en la puerta de un pedido web: total − anticipo
 * PAGADO. Un anticipo pendiente o vencido no descuenta nada.
 */
export function cobroEnPuerta(total: number | string | null | undefined, anticipo: { monto: number | string | null | undefined; estado: string | null | undefined }): number {
  const t = Math.max(0, aCentavos(Number(total) || 0));
  const pagado = anticipo.estado === 'paid' ? Math.max(0, aCentavos(Number(anticipo.monto) || 0)) : 0;
  return Math.max(0, aCentavos(t - pagado));
}

// Origen: lib/orders/consultaGuia.ts de goadmin-websites (`estadoGuia`, `CHIP_GUIA`,
// `enlaceSeguro`, `enlaceTransportadora`, `nombreDePila`, `estimadoGuia` y sus ayudantes de fecha).

type EstadoGuia = 'preparando' | 'en_camino' | 'novedad' | 'entregado' | 'devuelto' | 'cancelado';

const texto = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

const EN_CAMINO = new Set(['picked', 'dispatched', 'in_transit', 'out_for_delivery']);
const NOVEDAD = new Set(['failed_attempt', 'failed']);

/** Estado del envío → lo que ve el comprador. */
export function estadoGuia(status: string | null): EstadoGuia {
  if (status === 'delivered') return 'entregado';
  if (status === 'returned') return 'devuelto';
  if (status === 'cancelled') return 'cancelado';
  if (status && NOVEDAD.has(status)) return 'novedad';
  if (status && EN_CAMINO.has(status)) return 'en_camino';
  return 'preparando';
}

export const CHIP_GUIA: Record<EstadoGuia, string> = {
  preparando: 'Preparando',
  en_camino: 'En camino',
  novedad: 'No se pudo entregar',
  entregado: 'Entregado',
  devuelto: 'Devuelto',
  cancelado: 'Cancelado',
};

// Origen: lib/orders/rastreoPublico.ts de goadmin-websites (`MOTIVO_NOVEDAD`), sin la segunda
// persona («Pediste…») para que la IA la diga con sus palabras.
export const MOTIVO_NOVEDAD: Record<string, string> = {
  not_home: 'no había nadie para recibirlo',
  wrong_address: 'la dirección no corresponde',
  incomplete_address: 'faltan datos en la dirección',
  rejected: 'el pedido fue rechazado al entregarlo',
  damaged: 'el paquete se dañó',
  lost: 'el paquete se extravió',
  access_denied: 'no dejaron entrar al domiciliario',
  business_closed: 'el lugar estaba cerrado',
  weather: 'el clima no lo permitió',
  vehicle_issue: 'hubo un problema con el vehículo',
  customer_request: 'el cliente pidió cambiar la entrega',
  other: 'hubo un inconveniente en la entrega',
};

/** Motivo de la novedad en palabras: el código conocido se traduce; un texto libre va tal cual. */
export function motivoNovedadEnPalabras(v: unknown): string | null {
  const t = texto(v);
  if (!t) return null;
  return MOTIVO_NOVEDAD[t] ?? (/^[a-z_]+$/.test(t) ? MOTIVO_NOVEDAD.other : t);
}

/** Solo el nombre de pila: «Carlos Andrés Pérez» → «Carlos». */
export function nombreDePila(v: unknown): string | null {
  const t = texto(v);
  if (!t) return null;
  const primero = t.split(/\s+/)[0].replace(/[^\p{L}'-]/gu, '');
  if (!primero) return null;
  const corto = primero.slice(0, 20);
  return corto.charAt(0).toLocaleUpperCase('es-CO') + corto.slice(1).toLocaleLowerCase('es-CO');
}

/** Solo http(s): la URL viene de la base, pero nunca se pinta un `javascript:` ni un enlace roto. */
export function enlaceSeguro(v: unknown): string | null {
  const t = texto(v);
  if (!t) return null;
  try {
    const u = new URL(t);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Enlace de la transportadora: el del envío, o la plantilla de la transportadora con la guía. */
export function enlaceTransportadora(externo: unknown, plantilla: unknown, guia: string | null): string | null {
  const directo = enlaceSeguro(externo);
  if (directo) return directo;
  const p = texto(plantilla);
  if (!p || !guia) return null;
  if (!/\{(tracking_number|tracking|guia)\}/.test(p)) return null;
  return enlaceSeguro(p.replace(/\{(tracking_number|tracking|guia)\}/g, encodeURIComponent(guia)));
}

const formateadores = new Map<string, Intl.DateTimeFormat>();
function formateador(clave: string, zona: string, opciones: Intl.DateTimeFormatOptions, idioma = 'es-CO'): Intl.DateTimeFormat {
  const k = `${clave}|${zona}`;
  let f = formateadores.get(k);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat(idioma, { ...opciones, timeZone: zona });
    } catch {
      // Zona inválida guardada en la base: la de respaldo.
      f = new Intl.DateTimeFormat(idioma, { ...opciones, timeZone: ZONA_RESPALDO });
    }
    formateadores.set(k, f);
  }
  return f;
}

function instante(v: unknown): Date | null {
  const t = texto(v);
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Día calendario (YYYY-MM-DD) de un instante en la zona. */
export function diaEnZona(d: Date, zona: string): string {
  return formateador('dia', zona, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA').format(d);
}

function sumarDias(dia: string, n: number): string {
  const [y, m, d] = dia.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** «9:48 p. m.» en la zona. */
export function horaEnZona(d: Date, zona: string): string {
  return formateador('hora', zona, { hour: 'numeric', minute: '2-digit', hour12: true }).format(d).replace(/\s+/g, ' ');
}

/** «24 nov» de un día calendario (sin convertir zona: ya es un día). */
function diaCorto(dia: string): string {
  const [y, m, d] = dia.split('-').map(Number);
  return formateador('diaCorto', 'UTC', { day: 'numeric', month: 'short' }).format(new Date(Date.UTC(y, m - 1, d))).replace('.', '');
}

/** «miércoles 26 de noviembre» de un día calendario. */
function diaLargo(dia: string): string {
  const [y, m, d] = dia.split('-').map(Number);
  return formateador('diaLargo', 'UTC', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(y, m - 1, d))).replace(',', '');
}

/**
 * Cuándo llega: la hora estimada del pedido (domicilio propio, timestamptz) o el día estimado
 * (transportadora, `date`: se compara como día calendario, sin convertir zona). Solo hacia
 * adelante: una estimación ya vencida no se muestra.
 */
export function estimadoGuia(
  horaEstimada: unknown,
  diaEstimado: unknown,
  zona: string,
  ahora: Date,
): { titulo: string; corto: string } | null {
  const hoy = diaEnZona(ahora, zona);
  const d = instante(horaEstimada);
  if (d && d.getTime() > ahora.getTime()) {
    const dia = diaEnZona(d, zona);
    const hora = horaEnZona(d, zona);
    if (dia === hoy) return { titulo: `Llega hoy hacia las ${hora}`, corto: `Hoy hacia ${hora}` };
    if (dia === sumarDias(hoy, 1)) return { titulo: `Llega mañana hacia las ${hora}`, corto: `Mañana hacia ${hora}` };
    return { titulo: `Llega el ${diaLargo(dia)} hacia las ${hora}`, corto: `${diaCorto(dia)}, ${hora}` };
  }
  const t = texto(diaEstimado);
  const dia = t && /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : null;
  if (dia && dia >= hoy) {
    if (dia === hoy) return { titulo: 'Llega hoy', corto: 'Llega hoy' };
    if (dia === sumarDias(hoy, 1)) return { titulo: `Llega mañana, ${diaLargo(dia)}`, corto: `Llega mañana, ${diaCorto(dia)}` };
    return { titulo: `Llega el ${diaLargo(dia)}`, corto: `Llega el ${diaCorto(dia)}` };
  }
  return null;
}

// ─── Fin de las copias ────────────────────────────────────────────────────────────────────────

function zonaDe(ctx: ContextoEstadoChat): string {
  return ctx.zona || ZONA_RESPALDO;
}

function pesos(valor: number | string | null | undefined): string {
  return `$${Number(valor || 0).toLocaleString('es-CO')}`;
}

/** «4 de diciembre de 2026» de un instante (en la zona) o de un día `YYYY-MM-DD` (tal cual). */
export function fechaLarga(valor: string | null | undefined, zona: string): string {
  const t = texto(valor);
  if (!t) return '';
  const dia = /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : (() => {
    const d = instante(t);
    return d ? diaEnZona(d, zona) : null;
  })();
  if (!dia) return '';
  const [y, m, d] = dia.split('-').map(Number);
  return formateador('fechaLarga', 'UTC', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)));
}

const MEDIOS_CONOCIDOS: Record<string, string> = {
  cash: 'Pago contra entrega / efectivo',
  transfer: 'Transferencia',
  card: 'Tarjeta',
  mp: 'Mercado Pago',
  mercadopago: 'Mercado Pago',
  mp_checkout: 'Mercado Pago',
  wompi: 'Wompi',
  wompi_co: 'Wompi',
  bold: 'Bold',
  bold_link: 'Bold',
  payu_co: 'PayU',
  stripe_payments: 'Stripe',
  paypal_checkout: 'PayPal',
};

function nombreMedio(codigo: string | null | undefined, ctx: ContextoEstadoChat): string | null {
  const c = texto(codigo);
  if (!c) return null;
  return ctx.nombresMetodos?.[c] || MEDIOS_CONOCIDOS[c] || c;
}

/** ¿Contraentrega con anticipo? (`advance_amount` > 0). */
function tieneAnticipo(p: PedidoEstadoChat): boolean {
  return Number(p.advance_amount || 0) > 0;
}

/** Línea del pago: estado del pago + medio + anticipo/saldo + descuento. */
export function lineaPagoPedido(p: PedidoEstadoChat, ctx: ContextoEstadoChat): string {
  const partes: string[] = [etiquetaPago(p.payment_status)];
  const medio = nombreMedio(p.payment_method, ctx);
  if (medio) partes.push(medio);
  const vivo = !!p.status && ESTADOS_VIVOS.has(p.status) && p.status !== 'delivered';
  if (tieneAnticipo(p)) {
    const estadoAnticipo = p.advance_status === 'paid' ? 'pagado' : p.advance_status === 'expired' ? 'vencido' : 'pendiente';
    partes.push(`anticipo ${pesos(p.advance_amount)} ${estadoAnticipo}`);
    if (vivo) {
      const saldo = cobroEnPuerta(p.total, { monto: p.advance_amount, estado: p.advance_status });
      partes.push(`saldo a pagar al recibir ${pesos(saldo)}`);
    }
  } else if (p.payment_method === 'cash' && p.payment_status !== 'paid' && vivo && p.delivery_type !== 'pickup') {
    partes.push(`se paga al recibir ${pesos(cobroEnPuerta(p.total, { monto: 0, estado: null }))}`);
  }
  if (Number(p.discount_total || 0) > 0) partes.push(`descuento aplicado ${pesos(p.discount_total)}`);
  return partes.join(' · ');
}

/** ¿El número de rastreo es el interno «TRK…»? Nunca se muestra (va solo la guía). */
function esTrkInterno(v: string | null | undefined): boolean {
  return !!v && /^TRK/i.test(v.trim());
}

/** Enlace público de seguimiento de la tienda con la guía. */
export function enlaceConsultaGuia(dominio: string | null | undefined, guia: string | null | undefined): string | null {
  const d = texto(dominio);
  const g = texto(guia);
  if (!d || !g) return null;
  return enlaceSeguro(`https://${d.replace(/^https?:\/\//, '').replace(/\/$/, '')}/consultar-pedido?guia=${encodeURIComponent(g)}`);
}

/** Línea del envío (estado en palabras, guía, transportadora, enlaces y novedad) o «Aún sin guía». */
export function lineaEnvioPedido(envio: EnvioEstadoChat | null | undefined, ctx: ContextoEstadoChat): string {
  if (!envio || !texto(envio.shipment_number)) return 'Aún sin guía';
  const guia = texto(envio.shipment_number) as string;
  const partes: string[] = [`guía ${guia}`, `estado del envío: ${CHIP_GUIA[estadoGuia(envio.status)]}`];
  const interno = ctx.audiencia === 'interno';
  const transportadora = texto(envio.carrier_name);
  const rastreo = texto(envio.tracking_number);
  if (transportadora) {
    partes.push(`transportadora ${transportadora}${rastreo && !esTrkInterno(rastreo) ? ` (número ${rastreo})` : ''}`);
    const externo = enlaceTransportadora(envio.external_tracking_url, envio.carrier_tracking_url_template, rastreo && !esTrkInterno(rastreo) ? rastreo : null);
    if (externo) partes.push(`enlace de la transportadora: ${externo}`);
  } else if (texto(envio.driver_name)) {
    partes.push(`lo lleva ${interno ? texto(envio.driver_name) : nombreDePila(envio.driver_name)}`);
  }
  if (envio.status === 'assigned' && (transportadora || texto(envio.driver_name))) partes.push('ya tiene quién lo lleve; aún no sale');
  const intentos = Number(envio.failed_attempts || 0);
  const motivo = motivoNovedadEnPalabras(envio.exception_reason);
  if (motivo || intentos > 0) {
    partes.push(`novedad: ${motivo ?? 'intento de entrega fallido'}${intentos > 0 ? ` (${intentos} intento${intentos === 1 ? '' : 's'} fallido${intentos === 1 ? '' : 's'})` : ''}`);
    // Solo con la novedad abierta: un envío que después se entregó no tiene «nuevo intento».
    if (estadoGuia(envio.status) === 'novedad') {
      const nuevo = texto(envio.reschedule_date);
      partes.push(nuevo && /^\d{4}-\d{2}-\d{2}/.test(nuevo) ? `nuevo intento: ${fechaLarga(nuevo.slice(0, 10), zonaDe(ctx))}` : 'nuevo intento: sin fecha todavía (la tienda lo coordina)');
    }
  }
  if (envio.status === 'delivered' && envio.delivered_at) partes.push(`entregado el ${fechaLarga(envio.delivered_at, zonaDe(ctx))}`);
  const seguimiento = enlaceConsultaGuia(ctx.dominio, guia);
  if (seguimiento) partes.push(`seguimiento: ${seguimiento}`);
  return partes.join(' · ');
}

function tipoTiempo(deliveryType: string | null | undefined): 'domicilio' | 'transportadora' | 'recoger' {
  if (deliveryType === 'delivery_own') return 'domicilio';
  if (deliveryType === 'delivery_third_party') return 'transportadora';
  return 'recoger';
}

/** Rango orientativo de los tiempos configurados para el tipo de entrega del pedido. */
export function rangoOrientativo(deliveryType: string | null | undefined, tiempos: TiemposOrientativos | null | undefined): string | null {
  const t = tiempos?.[tipoTiempo(deliveryType)];
  if (!t) return null;
  return t.entrega ? `normalmente ${t.alistar} de alistado + ${t.entrega} de entrega (aproximado)` : `normalmente listo para recoger en ${t.alistar} (aproximado)`;
}

/**
 * Fecha estimada vigente: la guardada en el pedido (`estimated_delivery_at`) o en el envío
 * (`expected_delivery_date`), solo hacia adelante. Vencida: se dice que pasó. Sin fecha: rango
 * de los tiempos configurados. Estados finales: null (no aplica).
 */
export function lineaFechaEstimada(p: PedidoEstadoChat, envio: EnvioEstadoChat | null | undefined, ctx: ContextoEstadoChat): string | null {
  if (!p.status || !ESTADOS_VIVOS.has(p.status) || p.status === 'delivered') return null;
  if (envio && (envio.status === 'delivered' || envio.status === 'cancelled' || envio.status === 'returned')) return null;
  const zona = zonaDe(ctx);
  const esRecoger = p.delivery_type === 'pickup' || p.delivery_type === 'dine_in';
  const hora = esRecoger ? (p.estimated_ready_at ?? null) : (p.estimated_delivery_at ?? null);
  const dia = esRecoger ? null : (envio?.expected_delivery_date ?? null);
  const futura = estimadoGuia(hora, dia, zona, ctx.ahora);
  if (futura) return esRecoger ? futura.titulo.replace(/^Llega/, 'Listo para recoger') : futura.titulo;
  const guardada = hora || dia;
  if (guardada) {
    return `la fecha estimada era el ${fechaLarga(guardada, zona)} y ya pasó; no la presentes como futura y ofrece un asesor`;
  }
  const rango = rangoOrientativo(p.delivery_type, ctx.tiempos);
  return rango ? `sin fecha guardada; ${rango}` : 'sin fecha estimada guardada; no prometas una fecha';
}

/** ¿Estado y pago (o envío) se contradicen? Los dos se muestran y se pide un asesor. */
export function estadoContradictorio(p: PedidoEstadoChat, envio?: EnvioEstadoChat | null): boolean {
  const cerrado = !!p.status && ESTADOS_SIN_ENTREGA.has(p.status) && p.status !== 'refunded';
  if (cerrado && (p.payment_status === 'paid' || p.payment_status === 'partial')) return true;
  if (cerrado && envio && (envio.status === 'delivered' || (envio.status != null && EN_CAMINO.has(envio.status)))) return true;
  if (p.status === 'delivered' && p.payment_status === 'failed') return true;
  return false;
}

/** Todo lo que el chat y el GO Assistant dicen del pedido, ya resuelto. */
/** Sede de la que sale el pedido: la del pedido, si no la del envío; solo si es una sede de la org. */
export function sedeDeSalida(p: PedidoEstadoChat, envio: EnvioEstadoChat | null | undefined, ctx: ContextoEstadoChat): string | null {
  const id = p.branch_id ?? envio?.branch_id ?? null;
  if (id === null || id === undefined || !Array.isArray(ctx.sedes)) return null;
  const s = ctx.sedes.find((x) => Number(x.id) === Number(id));
  if (!s) return null;
  return `sede ${s.nombre} (${s.lugar ?? 'ciudad no configurada'})`;
}

export function resolverEstadoPedido(p: PedidoEstadoChat, envio: EnvioEstadoChat | null | undefined, ctx: ContextoEstadoChat): EstadoPedidoResuelto {
  return {
    estado: etiquetaEstadoPedido(p.status, p.payment_status),
    pago: lineaPagoPedido(p, ctx),
    envio: lineaEnvioPedido(envio, ctx),
    fechaEstimada: lineaFechaEstimada(p, envio, ctx),
    revisar: estadoContradictorio(p, envio),
    enlaceSeguimiento: envio ? enlaceConsultaGuia(ctx.dominio, envio.shipment_number) : null,
    sede: sedeDeSalida(p, envio, ctx),
  };
}

const ENTREGA_LABEL: Record<string, string> = {
  pickup: 'recoger en tienda',
  delivery_own: 'domicilio',
  delivery_third_party: 'transportadora',
  dine_in: 'comer aquí',
};

/**
 * Bloque de un pedido para el CONTEXTO ACTUAL del chat. ESTADO y PAGO van en líneas separadas: el
 * prompt le pide a la IA copiarlos tal cual.
 */
export function formatearPedidoChat(p: PedidoEstadoChat & { envio?: EnvioEstadoChat | null }, ctx: ContextoEstadoChat): string {
  const r = resolverEstadoPedido(p, p.envio ?? null, ctx);
  const entrega = (p.delivery_type && ENTREGA_LABEL[p.delivery_type]) || p.delivery_type || '';
  const transportadora = p.delivery_partner ? ` vía ${p.delivery_partner}` : '';
  let t = `- Pedido ${p.order_number} | ${pesos(p.total)} | ${entrega}${transportadora} | Fecha de compra: ${fechaLarga(p.created_at, zonaDe(ctx))}\n`;
  t += `  ESTADO: ${r.estado}${r.revisar ? ` | ${MARCA_REVISAR}` : ''}\n`;
  t += `  PAGO: ${r.pago}\n`;
  t += `  ENVÍO: ${r.envio}\n`;
  if (r.fechaEstimada) t += `  ENTREGA ESTIMADA: ${r.fechaEstimada}\n`;
  if (r.sede) t += `  SALE DE: ${r.sede}\n`;
  return t;
}
