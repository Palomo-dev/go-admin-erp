/**
 * Carritos de la tienda (`carts`, migraciones 20261130220000 y 20261130233000) para «Ventas ›
 * Carritos» (Figma «Ventas › Carritos — para aprobar (2026-11-30)», página «05 POS y ventas»,
 * sección 3353:212911; aprobado por el dueño). Aquí solo la lectura: la tienda escribe por su
 * servidor (`fn_guardar_carrito_web`).
 *
 * - Cliente con la sesión del usuario: RLS por pertenencia a la organización (`carts_miembros`).
 * - La lista sale de `fn_carritos_listar` en un viaje: filas de la página, total y «activos ahora»
 *   (los mismos carritos que la lista marca «Activo»).
 * - Un solo reloj: 1 h sin movimiento = «Abandonado» (`MINUTOS_ACTIVO`, igual en la base y en la
 *   espera de fábrica de «Tu carrito te espera»).
 * - Un carrito que compró antes de abandonarse NO sale (ya es un Pedido online); uno recuperado
 *   después de abandonado queda «Recuperado» con su pedido.
 * - El contacto (correo, celular, nombre) solo existe si la persona marcó «Recuérdame mi carrito»
 *   (CHECK `carts_contacto_solo_con_consentimiento`). Hacia el navegador el celular va siempre
 *   enmascarado (`filaParaNavegador`, `detalleCarrito`); el número completo solo sale al abrir
 *   WhatsApp (`numeroWhatsappCarrito`).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizarRecordatorios } from '@/lib/correo/recordatoriosComprador';

/** Pasos como los guarda la tienda. `entrega` se muestra como «Llenando datos». */
export const PASOS_CARRITO = ['carrito', 'datos', 'entrega', 'pago'] as const;
export type PasoCarrito = (typeof PASOS_CARRITO)[number];
/** Los tres pasos de la página: En carrito · Llenando datos · Pagando. */
export const PASOS_LISTA = ['carrito', 'datos', 'pago'] as const;
export type PasoLista = (typeof PASOS_LISTA)[number];
export const ESTADOS_CARRITO = ['activo', 'abandonado', 'recuperado'] as const;
export type EstadoCarrito = (typeof ESTADOS_CARRITO)[number];
export type FiltroCarritos = 'todos' | EstadoCarrito;

/** Un carrito sin movimiento en 1 h pasa a «Abandonado» (mismo valor en `fn_carritos_listar`). */
export const MINUTOS_ACTIVO = 60;
export const POR_PAGINA_CARRITOS = 25;
/** Miniaturas por fila; el resto se resume en «+N». */
export const MINIATURAS_CARRITO = 3;
export const RUTA_CARRITOS = '/app/pos/carritos';

export interface LineaCarrito {
  productId: number;
  nombre: string;
  cantidad: number;
  precio: number;
  imagen: string | null;
}

export interface MiniaturaCarrito {
  nombre: string;
  imagen: string | null;
}

/** Fila tal como la lee el servidor (con el celular completo: no se manda así al navegador). */
export interface FilaCarrito {
  id: string;
  /** Último movimiento (timestamptz; se pinta con la zona de la organización). */
  actualizado: string;
  creado: string;
  estado: EstadoCarrito;
  /** Movimiento en los últimos 5 minutos (mismo criterio de «en vivo» de Inicio). */
  enVivo?: boolean;
  paso: PasoLista;
  productos: number;
  total: number;
  /** Líneas distintas del carrito (para «+N» de las miniaturas). */
  lineas: number;
  miniaturas: MiniaturaCarrito[];
  sucursalId: number | null;
  pedidoId: string | null;
  pedidoNumero: string | null;
  recuperadoEn: string | null;
  abandonadoEn: string | null;
  /** Solo con «Recuérdame mi carrito» marcada. */
  contacto: { nombre: string | null; celular: string | null; tieneCorreo: boolean } | null;
}

