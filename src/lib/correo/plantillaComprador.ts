/**
 * Plantilla ÚNICA de los correos al comprador (Figma «Correos al comprador — arreglo», página
 * «16 Sitio web», sección 3316:304595; piezas «Correo/…» en 3316:304603).
 *
 * Una sola implementación para los 17 avisos del pedido, en el ERP y en la tienda. Este archivo
 * es la fuente: la tienda (goadmin-websites) tiene una COPIA idéntica en
 * `lib/email/plantillaComprador.ts`, registrada en `scripts/verify-copias-erp.mjs`. Por eso no
 * importa nada (ni alias `@/` ni paquetes): solo funciones puras.
 *
 * Piezas (en este orden dentro del correo):
 * - Cabecera: franja del color de la tienda con su logo (o sus iniciales y su nombre) en una
 *   píldora blanca. Nunca la marca de la plataforma.
 * - Ícono, título, «Hola <nombre>,» y el mensaje.
 * - Tarjeta del pedido: número, tipo de entrega, línea de tiempo (hecho · actual · pendiente ·
 *   alerta) y filas «clave · valor» (una puede ir en grande: el código de entrega).
 * - Bloques: pago (tres tonos: pendiente, pagado, neutro), aviso ámbar, «Dónde recogerlo»,
 *   productos (en celular sin columnas: «2 × $24.900» bajo el nombre y el total a la derecha; en
 *   computador la tabla con Cant. y Precio), resumen de una línea, estrellas para calificar y
 *   párrafos sueltos.
 * - Botón con el color de la tienda, nota pequeña y pie con los datos de la tienda.
 *
 * La versión de solo texto sale de los MISMOS bloques que el HTML (`renderizarCorreoComprador`):
 * nunca se escribe aparte.
 *
 * En celular nada se sale de la pantalla aunque el cliente de correo ignore las media queries
 * (Gmail con cuentas que no son de Google): el diseño base es el de celular, fluido y de 600 px
 * como máximo; la tabla de productos de computador solo aparece con `min-width: 560px`.
 */

export type TonoPago = 'pendiente' | 'pagado' | 'neutro';
export type EstadoPaso = 'hecho' | 'actual' | 'pendiente' | 'alerta';
export type IconoCorreo = 'pedido' | 'pago' | 'tienda' | 'listo' | 'camino' | 'alerta' | 'entregado' | 'estrella' | 'cancelado' | 'reloj' | 'dinero';

/** Datos de la tienda para la cabecera, el botón y el pie. */
export interface MarcaComprador {
  nombre: string;
  logoUrl?: string | null;
  color?: string | null;
  sede?: string | null;
  direccion?: string | null;
  whatsapp?: string | null;
  correo?: string | null;
  /** Host del sitio, sin esquema («tiendaejemplo.co»). */
  sitio?: string | null;
}

export interface PasoPedido {
  etiqueta: string;
  estado: EstadoPaso;
}

export interface FilaPedido {
  clave: string;
  valor: string;
  /** El código de entrega o para recoger: letra grande y espaciada. */
  grande?: boolean;
}

export interface LineaProductoCorreo {
  nombre: string;
  /** «Talla 40 · Blanco». */
  detalle?: string | null;
  cantidad: number;
  /** Ya formateados en la moneda del pedido. */
  unitario: string;
  total: string;
  foto?: string | null;
}

export interface EnlaceCorreo {
  texto: string;
  url: string;
}

export type BloqueCorreo =
  | { tipo: 'pago'; tono: TonoPago; titulo: string; detalle?: string | null; monto?: string | null }
  | { tipo: 'aviso'; titulo: string; destacado?: string | null; texto?: string | null }
  | { tipo: 'lugar'; titulo: string; nombre: string; lineas: string[]; enlace?: EnlaceCorreo | null }
  | {
      tipo: 'productos';
      titulo: string;
      lineas: LineaProductoCorreo[];
      totales: { etiqueta: string; valor: string; descuento?: boolean }[];
      /** Sin total (los recordatorios: «Envío · Se calcula al pagar»), no se pinta la fila grande. */
      total: { etiqueta: string; valor: string } | null;
    }
  | { tipo: 'resumen'; texto: string; enlace?: EnlaceCorreo | null }
  | { tipo: 'calificar'; productos: { nombre: string; foto?: string | null; estrellas: string[] }[] }
  | { tipo: 'parrafo'; texto: string };

export interface CorreoComprador {
  marca: MarcaComprador;
  asunto: string;
  /** Lo que la bandeja muestra después del asunto. */
  preencabezado?: string | null;
  icono: IconoCorreo;
  titulo: string;
  /** Primer nombre del comprador; vacío → «Hola,». */
  nombreCliente?: string | null;
  mensaje: string;
  pedido?: {
    numero: string;
    etiqueta?: string | null;
    pasos?: PasoPedido[];
    filas?: FilaPedido[];
  } | null;
  bloques?: BloqueCorreo[];
  boton?: EnlaceCorreo | null;
  /** Texto pequeño bajo el botón («¿Algo no llegó bien? Responde este correo…»). */
  nota?: string | null;
  /** Enlace de baja (solo la encuesta: los correos del pedido no lo llevan). */
  baja?: EnlaceCorreo | null;
  /** «Te escribimos porque hiciste un pedido en …». Sin valor, el de siempre. */
  razon?: string | null;
}

