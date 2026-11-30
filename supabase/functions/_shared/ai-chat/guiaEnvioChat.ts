/**
 * Chat de atención al cliente final (`ai-auto-response`): de quién es el pedido que se consulta y
 * cómo se le manda la guía del envío. Módulo PURO y SIN imports (lo importan Deno con `.ts` y
 * Next/Jest sin extensión), sin acceso a la base salvo `cargarTelefonoWhatsApp`, que recibe el
 * cliente de Supabase y filtra por la organización.
 *
 * Reglas (encargo del dueño, 2026-11-26):
 * - Un pedido solo se describe si es del CONTACTO de la conversación: el teléfono de WhatsApp que
 *   verificó Meta (`customer_channel_identities`), el correo o teléfono que dio en el chat o el
 *   correo real de la conversación, o el cliente enlazado. Un número de pedido o de guía escrito
 *   sin que coincida con esos datos no da nada (ni siquiera si existe).
 * - La guía (rótulo con dirección y teléfono del destinatario) pide una prueba más fuerte, la misma
 *   que la tienda pide para mostrar la dirección completa: el WhatsApp verificado del pedido, o el
 *   número de pedido o de guía escrito POR EL CLIENTE antes de que el chat lo dijera, más un correo o
 *   teléfono que coincida con el pedido.
 * - El enlace de la guía va firmado (HMAC) y vence a los `DIAS_ENLACE_GUIA` días. La página pública
 *   del ERP (`/g/<token>`) valida la misma firma con `verificarEnlaceGuia`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

export type MensajeChat = { content: string; role: string; direction?: string | null };

// ─── Teléfonos ────────────────────────────────────────────────────────────────────────────────

/**
 * Teléfono comparable: solo dígitos, sin el 57 de Colombia y con los 10 últimos dígitos (así
 * «+57 300 123 4567», «573001234567» y «3001234567» son el mismo). Menos de 7 dígitos → null.
 */
export function normalizarTelefono(v: unknown): string | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  let d = String(v).replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('57')) d = d.slice(2);
  if (d.length > 10) d = d.slice(-10);
  return d.length >= 7 ? d : null;
}

export const MAXIMO_TELEFONOS_POR_CONVERSACION = 2;

/**
 * Celulares de Colombia que escribió el cliente (del más reciente al más antiguo). Más de
 * `maximo` distintos = sondeo: no se busca por teléfono (como `decidirCorreoDelChat`).
 */
export function telefonosDelChat(mensajes: MensajeChat[], maximo = MAXIMO_TELEFONOS_POR_CONVERSACION): { telefonos: string[]; sondeo: boolean } {
  const vistos: string[] = [];
  const delCliente = mensajes.filter((m) => m.role === 'customer').reverse();
  for (const msg of delCliente) {
    const unido = (msg.content || '').replace(/(\d)[\s.-]+(?=\d)/g, '$1');
    for (const m of unido.match(/(?:\+?57)?3\d{9}\b/g) || []) {
      const t = normalizarTelefono(m);
      if (t && !vistos.includes(t)) vistos.push(t);
    }
  }
  if (vistos.length > maximo) return { telefonos: [], sondeo: true };
  return { telefonos: vistos, sondeo: false };
}

// ─── Identidad del contacto y coincidencia con el pedido ─────────────────────────────────────

export interface IdentidadChat {
  /** Correos reales (en minúscula): el escrito en el chat y el de la conversación. */
  correos: string[];
  /** Teléfonos normalizados escritos en el chat. */
  telefonos: string[];
  /** Clientes enlazados a la conversación (`linked_customer_id`, cliente real de la conversación). */
  clienteIds: string[];
  /** WhatsApp del contacto verificado por Meta (`customer_channel_identities`), normalizado. */
  telefonoVerificado: string | null;
}

const esCorreoFicticio = (c: string) => c.toLowerCase().includes('@widget.local');

export function armarIdentidad(e: {
  correos?: Array<string | null | undefined>;
  telefonos?: Array<string | null | undefined>;
  clienteIds?: Array<string | null | undefined>;
  telefonoWhatsApp?: string | null;
}): IdentidadChat {
  const correos = [...new Set((e.correos ?? []).filter((c): c is string => typeof c === 'string' && c.includes('@') && !esCorreoFicticio(c)).map((c) => c.trim().toLowerCase()))];
  const telefonos = [...new Set((e.telefonos ?? []).map(normalizarTelefono).filter((t): t is string => !!t))];
  const clienteIds = [...new Set((e.clienteIds ?? []).filter((x): x is string => typeof x === 'string' && x.length > 0))];
  return { correos, telefonos, clienteIds, telefonoVerificado: normalizarTelefono(e.telefonoWhatsApp ?? null) };
}

