/**
 * Recordatorios al comprador de la tienda (Figma «Analítica en vivo y recuperación de compras — para
 * aprobar (2026-11-30)», página «16 Sitio web», nodo 3336:98648; aprobado por el dueño):
 *
 * - «Tu compra quedó pendiente»: el pedido por pasarela se venció sin pagar. Versión C1 (con
 *   promoción) solo si algún producto tiene una promoción o un precio con fecha de fin REAL y
 *   futura: se dice esa fecha y hora en la zona de la tienda y cuánto falta, calculado al enviar.
 *   Versión C2 (sin promoción): mensaje neutro, «Tus productos te esperan». Nunca urgencia
 *   inventada (Ley 1480).
 * - «Tu carrito te espera»: quien escribió su correo o celular en el checkout y marcó «Recuérdame
 *   mi carrito si no termino» (casilla SIN marcar por defecto, Ley 1581) y no terminó.
 *
 * Los dos llevan los precios de hoy, «quedan N» solo con existencias reales bajas, el enlace de baja
 * de recordatorios de la tienda y su versión para WhatsApp (solo si la tienda tiene el canal
 * conectado y la plantilla aprobada por Meta).
 *
 * Este archivo es la fuente y vive en el ERP (`src/lib/correo/recordatoriosComprador.ts`): la
 * tienda (goadmin-websites) tiene una COPIA idéntica en `lib/email/recordatoriosComprador.ts`,
 * registrada en `scripts/verify-copias-erp.mjs`. Solo funciones puras; el único import es la
 * plantilla única, que está al lado en los dos repos.
 *
 * Cuándo sale cada uno (espera, horario de 8:00 a 20:00 en la zona de la tienda, segundo
 * recordatorio) lo decide la base (`fn_recordatorio_listo`) con los ajustes que normaliza
 * `normalizarRecordatorios`: los valores por defecto de aquí y de esa función son los mismos.
 */
import { formatoPesos, type BloqueCorreo, type CorreoComprador, type MarcaComprador } from './plantillaComprador';

// ─── Ajustes (Configuración › Ventas › Punto de venta › Avisos al cliente › «Ajustar») ──────

export const TIPOS_RECORDATORIO = ['compra_pendiente', 'carrito'] as const;
export type TipoRecordatorio = (typeof TIPOS_RECORDATORIO)[number];

/** Minutos de espera que se pueden elegir. Pedido vencido: 1 o 2 h. Carrito: 30 min, 1 h o 3 h. */
export const ESPERAS_RECORDATORIO: Record<TipoRecordatorio, readonly number[]> = {
  compra_pendiente: [60, 120],
  carrito: [30, 60, 180],
};

/** Horarios de envío (hora local de la tienda, `desde` incluida y `hasta` excluida). */
export const HORARIOS_RECORDATORIO: readonly { desde: number; hasta: number }[] = [
  { desde: 8, hasta: 20 },
  { desde: 9, hasta: 19 },
  { desde: 7, hasta: 21 },
];

export interface AjusteRecordatorio {
  email: boolean;
  whatsapp: boolean;
  esperaMin: number;
  desde: number;
  hasta: number;
  /** Segundo recordatorio a las 24 h del primero. Apagado por defecto; nunca más de dos. */
  segundo24h: boolean;
}

export type AjustesRecordatorios = Record<TipoRecordatorio, AjusteRecordatorio>;

/**
 * Por defecto: prendidos (el pedido vencido ya salía siempre; el carrito solo le llega a quien lo
 * pidió), 2 h después de vencer como hasta hoy, 1 h después de dejar el checkout, de 8:00 a 20:00 y
 * sin segundo recordatorio. Iguales en `fn_recordatorio_ajuste` de la base.
 */
export const RECORDATORIOS_POR_DEFECTO: AjustesRecordatorios = {
  compra_pendiente: { email: true, whatsapp: true, esperaMin: 120, desde: 8, hasta: 20, segundo24h: false },
  carrito: { email: true, whatsapp: true, esperaMin: 60, desde: 8, hasta: 20, segundo24h: false },
};

