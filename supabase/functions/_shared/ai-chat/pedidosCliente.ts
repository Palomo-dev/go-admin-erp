/**
 * Pedidos del cliente final: extraccion de datos del chat, busqueda del pedido
 * (por numero, guia o correo) y redaccion del contexto que se le pasa al modelo.
 * Sin imports: el estado del pedido lo redacta `estadoPedidoChat.ts`, que quien
 * llama pasa como `formatearLinea` (Deno importa con `.ts` y Next sin extension,
 * asi que los modulos de `_shared/ai-chat` no se importan entre si). Las
 * busquedas reciben el cliente de Supabase y filtran SIEMPRE por la organizacion.
 *
 * Contexto (auditoria 2026-09-14): 88 de 88 preguntas por un pedido con correo
 * escrito en el chat se respondieron sin datos. Dos causas: el correo escrito
 * se ignoraba frente al `visitor_*@widget.local` de la conversacion, y solo se
 * miraba `invoice_sales` cuando el 88% de los pedidos viven en `web_orders`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type MensajeChat = { content: string; role: string };

/** Envio (`shipments`) de un pedido web, con la transportadora y el domiciliario ya resueltos. */
export type EnvioPedidoWeb = {
  id?: string | null;
  source_id?: string | null;
  shipment_number: string | null;
  status: string | null;
  tracking_number?: string | null;
  external_tracking_url?: string | null;
  carrier_id?: string | null;
  carrier_name?: string | null;
  carrier_tracking_url_template?: string | null;
  driver_id?: string | null;
  driver_name?: string | null;
  expected_delivery_date?: string | null;
  dispatched_at?: string | null;
  delivered_at?: string | null;
  exception_reason?: string | null;
  failed_attempts?: number | string | null;
  branch_id?: number | null;
  /** Nuevo intento tras una novedad (`delivery_attempts.reschedule_date` del ultimo intento). */
  reschedule_date?: string | null;
};

export type PedidoWeb = {
  id?: string;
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
  branch_id?: number | null;
  created_at: string;
  confirmed_at?: string | null;
  ready_at?: string | null;
  delivered_at?: string | null;
  cancelled_at?: string | null;
  estimated_ready_at?: string | null;
  estimated_delivery_at?: string | null;
  scheduled_at?: string | null;
  /** Envio del pedido (`shipments.source_id = web_orders.id`); null = aun sin guia. */
  envio?: EnvioPedidoWeb | null;
  customer_email?: string | null;
  /**
   * Solo para comprobar que el pedido es del contacto de la conversacion
   * (`guiaEnvioChat.coincidenciaPedido`); nunca se escribe en el contexto.
   */
  customer_phone?: string | null;
  customer_id?: string | null;
  /** Avisos registrados del pedido (`avisosClienteChat.adjuntarAvisos`), sin destinatario. */
  avisos?: Array<{ moment: string; channel: string; status: string; detail?: string | null }>;
};

export type Factura = {
  number: string | number;
  total: number | string | null;
  status: string | null;
  created_at: string;
};

const ZONA_POR_DEFECTO = 'America/Bogota';
// "4 de septiembre de 2026": un modelo puede leer "4/9/2026" como 9 de abril.
const FORMATO_FECHA: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', year: 'numeric' };

/** Un correo ficticio que el widget asigna a cada visitante anonimo. */
export function esCorreoDelWidget(correo: string | null | undefined): boolean {
  return !!correo && correo.toLowerCase().includes('@widget.local');
}

/** Numeros de pedido web clasicos: WO-<org>-<codigo>. */
const RE_PEDIDO_WO = /\bWO-\d+-[A-Z0-9-]{4,}\b/gi;
/**
 * Numeros de pedido con prefijo propio de la tienda (HP-0001, EGO-0100, EG-HP-0012, CB-0003,
 * TF-Q0001...): letras, guion, y al final al menos 3 digitos. Exige letras delante, asi que un
 * telefono (300-123-4567) o un precio ($100.000) no casan. Siempre se valida contra la base.
 */
const RE_PEDIDO_PREFIJO = /\b[A-Z]{1,6}(?:-[A-Z]{1,6})*-[A-Z]{0,3}\d{3,}\b/gi;

function candidatosDePedido(contenido: string): string[] {
  const vistos: Array<{ i: number; v: string }> = [];
  for (const re of [RE_PEDIDO_WO, RE_PEDIDO_PREFIJO]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(contenido)) !== null) {
      const v = m[0].toUpperCase().replace(/-+$/, '');
      // DEL-... es la guia del envio, no el pedido (lo toma `extraerNumeroDeGuia`).
      if (v.startsWith('DEL-')) continue;
      // Un fragmento de un numero mas largo ya tomado (el WO- casa tambien con el patron general).
      if (vistos.some((x) => x.i <= m!.index && x.i + x.v.length >= m!.index + v.length)) continue;
      vistos.push({ i: m.index, v });
    }
  }
  return vistos.sort((a, b) => a.i - b.i).map((x) => x.v);
}