/** La misma fila para el navegador: el celular enmascarado («300 ••• •• 47»). */
export interface FilaCarritoVista extends Omit<FilaCarrito, 'contacto'> {
  contacto: { nombre: string | null; celularOculto: string | null; tieneCelular: boolean; tieneCorreo: boolean } | null;
}

export interface PaginaCarritos<F = FilaCarrito> {
  filas: F[];
  total: number;
  pagina: number;
  porPagina: number;
  /** «● N en vivo ahora»: carritos con movimiento en los últimos 5 minutos (mismo criterio de Inicio). */
  activos: number;
}

export interface OpcionesListado {
  estados?: readonly EstadoCarrito[];
  pasos?: readonly PasoLista[];
  /** Último movimiento entre `desde` y `hasta` (ISO con zona). */
  desde?: string | null;
  hasta?: string | null;
  sucursalId?: number | null;
  /** true: con contacto; false: anónimos; null: todos. */
  contacto?: boolean | null;
  /** Producto, nombre o celular. */
  busqueda?: string | null;
  pagina?: number;
  porPagina?: number;
}

/** Puro. Recuperado (salió un pedido), activo (movimiento en la última hora) o abandonado. */
export function estadoCarrito(fila: { recovered_order_id?: string | null; updated_at: string }, ahora: Date = new Date()): EstadoCarrito {
  if (fila.recovered_order_id) return 'recuperado';
  const t = Date.parse(fila.updated_at);
  return Number.isFinite(t) && ahora.getTime() - t <= MINUTOS_ACTIVO * 60_000 ? 'activo' : 'abandonado';
}

/** Puro. `entrega` cuenta como «Llenando datos»; sin paso, «En carrito». */
export function pasoDeLista(paso: unknown): PasoLista {
  if (paso === 'pago') return 'pago';
  if (paso === 'datos' || paso === 'entrega') return 'datos';
  return 'carrito';
}

/** Puro. Número del paso (1 a 3) para «paso N de 3». */
export function numeroPaso(paso: PasoLista): number {
  return PASOS_LISTA.indexOf(paso) + 1;
}

/** Puro. «300 ••• •• 47»: los 10 últimos dígitos (sin indicativo), 3 al inicio y 2 al final. */
export function enmascararCelular(celular: string | null | undefined): string | null {
  const digitos = (celular ?? '').replace(/\D/g, '');
  if (digitos.length < 7) return null;
  const nacional = digitos.length > 10 ? digitos.slice(-10) : digitos;
  return `${nacional.slice(0, 3)} ••• •• ${nacional.slice(-2)}`;
}

/** Puro. «c•••••@correo.com». */
export function enmascararCorreo(correo: string | null | undefined): string | null {
  const c = (correo ?? '').trim();
  const arroba = c.indexOf('@');
  if (arroba < 1) return null;
  return `${c[0]}•••••${c.slice(arroba)}`;
}

function texto(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v : null;
}