export function identidadVacia(id: IdentidadChat): boolean {
  return id.correos.length === 0 && id.telefonos.length === 0 && id.clienteIds.length === 0 && !id.telefonoVerificado;
}

/** `verificada` = el WhatsApp verificado es el del pedido; `dato` = coincide un correo, teléfono o cliente. */
export type Coincidencia = 'verificada' | 'dato' | null;

export function coincidenciaPedido(
  p: { customer_email?: string | null; customer_phone?: string | null; customer_id?: string | null },
  id: IdentidadChat,
): Coincidencia {
  const telPedido = normalizarTelefono(p.customer_phone ?? null);
  if (id.telefonoVerificado && telPedido && telPedido === id.telefonoVerificado) return 'verificada';
  const correo = (p.customer_email ?? '').trim().toLowerCase();
  if (correo && !esCorreoFicticio(correo) && id.correos.includes(correo)) return 'dato';
  if (telPedido && id.telefonos.includes(telPedido)) return 'dato';
  if (p.customer_id && id.clienteIds.includes(p.customer_id)) return 'dato';
  return null;
}

/**
 * ¿El cliente escribió este número (pedido o guía) ANTES de que el chat lo dijera? Si la IA lo
 * mostró primero (por ejemplo, tras buscar por correo), escribirlo después no prueba nada.
 */
export function numeroEscritoPrimeroPorCliente(mensajes: MensajeChat[], numero: string | null | undefined): boolean {
  const n = (numero ?? '').trim().toUpperCase();
  if (n.length < 4) return false;
  for (const m of mensajes) {
    if (!(m.content || '').toUpperCase().includes(n)) continue;
    // El primero que lo menciona decide.
    return m.role === 'customer';
  }
  return false;
}

/** ¿Se le puede mandar la guía de este pedido por el chat? */
export function puedeEnviarGuia(c: Coincidencia, numeroDelCliente: boolean): boolean {
  return c === 'verificada' || (c === 'dato' && numeroDelCliente);
}

// ─── Marca que pone la IA para mandar la guía ────────────────────────────────────────────────

const RE_MARCA_GUIA = /\[ENVIAR_GUIA(?::\s*([^\]\n]{0,60}))?\]/gi;

/** Quita `[ENVIAR_GUIA:<número>]` de la respuesta y dice si la IA la pidió y para qué número. */
export function leerMarcaGuia(texto: string): { texto: string; pedida: boolean; numero: string | null } {
  let numero: string | null = null;
  let pedida = false;
  const limpio = (texto || '').replace(RE_MARCA_GUIA, (_m, n: string | undefined) => {
    pedida = true;
    const v = (n ?? '').trim().replace(/^#/, '').toUpperCase();
    if (v && !numero) numero = v;
    return '';
  });
  return { texto: limpio.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), pedida, numero };
}

interface PedidoConEnvio {
  order_number: string;
  envio?: { id?: string | null; shipment_number?: string | null; status?: string | null } | null;
}

/** ¿El pedido tiene guía que se pueda mandar? (envío con número y no cancelado). */
export function tieneGuia(p: PedidoConEnvio): boolean {
  const e = p.envio;
  return !!e && !!e.id && !!(e.shipment_number ?? '').trim() && e.status !== 'cancelled';
}

/**
 * Pedido cuya guía se manda: el del número que puso la IA (pedido o guía) entre los permitidos; sin
 * número, el único permitido que tenga guía. Nada que coincida → null (no se manda nada).
 */
export function elegirPedidoParaGuia<T extends PedidoConEnvio>(permitidos: T[], numero: string | null): T | null {
  const conGuia = permitidos.filter(tieneGuia);
  if (numero) {
    const n = numero.trim().toUpperCase();
    return conGuia.find((p) => p.order_number.toUpperCase() === n || (p.envio?.shipment_number ?? '').toUpperCase() === n) ?? null;
  }
  return conGuia.length === 1 ? conGuia[0] : null;
}

// ─── Enlace firmado de la guía ───────────────────────────────────────────────────────────────

export const DIAS_ENLACE_GUIA = 7;
const VERSION_CLAVE = 'guia-envio-chat:v1';
const RE_TOKEN = /^(\d{1,9})\.([0-9a-f]{32})\.([0-9a-z]{1,10})\.([A-Za-z0-9_-]{32})$/;

function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(clave: Uint8Array, datos: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', clave, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(datos)));
}

/** Clave propia de los enlaces, derivada del secreto interno (no se reutiliza el secreto tal cual). */
async function claveEnlaces(secreto: string): Promise<Uint8Array> {
  return hmac(new TextEncoder().encode(secreto), VERSION_CLAVE);
}