function ajusteDe(tipo: TipoRecordatorio, valor: unknown): AjusteRecordatorio {
  const base = RECORDATORIOS_POR_DEFECTO[tipo];
  const f = valor && typeof valor === 'object' ? (valor as Record<string, unknown>) : {};
  const espera = Number(f.espera_min);
  const desde = Number(f.desde);
  const hasta = Number(f.hasta);
  const horario = HORARIOS_RECORDATORIO.find((h) => h.desde === desde && h.hasta === hasta);
  return {
    email: typeof f.email === 'boolean' ? f.email : base.email,
    whatsapp: typeof f.whatsapp === 'boolean' ? f.whatsapp : base.whatsapp,
    esperaMin: ESPERAS_RECORDATORIO[tipo].includes(espera) ? espera : base.esperaMin,
    desde: horario ? horario.desde : base.desde,
    hasta: horario ? horario.hasta : base.hasta,
    segundo24h: typeof f.segundo_24h === 'boolean' ? f.segundo_24h : base.segundo24h,
  };
}

/** `web_order_notice_settings.reminders` (jsonb, puede ser null) → ajustes completos. */
export function normalizarRecordatorios(valor: unknown): AjustesRecordatorios {
  const fuente = valor && typeof valor === 'object' ? (valor as Record<string, unknown>) : {};
  return {
    compra_pendiente: ajusteDe('compra_pendiente', fuente.compra_pendiente),
    carrito: ajusteDe('carrito', fuente.carrito),
  };
}

/** Ajustes → jsonb de la base (claves en snake_case, las que lee `fn_recordatorio_ajuste`). */
export function recordatoriosParaGuardar(r: AjustesRecordatorios): Record<TipoRecordatorio, Record<string, number | boolean>> {
  const uno = (a: AjusteRecordatorio) => ({
    email: a.email,
    whatsapp: a.whatsapp,
    espera_min: a.esperaMin,
    desde: a.desde,
    hasta: a.hasta,
    segundo_24h: a.segundo24h,
  });
  return { compra_pendiente: uno(r.compra_pendiente), carrito: uno(r.carrito) };
}

/** ¿El ajuste es uno de los que se pueden elegir? (la ruta que guarda rechaza lo demás). */
export function ajusteRecordatorioValido(tipo: TipoRecordatorio, a: AjusteRecordatorio): boolean {
  return (
    typeof a.email === 'boolean' &&
    typeof a.whatsapp === 'boolean' &&
    typeof a.segundo24h === 'boolean' &&
    ESPERAS_RECORDATORIO[tipo].includes(a.esperaMin) &&
    HORARIOS_RECORDATORIO.some((h) => h.desde === a.desde && h.hasta === a.hasta)
  );
}

// ─── Existencias y promoción reales ─────────────────────────────────────────────────────────

/** «Quedan N» solo con existencias reales bajas (3 o menos). */
export const UMBRAL_QUEDAN = 3;

/** `null` = no rastrea inventario o hay más de 3. «queda 1», «quedan 2». */
export function textoQuedan(existencias: number | null | undefined): string | null {
  if (existencias == null || !Number.isFinite(existencias)) return null;
  const n = Math.floor(existencias);
  if (n <= 0 || n > UMBRAL_QUEDAN) return null;
  return n === 1 ? 'queda 1' : `quedan ${n}`;
}

/** Promoción o precio con fecha de fin real y futura de uno de los productos. */
export interface PromocionReal {
  /** «−20 %», «−$10.000», «2 X 1». */
  etiqueta: string;
  /** Producto que la tiene (el primero, si son varios). */
  producto: string;
  /** Más productos del pedido con promoción con fin. */
  otros: number;
  /** Instante real del fin (ISO). */
  fin: string;
}

/**
 * De todas las promociones con fin de los productos, la que termina primero, si su fin es FUTURO.
 * Sin ninguna → `null` (versión C2, sin urgencia).
 */
export function promocionQueTerminaPrimero(
  candidatas: readonly { etiqueta: string; producto: string; fin: string | null | undefined }[],
  ahora: Date,
): PromocionReal | null {
  const vigentes = candidatas
    .map((c) => ({ ...c, t: c.fin ? Date.parse(c.fin) : NaN }))
    .filter((c) => Number.isFinite(c.t) && c.t > ahora.getTime())
    .sort((a, b) => a.t - b.t);
  if (vigentes.length === 0) return null;
  const primera = vigentes[0];
  const otros = new Set(vigentes.map((c) => c.producto));
  otros.delete(primera.producto);
  return { etiqueta: primera.etiqueta, producto: primera.producto, otros: otros.size, fin: new Date(primera.t).toISOString() };
}

// ─── Fechas en la zona de la tienda ─────────────────────────────────────────────────────────