export function lineasDe(cartData: unknown): LineaCarrito[] {
  const items = cartData && typeof cartData === 'object' ? (cartData as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  return items.flatMap((i) => {
    if (!i || typeof i !== 'object') return [];
    const r = i as Record<string, unknown>;
    const productId = Number(r.productId ?? r.id);
    const cantidad = Number(r.quantity);
    const precio = Number(r.price);
    if (!Number.isFinite(productId) || !Number.isFinite(cantidad) || !Number.isFinite(precio)) return [];
    return [{ productId, nombre: typeof r.name === 'string' ? r.name : '', cantidad, precio, imagen: texto(r.imageUrl) }];
  });
}

function filaDeRpc(c: Record<string, unknown>): FilaCarrito {
  const items = Array.isArray(c.items) ? (c.items as Record<string, unknown>[]) : [];
  const consentimiento = c.consentimiento === true;
  return {
    id: String(c.id),
    actualizado: String(c.updated_at),
    creado: String(c.created_at),
    estado: (ESTADOS_CARRITO as readonly string[]).includes(String(c.estado)) ? (c.estado as EstadoCarrito) : 'abandonado',
    enVivo: c.en_vivo === true,
    paso: pasoDeLista(c.paso),
    productos: Number(c.item_count ?? 0) || 0,
    total: Number(c.total ?? 0) || 0,
    lineas: Number(c.lineas ?? items.length) || 0,
    miniaturas: items.slice(0, MINIATURAS_CARRITO).map((i) => ({ nombre: typeof i.name === 'string' ? i.name : '', imagen: texto(i.imageUrl) })),
    sucursalId: typeof c.branch_id === 'number' ? c.branch_id : null,
    pedidoId: texto(c.recovered_order_id),
    pedidoNumero: texto(c.order_number),
    recuperadoEn: texto(c.recovered_at),
    abandonadoEn: texto(c.abandoned_at),
    contacto: consentimiento
      ? { nombre: texto(c.contact_name), celular: texto(c.contact_phone), tieneCorreo: c.tiene_correo === true }
      : null,
  };
}

/** Puro. La fila sin el celular completo. */
export function filaParaNavegador(f: FilaCarrito): FilaCarritoVista {
  const { contacto, ...resto } = f;
  return {
    ...resto,
    contacto: contacto
      ? { nombre: contacto.nombre, celularOculto: enmascararCelular(contacto.celular), tieneCelular: !!enmascararCelular(contacto.celular), tieneCorreo: contacto.tieneCorreo }
      : null,
  };
}

/**
 * Carritos de la organización, del último movimiento al más viejo (`fn_carritos_listar`).
 * Estados, pasos, periodo, sucursal, contacto y búsqueda se filtran en la base.
 */
export async function listarCarritos(db: SupabaseClient, organizationId: number, opciones: OpcionesListado = {}): Promise<PaginaCarritos> {
  const porPagina = Math.min(Math.max(Math.trunc(opciones.porPagina ?? POR_PAGINA_CARRITOS), 1), 100);
  const pagina = Math.max(Math.trunc(opciones.pagina ?? 1), 1);
  const estados = (opciones.estados ?? []).filter((e) => (ESTADOS_CARRITO as readonly string[]).includes(e));
  const pasos = (opciones.pasos ?? []).filter((p) => (PASOS_LISTA as readonly string[]).includes(p));
  const { data, error } = await db.rpc('fn_carritos_listar', {
    p_org: organizationId,
    p_estados: estados.length > 0 ? estados : null,
    p_pasos: pasos.length > 0 ? pasos : null,
    p_desde: opciones.desde ?? null,
    p_hasta: opciones.hasta ?? null,
    p_branch: opciones.sucursalId ?? null,
    p_contacto: typeof opciones.contacto === 'boolean' ? opciones.contacto : null,
    p_q: opciones.busqueda?.trim() ? opciones.busqueda.trim().slice(0, 80) : null,
    p_limite: porPagina,
    p_offset: (pagina - 1) * porPagina,
  });
  if (error) throw error;
  const r = (data ?? {}) as { filas?: unknown; total?: unknown; activos?: unknown };
  const filas = (Array.isArray(r.filas) ? (r.filas as Record<string, unknown>[]) : []).map(filaDeRpc);
  return { filas, total: Number(r.total ?? filas.length) || 0, pagina, porPagina, activos: Number(r.activos ?? 0) || 0 };
}

// ─── Detalle (hoja lateral) ─────────────────────────────────────────────────────────────────

export const FUENTES_VISITA = ['google', 'instagram', 'whatsapp', 'directo', 'facebook', 'tiktok', 'otros'] as const;
export type FuenteVisita = (typeof FUENTES_VISITA)[number];

/**
 * Puro. «Llegó desde»: `utm_source` de la ruta y, si no, el sitio que la mandó. Las mismas reglas
 * que «De dónde llegan» de la analítica web (`fn_analitica_web_trafico`); pasarelas = directo.
 */
export function fuenteDeVisita(ruta: string | null | undefined, referente: string | null | undefined): FuenteVisita {
  const consulta = (ruta ?? '').split('?')[1] ?? '';
  const utm = (new URLSearchParams(consulta.split('#')[0]).get('utm_source') ?? '').toLowerCase();
  if (utm) {
    if (utm.includes('google')) return 'google';
    if (/(^|[^a-z])(ig|instagram)([^a-z]|$)/.test(utm) || utm.includes('instagram')) return 'instagram';
    if (/(^|[^a-z])(fb|facebook|meta)([^a-z]|$)/.test(utm) || utm.includes('facebook')) return 'facebook';
    if (/(whatsapp|^wa$)/.test(utm)) return 'whatsapp';
    if (utm.includes('tiktok')) return 'tiktok';
  }
  let host = '';
  try {
    host = referente ? new URL(referente).hostname.toLowerCase() : '';
  } catch {
    host = '';
  }
  if (!host) return 'directo';
  if (/(^|\.)(wompi\.co|payu\.com|payulatam\.com|mercadopago\.com|mercadopago\.com\.co|epayco\.co|epayco\.com|bold\.co|stripe\.com)$/.test(host)) return 'directo';
  if (/(^|\.)google\.[a-z.]+$/.test(host) || /(^|\.)googleadservices\.com$/.test(host)) return 'google';
  if (/(^|\.)instagram\.com$/.test(host)) return 'instagram';
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host)) return 'facebook';
  if (/(^|\.)(whatsapp\.com|wa\.me)$/.test(host)) return 'whatsapp';
  if (/(^|\.)tiktok\.com$/.test(host)) return 'tiktok';
  return 'otros';
}