function iguales(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Token `<org>.<envío sin guiones>.<vence en base36>.<firma>`; `expira` en segundos epoch. */
export async function firmarEnlaceGuia(secreto: string, d: { organizationId: number; envioId: string; expira: number }): Promise<string> {
  if (!secreto || secreto.length < 16) throw new Error('SECRETO_INVALIDO');
  if (!Number.isInteger(d.organizationId) || d.organizationId <= 0) throw new Error('ORGANIZACION_INVALIDA');
  if (!UUID.test(d.envioId)) throw new Error('ENVIO_INVALIDO');
  const carga = `${d.organizationId}.${d.envioId.replace(/-/g, '').toLowerCase()}.${Math.floor(d.expira).toString(36)}`;
  const firma = base64url(await hmac(await claveEnlaces(secreto), carga)).slice(0, 32);
  return `${carga}.${firma}`;
}

/** Token válido y vigente → organización, envío y vencimiento; si no, null (sin decir por qué). */
export async function verificarEnlaceGuia(
  secreto: string,
  token: unknown,
  ahoraSegundos: number,
): Promise<{ organizationId: number; envioId: string; expira: number } | null> {
  if (!secreto || secreto.length < 16 || typeof token !== 'string' || token.length > 120) return null;
  const m = RE_TOKEN.exec(token);
  if (!m) return null;
  const carga = `${m[1]}.${m[2]}.${m[3]}`;
  const esperada = base64url(await hmac(await claveEnlaces(secreto), carga)).slice(0, 32);
  if (!iguales(esperada, m[4])) return null;
  const expira = parseInt(m[3], 36);
  if (!Number.isFinite(expira) || expira <= ahoraSegundos) return null;
  const h = m[2];
  const envioId = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  return { organizationId: Number(m[1]), envioId, expira };
}

/** Ruta pública de la guía en el ERP (sin dominio). */
export function rutaGuiaPublica(token: string): string {
  return `/g/${token}`;
}

// ─── Lectura (siempre por organización) ──────────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

/**
 * WhatsApp verificado del contacto de la conversación: `customer_channel_identities`
 * (`whatsapp_phone`) del canal y el cliente de la conversación. Lo escribe la integración con lo
 * que manda Meta, no lo que el cliente teclea. Falla → null (se sigue sin esa prueba).
 */
export async function cargarTelefonoWhatsApp(
  supabase: ClienteDatos,
  e: { organizationId: number; channelId: string; customerId: string | null; tipoCanal: string | null | undefined },
): Promise<string | null> {
  if (e.tipoCanal !== 'whatsapp' || !e.customerId) return null;
  try {
    const { data, error } = await supabase
      .from('customer_channel_identities')
      .select('identity_value')
      .eq('organization_id', e.organizationId)
      .eq('channel_id', e.channelId)
      .eq('customer_id', e.customerId)
      .eq('identity_type', 'whatsapp_phone')
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw error;
    return normalizarTelefono((data ?? [])[0]?.identity_value ?? null);
  } catch (err) {
    console.error('No se pudo leer el WhatsApp verificado del contacto:', err);
    return null;
  }
}

// ─── Textos para el contexto y para el cliente ───────────────────────────────────────────────

/** Línea «GUÍA PDF» de un pedido en el contexto (qué puede hacer la IA si el cliente la pide). */
export function lineaGuiaPdf(p: PedidoConEnvio, e: { permitida: boolean; habilitada: boolean }): string {
  if (!p.envio || !(p.envio.shipment_number ?? '').trim()) return '';
  if (!tieneGuia(p)) return '';
  if (!e.habilitada) return '  GUÍA PDF: no se puede adjuntar por el chat todavía; si la pide, dale el enlace de seguimiento.\n';
  if (!e.permitida) {
    return '  GUÍA PDF: solo se adjunta si el cliente escribe el número de pedido o de guía y el correo o teléfono con que compró (no le dictes el número). Mientras tanto, dale el enlace de seguimiento.\n';
  }
  return `  GUÍA PDF: disponible; si el cliente la pide, escribe al final [ENVIAR_GUIA:${p.order_number}] y el sistema la adjunta.\n`;
}

/** Texto que acompaña la guía en el chat (y el que va solo cuando el canal no admite archivos). */
export function textoGuiaEnviada(e: { numeroGuia: string; url: string; dias?: number }): string {
  return `Guía de tu envío ${e.numeroGuia} (vence en ${e.dias ?? DIAS_ENLACE_GUIA} días): ${e.url}`;
}

/** Nombre del archivo que ve el cliente. */
export function nombreArchivoGuia(numeroGuia: string): string {
  return `Guia-${numeroGuia.replace(/[^A-Za-z0-9-]/g, '').slice(0, 60) || 'envio'}`;
}