function partes(fecha: Date, zona: string): { semana: string; dia: number; mes: string; hora: number; minuto: number; clave: string } {
  let z = zona;
  try {
    new Intl.DateTimeFormat('es-CO', { timeZone: z }).format(fecha);
  } catch {
    // Quien llama ya resolvió la zona de la tienda (con su respaldo); esto solo cubre una
    // zona inválida, para no romper el correo.
    z = 'UTC';
  }
  const larga = new Intl.DateTimeFormat('es-CO', { timeZone: z, weekday: 'long', day: 'numeric', month: 'long' }).formatToParts(fecha);
  const reloj = new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(fecha);
  const de = (lista: Intl.DateTimeFormatPart[], tipo: string) => lista.find((p) => p.type === tipo)?.value ?? '';
  return {
    semana: de(larga, 'weekday').toLowerCase(),
    dia: Number(de(larga, 'day')),
    mes: de(larga, 'month').toLowerCase(),
    hora: Number(de(reloj, 'hour')) % 24,
    minuto: Number(de(reloj, 'minute')),
    clave: `${de(reloj, 'year')}-${de(reloj, 'month')}-${de(reloj, 'day')}`,
  };
}

/** «11:59 p. m.», «8:00 a. m.». */
export function horaTexto(fecha: Date, zona: string): string {
  const p = partes(fecha, zona);
  const h12 = p.hora % 12 === 0 ? 12 : p.hora % 12;
  return `${h12}:${String(p.minuto).padStart(2, '0')} ${p.hora < 12 ? 'a. m.' : 'p. m.'}`;
}

/** «domingo 30 de noviembre, 11:59 p. m.» en la zona de la tienda. */
export function fechaFinTexto(fin: Date, zona: string): string {
  const p = partes(fin, zona);
  return `${p.semana} ${p.dia} de ${p.mes}, ${horaTexto(fin, zona)}`;
}

/** «hoy», «mañana» o «el domingo» (para el asunto). */
export function diaRelativo(fin: Date, zona: string, ahora: Date): string {
  const f = partes(fin, zona);
  if (f.clave === partes(ahora, zona).clave) return 'hoy';
  if (f.clave === partes(new Date(ahora.getTime() + 24 * 60 * 60 * 1000), zona).clave) return 'mañana';
  return `el ${f.semana}`;
}

/** «Faltan 1 día y 6 horas», «Faltan 3 horas», «Faltan 45 minutos». Calculado al enviar. */
export function faltaTexto(fin: Date, ahora: Date): string {
  const min = Math.max(0, Math.floor((fin.getTime() - ahora.getTime()) / 60000));
  const dias = Math.floor(min / 1440);
  const horas = Math.floor((min % 1440) / 60);
  const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
  if (dias > 0) return `Faltan ${plural(dias, 'día', 'días')}${horas > 0 ? ` y ${plural(horas, 'hora', 'horas')}` : ''}`;
  if (horas > 0) return `Faltan ${plural(horas, 'hora', 'horas')}`;
  return `Faltan ${plural(Math.max(1, min), 'minuto', 'minutos')}`;
}

// ─── Correos ────────────────────────────────────────────────────────────────────────────────

/** Una línea con el precio de HOY. */
export interface LineaRecordatorio {
  nombre: string;
  /** «Talla 40 · Blanco». */
  variante?: string | null;
  cantidad: number;
  /** Precio unitario de hoy. */
  unitario: number;
  foto?: string | null;
  /** Existencias reales de la sede (`null` = no rastrea inventario). */
  existencias?: number | null;
  /** Etiqueta de la promoción con fin de este producto («−20 %»). */
  promocion?: string | null;
}

/** Bloque «Tu pedido» / «Tu carrito»: precios de hoy, subtotal y «Envío · Se calcula al pagar». */
export function bloqueProductosRecordatorio(titulo: string, lineas: readonly LineaRecordatorio[]): BloqueCorreo {
  const subtotal = lineas.reduce((s, l) => s + l.unitario * l.cantidad, 0);
  return {
    tipo: 'productos',
    titulo,
    lineas: lineas.map((l) => ({
      nombre: l.nombre,
      detalle: [l.variante, l.promocion, textoQuedan(l.existencias)].filter((x) => x && String(x).trim()).join(' · ') || null,
      cantidad: l.cantidad,
      unitario: formatoPesos(l.unitario),
      total: formatoPesos(l.unitario * l.cantidad),
      foto: l.foto ?? null,
    })),
    totales: [
      { etiqueta: 'Subtotal', valor: formatoPesos(subtotal) },
      { etiqueta: 'Envío', valor: 'Se calcula al pagar' },
    ],
    total: null,
  };
}

