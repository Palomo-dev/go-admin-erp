/**
 * Correo al cliente cuando cambia el estado de su pedido web (paquete E).
 *
 * SOLO servidor. El enlace de seguimiento usa el MISMO token que emite el sitio
 * (`goadmin-websites/lib/orders/tokenSeguimiento.ts`: HMAC-SHA256 de
 * `<organization_id>:<order_id>`, base64url, 32 caracteres; secreto
 * `ORDER_TRACKING_SECRET` o, si falta, derivado de la service role). Si los dos
 * repos no calculan el mismo token, el enlace abre el seguimiento sin datos
 * personales: no rompe nada, pero hay que mantenerlos iguales.
 *
 * Plantilla (2026-11-25, Figma «Correos al comprador — arreglo» 3316:304595): todos los avisos
 * salen de la plantilla única `@/lib/correo/plantillaComprador` (la misma que usa la tienda) con
 * el modelo de cada estado (`@/lib/pos/pedidosWeb/correosComprador`). La versión de texto sale de
 * los mismos bloques que el HTML.
 *
 * Remitente: el dominio verificado de la organización (`resolveSender` de `email_domains`) con su
 * API key; sin dominio, o si `resolveSender` falla, el respaldo para compradores
 * (`remitenteComprador`: nombre de la tienda + dominio neutro de la plataforma cuando exista). El
 * «Responder a» es SIEMPRE el correo de la tienda: el de los ajustes de avisos, el del dominio o el
 * de la sede/organización.
 *
 * Reintentos (decisión 10): si el proveedor rechaza por exceso de envíos o falla de forma
 * transitoria, el aviso queda «Reintentando» y `avisosColaComprador` lo vuelve a mandar a los 1, 2, 5,
 * 15 y 60 minutos con la misma llave de idempotencia (nunca sale dos veces).
 *
 * Nunca lanza: un correo que no sale no puede tumbar un cambio de estado. La organización la pone
 * quien llama desde la sesión (`withOrg`) o desde el propio pedido (server-to-server con secreto);
 * el pedido se lee SIEMPRE filtrando por esa organización.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash, createHmac } from 'crypto';
import { getMasterResend, getMasterResendKey, getResendClient } from '@/lib/services/crm/email/resendClient';
import { resolveSender } from '@/lib/services/crm/email/domainsService';
import { getOrganizationTimezone } from '@/lib/services/organizationTimezoneService';
import { estimacionEnZona, formatPlainDate, type EstimacionEnZona } from '@/lib/utils/dateDisplay';
import { avisarClientePedido, avisarNovedadPedido, nombreTipoOrg, type CorreoArmado, type ExtraCorreo, type PedidoParaAviso } from '@/lib/services/avisosClienteService';
import { motivoNovedadCliente, type CanalAviso, type DatosAviso } from '@/lib/pos/pedidosWeb/avisosCliente';
import { datosEnvioParaAviso, envioDelPedidoWeb } from '@/lib/services/logistica/avisosEnvioService';
import { hostPublicoOrg } from '@/lib/website/urlPublicaOrg.server';
import { remitenteComprador } from '@/lib/services/remitenteCompradores';
import { resolverContextoMoneda } from '@/lib/services/monedaOrganizacion';
import { crearFormateadorMoneda } from '@/lib/utils/moneda';
import { cobrarAlEntregar, esPedidoContraentrega } from '@/lib/pos/pedidosWeb/contraentregaPedido';
import { metodoDePago } from '@/lib/pos/pedidosWeb/metodoDePago';
import {
  colorCorreo,
  enlaceComoLlegar,
  filasTotales,
  giroDeTipoOrganizacion,
  renderizarCorreoComprador,
  urlCorreo,
  type GiroTienda,
  type LineaProductoCorreo,
  type MarcaComprador,
} from '@/lib/correo/plantillaComprador';
import {
  correoEstadoPedido,
  direccionEnLinea,
  horaAmPm,
  horarioEnLinea,
  hoyHastaEn,
  nombreZonaHoraria,
  type DatosCorreoPedido,
  type EstadoCorreoPedido,
} from '@/lib/pos/pedidosWeb/correosComprador';

/** Estados que avisan al cliente. `pending` no: ese correo lo manda el sitio al crear el pedido. */
export const ESTADOS_CON_AVISO = ['confirmed', 'preparing', 'ready', 'in_delivery', 'delivered', 'cancelled', 'rejected'] as const;
export type EstadoConAviso = (typeof ESTADOS_CON_AVISO)[number];