export type TipoDispositivo = 'celular' | 'tableta' | 'computador';
export type SistemaDispositivo = 'android' | 'iphone' | 'ipad' | 'windows' | 'mac' | 'linux';

/** Puro. «Celular · Android»: tipo de la analítica y sistema del navegador. */
export function dispositivoDe(tipo: string | null | undefined, navegador: string | null | undefined): { tipo: TipoDispositivo | null; sistema: SistemaDispositivo | null } {
  const ua = navegador ?? '';
  const sistema: SistemaDispositivo | null = /iPad/.test(ua)
    ? 'ipad'
    : /iPhone|iPod/.test(ua)
      ? 'iphone'
      : /Android/.test(ua)
        ? 'android'
        : /Windows/.test(ua)
          ? 'windows'
          : /Mac OS X|Macintosh/.test(ua)
            ? 'mac'
            : /Linux/.test(ua)
              ? 'linux'
              : null;
  const t = (tipo ?? '').toLowerCase();
  const tipoDisp: TipoDispositivo | null =
    t === 'mobile' || t === 'celular' ? 'celular' : t === 'tablet' ? 'tableta' : t === 'desktop' ? 'computador' : null;
  return { tipo: tipoDisp, sistema };
}

/** Ruta sin consulta ni barra final, en minúsculas (como `fn_analitica_web_en_vivo`). */
function rutaLimpia(ruta: string): string {
  const r = ruta.split('?')[0].split('#')[0].toLowerCase().replace(/\/+$/, '');
  return r === '' ? '/' : r;
}

export type TipoEvento = 'entro' | 'agrego' | 'datos' | 'pago' | 'recordar' | 'ultimo' | 'abandono' | 'volvio' | 'compro';

export interface EventoRecorrido {
  tipo: TipoEvento;
  en: string;
  /** Los que cambian el paso o el estado van con el punto de marca. */
  destacado: boolean;
  producto?: string;
  mas?: number;
  fuente?: FuenteVisita;
  pedido?: string | null;
}

const DESTACADOS: ReadonlySet<TipoEvento> = new Set(['agrego', 'datos', 'pago', 'abandono', 'compro']);