export interface DatosCompraPendiente {
  marca: MarcaComprador;
  nombreCliente: string | null;
  numero: string;
  lineas: LineaRecordatorio[];
  /** C1 si hay una promoción con fin real y futura; `null` → C2. */
  promocion: PromocionReal | null;
  zona: string;
  ahora: Date;
  urlRetomar: string;
  urlBaja: string | null;
  /** Este es el segundo recordatorio (24 h después del primero). */
  segundo: boolean;
  /** La tienda tiene prendido el segundo recordatorio. */
  conSegundo: boolean;
}

function textoPromocion(p: PromocionReal): string {
  return `${p.etiqueta} en ${p.producto}${p.otros > 0 ? ` y ${p.otros === 1 ? 'otro producto' : `${p.otros} productos más`}` : ''}`;
}

/** «Tu compra quedó pendiente» (C1 con promoción real, C2 sin ella). Puro. */
export function correoCompraPendiente(d: DatosCompraPendiente): CorreoComprador {
  const tienda = (d.marca.nombre || '').trim();
  const fin = d.promocion ? new Date(d.promocion.fin) : null;
  const conPromo = !!(d.promocion && fin && fin.getTime() > d.ahora.getTime());
  const bloques: BloqueCorreo[] = [];
  if (conPromo && d.promocion && fin) {
    bloques.push({
      tipo: 'aviso',
      titulo: `La promoción termina el ${fechaFinTexto(fin, d.zona)}.`,
      texto: `${faltaTexto(fin, d.ahora)} · ${textoPromocion(d.promocion)}.`,
    });
  }
  bloques.push(bloqueProductosRecordatorio(`Tu pedido ${d.numero}`, d.lineas));
  const veces = d.segundo
    ? 'Este es el último recordatorio de este pedido.'
    : d.conSegundo
      ? 'Te escribimos como mucho dos veces por este pedido.'
      : 'Te escribimos una sola vez por este pedido.';
  return {
    marca: d.marca,
    asunto: conPromo && fin
      ? `Tu compra quedó pendiente — la promoción termina ${diaRelativo(fin, d.zona, d.ahora)}`
      : `Tu compra quedó pendiente${tienda ? ` — ${tienda}` : ''}`,
    preencabezado: conPromo && fin && d.promocion
      ? `Tu pedido ${d.numero} se venció sin cobro. El ${textoPromocion(d.promocion)} termina el ${fechaFinTexto(fin, d.zona)}.`
      : `Tu pedido ${d.numero} se venció sin cobro. Tus productos te esperan.`,
    icono: 'reloj',
    titulo: 'Tu compra quedó pendiente',
    nombreCliente: d.nombreCliente,
    mensaje: `Tu pedido ${d.numero} no se pagó a tiempo y se venció; no te cobramos nada. ${conPromo ? 'Tus productos siguen disponibles.' : 'Tus productos te esperan.'}`,
    bloques,
    boton: { texto: 'Retomar mi pedido', url: d.urlRetomar },
    nota: `Al retomarlo verás los precios y la disponibilidad de hoy. ${veces}`,
    baja: d.urlBaja ? { texto: 'No quiero recibir más recordatorios', url: d.urlBaja } : null,
    razon: `Te escribimos porque hiciste un pedido en ${tienda || 'nuestra tienda'} que quedó sin pagar. Si tienes dudas, responde este correo.`,
  };
}

export interface DatosCarritoSinTerminar {
  marca: MarcaComprador;
  nombreCliente: string | null;
  lineas: LineaRecordatorio[];
  urlTerminar: string;
  urlBaja: string | null;
  segundo: boolean;
  conSegundo: boolean;
}