export function esEstadoConAviso(estado: string | null | undefined): estado is EstadoConAviso {
  return !!estado && (ESTADOS_CON_AVISO as readonly string[]).includes(estado);
}

function secretoSeguimiento(): Buffer | null {
  const propio = process.env.ORDER_TRACKING_SECRET;
  if (propio && propio.length >= 16) return Buffer.from(propio);
  const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (serviceRole) return createHash('sha256').update(`seguimiento-pedido:${serviceRole}`).digest();
  return null;
}

/** Token de seguimiento: el mismo algoritmo que goadmin-websites/lib/orders/tokenSeguimiento.ts. */
export function tokenSeguimiento(organizationId: number, orderId: string): string | null {
  const s = secretoSeguimiento();
  if (!s) return null;
  return createHmac('sha256', s).update(`${organizationId}:${orderId}`).digest('base64url').slice(0, 32);
}

/** Enlace de seguimiento. `host` ya es el de `hostSitio` / `fn_url_publica_org`, sin esquema. */
export function urlSeguimiento(
  org: { id: number; host: string | null },
  pedido: { id: string; order_number: string },
): string | null {
  if (!org.host) return null;
  const t = tokenSeguimiento(org.id, pedido.id);
  return `https://${org.host}/pedido/${encodeURIComponent(pedido.order_number)}${t ? `?t=${t}` : ''}`;
}

export interface CorreoEstadoPedido {
  asunto: string;
  html: string;
  text: string;
}

/** Marca del negocio para el correo: logo público y color principal. */
export interface MarcaCorreo {
  logoUrl?: string | null;
  color?: string | null;
}

/** `#RGB` o `#RRGGBB` → `#RRGGBB` en mayúsculas. Cualquier otra cosa → null (nunca llega al CSS). */
export function normalizarColor(valor: string | null | undefined): string | null {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test((valor ?? '').trim()) ? colorCorreo(valor) : null;
}

/** Solo una URL absoluta `https:`: una ruta interna de storage o un `data:` no se muestran. */
export function logoPublico(valor: string | null | undefined): string | null {
  const v = urlCorreo(valor);
  if (!v) return null;
  try {
    return new URL(v).href;
  } catch {
    return null;
  }
}

function logoYColor(logo: string | null | undefined, color: string | null | undefined): { logoUrl: string | null; color: string | null } {
  return { logoUrl: logoPublico(logo), color: normalizarColor(color) };
}

/**
 * Arma el correo de un estado (puro: se testea sin red). Acepta los datos de siempre (número,
 * cliente, negocio, estimaciones, envío) y, en `completo`, los del pedido real (productos, totales,
 * pago, sede, dirección): lo que falte simplemente no se muestra.
 */
export function armarCorreoEstado(datos: {
  estado: EstadoConAviso | 'pending';
  numeroPedido: string;
  nombreCliente: string;
  nombreNegocio: string;
  urlSeguimiento: string | null;
  /** Ya formateadas en la zona de la org con su día ("hoy, 6:15 p. m."). */
  listoAprox?: string | null;
  entregaAprox?: string | null;
  motivo?: string | null;
  marca?: MarcaCorreo | null;
  /** Una tienda no «prepara»: alista para el envío o para recoger. */
  rubro?: DatosAviso['rubro'];
  conEnvio?: boolean;
  envio?: DatosCorreoPedido['envio'];
  completo?: Partial<DatosCorreoPedido> | null;
}): CorreoEstadoPedido {
  const c = datos.completo ?? {};
  const marca: MarcaComprador = {
    nombre: datos.nombreNegocio.trim(),
    ...logoYColor(datos.marca?.logoUrl, datos.marca?.color),
    ...(c.marca ?? {}),
  };
  const giro: GiroTienda = c.giro ?? (datos.rubro === 'restaurante' ? 'comida' : 'tienda');
  const envio = { ...(datos.envio ?? {}), ...(c.envio ?? {}) };
  const pagaAlRecibir = envio.pagaAlRecibir ?? null;
  const modelo = correoEstadoPedido(datos.estado, {
    numero: datos.numeroPedido,
    cliente: datos.nombreCliente,
    url: datos.urlSeguimiento,
    listoAprox: datos.listoAprox ?? null,
    entregaAprox: datos.entregaAprox ?? null,
    motivo: datos.motivo ?? null,
    entrega: c.entrega ?? (datos.conEnvio === false ? 'recoger' : 'domicilio'),
    pago: c.pago ?? { pagado: false, contraentrega: !!pagaAlRecibir, total: pagaAlRecibir ?? '', alRecibir: pagaAlRecibir },
    ...c,
    marca,
    giro,
    envio,
  });
  const r = renderizarCorreoComprador(modelo);
  return { asunto: r.asunto, html: r.html, text: r.text };
}