export interface CorreoRenderizado {
  asunto: string;
  html: string;
  text: string;
}

// ─── Utilidades puras ───────────────────────────────────────────────────────────────────────

export function escaparHtml(valor: unknown): string {
  return String(valor ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/** «$ 248.700» (Intl con espacio) → «$248.700», como en el diseño. Otros textos quedan igual. */
export function compactarMonto(texto: string): string {
  return String(texto ?? '').replace(/\$[\s ]+(?=[\d-])/g, '$');
}

/** Pesos sin decimales con el separador de Colombia: 248700 → «$248.700». */
export function formatoPesos(valor: number): string {
  const n = Math.round(Number(valor) || 0);
  const signo = n < 0 ? '-' : '';
  return `${signo}$${Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/** `#RGB` o `#RRGGBB` (o `#RRGGBBAA`) → `#RRGGBB` en mayúsculas; cualquier otra cosa, null. */
export function colorCorreo(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(valor.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((d) => d + d).join('') : m[1].slice(0, 6);
  return `#${hex.toUpperCase()}`;
}

/** Solo una URL `https:` absoluta llega a un `src` o `href` del correo. */
export function urlCorreo(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const v = valor.trim();
  if (!v || v.length > 2000 || !/^https:\/\/[^\s<>"]+$/i.test(v)) return null;
  return v;
}

function luminancia(hex: string): number {
  const canal = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(1) + 0.7152 * canal(3) + 0.0722 * canal(5);
}

/** Contraste WCAG entre dos colores `#RRGGBB`. */
export function contraste(a: string, b: string): number {
  const [l1, l2] = [luminancia(a), luminancia(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

const COLOR_POR_DEFECTO = '#1E293B';
const TINTA = '#111827';
const TEXTO = '#374151';
const SUAVE = '#6B7280';
const LINEA = '#E5E7EB';
const FONDO_TARJETA = '#F3F4F6';
const FUENTE = "Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Colores derivados del color de la tienda: fondo de la franja y del botón, texto encima y acento legible. */
export function coloresMarca(color: unknown): { marca: string; sobreMarca: string; acento: string; tenue: string } {
  const marca = colorCorreo(color) ?? COLOR_POR_DEFECTO;
  const sobreMarca = contraste(marca, '#FFFFFF') >= 3 ? '#FFFFFF' : TINTA;
  // Acento para texto sobre blanco (títulos de paso, enlaces): el color si se lee; si no, tinta.
  const acento = contraste(marca, '#FFFFFF') >= 3 ? marca : TINTA;
  return { marca, sobreMarca, acento, tenue: `${marca}1F` };
}

function iniciales(nombre: string): string {
  const partes = nombre.trim().split(/\s+/).filter(Boolean);
  const letras = partes.length >= 2 ? partes[0][0] + partes[1][0] : (partes[0] ?? '').slice(0, 2);
  return letras.toUpperCase() || '·';
}

/** Primer nombre para el saludo: «Laura» de «Laura Gómez». */
export function primerNombreCorreo(nombre: unknown): string {
  if (typeof nombre !== 'string') return '';
  return nombre.trim().split(/\s+/)[0]?.slice(0, 40) ?? '';
}

// ─── Remitente neutro (opción A del Figma 3316:304601) ──────────────────────────────────────

/**
 * Buzón de la tienda en el dominio neutro de la plataforma: «Tienda Ejemplo» + `avisos.co` →
 * `tienda-ejemplo@avisos.co`. Sin tildes ni símbolos, máximo 40 caracteres; vacío → `pedidos`.
 * Lo usan el ERP y la tienda con `EMAIL_DOMINIO_TIENDAS` (el dominio lo elige y compra el dueño).
 * `null` si el dominio no es válido.
 */
export function buzonNeutroTienda(nombreTienda: unknown, dominio: unknown): string | null {
  const d = typeof dominio === 'string' ? dominio.trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '') : '';
  if (!/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(d)) return null;
  const base = String(nombreTienda ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return `${base || 'pedidos'}@${d}`;
}

// ─── Frases por giro (decisión 6) ───────────────────────────────────────────────────────────

export type GiroTienda = 'comida' | 'tienda' | 'mercado' | 'servicio';

/** `organization_types.name` → giro. «Preparando» solo en comida; sin tipo, tienda. */
export function giroDeTipoOrganizacion(nombreTipo: unknown): GiroTienda {
  switch (typeof nombreTipo === 'string' ? nombreTipo.trim().toLowerCase() : '') {
    case 'restaurant':
      return 'comida';
    case 'services':
    case 'gym':
    case 'hotel':
    case 'parking':
    case 'transport':
      return 'servicio';
    default:
      return 'tienda';
  }
}

/** «Pago confirmado»: qué pasa ahora con el pedido, según el giro (Figma C2). */
export function fraseGiro(giro: GiroTienda | null | undefined): string {
  switch (giro) {
    case 'comida':
      return 'Ya lo estamos preparando.';
    case 'mercado':
      return 'Ya estamos alistando tus productos.';
    case 'servicio':
      return 'Tu compra quedó confirmada.';
    default:
      return 'Ya estamos alistando tu pedido.';
  }
}

// ─── Totales (mismo cálculo en el ERP y la tienda) ──────────────────────────────────────────

export interface MontosPedido {
  subtotal: number;
  impuesto: number;
  envio: number;
  propina?: number;
  descuento?: number;
  total: number;
}

/**
 * ¿El IVA ya va en el precio? El pedido no guarda un flag: si subtotal + envío + propina −
 * descuento cuadra con el total y sumar el impuesto lo descuadra, va incluido (se nombra y no se
 * vuelve a sumar).
 */
export function impuestoIncluido(t: MontosPedido): boolean {
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
  const [impuesto, subtotal, envio, propina, descuento, total] = [t.impuesto, t.subtotal, t.envio, t.propina ?? 0, t.descuento ?? 0, t.total].map(n);
  if (!(impuesto > 0) || [subtotal, envio, propina, descuento, total].some((x) => Number.isNaN(x))) return false;
  const base = subtotal + envio + propina - descuento;
  return Math.abs(base - total) <= 1 && !(Math.abs(base + impuesto - total) <= 1);
}

/** Filas de totales del bloque «Tu pedido» / «Tu compra». `formato` pone la moneda. */
export function filasTotales(
  t: MontosPedido,
  formato: (valor: number) => string,
  opciones: { envioPagado?: boolean; promociones?: { nombre: string; monto: number }[]; cupon?: { codigo: string; monto: number } | null } = {},
): { totales: { etiqueta: string; valor: string; descuento?: boolean }[]; total: { etiqueta: string; valor: string } } {
  const incluido = impuestoIncluido(t);
  const totales: { etiqueta: string; valor: string; descuento?: boolean }[] = [
    { etiqueta: incluido ? 'Subtotal (IVA incluido)' : 'Subtotal', valor: formato(t.subtotal) },
  ];
  if (t.impuesto > 0) totales.push({ etiqueta: incluido ? 'de los cuales IVA' : 'Impuestos', valor: formato(t.impuesto) });
  if (t.envio > 0) totales.push({ etiqueta: opciones.envioPagado ? 'Envío (pagado)' : 'Envío', valor: formato(t.envio) });
  if ((t.propina ?? 0) > 0) totales.push({ etiqueta: 'Propina', valor: formato(t.propina ?? 0) });
  const promos = (opciones.promociones ?? []).filter((p) => p.monto > 0);
  for (const p of promos) totales.push({ etiqueta: p.nombre, valor: `-${formato(p.monto)}`, descuento: true });
  if (opciones.cupon && opciones.cupon.monto > 0) totales.push({ etiqueta: `Cupón ${opciones.cupon.codigo}`, valor: `-${formato(opciones.cupon.monto)}`, descuento: true });
  if (!promos.length && !opciones.cupon && (t.descuento ?? 0) > 0) totales.push({ etiqueta: 'Descuento', valor: `-${formato(t.descuento ?? 0)}`, descuento: true });
  return { totales, total: { etiqueta: 'Total', valor: formato(t.total) } };
}

/** «Cómo llegar»: Google Maps con coordenadas o, si no hay, con la dirección. */
export function enlaceComoLlegar(lugar: { latitud?: number | null; longitud?: number | null; direccion?: string | null }): string | null {
  const lat = Number(lugar.latitud);
  const lng = Number(lugar.longitud);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  const d = (lugar.direccion ?? '').trim();
  return d ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d)}` : null;
}

// ─── Línea de tiempo ────────────────────────────────────────────────────────────────────────

export type TipoEntregaCorreo = 'domicilio' | 'recoger';
export type EtapaCorreo = 'recibido' | 'preparando' | 'listo' | 'en_camino' | 'no_entregado' | 'entregado';

/**
 * Los cuatro pasos por tipo de entrega (Figma B, «Correo/Paso»):
 * domicilio = Recibido · Preparando/Listo · En camino · Entregado;
 * recoger = Recibido · Preparando · Listo para recoger · Recogido.
 */
export function pasosPedido(tipo: TipoEntregaCorreo, etapa: EtapaCorreo): PasoPedido[] {
  const orden: Record<EtapaCorreo, number> = { recibido: 0, preparando: 1, listo: 1, en_camino: 2, no_entregado: 2, entregado: 3 };
  const n = orden[etapa];
  const estado = (i: number): EstadoPaso => {
    if (etapa === 'entregado') return 'hecho';
    if (i < n) return 'hecho';
    if (i === n) return etapa === 'no_entregado' ? 'alerta' : 'actual';
    return 'pendiente';
  };
  if (tipo === 'recoger') {
    const listo = etapa === 'listo' || etapa === 'entregado';
    return [
      { etiqueta: 'Recibido', estado: estado(0) },
      { etiqueta: 'Preparando', estado: listo ? 'hecho' : estado(1) },
      { etiqueta: 'Listo para recoger', estado: etapa === 'entregado' ? 'hecho' : listo ? 'actual' : 'pendiente' },
      { etiqueta: 'Recogido', estado: etapa === 'entregado' ? 'hecho' : 'pendiente' },
    ];
  }
  return [
    { etiqueta: 'Recibido', estado: estado(0) },
    { etiqueta: n >= 1 && etapa !== 'preparando' ? 'Listo' : 'Preparando', estado: estado(1) },
    { etiqueta: etapa === 'no_entregado' ? 'No se entregó' : 'En camino', estado: estado(2) },
    { etiqueta: 'Entregado', estado: estado(3) },
  ];
}

// ─── Render ─────────────────────────────────────────────────────────────────────────────────

const ICONOS: Record<IconoCorreo, string> = {
  pedido: '&#128717;&#65039;',
  pago: '&#10004;&#65038;',
  tienda: '&#127978;',
  listo: '&#128230;',
  camino: '&#128666;',
  alerta: '&#9888;&#65038;',
  entregado: '&#128230;',
  estrella: '&#9734;',
  cancelado: '&#10005;',
  reloj: '&#9200;',
  dinero: '&#128181;',
};

const TONOS: Record<TonoPago, { fondo: string; borde: string; titulo: string; detalle: string; glifo: string }> = {
  pendiente: { fondo: '#FEFCE8', borde: '#FDE68A', titulo: '#92400E', detalle: '#B45309', glifo: '$' },
  pagado: { fondo: '#ECFDF5', borde: '#A7F3D0', titulo: '#065F46', detalle: '#047857', glifo: '&#10003;' },
  neutro: { fondo: FONDO_TARJETA, borde: LINEA, titulo: TINTA, detalle: TEXTO, glifo: 'i' },
};

const AMBAR = { fondo: '#FFFBEB', borde: '#FDE68A', titulo: '#B45309', texto: '#92400E' };

function circuloPaso(estado: EstadoPaso, color: string): string {
  const base = 'width:22px;height:22px;border-radius:11px;font-size:12px;line-height:22px;text-align:center;font-weight:700;margin:0 auto;';
  if (estado === 'hecho') return `<div style="${base}background:${color};color:#FFFFFF;">&#10003;</div>`;
  if (estado === 'actual') return `<div style="${base}background:#FFFFFF;border:2px solid ${color};width:18px;height:18px;line-height:18px;color:${color};font-size:10px;">&#9679;</div>`;
  if (estado === 'alerta') return `<div style="${base}background:#FFFFFF;border:2px solid ${AMBAR.titulo};width:18px;height:18px;line-height:18px;color:${AMBAR.titulo};font-size:10px;">&#9679;</div>`;
  return `<div style="${base}background:#FFFFFF;border:2px solid #D1D5DB;width:18px;height:18px;line-height:18px;">&nbsp;</div>`;
}

function lineaPaso(activa: boolean, visible: boolean, color: string): string {
  if (!visible) return '<td style="width:50%;font-size:0;line-height:0;">&nbsp;</td>';
  return `<td style="width:50%;vertical-align:middle;"><div style="height:2px;background:${activa ? color : '#D1D5DB'};font-size:0;line-height:0;">&nbsp;</div></td>`;
}

function htmlPasos(pasos: PasoPedido[], color: string): string {
  if (!pasos.length) return '';
  const alcanzado = (p: PasoPedido | undefined) => !!p && p.estado !== 'pendiente';
  const ancho = `${Math.floor(100 / pasos.length)}%`;
  const celdas = pasos.map((p, i) => {
    const etiqueta = p.estado === 'actual' ? color : p.estado === 'alerta' ? AMBAR.titulo : p.estado === 'hecho' ? TINTA : SUAVE;
    const peso = p.estado === 'pendiente' ? '400' : '600';
    return `<td style="width:${ancho};vertical-align:top;padding:0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${lineaPaso(alcanzado(p), i > 0, color)}<td style="width:22px;padding:0;">${circuloPaso(p.estado, color)}</td>${lineaPaso(alcanzado(pasos[i + 1]), i < pasos.length - 1, color)}</tr></table>
<div style="font-family:${FUENTE};font-size:12px;line-height:16px;color:${etiqueta};font-weight:${peso};text-align:center;padding:6px 2px 0;">${escaparHtml(p.etiqueta)}</div></td>`;
  });
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 6px;"><tr>${celdas.join('')}</tr></table>`;
}

function htmlFilas(filas: FilaPedido[]): string {
  return filas
    .map(
      (f) => `<tr><td style="padding:8px 0 0;font-family:${FUENTE};font-size:14px;line-height:20px;color:${SUAVE};vertical-align:middle;">${escaparHtml(f.clave)}</td>
<td style="padding:8px 0 0 12px;font-family:${FUENTE};text-align:right;vertical-align:middle;${f.grande ? `font-size:24px;line-height:28px;letter-spacing:3px;font-weight:700;color:${TINTA};` : `font-size:14px;line-height:20px;font-weight:600;color:${TINTA};`}">${escaparHtml(compactarMonto(f.valor))}</td></tr>`,
    )
    .join('');
}

function htmlTarjetaPedido(p: NonNullable<CorreoComprador['pedido']>, c: ReturnType<typeof coloresMarca>): string {
  const etiqueta = p.etiqueta
    ? `<span style="display:inline-block;background:${c.tenue};color:${c.acento};font-family:${FUENTE};font-size:12px;line-height:16px;font-weight:600;padding:3px 8px;border-radius:6px;">${escaparHtml(p.etiqueta)}</span>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${FONDO_TARJETA};border-radius:12px;margin:20px 0 0;">
<tr><td style="padding:16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="font-family:${FUENTE};font-size:15px;line-height:20px;font-weight:600;color:${TINTA};">Pedido ${escaparHtml(p.numero)}</td>
<td style="text-align:right;">${etiqueta}</td></tr></table>
${p.pasos?.length ? htmlPasos(p.pasos, c.acento) : ''}
${p.filas?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${htmlFilas(p.filas)}</table>` : ''}
</td></tr></table>`;
}

function glifo(contenido: string, color: string): string {
  return `<div style="width:20px;height:20px;border:1.5px solid ${color};border-radius:10px;color:${color};font-family:${FUENTE};font-size:11px;line-height:20px;text-align:center;font-weight:700;">${contenido}</div>`;
}

function htmlPago(b: Extract<BloqueCorreo, { tipo: 'pago' }>): string {
  const t = TONOS[b.tono];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${t.fondo};border:1px solid ${t.borde};border-radius:12px;margin:16px 0 0;">
<tr><td style="padding:14px 16px;width:24px;vertical-align:middle;">${glifo(t.glifo, t.titulo)}</td>
<td style="padding:14px 8px 14px 0;vertical-align:middle;font-family:${FUENTE};">
<div style="font-size:15px;line-height:20px;font-weight:600;color:${t.titulo};">${escaparHtml(compactarMonto(b.titulo))}</div>
${b.detalle ? `<div style="font-size:13px;line-height:18px;color:${t.detalle};padding-top:2px;">${escaparHtml(compactarMonto(b.detalle))}</div>` : ''}
</td>
${b.monto ? `<td style="padding:14px 16px 14px 0;vertical-align:middle;text-align:right;white-space:nowrap;font-family:${FUENTE};font-size:18px;line-height:24px;font-weight:700;color:${t.titulo};">${escaparHtml(compactarMonto(b.monto))}</td>` : ''}
</tr></table>`;
}

function htmlAviso(b: Extract<BloqueCorreo, { tipo: 'aviso' }>): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${AMBAR.fondo};border:1px solid ${AMBAR.borde};border-radius:12px;margin:16px 0 0;">
<tr><td style="padding:14px 16px;font-family:${FUENTE};">
<div style="font-size:15px;line-height:20px;font-weight:600;color:${AMBAR.titulo};">${escaparHtml(b.titulo)}</div>
${b.destacado ? `<div style="font-size:14px;line-height:20px;font-weight:600;color:${TINTA};padding-top:4px;">${escaparHtml(b.destacado)}</div>` : ''}
${b.texto ? `<div style="font-size:14px;line-height:20px;color:${AMBAR.texto};padding-top:4px;">${escaparHtml(b.texto)}</div>` : ''}
</td></tr></table>`;
}

function htmlLugar(b: Extract<BloqueCorreo, { tipo: 'lugar' }>, c: ReturnType<typeof coloresMarca>): string {
  const enlace = b.enlace && urlCorreo(b.enlace.url)
    ? `<div style="padding-top:6px;"><a href="${escaparHtml(b.enlace.url)}" style="color:${c.acento};font-weight:600;text-decoration:none;">${escaparHtml(b.enlace.texto)}</a></div>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINEA};border-radius:12px;margin:16px 0 0;">
<tr><td style="padding:14px 16px;font-family:${FUENTE};font-size:14px;line-height:22px;color:${SUAVE};">
<div style="font-size:15px;line-height:20px;font-weight:600;color:${TINTA};">&#128205;&#65038; ${escaparHtml(b.titulo)}</div>
<div style="font-weight:600;color:${TINTA};padding-top:4px;">${escaparHtml(b.nombre)}</div>
${b.lineas.map((l) => `<div>${escaparHtml(l)}</div>`).join('')}
${enlace}
</td></tr></table>`;
}

function fotoProducto(l: LineaProductoCorreo, tam: number): string {
  const url = urlCorreo(l.foto);
  if (url) return `<img src="${escaparHtml(url)}" alt="${escaparHtml(l.nombre)}" width="${tam}" height="${tam}" style="display:block;width:${tam}px;height:${tam}px;border:0;border-radius:8px;object-fit:cover;">`;
  return `<div style="width:${tam}px;height:${tam}px;border-radius:8px;background:#E5E7EB;color:${SUAVE};font-family:${FUENTE};font-size:13px;line-height:${tam}px;text-align:center;font-weight:600;">${escaparHtml(iniciales(l.nombre))}</div>`;
}

function htmlProductos(b: Extract<BloqueCorreo, { tipo: 'productos' }>): string {
  const celular = b.lineas
    .map(
      (l) => `<tr><td style="padding:12px 12px 12px 0;width:48px;vertical-align:middle;border-bottom:1px solid ${LINEA};">${fotoProducto(l, 48)}</td>
<td style="padding:12px 8px 12px 0;vertical-align:middle;border-bottom:1px solid ${LINEA};font-family:${FUENTE};">
<div style="font-size:14px;line-height:20px;color:${TINTA};">${escaparHtml(l.nombre)}</div>
<div style="font-size:13px;line-height:18px;color:${SUAVE};">${escaparHtml(`${l.cantidad} × ${compactarMonto(l.unitario)}`)}${l.detalle ? ` · ${escaparHtml(l.detalle)}` : ''}</div></td>
<td style="padding:12px 0;vertical-align:middle;text-align:right;white-space:nowrap;border-bottom:1px solid ${LINEA};font-family:${FUENTE};font-size:15px;line-height:20px;font-weight:700;color:${TINTA};">${escaparHtml(compactarMonto(l.total))}</td></tr>`,
    )
    .join('');
  const th = (t: string, alinear: string) => `<th style="padding:8px 0;font-family:${FUENTE};font-size:12px;line-height:16px;color:${SUAVE};font-weight:500;text-align:${alinear};border-bottom:1px solid ${LINEA};">${t}</th>`;
  const computador = b.lineas
    .map(
      (l) => `<tr><td style="padding:12px 0;border-bottom:1px solid ${LINEA};"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding-right:14px;vertical-align:middle;">${fotoProducto(l, 56)}</td>
<td style="vertical-align:middle;font-family:${FUENTE};"><div style="font-size:15px;line-height:20px;color:${TINTA};">${escaparHtml(l.nombre)}</div>${l.detalle ? `<div style="font-size:13px;line-height:18px;color:${SUAVE};">${escaparHtml(l.detalle)}</div>` : ''}</td></tr></table></td>
<td style="padding:12px 0;text-align:center;border-bottom:1px solid ${LINEA};font-family:${FUENTE};font-size:14px;color:${TEXTO};">${l.cantidad}</td>
<td style="padding:12px 0;text-align:right;border-bottom:1px solid ${LINEA};font-family:${FUENTE};font-size:14px;color:${SUAVE};">${escaparHtml(compactarMonto(l.unitario))}</td>
<td style="padding:12px 0;text-align:right;border-bottom:1px solid ${LINEA};font-family:${FUENTE};font-size:15px;font-weight:700;color:${TINTA};">${escaparHtml(compactarMonto(l.total))}</td></tr>`,
    )
    .join('');
  const totales = b.totales
    .map(
      (t) => `<tr><td style="padding:3px 0;font-family:${FUENTE};font-size:14px;line-height:20px;color:${t.descuento ? '#047857' : SUAVE};">${escaparHtml(t.etiqueta)}</td>
<td style="padding:3px 0;text-align:right;font-family:${FUENTE};font-size:14px;line-height:20px;color:${t.descuento ? '#047857' : SUAVE};">${escaparHtml(compactarMonto(t.valor))}</td></tr>`,
    )
    .join('');
  return `<div style="font-family:${FUENTE};font-size:15px;line-height:20px;font-weight:600;color:${TINTA};margin:24px 0 4px;">${escaparHtml(b.titulo)}</div>
<table role="presentation" class="gc-cel" width="100%" cellpadding="0" cellspacing="0" border="0">${celular}</table>
<!--[if !mso]><!--><table role="presentation" class="gc-pc" width="100%" cellpadding="0" cellspacing="0" border="0" style="display:none;mso-hide:all;max-height:0;overflow:hidden;">
<tr>${th('Producto', 'left')}${th('Cant.', 'center')}${th('Precio', 'right')}${th('Total', 'right')}</tr>${computador}</table><!--<![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;">${totales}
${b.total ? `<tr><td style="padding:10px 0 0;border-top:1px solid ${LINEA};font-family:${FUENTE};font-size:18px;line-height:24px;font-weight:700;color:${TINTA};">${escaparHtml(b.total.etiqueta)}</td>
<td style="padding:10px 0 0;border-top:1px solid ${LINEA};text-align:right;font-family:${FUENTE};font-size:18px;line-height:24px;font-weight:700;color:${TINTA};">${escaparHtml(compactarMonto(b.total.valor))}</td></tr>` : ''}</table>`;
}

function htmlResumen(b: Extract<BloqueCorreo, { tipo: 'resumen' }>, c: ReturnType<typeof coloresMarca>): string {
  const enlace = b.enlace && urlCorreo(b.enlace.url)
    ? `<a href="${escaparHtml(b.enlace.url)}" style="color:${c.acento};font-weight:600;text-decoration:none;">${escaparHtml(b.enlace.texto)}</a>`
    : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINEA};border-radius:12px;margin:16px 0 0;">
<tr><td style="padding:12px 16px;font-family:${FUENTE};font-size:14px;line-height:20px;color:${TINTA};">${escaparHtml(compactarMonto(b.texto))}</td>
<td style="padding:12px 16px;text-align:right;font-family:${FUENTE};font-size:14px;white-space:nowrap;">${enlace}</td></tr></table>`;
}

function htmlCalificar(b: Extract<BloqueCorreo, { tipo: 'calificar' }>): string {
  return b.productos
    .map((p) => {
      const estrellas = p.estrellas
        .map((u, i) => {
          const url = urlCorreo(u);
          const estrella = `<span style="font-size:28px;line-height:32px;color:#9CA3AF;">&#9734;</span>`;
          return url
            ? `<a href="${escaparHtml(url)}" title="${i + 1} de 5" style="text-decoration:none;padding-right:4px;">${estrella}</a>`
            : estrella;
        })
        .join('');
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-bottom:1px solid ${LINEA};margin-top:12px;">
<tr><td style="padding:0 14px 14px 0;width:56px;vertical-align:middle;">${fotoProducto({ nombre: p.nombre, foto: p.foto, cantidad: 1, unitario: '', total: '' }, 56)}</td>
<td style="padding:0 0 14px;vertical-align:middle;font-family:${FUENTE};"><div style="font-size:15px;line-height:20px;color:${TINTA};">${escaparHtml(p.nombre)}</div><div>${estrellas}</div></td></tr></table>`;
    })
    .join('');
}

function htmlBloque(b: BloqueCorreo, c: ReturnType<typeof coloresMarca>): string {
  switch (b.tipo) {
    case 'pago':
      return htmlPago(b);
    case 'aviso':
      return htmlAviso(b);
    case 'lugar':
      return htmlLugar(b, c);
    case 'productos':
      return htmlProductos(b);
    case 'resumen':
      return htmlResumen(b, c);
    case 'calificar':
      return htmlCalificar(b);
    case 'parrafo':
      return `<p style="margin:16px 0 0;font-family:${FUENTE};font-size:14px;line-height:22px;color:${TEXTO};">${escaparHtml(b.texto)}</p>`;
  }
}

function htmlCabecera(m: MarcaComprador, c: ReturnType<typeof coloresMarca>): string {
  const logo = urlCorreo(m.logoUrl);
  const nombre = (m.nombre || '').trim();
  const contenido = logo
    ? `<img src="${escaparHtml(logo)}" alt="${escaparHtml(nombre || 'Logo')}" height="40" style="display:block;height:40px;max-width:200px;width:auto;border:0;">`
    : `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td style="padding-right:10px;"><div style="width:32px;height:32px;border-radius:16px;background:${c.marca};color:${c.sobreMarca};font-family:${FUENTE};font-size:13px;line-height:32px;text-align:center;font-weight:700;">${escaparHtml(iniciales(nombre))}</div></td>
<td style="font-family:${FUENTE};font-size:18px;line-height:24px;font-weight:700;color:${c.acento};">${escaparHtml(nombre)}</td></tr></table>`;
  return `<tr><td style="background:${c.marca};padding:24px 16px;" align="center">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="background:#FFFFFF;border-radius:10px;"><tr><td style="padding:8px 12px;">${contenido}</td></tr></table>
</td></tr>`;
}

function htmlPie(m: MarcaComprador, razon: string, c: ReturnType<typeof coloresMarca>): string {
  const lugar = [m.sede, m.direccion].filter((x) => x && String(x).trim()).join(' · ');
  const contacto = [m.whatsapp ? `WhatsApp ${m.whatsapp}` : null, m.correo].filter(Boolean).join(' · ');
  const sitio = m.sitio ? String(m.sitio).replace(/^https?:\/\//, '').replace(/\/$/, '') : '';
  const linea = (t: string) => `<div style="padding-top:4px;">${t}</div>`;
  return `<tr><td style="background:#F9FAFB;border-top:1px solid ${LINEA};padding:24px 16px;text-align:center;font-family:${FUENTE};font-size:12px;line-height:18px;color:${SUAVE};">
${m.nombre ? `<div style="font-size:14px;line-height:20px;font-weight:600;color:${TINTA};">${escaparHtml(m.nombre)}</div>` : ''}
${lugar ? linea(escaparHtml(lugar)) : ''}
${contacto ? linea(escaparHtml(contacto)) : ''}
${sitio && /^[a-z0-9.-]+(\/[^\s<>"]*)?$/i.test(sitio) ? linea(`<a href="https://${escaparHtml(sitio)}" style="color:${c.acento};font-weight:600;text-decoration:none;">${escaparHtml(sitio)}</a>`) : ''}
${linea(escaparHtml(razon))}
</td></tr>`;
}

/** HTML + texto del correo, de los mismos bloques. Puro. */
export function renderizarCorreoComprador(correo: CorreoComprador): CorreoRenderizado {
  const m = correo.marca;
  const c = coloresMarca(m.color);
  const nombreTienda = (m.nombre || '').trim();
  const razon = correo.razon || `Te escribimos porque hiciste un pedido en ${nombreTienda || 'nuestra tienda'}. Si tienes dudas, responde este correo.`;
  const saludo = correo.nombreCliente ? `Hola ${primerNombreCorreo(correo.nombreCliente)},` : 'Hola,';
  const boton = correo.boton && urlCorreo(correo.boton.url) ? correo.boton : null;
  const baja = correo.baja && urlCorreo(correo.baja.url) ? correo.baja : null;
  const icono = correo.icono === 'alerta' ? { fondo: AMBAR.fondo, color: AMBAR.titulo } : { fondo: c.tenue, color: c.acento };

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><title>${escaparHtml(correo.asunto)}</title>
<style>@media (min-width:560px){.gc-cel{display:none!important;}.gc-pc{display:table!important;max-height:none!important;overflow:visible!important;}.gc-boton{display:inline-block!important;width:auto!important;}.gc-cuerpo{padding:32px 40px!important;}}</style></head>
<body style="margin:0;padding:0;background:#FFFFFF;">
${correo.preencabezado ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#FFFFFF;">${escaparHtml(compactarMonto(correo.preencabezado))}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#FFFFFF;"><tr><td align="center" style="padding:0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;width:100%;background:#FFFFFF;border:1px solid ${LINEA};border-radius:12px;overflow:hidden;">
${htmlCabecera(m, c)}
<tr><td class="gc-cuerpo" style="padding:32px 24px;">
<div style="width:48px;height:48px;border-radius:24px;background:${icono.fondo};color:${icono.color};font-size:22px;line-height:48px;text-align:center;">${ICONOS[correo.icono]}</div>
<h1 style="margin:16px 0 0;font-family:${FUENTE};font-size:28px;line-height:34px;font-weight:700;color:${TINTA};">${escaparHtml(correo.titulo)}</h1>
<p style="margin:12px 0 0;font-family:${FUENTE};font-size:16px;line-height:24px;font-weight:600;color:${TINTA};">${escaparHtml(saludo)}</p>
<p style="margin:8px 0 0;font-family:${FUENTE};font-size:16px;line-height:24px;color:${SUAVE};">${escaparHtml(compactarMonto(correo.mensaje))}</p>
${correo.pedido ? htmlTarjetaPedido(correo.pedido, c) : ''}
${(correo.bloques ?? []).map((b) => htmlBloque(b, c)).join('\n')}
${boton ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 0;"><tr><td align="center">
<a class="gc-boton" href="${escaparHtml(boton.url)}" style="display:block;width:100%;box-sizing:border-box;background:${c.marca};color:${c.sobreMarca};font-family:${FUENTE};font-size:16px;line-height:20px;font-weight:600;text-decoration:none;text-align:center;padding:15px 28px;border-radius:8px;">${escaparHtml(boton.texto)}</a></td></tr></table>` : ''}
${correo.nota || baja ? `<p style="margin:16px 0 0;font-family:${FUENTE};font-size:13px;line-height:19px;color:${SUAVE};text-align:center;">${correo.nota ? escaparHtml(correo.nota) : ''}${baja ? ` <a href="${escaparHtml(baja.url)}" style="color:${SUAVE};text-decoration:underline;">${escaparHtml(baja.texto)}</a>` : ''}</p>` : ''}
</td></tr>
${htmlPie(m, razon, c)}
</table></td></tr></table></body></html>`;

  return { asunto: correo.asunto, html, text: textoCorreoComprador(correo, { saludo, razon, boton, baja }) };
}

function textoBloque(b: BloqueCorreo): string {
  switch (b.tipo) {
    case 'pago':
      return [`${b.titulo}${b.monto ? `: ${b.monto}` : ''}`, b.detalle].filter(Boolean).map((x) => compactarMonto(String(x))).join('\n');
    case 'aviso':
      return [b.titulo, b.destacado, b.texto].filter(Boolean).join('\n');
    case 'lugar':
      return [b.titulo, b.nombre, ...b.lineas, b.enlace ? `${b.enlace.texto}: ${b.enlace.url}` : null].filter(Boolean).join('\n');
    case 'productos':
      return [
        b.titulo,
        ...b.lineas.map((l) => `${l.cantidad} × ${l.nombre}${l.detalle ? ` (${l.detalle})` : ''}: ${compactarMonto(l.total)}`),
        ...b.totales.map((t) => `${t.etiqueta}: ${compactarMonto(t.valor)}`),
        ...(b.total ? [`${b.total.etiqueta}: ${compactarMonto(b.total.valor)}`] : []),
      ].join('\n');
    case 'resumen':
      return [compactarMonto(b.texto), b.enlace ? `${b.enlace.texto}: ${b.enlace.url}` : null].filter(Boolean).join('\n');
    case 'calificar':
      return b.productos.map((p) => `${p.nombre}${p.estrellas[4] ? `: ${p.estrellas[4]}` : ''}`).join('\n');
    case 'parrafo':
      return b.texto;
  }
}

/** Versión de solo texto: los mismos bloques del HTML, en el mismo orden. */
function textoCorreoComprador(
  correo: CorreoComprador,
  extra: { saludo: string; razon: string; boton: EnlaceCorreo | null; baja: EnlaceCorreo | null },
): string {
  const m = correo.marca;
  const partes: string[] = [correo.titulo, extra.saludo, compactarMonto(correo.mensaje)];
  if (correo.pedido) {
    const p = correo.pedido;
    const actual = p.pasos?.find((x) => x.estado === 'actual' || x.estado === 'alerta');
    partes.push(
      [
        `Pedido ${p.numero}${p.etiqueta ? ` · ${p.etiqueta}` : ''}`,
        actual ? `Estado: ${actual.etiqueta}` : null,
        ...(p.filas ?? []).map((f) => `${f.clave}: ${compactarMonto(f.valor)}`),
      ].filter(Boolean).join('\n'),
    );
  }
  for (const b of correo.bloques ?? []) partes.push(textoBloque(b));
  if (extra.boton) partes.push(`${extra.boton.texto}: ${extra.boton.url}`);
  if (correo.nota) partes.push(correo.nota);
  if (extra.baja) partes.push(`${extra.baja.texto}: ${extra.baja.url}`);
  partes.push(
    [
      m.nombre,
      [m.sede, m.direccion].filter(Boolean).join(' · '),
      [m.whatsapp ? `WhatsApp ${m.whatsapp}` : null, m.correo].filter(Boolean).join(' · '),
      m.sitio,
      extra.razon,
    ].filter(Boolean).join('\n'),
  );
  return partes.filter((x) => x && x.trim()).join('\n\n');
}