/** Puro. Recorrido del carrito con lo que sí tiene hora: visitas de la sesión y marcas del carrito. */
export function recorridoCarrito(d: {
  visitas: readonly { ruta: string; en: string; referente?: string | null }[];
  creado: string;
  primerProducto: string | null;
  lineas: number;
  consentimientoEn: string | null;
  ultimoMovimiento: string;
  estado: EstadoCarrito;
  abandonadoEn: string | null;
  clicEn: string | null;
  recuperadoEn: string | null;
  pedidoNumero: string | null;
}): EventoRecorrido[] {
  const ev: Omit<EventoRecorrido, 'destacado'>[] = [];
  const primera = d.visitas[0];
  if (primera) ev.push({ tipo: 'entro', en: primera.en, fuente: fuenteDeVisita(primera.ruta, primera.referente) });
  ev.push({ tipo: 'agrego', en: d.creado, producto: d.primerProducto ?? undefined, mas: Math.max(d.lineas - 1, 0) });
  const datos = d.visitas.find((v) => /(^|\/)checkout\/(datos|entrega)$/.test(rutaLimpia(v.ruta)));
  if (datos) ev.push({ tipo: 'datos', en: datos.en });
  const pago = d.visitas.find((v) => /(^|\/)checkout\/pago$/.test(rutaLimpia(v.ruta)));
  if (pago) ev.push({ tipo: 'pago', en: pago.en });
  if (d.consentimientoEn) ev.push({ tipo: 'recordar', en: d.consentimientoEn });
  if (d.estado !== 'activo') ev.push({ tipo: 'ultimo', en: d.ultimoMovimiento });
  if (d.abandonadoEn) ev.push({ tipo: 'abandono', en: d.abandonadoEn });
  if (d.clicEn) ev.push({ tipo: 'volvio', en: d.clicEn });
  if (d.recuperadoEn) ev.push({ tipo: 'compro', en: d.recuperadoEn, pedido: d.pedidoNumero });
  return ev
    .filter((e) => Number.isFinite(Date.parse(e.en)))
    .map((e) => ({ ...e, destacado: DESTACADOS.has(e.tipo) }))
    // `sort` es estable: a la misma hora se conserva el orden lógico de arriba.
    .sort((a, b) => Date.parse(a.en) - Date.parse(b.en));
}

export type EstadoRecordatorio =
  | 'noSeEnvia'
  | 'soloCelular'
  | 'apagado'
  | 'pendiente'
  | 'enviado'
  | 'cerrado'
  | 'noSalio'
  | 'noHizoFalta';

export interface RecordatorioCarrito {
  estado: EstadoRecordatorio;
  enviadoEn: string | null;
  segundoEn: string | null;
  clicEn: string | null;
  /** `pendiente`: cuándo sale si no termina (último movimiento + espera). */
  saleEn: string | null;
  desde: number;
  hasta: number;
  motivo: string | null;
  correoOculto: string | null;
}

/** Puro. Qué pasa con «Tu carrito te espera» para este carrito (las reglas de la cola de la base). */
export function recordatorioCarrito(
  c: {
    consentimiento: boolean;
    correo: string | null;
    enviadoEn: string | null;
    segundoEn: string | null;
    clicEn: string | null;
    cierre: string | null;
    recuperado: boolean;
    ultimoMovimiento: string;
  },
  ajustesCrudos: unknown,
  ahora: Date = new Date(),
): RecordatorioCarrito {
  const a = normalizarRecordatorios(ajustesCrudos).carrito;
  const base = {
    enviadoEn: c.enviadoEn,
    segundoEn: c.segundoEn,
    clicEn: c.clicEn,
    saleEn: null as string | null,
    desde: a.desde,
    hasta: a.hasta,
    motivo: null as string | null,
    correoOculto: enmascararCorreo(c.correo),
  };
  if (!c.consentimiento) return { ...base, estado: 'noSeEnvia' };
  if (c.enviadoEn) return { ...base, estado: 'enviado' };
  if (c.recuperado) return { ...base, estado: 'noHizoFalta' };
  if (c.cierre) return { ...base, estado: 'cerrado', motivo: c.cierre };
  if (!c.correo) return { ...base, estado: 'soloCelular' };
  if (!a.email) return { ...base, estado: 'apagado' };
  const ultimo = Date.parse(c.ultimoMovimiento);
  // La cola solo mira carritos con movimiento en las últimas 24 h.
  if (Number.isFinite(ultimo) && ahora.getTime() - ultimo > 24 * 3_600_000) return { ...base, estado: 'noSalio' };
  return { ...base, estado: 'pendiente', saleEn: Number.isFinite(ultimo) ? new Date(ultimo + a.esperaMin * 60_000).toISOString() : null };
}