/**
 * Logo y color del negocio. El color sale primero del sitio web (`website_settings.primary_color`,
 * lo que el cliente ve en la tienda) y, si no hay, de la organización. Si la lectura falla, el
 * correo sale con los colores de siempre: la marca nunca impide el aviso.
 */
export async function marcaDelNegocio(
  db: SupabaseClient,
  organizationId: number,
  org: { logo_url?: string | null; primary_color?: string | null },
): Promise<MarcaCorreo> {
  let colorSitio: string | null = null;
  try {
    const { data } = await db
      .from('website_settings')
      .select('primary_color')
      .eq('organization_id', organizationId)
      .maybeSingle();
    colorSitio = normalizarColor(data?.primary_color);
  } catch {
    colorSitio = null;
  }
  return {
    logoUrl: logoPublico(org.logo_url),
    color: colorSitio ?? normalizarColor(org.primary_color),
  };
}

interface ClienteCorreo {
  emails: {
    send: (p: Record<string, unknown>, o?: { idempotencyKey?: string }) => Promise<{ data: unknown; error: unknown }>;
  };
}

interface RemitenteAviso {
  cliente: ClienteCorreo;
  from: string;
  replyTo: string | null;
}

const limpiarNombre = (n: string) => n.replace(/[<>"\r\n]/g, '').trim();

/** Datos del remitente que pone quien llama (ajustes de avisos y correo de la tienda). */
export interface ExtraRemitente {
  nombreOrg: string;
  nombreVisible: string | null;
  responderA: string | null;
  /** Correo de la tienda (sede u organización): el «Responder a» cuando los ajustes no traen uno. */
  correoTienda?: string | null;
}

/**
 * El respaldo con la key maestra, para organizaciones sin dominio propio: el nombre del negocio y
 * la dirección para compradores (`remitenteComprador`): nunca «GO Admin». `null` sin key maestra.
 */
function remitenteDeSiempre(negocio: string, responderA: string | null): RemitenteAviso | null {
  if (!getMasterResendKey()) return null;
  return {
    cliente: getMasterResend() as unknown as ClienteCorreo,
    from: remitenteComprador(negocio),
    replyTo: responderA,
  };
}

/**
 * Remitente del aviso: el dominio verificado de la org si `resolveSender` lo da (modo `org`);
 * si devuelve el global o lanza (NO_SENDER incluido), el respaldo para compradores.
 */
async function remitenteAviso(db: SupabaseClient, organizationId: number, extra: ExtraRemitente): Promise<RemitenteAviso | null> {
  const negocio = extra.nombreVisible || extra.nombreOrg || '';
  const tienda = extra.correoTienda?.trim() || null;
  try {
    const s = await resolveSender(organizationId, { kind: 'transactional', orgName: negocio }, db);
    if (s.mode === 'org' && s.fromEmail && s.apiKey) {
      const nombre = limpiarNombre(negocio || s.domain?.from_name || '');
      return {
        cliente: getResendClient(s.apiKey) as unknown as ClienteCorreo,
        from: nombre ? `${nombre} <${s.fromEmail}>` : s.fromEmail,
        replyTo: extra.responderA ?? s.replyTo ?? tienda,
      };
    }
  } catch (err) {
    console.warn('[orderStatusEmail] Sin dominio propio para el aviso; sale con el respaldo para compradores', {
      organizationId,
      err: err instanceof Error ? err.message : err,
    });
  }
  return remitenteDeSiempre(negocio, extra.responderA ?? tienda);
}

/** Errores del proveedor que se reintentan (exceso de envíos, caídas): nunca uno de datos. */
const TRANSITORIOS = new Set(['rate_limit_exceeded', 'daily_quota_exceeded', 'internal_server_error', 'application_error', 'concurrent_idempotent_requests', 'proveedor']);

export function esErrorTransitorio(error: string | null | undefined): boolean {
  return !!error && TRANSITORIOS.has(error);
}

export interface MensajeAviso {
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Envía un aviso ya armado. Nunca lanza: devuelve `{ ok: false }` si no hay proveedor o el
 * proveedor lo rechaza. `idempotencia`: la misma llave en un reintento nunca manda dos correos.
 */
export async function enviarAvisoEstado(
  db: SupabaseClient,
  organizationId: number,
  extra: ExtraRemitente,
  mensaje: MensajeAviso,
  log: { orderId?: string; estado?: string; idempotencia?: string | null } = {},
): Promise<{ ok: boolean; id?: string | null; error?: string | null; transitorio?: boolean }> {
  try {
    const remitente = await remitenteAviso(db, organizationId, extra);
    if (!remitente) return { ok: false, error: 'sin_proveedor' };
    const correo = {
      from: remitente.from,
      ...mensaje,
      ...(remitente.replyTo ? { replyTo: remitente.replyTo } : {}),
    };
    const { data, error } = log.idempotencia
      ? await remitente.cliente.emails.send(correo, { idempotencyKey: log.idempotencia.slice(0, 256) })
      : await remitente.cliente.emails.send(correo);
    if (error) {
      const nombre = (error as { name?: string }).name ?? 'proveedor';
      console.warn('[orderStatusEmail] Resend no envió el aviso de estado', { orderId: log.orderId, estado: log.estado, error: nombre });
      return { ok: false, error: nombre, transitorio: esErrorTransitorio(nombre) };
    }
    return { ok: true, id: (data as { id?: string } | null)?.id ?? null };
  } catch (err) {
    console.warn('[orderStatusEmail] Error enviando el aviso de estado', { orderId: log.orderId, estado: log.estado, err: err instanceof Error ? err.message : err });
    return { ok: false, error: 'proveedor', transitorio: true };
  }
}

/** Columnas del pedido que necesita el correo. */
export const COLUMNAS_PEDIDO_CORREO =
  'id, organization_id, branch_id, order_number, status, customer_id, customer_email, customer_name, customer_phone, estimated_ready_at, estimated_delivery_at, cancellation_reason, total, subtotal, tax_total, discount_total, delivery_fee, tip_amount, payment_status, payment_method, payment_method_detail, payment_reference, delivery_type, delivery_address, delivered_at, advance_amount, advance_status, advance_gateway';

type PedidoCorreo = PedidoParaAviso & {
  subtotal?: number | string | null;
  tax_total?: number | string | null;
  discount_total?: number | string | null;
  delivery_fee?: number | string | null;
  tip_amount?: number | string | null;
  payment_method?: string | null;
  payment_method_detail?: string | null;
  payment_reference?: string | null;
  delivery_address?: unknown;
  delivered_at?: string | null;
  advance_amount?: number | string | null;
  advance_status?: string | null;
  advance_gateway?: string | null;
};

/**
 * Promesa o instante para una fila del correo: «hoy, 6:15 p. m.», «mañana, 9:00 a. m.» o, para otro
 * día, el día completo sin hora («miércoles 11 de noviembre»), igual que el WhatsApp (2026-11-28).
 */
export function textoEstimacionCorreo(e: EstimacionEnZona | null | undefined): string | null {
  if (!e) return null;
  if (e.relativo) return e.hora ? `${e.relativo}, ${horaAmPm(e.hora)}` : e.relativo;
  return e.fechaLarga || e.fecha || null;
}

/** `textoEstimacionCorreo` de un instante en la zona de la organización. */
export function horaCorreo(valor: string | null | undefined, zona: string): string | null {
  return textoEstimacionCorreo(estimacionEnZona(valor, zona));
}

/** Remitente y marca de la tienda: lo que el pie y el «Responder a» necesitan. */
export interface ContextoTienda {
  org: { id: number; name: string | null; email?: string | null; logo_url?: string | null; primary_color?: string | null; organization_types?: unknown };
  marca: MarcaComprador;
  giro: GiroTienda;
  correoTienda: string | null;
  sede: { name?: string | null; address?: string | null; city?: string | null; latitude?: number | null; longitude?: number | null; opening_hours?: unknown } | null;
  zona: string;
  url: string | null;
}

/**
 * Lee lo que el correo necesita de la tienda: marca (logo, color), sede (dirección, horario),
 * correo de contacto y sitio. Organización de quien llama; la sede se filtra por ella.
 */
export async function contextoTienda(
  db: SupabaseClient,
  organizationId: number,
  pedido: { id: string; order_number: string; branch_id: number | null },
  ajustes: { nombreVisible: string | null; responderA: string | null; whatsapp: string | null },
): Promise<ContextoTienda | null> {
  const [{ data: org }, sedeRes, host, zona] = await Promise.all([
    db.from('organizations').select('id, name, email, logo_url, primary_color, organization_types(name)').eq('id', organizationId).maybeSingle(),
    pedido.branch_id
      ? db.from('branches').select('name, address, city, email, latitude, longitude, opening_hours').eq('id', pedido.branch_id).eq('organization_id', organizationId).maybeSingle()
      : Promise.resolve({ data: null }),
    hostPublicoOrg(db, organizationId),
    getOrganizationTimezone(organizationId, db),
  ]);
  if (!org) return null;
  const sede = (sedeRes as { data: ContextoTienda['sede'] & { email?: string | null } | null }).data ?? null;
  const base = await marcaDelNegocio(db, organizationId, org);
  const correoTienda = ajustes.responderA || sede?.email || org.email || null;
  const nombre = ajustes.nombreVisible || org.name || '';
  return {
    org,
    sede,
    zona,
    giro: giroDeTipoOrganizacion(nombreTipoOrg(org)),
    correoTienda,
    url: urlSeguimiento({ id: organizationId, host }, pedido),
    marca: {
      nombre,
      logoUrl: base.logoUrl ?? null,
      color: base.color ?? null,
      sede: sede?.name ?? null,
      direccion: [sede?.address, sede?.city].filter(Boolean).join(', ') || null,
      whatsapp: ajustes.whatsapp ?? null,
      correo: correoTienda,
      sitio: host,
    },
  };
}

/** Datos completos del correo a partir del pedido real (productos, totales, pago, sede). */
export async function datosCorreoDePedido(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoCorreo,
  ctx: ContextoTienda,
  envio: Partial<DatosAviso> = {},
): Promise<Partial<DatosCorreoPedido>> {
  const [{ data: items }, moneda] = await Promise.all([
    db.from('web_order_items').select('product_name, quantity, unit_price, total').eq('web_order_id', pedido.id).limit(50),
    resolverContextoMoneda(db, organizationId, null),
  ]);
  const fmt = crearFormateadorMoneda(moneda);
  const num = (v: unknown) => Number(v) || 0;
  const lineas: LineaProductoCorreo[] = ((items ?? []) as Array<{ product_name: string | null; quantity: number | null; unit_price: number | null; total: number | null }>).map((i) => ({
    nombre: i.product_name ?? '',
    cantidad: num(i.quantity) || 1,
    unitario: fmt(num(i.unit_price)),
    total: fmt(num(i.total) || num(i.unit_price) * (num(i.quantity) || 1)),
  }));
  const total = num(pedido.total);
  const contraentrega = esPedidoContraentrega(pedido);
  const pagado = pedido.payment_status === 'paid';
  const anticipoPagado = pedido.advance_status === 'paid' && num(pedido.advance_amount) > 0 ? num(pedido.advance_amount) : 0;
  const domicilio = !!pedido.delivery_type && pedido.delivery_type !== 'pickup' && pedido.delivery_type !== 'dine_in';
  const medioPago = pagado ? metodoDePago({ payment_method: pedido.payment_method ?? undefined, payment_method_detail: pedido.payment_method_detail ?? undefined }) : null;
  const medioLinea = medioPago && medioPago !== '—' ? medioPago : null;
  const sede = ctx.sede;
  const horario = horarioEnLinea(sede?.opening_hours);
  const hoyHasta = hoyHastaEn(sede?.opening_hours, ctx.zona);
  const zonaTexto = nombreZonaHoraria(ctx.zona);
  return {
    marca: ctx.marca,
    giro: ctx.giro,
    entrega: domicilio ? 'domicilio' : 'recoger',
    direccionEntrega: domicilio ? direccionEnLinea(pedido.delivery_address) : null,
    zonaHoraria: zonaTexto,
    productos: lineas,
    cantidadProductos: lineas.reduce((s, l) => s + l.cantidad, 0),
    totales: filasTotales(
      { subtotal: num(pedido.subtotal), impuesto: num(pedido.tax_total), envio: num(pedido.delivery_fee), propina: num(pedido.tip_amount), descuento: num(pedido.discount_total), total },
      fmt,
    ),
    pago: {
      pagado,
      contraentrega,
      total: fmt(total),
      alRecibir: contraentrega ? fmt(cobrarAlEntregar(pedido)) : null,
      anticipo: anticipoPagado ? fmt(anticipoPagado) : null,
      medio: medioLinea ? `Pagado en línea · ${medioLinea}` : null,
    },
    envio: {
      domiciliario: envio.conductor ?? null,
      codigo: envio.codigoEntrega ?? null,
      pagaAlRecibir: envio.pagaAlRecibir ?? null,
      recibio: envio.recibio ?? null,
      medioCobro: envio.medioCobro ?? null,
      entregadoEl: horaCorreo(pedido.delivered_at, ctx.zona),
    },
    recoger: sede?.name
      ? {
          sede: sede.name,
          lineas: [
            [sede.address, sede.city].filter(Boolean).join(', '),
            hoyHasta ? `${hoyHasta.charAt(0).toUpperCase()}${hoyHasta.slice(1)}${zonaTexto ? ` (${zonaTexto})` : ''}` : '',
            horario ?? '',
          ].filter(Boolean),
          comoLlegar: enlaceComoLlegar({ latitud: sede.latitude, longitud: sede.longitude, direccion: [sede.address, sede.city].filter(Boolean).join(', ') }),
          hoyHasta,
        }
      : null,
  };
}

/** Correo completo de un estado del pedido real (envío, reintentos y vista previa). */
export async function correoDePedido(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoCorreo,
  estado: EstadoCorreoPedido,
  ctx: ContextoTienda,
  envio: Partial<DatosAviso> = {},
  novedad?: DatosCorreoPedido['novedad'],
): Promise<CorreoEstadoPedido> {
  const completo = await datosCorreoDePedido(db, organizationId, pedido, ctx, envio);
  const conListo = ['confirmed', 'preparing'].includes(pedido.status);
  const conEntrega = conListo || pedido.status === 'in_delivery' || pedido.status === 'ready';
  const modelo = correoEstadoPedido(estado, {
    ...(completo as DatosCorreoPedido),
    numero: pedido.order_number,
    cliente: pedido.customer_name ?? '',
    url: ctx.url,
    listoAprox: conListo ? horaCorreo(pedido.estimated_ready_at, ctx.zona) : null,
    // La de los datos del aviso (en camino: la del envío recalculada al despachar); si no hay, la del pedido.
    entregaAprox: conEntrega ? textoEstimacionCorreo(envio.entregaAprox) || horaCorreo(pedido.estimated_delivery_at, ctx.zona) : null,
    motivo: ['cancelled', 'rejected'].includes(pedido.status) ? pedido.cancellation_reason : null,
    novedad: novedad ?? null,
  });
  const r = renderizarCorreoComprador(modelo);
  return { asunto: r.asunto, html: r.html, text: r.text };
}

/** Nuevo intento de una novedad: `expected_delivery_date` es un `date`, se formatea sin convertir de zona. */
function nuevoIntentoDe(fecha: string | null | undefined): string | null {
  return fecha ? `el ${formatPlainDate(fecha, { weekday: 'short', day: 'numeric', month: 'short' })}` : null;
}

/**
 * Arma el correo de un aviso del pedido real: remitente (ajustes + correo de la tienda) y mensaje
 * de la plantilla única. Lo usan el envío directo (Pedidos online), la novedad y la cola de
 * Logística (`avisosColaComprador`). `null` si el pedido no tiene correo o la tienda no se lee.
 */
export async function armarCorreoAviso(
  db: SupabaseClient,
  organizationId: number,
  p: PedidoCorreo,
  estado: EstadoCorreoPedido,
  extra: ExtraCorreo,
  nombreOrg: string,
): Promise<CorreoArmado | null> {
  if (!p.customer_email) return null;
  const ctx = await contextoTienda(db, organizationId, p, { nombreVisible: extra.nombreVisible, responderA: extra.responderA, whatsapp: extra.whatsapp ?? null });
  if (!ctx) return null;
  let correo: CorreoEstadoPedido;
  if (estado === 'novedad') {
    const envio = await envioDelPedidoWeb(db, organizationId, p.id);
    const pagaAlRecibir = envio && envio.codMonto > 0
      ? crearFormateadorMoneda(await resolverContextoMoneda(db, organizationId, envio.moneda))(envio.codMonto)
      : null;
    correo = await correoDePedido(db, organizationId, p, 'novedad', ctx, { pagaAlRecibir }, {
      motivoCodigo: envio?.motivo ?? null,
      motivo: motivoNovedadCliente(envio?.motivo ?? null),
      nuevoIntento: nuevoIntentoDe(envio?.fechaEstimada),
      whatsapp: ctx.marca.whatsapp ?? null,
    });
  } else {
    correo = await correoDePedido(db, organizationId, p, estado, ctx, extra.datos ?? {});
  }
  return {
    remitente: { nombreOrg, nombreVisible: extra.nombreVisible, responderA: extra.responderA, correoTienda: ctx.correoTienda },
    mensaje: { to: p.customer_email, subject: correo.asunto, html: correo.html, text: correo.text },
  };
}

/** Lee el pedido con las columnas del correo, filtrado por la organización. */
export async function pedidoParaCorreo(db: SupabaseClient, organizationId: number, orderId: string): Promise<PedidoCorreo | null> {
  const { data, error } = await db.from('web_orders').select(COLUMNAS_PEDIDO_CORREO).eq('id', orderId).eq('organization_id', organizationId).maybeSingle();
  return error || !data ? null : (data as unknown as PedidoCorreo);
}

/**
 * Envía los avisos del estado ACTUAL del pedido. Devuelve si salió el correo
 * (para logs). `organizationId` sale de la sesión o del propio pedido, nunca
 * de un body. Qué canales salen lo deciden los ajustes de la organización
 * (`avisosClienteService`); sin esos ajustes (migración pendiente), el correo
 * de siempre en cada estado con aviso. `unaVez` (aviso automático de un cambio
 * de estado): no repite un momento que ya salió por ese canal.
 */
export async function enviarCorreoEstadoPedido(
  db: SupabaseClient,
  organizationId: number,
  orderId: string,
  opciones: { actor?: string | null; soloCanal?: CanalAviso | null; unaVez?: boolean } = {},
): Promise<boolean> {
  try {
    const p = await pedidoParaCorreo(db, organizationId, orderId);
    if (!p) return false;

    const { data: org } = await db.from('organizations').select('id, name').eq('id', organizationId).maybeSingle();
    if (!org) return false;
    const url = urlSeguimiento({ id: organizationId, host: await hostPublicoOrg(db, organizationId) }, p);

    const r = await avisarClientePedido(db, organizationId, p, {
      negocio: org.name ?? '',
      url,
      actor: opciones.actor ?? null,
      soloCanal: opciones.soloCanal ?? null,
      unaVez: opciones.unaVez ?? false,
      estadoConAvisoLegado: (e) => esEstadoConAviso(e),
      datosEnvio: (momento) => datosEnvioParaAviso(db, organizationId, orderId, momento),
      armarCorreo: async (extra) => (esEstadoConAviso(p.status) ? armarCorreoAviso(db, organizationId, p, p.status, extra, org.name ?? '') : null),
      enviarCorreo: (armado, idempotencia) => enviarAvisoEstado(db, organizationId, armado.remitente, armado.mensaje, { orderId, estado: p.status, idempotencia }),
    });
    return r.email === 'sent';
  } catch (err) {
    console.warn('[orderStatusEmail] Error enviando el aviso de estado', { orderId, err: err instanceof Error ? err.message : err });
    return false;
  }
}

/** Correo de la novedad de entrega (puro). Misma plantilla que el de estado. */
export function armarCorreoNovedad(datos: {
  numeroPedido: string;
  nombreCliente: string;
  nombreNegocio: string;
  motivo: string | null;
  nuevoIntento: string | null;
  urlSeguimiento: string | null;
  marca?: MarcaCorreo | null;
  completo?: Partial<DatosCorreoPedido> | null;
}): CorreoEstadoPedido {
  return armarCorreoEstadoNovedad(datos);
}

function armarCorreoEstadoNovedad(datos: Parameters<typeof armarCorreoNovedad>[0]): CorreoEstadoPedido {
  const c = datos.completo ?? {};
  const modelo = correoEstadoPedido('novedad', {
    numero: datos.numeroPedido,
    cliente: datos.nombreCliente,
    url: datos.urlSeguimiento,
    entrega: 'domicilio',
    pago: { pagado: false, contraentrega: false, total: '' },
    ...c,
    giro: c.giro ?? 'tienda',
    marca: { nombre: datos.nombreNegocio.trim(), ...logoYColor(datos.marca?.logoUrl, datos.marca?.color), ...(c.marca ?? {}) },
    novedad: {
      motivoCodigo: datos.motivo,
      motivo: motivoNovedadCliente(datos.motivo),
      nuevoIntento: datos.nuevoIntento,
      whatsapp: c.marca?.whatsapp ?? null,
      ...(c.novedad ?? {}),
    },
  });
  const r = renderizarCorreoComprador(modelo);
  return { asunto: r.asunto, html: r.html, text: r.text };
}

/**
 * ¿El pedido quedó confirmado por un pago en línea? Pagado completo, o contraentrega con el
 * anticipo pagado (el resto se cobra en la puerta). Puro.
 */
export function confirmadoPorPagoEnLinea(p: { status?: string | null; payment_status?: string | null; advance_status?: string | null }): boolean {
  if (p.status !== 'confirmed') return false;
  if (p.payment_status === 'paid') return true;
  return p.payment_status === 'partial' && p.advance_status === 'paid';
}

/**
 * Aviso de «pedido confirmado» cuando lo confirma la pasarela (`/auto-confirm`), no una persona.
 *
 * Hasta el 2026-11-24 este camino no avisaba nada: los pedidos pagados con Mercado Pago, Bold o
 * Wompi se confirmaban solos y el cliente no recibía el aviso del ERP. El correo no se repite: la
 * tienda web ya manda «Pago confirmado» desde el webhook (`web_order_email_log`, tipo
 * `pedido_pagado`); aquí salen los demás canales (WhatsApp, según los ajustes de avisos).
 * Una sola vez por pedido (los webhooks se reintentan): si ya hay un aviso «confirmado» registrado,
 * no se manda otro. La organización sale del propio pedido. Nunca lanza.
 *
 * 2026-11-24: también el pedido contraentrega que se confirmó solo al pagarse su anticipo
 * (`partial` + `advance_status='paid'`); el correo «Pagaste hoy…» ya lo manda la tienda.
 */
export async function avisarPagoConfirmadoPasarela(db: SupabaseClient, orderId: string): Promise<void> {
  try {
    const { data: pedido } = await db
      .from('web_orders')
      .select('id, organization_id, status, payment_status, advance_status')
      .eq('id', orderId)
      .maybeSingle();
    if (!pedido?.organization_id || !confirmadoPorPagoEnLinea(pedido)) return;
    const organizationId = Number(pedido.organization_id);
    const { data: previos } = await db
      .from('web_order_notices')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('web_order_id', orderId)
      .eq('moment', 'confirmado')
      .limit(1);
    if (previos && previos.length > 0) return;
    await enviarCorreoEstadoPedido(db, organizationId, orderId, { soloCanal: 'whatsapp' });
  } catch (err) {
    console.warn('[orderStatusEmail] No se pudo avisar la confirmación por pasarela', { orderId, err: err instanceof Error ? err.message : err });
  }
}

/**
 * Aviso «novedad» de un pedido web (logística Fase 1): lo llama quien registró la novedad
 * (`logistica_registrar_novedad` devuelve `aviso: 'novedad'`). Organización de la sesión o del
 * pedido, nunca de un body. Devuelve si salió el correo. Nunca lanza.
 */
export async function enviarAvisoNovedadPedido(
  db: SupabaseClient,
  organizationId: number,
  orderId: string,
  opciones: { actor?: string | null } = {},
): Promise<boolean> {
  try {
    const p = await pedidoParaCorreo(db, organizationId, orderId);
    if (!p) return false;
    const { data: org } = await db.from('organizations').select('id, name').eq('id', organizationId).maybeSingle();
    if (!org) return false;
    const envio = await envioDelPedidoWeb(db, organizationId, orderId);
    const url = urlSeguimiento({ id: organizationId, host: await hostPublicoOrg(db, organizationId) }, p);
    const r = await avisarNovedadPedido(db, organizationId, p, {
      negocio: org.name ?? '',
      actor: opciones.actor ?? null,
      novedad: { motivo: envio?.motivo ?? null, nuevoIntento: nuevoIntentoDe(envio?.fechaEstimada), url },
      // El correo de la novedad lo encola la base al pasar el envío a `failed_attempt`
      // (`trg_shipments_aviso_comprador`) y lo manda la cola: aquí solo el WhatsApp.
      correoPorCola: true,
      armarCorreo: (extra) => armarCorreoAviso(db, organizationId, p, 'novedad', extra, org.name ?? ''),
      enviarCorreo: (armado, idempotencia) => enviarAvisoEstado(db, organizationId, armado.remitente, armado.mensaje, { orderId, estado: 'novedad', idempotencia }),
    });
    return r.email === 'sent' || r.email === 'queued' || r.whatsapp === 'sent';
  } catch (err) {
    console.warn('[orderStatusEmail] Error enviando el aviso de novedad', { orderId, err: err instanceof Error ? err.message : err });
    return false;
  }
}