/** «Tu carrito te espera». Puro. */
export function correoCarritoSinTerminar(d: DatosCarritoSinTerminar): CorreoComprador {
  const tienda = (d.marca.nombre || '').trim() || 'la tienda';
  const unidades = d.lineas.reduce((s, l) => s + (Number.isFinite(l.cantidad) ? Math.max(0, Math.round(l.cantidad)) : 0), 0) || d.lineas.length;
  const nombre = (d.nombreCliente || '').trim().split(/\s+/)[0] || '';
  const veces = d.segundo
    ? 'Este es el último recordatorio de este carrito.'
    : d.conSegundo
      ? 'Te escribimos como mucho dos veces por este carrito porque pediste que te lo recordáramos.'
      : 'Te escribimos una sola vez por este carrito porque pediste que te lo recordáramos.';
  return {
    marca: d.marca,
    asunto: `${nombre ? `${nombre}, tu` : 'Tu'} carrito en ${tienda} te espera`,
    preencabezado: `Guardamos ${unidades === 1 ? 'tu producto' : `tus ${unidades} productos`}. Termina tu compra cuando quieras.`,
    icono: 'pedido',
    titulo: 'Tu carrito te espera',
    nombreCliente: d.nombreCliente,
    mensaje: 'Dejaste estos productos en tu carrito. Los guardamos para que termines cuando quieras, con los precios y la disponibilidad de hoy.',
    bloques: [bloqueProductosRecordatorio('Tu carrito', d.lineas)],
    boton: { texto: 'Terminar mi compra', url: d.urlTerminar },
    nota: `Si algo cambió de precio o se agotó, lo verás antes de pagar. ${veces}`,
    baja: d.urlBaja ? { texto: 'No quiero recibir más recordatorios', url: d.urlBaja } : null,
    razon: `Te escribimos porque dejaste tu correo al pagar en ${tienda} y marcaste «Recuérdame mi carrito si no termino».`,
  };
}

// ─── WhatsApp (solo con el canal conectado y la plantilla aprobada por Meta) ────────────────

/** Nombres de las plantillas de Meta que la tienda debe tener aprobadas para usar WhatsApp. */
export const PLANTILLA_WHATSAPP: Record<TipoRecordatorio, string> = {
  compra_pendiente: 'compra_pendiente',
  carrito: 'carrito_sin_terminar',
};

/** Categoría en Meta: el pedido vencido es Utilidad (ligado al pedido); el carrito, Marketing. */
export const CATEGORIA_WHATSAPP: Record<TipoRecordatorio, 'utility' | 'marketing'> = {
  compra_pendiente: 'utility',
  carrito: 'marketing',
};

export interface MensajeWhatsappRecordatorio {
  texto: string;
  pie: string;
  botones: [string, string];
}

/** C3 (con promoción real) y C4 (sin promoción). */
export function whatsappCompraPendiente(d: Pick<DatosCompraPendiente, 'marca' | 'nombreCliente' | 'numero' | 'promocion' | 'zona' | 'ahora'>): MensajeWhatsappRecordatorio {
  const tienda = (d.marca.nombre || '').trim() || 'la tienda';
  const nombre = (d.nombreCliente || '').trim().split(/\s+/)[0] || '';
  const fin = d.promocion ? new Date(d.promocion.fin) : null;
  const inicio = `Hola${nombre ? ` ${nombre}` : ''}, tu pedido ${d.numero} de ${tienda} se venció sin pagar y no te cobramos nada.`;
  const texto = d.promocion && fin && fin.getTime() > d.ahora.getTime()
    ? `${inicio} El ${textoPromocion(d.promocion)} termina el ${fechaFinTexto(fin, d.zona).replace(/, /, ' a las ')}. Puedes retomarlo con los precios de hoy.`
    : `${inicio} Tus productos te esperan: retómalo con los precios y la disponibilidad de hoy.`;
  return { texto, pie: 'Te escribimos una sola vez por este pedido.', botones: ['Retomar mi pedido', 'No quiero recibir más'] };
}

/** Carrito sin terminar. */
export function whatsappCarrito(d: Pick<DatosCarritoSinTerminar, 'marca' | 'nombreCliente' | 'lineas'>): MensajeWhatsappRecordatorio {
  const tienda = (d.marca.nombre || '').trim() || 'la tienda';
  const nombre = (d.nombreCliente || '').trim().split(/\s+/)[0] || '';
  const unidades = d.lineas.reduce((s, l) => s + Math.max(0, Math.round(l.cantidad) || 0), 0) || d.lineas.length;
  const nombres = d.lineas.map((l) => l.nombre);
  const lista = nombres.length <= 1 ? nombres.join('') : `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`;
  const subtotal = d.lineas.reduce((s, l) => s + l.unitario * l.cantidad, 0);
  return {
    texto: `Hola${nombre ? ` ${nombre}` : ''}, dejaste ${unidades === 1 ? '1 producto' : `${unidades} productos`} en tu carrito de ${tienda}: ${lista} (${formatoPesos(subtotal)}). Te los guardamos con los precios de hoy.`,
    pie: 'Te escribimos una sola vez por este carrito.',
    botones: ['Terminar mi compra', 'No quiero recibir más'],
  };
}

// ─── Compras recuperadas (Reportes) ─────────────────────────────────────────────────────────

/** Recuperada = pedido pagado dentro de 7 días que entró por el enlace del recordatorio. */
export const VENTANA_RECUPERADA_DIAS = 7;