export interface DetalleCarrito {
  id: string;
  estado: EstadoCarrito;
  paso: PasoLista;
  creado: string;
  actualizado: string;
  ultimoMovimiento: string;
  lineas: LineaCarrito[];
  productos: number;
  total: number;
  sucursalId: number | null;
  pedido: { id: string; numero: string | null } | null;
  recuperadoEn: string | null;
  contacto: { nombre: string | null; celularOculto: string | null; tieneCelular: boolean; correoOculto: string | null } | null;
  recorrido: EventoRecorrido[];
  visita: { dispositivo: TipoDispositivo | null; sistema: SistemaDispositivo | null; ciudad: string | null; fuente: FuenteVisita | null } | null;
  recordatorio: RecordatorioCarrito;
}

interface CarritoBD {
  id: string;
  branch_id: number | null;
  step: string | null;
  item_count: number | null;
  total: number | string | null;
  cart_data: unknown;
  created_at: string;
  updated_at: string;
  recovered_order_id: string | null;
  recovered_at: string | null;
  abandoned_at: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  contact_name: string | null;
  reminder_consent_at: string | null;
  reminder_sent_at: string | null;
  second_reminder_sent_at: string | null;
  reminder_clicked_at: string | null;
  closed_reason: string | null;
  session_id: string | null;
}

interface VisitaBD {
  page_path: string | null;
  referrer: string | null;
  device_type: string | null;
  user_agent: string | null;
  city: string | null;
  created_at: string;
}

const COLUMNAS_DETALLE =
  'id, branch_id, step, item_count, total, cart_data, created_at, updated_at, recovered_order_id, recovered_at, abandoned_at, contact_email, contact_phone, contact_name, reminder_consent_at, reminder_sent_at, second_reminder_sent_at, reminder_clicked_at, closed_reason, session_id';

/**
 * Un carrito de la organización con su recorrido, la visita de la analítica y el recordatorio.
 * null si no existe (o es de otra organización: RLS y filtro explícito).
 */