/**
 * Numero de pedido escrito por el cliente: WO-<org>-<codigo> o cualquier numero con prefijo
 * propio de la tienda (ver `RE_PEDIDO_PREFIJO`), en cualquier mayuscula/minuscula. Se toma el
 * mas reciente que haya dicho el cliente. Quien llama lo valida contra la base de SU
 * organizacion con `ilike` exacto (`buscarPedidoPorNumero`): un falso positivo solo da
 * «no encuentro ese pedido».
 */
export function extraerNumeroDePedido(mensajes: MensajeChat[]): string | null {
  const delCliente = mensajes.filter((m) => m.role === 'customer').reverse();
  for (const msg of delCliente) {
    const coincidencias = candidatosDePedido(msg.content || '');
    if (coincidencias.length > 0) return coincidencias[coincidencias.length - 1];
  }
  return null;
}

/** Guias propias: DEL-<numero de pedido> (`shipments.shipment_number`) o el TRK interno viejo. */
const RE_GUIA_PROPIA = /\b(?:DEL-[A-Z0-9]+(?:-[A-Z0-9]+)*|TRK[A-Z0-9]{6,})\b/gi;
/** Numero de la transportadora, solo si va pegado a «guia», «rastreo», «seguimiento» o «tracking». */
const RE_GUIA_TRANSPORTADORA = /\b(?:gu[ií]a|rastreo|seguimiento|tracking)\s*(?:n[°ºo.]*\s*|n[uú]mero\s*|#\s*|:\s*|es\s+|de\s+)*([A-Z0-9-]{6,30})\b/gi;

/**
 * Numero de guia escrito por el cliente (el mas reciente): `DEL-...` / TRK, o un numero de la
 * transportadora escrito despues de «guia», «rastreo», «seguimiento» o «tracking» (con al menos
 * un digito). Se busca en `shipments` de la organizacion (`buscarPedidoPorGuia`).
 */
export function extraerNumeroDeGuia(mensajes: MensajeChat[]): string | null {
  const delCliente = mensajes.filter((m) => m.role === 'customer').reverse();
  for (const msg of delCliente) {
    const contenido = msg.content || '';
    const propias = contenido.match(RE_GUIA_PROPIA);
    if (propias && propias.length > 0) return propias[propias.length - 1].toUpperCase().replace(/-+$/, '');
    RE_GUIA_TRANSPORTADORA.lastIndex = 0;
    let ultimo: string | null = null;
    let m: RegExpExecArray | null;
    while ((m = RE_GUIA_TRANSPORTADORA.exec(contenido)) !== null) {
      const v = m[1].replace(/-+$/, '');
      if (/\d/.test(v) && !/^\d{1,3}$/.test(v)) ultimo = v.toUpperCase();
    }
    if (ultimo) return ultimo;
  }
  return null;
}

/**
 * Correo real escrito por el cliente en el chat (el mas reciente). Los del
 * widget no cuentan: no identifican a nadie.
 */
export function extraerCorreoDelChat(mensajes: MensajeChat[]): string | null {
  return correosDelChat(mensajes)[0] ?? null;
}

/**
 * Todos los correos reales distintos que ha escrito el cliente, del mas
 * reciente al mas antiguo.
 */
export function correosDelChat(mensajes: MensajeChat[]): string[] {
  const re = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const vistos = new Set<string>();
  const delCliente = mensajes.filter((m) => m.role === 'customer').reverse();
  for (const msg of delCliente) {
    for (const e of (msg.content || '').match(re) || []) {
      if (!esCorreoDelWidget(e)) vistos.add(e.toLowerCase());
    }
  }
  return [...vistos];
}

export const MAXIMO_CORREOS_POR_CONVERSACION = 2;

/**
 * Correo del chat por el que se permite buscar. Si el cliente ha ido probando
 * correos distintos (mas de `maximo` en la misma conversacion), se deja de
 * buscar por correo y se le pide el numero de pedido: el chat no es un oraculo
 * para enumerar quien compra en la tienda.
 */
export function decidirCorreoDelChat(
  mensajes: MensajeChat[],
  maximo = MAXIMO_CORREOS_POR_CONVERSACION,
): { correo: string | null; sondeo: boolean } {
  const correos = correosDelChat(mensajes);
  if (correos.length > maximo) return { correo: null, sondeo: true };
  return { correo: correos[0] ?? null, sondeo: false };
}

/**
 * Escapa los comodines de LIKE/ILIKE. Sin esto, `ana_perez@x.com` casa con
 * `ana.perez@x.com` (otra persona) y `%@gmail.com` devolveria los pedidos de
 * cualquier cliente de Gmail. 69 correos reales de `web_orders` llevan `_`.
 */
export function escaparLike(texto: string): string {
  return texto.replace(/[\\%_]/g, (c) => '\\' + c);
}

/**
 * Correo por el que buscar pedidos: lo que el cliente escribio manda sobre el
 * registro de la conversacion, y el ficticio del widget nunca sirve.
 */
export function correoParaBuscar(
  correoDelChat: string | null,
  correoDeLaConversacion: string | null,
): string | null {
  if (correoDelChat && !esCorreoDelWidget(correoDelChat)) return correoDelChat;
  if (correoDeLaConversacion && !esCorreoDelWidget(correoDeLaConversacion)) return correoDeLaConversacion;
  return null;
}

/**
 * Fecha calendario, en palabras, en la zona de la organizacion. Un timestamptz
 * de las 23:30 en Bogota es "mañana" en UTC; el cliente quiere el dia en que
 * compro.
 */
export function fechaEnZona(valor: string | null | undefined, zona: string | null | undefined): string {
  if (!valor) return '';
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '';
  try {
    return fecha.toLocaleDateString('es-CO', { ...FORMATO_FECHA, timeZone: zona || ZONA_POR_DEFECTO });
  } catch {
    return fecha.toLocaleDateString('es-CO', { ...FORMATO_FECHA, timeZone: ZONA_POR_DEFECTO });
  }
}

function pesos(valor: number | string | null | undefined): string {
  return `$${Number(valor || 0).toLocaleString('es-CO')}`;
}

export const MAXIMO_PEDIDOS_MOSTRADOS = 3;

/**
 * Se muestran hasta `MAXIMO_PEDIDOS_MOSTRADOS`. Si llegan mas, se avisa: un
 * cliente con cinco pedidos que pregunta por el cuarto no debe oir "no
 * encuentro pedidos". Cada pedido lo redacta `formatearLinea`
 * (`formatearPedidoChat` de `estadoPedidoChat.ts`): estado vigente, pago, envio y
 * fecha estimada, en lineas separadas.
 */
export function formatearPedidosWeb(pedidos: PedidoWeb[], titulo: string, formatearLinea: (p: PedidoWeb) => string): string {
  const hayMas = pedidos.length > MAXIMO_PEDIDOS_MOSTRADOS;
  const mostrados = hayMas ? pedidos.slice(0, MAXIMO_PEDIDOS_MOSTRADOS) : pedidos;
  let t = `${titulo}:\n`;
  for (const p of mostrados) {
    const linea = formatearLinea(p);
    t += linea.endsWith('\n') ? linea : `${linea}\n`;
  }
  if (hayMas) {
    t += `(Hay más pedidos con este correo; se muestran los ${MAXIMO_PEDIDOS_MOSTRADOS} más recientes. Si el cliente pregunta por otro, pídele el número de pedido o el número de guía)\n`;
  }
  t += `\n`;
  return t;
}

export function formatearFacturas(facturas: Factura[], zona?: string | null): string {
  let t = `FACTURAS DEL CLIENTE:\n`;
  for (const f of facturas) {
    t += `- Factura #${f.number} | ${pesos(f.total)} | Estado: ${f.status} | Fecha: ${fechaEnZona(f.created_at, zona)}\n`;
  }
  return t;
}

// ─── Busqueda (lectura, siempre por organizacion) ────────────────────────────────────────────

/** Cliente de Supabase (supabase-js en Deno o en Node): solo se usa su API de consultas. */
// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

/**
 * Columnas de `web_orders` que lee el chat (sin direccion). `customer_phone` y `customer_id` solo
 * sirven para comprobar que el pedido es del contacto de la conversacion: no se redactan.
 */
export const COLUMNAS_PEDIDO_CHAT =
  'id, order_number, status, payment_status, payment_method, total, discount_total, advance_amount, advance_status, delivery_type, delivery_partner, branch_id, created_at, confirmed_at, ready_at, delivered_at, cancelled_at, estimated_ready_at, estimated_delivery_at, scheduled_at, customer_email, customer_phone, customer_id';

/** Columnas de `shipments` que lee el chat. */
export const COLUMNAS_ENVIO_CHAT =
  'id, source_id, shipment_number, status, tracking_number, external_tracking_url, carrier_id, driver_id, expected_delivery_date, dispatched_at, delivered_at, exception_reason, failed_attempts, branch_id';

/** Pedido por numero exacto (sin comodines) en la organizacion. */
export async function buscarPedidoPorNumero(supabase: ClienteDatos, organizationId: number, numero: string): Promise<PedidoWeb[]> {
  const { data, error } = await supabase
    .from('web_orders')
    .select(COLUMNAS_PEDIDO_CHAT)
    .eq('organization_id', organizationId)
    .ilike('order_number', escaparLike(numero))
    .limit(1);
  if (error) throw error;
  return (data ?? []) as PedidoWeb[];
}

/**
 * Pedido por numero de guia: `shipment_number` o el numero de la transportadora
 * (`tracking_number`) de un envio web de la organizacion, y de ahi al pedido por `source_id`.
 */
export async function buscarPedidoPorGuia(supabase: ClienteDatos, organizationId: number, guia: string): Promise<PedidoWeb[]> {
  const exacta = escaparLike(guia);
  const { data: envios, error } = await supabase
    .from('shipments')
    .select('source_id')
    .eq('organization_id', organizationId)
    .eq('source_type', 'web_order')
    .or(`shipment_number.ilike.${exacta},tracking_number.ilike.${exacta}`)
    .limit(1);
  if (error) throw error;
  const id = (envios ?? [])[0]?.source_id;
  if (!id) return [];
  const { data, error: e2 } = await supabase
    .from('web_orders')
    .select(COLUMNAS_PEDIDO_CHAT)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .limit(1);
  if (e2) throw e2;
  return (data ?? []) as PedidoWeb[];
}

/**
 * Pega a cada pedido su envio (`shipments` con `source_type = 'web_order'`), en UNA consulta, con
 * el nombre de la transportadora y del domiciliario. Si algo falla, los pedidos salen sin bloque de
 * envio y queda `console.error`: el estado del pedido nunca cambia por esto.
 */
export async function adjuntarEnvios(supabase: ClienteDatos, organizationId: number, pedidos: PedidoWeb[]): Promise<PedidoWeb[]> {
  const ids = pedidos.map((p) => p.id).filter((x): x is string => typeof x === 'string' && x.length > 0);
  if (ids.length === 0) return pedidos;
  try {
    const { data, error } = await supabase
      .from('shipments')
      .select(COLUMNAS_ENVIO_CHAT)
      .eq('organization_id', organizationId)
      .eq('source_type', 'web_order')
      .in('source_id', ids)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const envios = (data ?? []) as EnvioPedidoWeb[];
    const carriers = [...new Set(envios.map((e) => e.carrier_id).filter(Boolean))] as string[];
    const drivers = [...new Set(envios.map((e) => e.driver_id).filter(Boolean))] as string[];
    // Nuevo intento de los envios con novedad abierta: el `reschedule_date` del ultimo intento.
    const conNovedad = envios.filter((e) => e.id && (e.status === 'failed_attempt' || e.status === 'failed')).map((e) => e.id as string);
    const [rc, rd, ra] = await Promise.all([
      carriers.length
        ? supabase.from('transport_carriers').select('id, name, tracking_url_template').eq('organization_id', organizationId).in('id', carriers)
        : Promise.resolve({ data: [] }),
      drivers.length
        ? supabase.from('driver_credentials').select('id, full_name').eq('organization_id', organizationId).in('id', drivers)
        : Promise.resolve({ data: [] }),
      // `delivery_attempts` no tiene organization_id: los ids salen de envios ya filtrados por la organizacion.
      conNovedad.length
        ? supabase.from('delivery_attempts').select('shipment_id, reschedule_date, attempt_number').in('shipment_id', conNovedad).order('attempt_number', { ascending: false })
        : Promise.resolve({ data: [] }),
    ]);
    const reprogramado = new Map<string, string | null>();
    for (const a of ((ra?.data ?? []) as any[])) if (!reprogramado.has(a.shipment_id)) reprogramado.set(a.shipment_id, a.reschedule_date ?? null);
    const carrierPor = new Map<string, { name?: string | null; tracking_url_template?: string | null }>(((rc?.data ?? []) as any[]).map((c) => [c.id, c]));
    const driverPor = new Map<string, string | null>(((rd?.data ?? []) as any[]).map((d) => [d.id, d.full_name ?? null]));
    const porPedido = new Map<string, EnvioPedidoWeb>();
    for (const e of envios) {
      if (!e.source_id) continue;
      const previo = porPedido.get(e.source_id);
      // Si hay varios (uno cancelado y otro vivo), manda el vivo; si no, el mas reciente.
      if (previo && previo.status !== 'cancelled') continue;
      const c = e.carrier_id ? carrierPor.get(e.carrier_id) : undefined;
      porPedido.set(e.source_id, {
        ...e,
        carrier_name: c?.name ?? null,
        carrier_tracking_url_template: c?.tracking_url_template ?? null,
        driver_name: e.driver_id ? driverPor.get(e.driver_id) ?? null : null,
        reschedule_date: e.id ? reprogramado.get(e.id) ?? null : null,
      });
    }
    return pedidos.map((p) => ({ ...p, envio: (p.id && porPedido.get(p.id)) || null }));
  } catch (e) {
    console.error('No se pudieron leer los envios de los pedidos; se muestran sin guia:', e);
    return pedidos;
  }
}