export async function detalleCarrito(db: SupabaseClient, organizationId: number, id: string, ahora: Date = new Date()): Promise<DetalleCarrito | null> {
  const { data, error } = await db
    .from('carts')
    .select(COLUMNAS_DETALLE)
    .eq('organization_id', organizationId)
    .eq('source', 'website')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const c = data as unknown as CarritoBD;

  const [visitasR, pedidoR, ajustesR] = await Promise.all([
    c.session_id
      ? db
          .from('website_visits')
          .select('page_path, referrer, device_type, user_agent, city, created_at')
          .eq('organization_id', organizationId)
          .eq('session_id', c.session_id)
          .order('created_at', { ascending: true })
          .limit(300)
      : Promise.resolve({ data: [], error: null }),
    c.recovered_order_id
      ? db.from('web_orders').select('id, order_number').eq('organization_id', organizationId).eq('id', c.recovered_order_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db.from('web_order_notice_settings').select('reminders').eq('organization_id', organizationId).maybeSingle(),
  ]);
  const visitas = ((visitasR.data ?? []) as unknown as VisitaBD[]).map((v) => ({
    ruta: String(v.page_path ?? ''),
    en: String(v.created_at),
    referente: v.referrer ?? null,
    tipo: v.device_type ?? null,
    navegador: v.user_agent ?? null,
    ciudad: texto(v.city),
  }));

  const lineas = lineasDe(c.cart_data);
  const estado = estadoCarrito({ recovered_order_id: c.recovered_order_id, updated_at: String(c.updated_at) }, ahora);
  // Recuperado: `updated_at` ya es la hora del pedido; el último movimiento fue 1 h antes de abandonar.
  const abandonadoEn: string | null =
    c.abandoned_at ??
    (estado === 'abandonado' ? new Date(Date.parse(String(c.updated_at)) + MINUTOS_ACTIVO * 60_000).toISOString() : null);
  const ultimoMovimiento =
    estado === 'recuperado' && c.abandoned_at ? new Date(Date.parse(String(c.abandoned_at)) - MINUTOS_ACTIVO * 60_000).toISOString() : String(c.updated_at);
  const consentimiento = !!c.reminder_consent_at;
  const pedido = (pedidoR.data as { id: string; order_number: string | null } | null) ?? null;
  const ultimaVisita = visitas[visitas.length - 1];

  return {
    id: String(c.id),
    estado,
    paso: pasoDeLista(c.step),
    creado: String(c.created_at),
    actualizado: String(c.updated_at),
    ultimoMovimiento,
    lineas,
    productos: Number(c.item_count ?? 0) || lineas.reduce((s, l) => s + l.cantidad, 0),
    total: Number(c.total ?? 0) || 0,
    sucursalId: typeof c.branch_id === 'number' ? c.branch_id : null,
    pedido: c.recovered_order_id ? { id: String(c.recovered_order_id), numero: pedido?.order_number ?? null } : null,
    recuperadoEn: c.recovered_at ?? null,
    contacto: consentimiento
      ? {
          nombre: texto(c.contact_name),
          celularOculto: enmascararCelular(c.contact_phone),
          tieneCelular: !!enmascararCelular(c.contact_phone),
          correoOculto: enmascararCorreo(c.contact_email),
        }
      : null,
    recorrido: recorridoCarrito({
      visitas,
      creado: String(c.created_at),
      primerProducto: lineas[0]?.nombre || null,
      lineas: lineas.length,
      consentimientoEn: c.reminder_consent_at ?? null,
      ultimoMovimiento,
      estado,
      abandonadoEn,
      clicEn: c.reminder_clicked_at ?? null,
      recuperadoEn: c.recovered_at ?? null,
      pedidoNumero: pedido?.order_number ?? null,
    }),
    visita: ultimaVisita
      ? {
          ...(() => {
            const d = dispositivoDe(ultimaVisita.tipo, ultimaVisita.navegador);
            return { dispositivo: d.tipo, sistema: d.sistema };
          })(),
          ciudad: ultimaVisita.ciudad ?? visitas.find((v) => v.ciudad)?.ciudad ?? null,
          fuente: fuenteDeVisita(visitas[0].ruta, visitas[0].referente),
        }
      : null,
    recordatorio: recordatorioCarrito(
      {
        consentimiento,
        correo: c.contact_email ?? null,
        enviadoEn: c.reminder_sent_at ?? null,
        segundoEn: c.second_reminder_sent_at ?? null,
        clicEn: c.reminder_clicked_at ?? null,
        cierre: c.closed_reason ?? null,
        recuperado: !!c.recovered_order_id,
        ultimoMovimiento,
      },
      (ajustesR.data as { reminders?: unknown } | null)?.reminders ?? null,
      ahora,
    ),
  };
}

/**
 * Número internacional para wa.me, SOLO de un carrito con «Recuérdame mi carrito» y celular. Es
 * lo único que deja salir el número completo hacia el navegador, y solo al pulsar «WhatsApp».
 */
export async function numeroWhatsappCarrito(db: SupabaseClient, organizationId: number, id: string): Promise<string | null> {
  const { data, error } = await db
    .from('carts')
    .select('contact_phone, reminder_consent_at')
    .eq('organization_id', organizationId)
    .eq('source', 'website')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  const c = data as { contact_phone: string | null; reminder_consent_at: string | null } | null;
  if (!c?.reminder_consent_at) return null;
  return numeroInternacional(c.contact_phone);
}

/**
 * Puro. Solo dígitos con indicativo: la tienda guarda el celular en dígitos (7 a 15); uno de 10
 * dígitos se toma como de Colombia (+57), como `telefonoWhatsApp` de Clientes.
 */
export function numeroInternacional(celular: string | null | undefined): string | null {
  const digitos = (celular ?? '').replace(/\D/g, '');
  if (digitos.length < 7) return null;
  return digitos.length === 10 ? `57${digitos}` : digitos;
}
