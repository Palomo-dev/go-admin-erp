/**
 * Secciones de la ficha de producto: Beneficios, Reseñas, Productos relacionados y Descripción
 * (Figma «16 Sitio web», sección 2983:72501, aprobada por el dueño el 2026-11-24).
 *
 * Las opciones viven en el contenido de cada bloque de la plantilla `product_detail`, dentro del
 * documento del sitio (sin columnas nuevas, ADR-002), con claves planas propias (ver `CLAVES_*`).
 *
 * Regla de oro: SIN ninguna de las claves nuevas, cada sección se pinta EXACTAMENTE como hoy
 * (`conOpciones === false` → la tienda usa el marcado de siempre). Los valores por defecto de cada
 * lector son el aspecto de hoy: Beneficios = Lista, 2 columnas, multicolor, sin líneas; Reseñas =
 * Clásico; Relacionados = Carrusel; Descripción = Texto con «Ver más» (corte por letras).
 *
 * Claves que ya existían y se conservan con su significado: `items`, `columns` y `gap`
 * (beneficios), `title`, `max_items`, `source`, `columns`, `show_arrows`, `show_dots` y
 * `related_products_layout` (relacionados), `empty_state_*` (reseñas) y `max_height` (descripción).
 * `layout` de la descripción NO se lee: la tienda nunca lo aplicó y empezar a hacerlo cambiaría
 * fichas guardadas.
 *
 * Código puro: lo usan el editor (ERP), la tienda y sus pruebas. goadmin-websites guarda una copia
 * IDÉNTICA en `lib/website/v2/seccionesFicha.ts` (`npm run verify:copias` allá compara las dos).
 */

// ─── Utilidades ─────────────────────────────────────────────────────────────────────────────

type Contenido = Record<string, unknown> | null | undefined;

function uno<T extends string>(valor: unknown, opciones: readonly T[], porDefecto: T): T {
  return typeof valor === 'string' && (opciones as readonly string[]).includes(valor) ? (valor as T) : porDefecto;
}

function bool(valor: unknown, porDefecto: boolean): boolean {
  return typeof valor === 'boolean' ? valor : porDefecto;
}

function entero(valor: unknown, min: number, max: number): number | null {
  const n = typeof valor === 'number' ? valor : typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : NaN;
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function texto(valor: unknown, max: number): string | null {
  if (typeof valor !== 'string') return null;
  const t = valor.trim().replace(/\s+/g, ' ');
  return t ? t.slice(0, max) : null;
}

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function hexValido(valor: unknown): string | null {
  return typeof valor === 'string' && HEX.test(valor.trim()) ? valor.trim() : null;
}

function tieneAlguna(contenido: Contenido, claves: readonly string[]): boolean {
  if (!contenido || typeof contenido !== 'object') return false;
  return claves.some((c) => Object.prototype.hasOwnProperty.call(contenido, c) && (contenido as Record<string, unknown>)[c] !== undefined);
}

/** Contenido sin las claves dadas (para «Restablecer» una sección al aspecto de hoy). */
export function sinClaves(contenido: Record<string, unknown>, claves: readonly string[]): Record<string, unknown> {
  const siguiente = { ...contenido };
  for (const c of claves) delete siguiente[c];
  return siguiente;
}

/** Contenido con la clave cambiada; `undefined` la quita. */
export function conClave(contenido: Record<string, unknown>, clave: string, valor: unknown): Record<string, unknown> {
  const siguiente = { ...contenido };
  if (valor === undefined) delete siguiente[clave];
  else siguiente[clave] = valor;
  return siguiente;
}

// ─── Beneficios (`product_benefits`) ────────────────────────────────────────────────────────

export const ESTILOS_BENEFICIOS = ['lista', 'tarjetas', 'franja', 'insignias'] as const;
export type EstiloBeneficios = (typeof ESTILOS_BENEFICIOS)[number];

/** Set de 12 íconos elegibles (Figma 2985:72976), nombres de lucide. */
export const ICONOS_BENEFICIO = [
  'Truck',
  'ShieldCheck',
  'Wrench',
  'RefreshCw',
  'CreditCard',
  'Lock',
  'Clock',
  'MapPin',
  'PackageCheck',
  'BadgePercent',
  'Star',
  'Phone',
] as const;
export type IconoBeneficio = (typeof ICONOS_BENEFICIO)[number];
/** Nombres que ya guardaban los beneficios de antes (la tienda los sigue pintando). */
export const ICONOS_BENEFICIO_ANTERIORES = ['Shield', 'Package'] as const;

export const MODOS_COLOR_ICONO = ['marca', 'propio', 'multicolor'] as const;
export type ModoColorIcono = (typeof MODOS_COLOR_ICONO)[number];
export const COLORES_MARCA_ICONO = ['primario', 'secundario', 'acento'] as const;
export type ColorMarcaIcono = (typeof COLORES_MARCA_ICONO)[number];
export const FONDOS_ICONO = ['suave', 'solido', 'ninguno'] as const;
export type FondoIcono = (typeof FONDOS_ICONO)[number];
export const FORMAS_ICONO = ['circulo', 'cuadrado'] as const;
export type FormaIcono = (typeof FORMAS_ICONO)[number];
export const TAMANOS_ICONO = ['sm', 'md', 'lg'] as const;
export type TamanoIcono = (typeof TAMANOS_ICONO)[number];
export const BORDES_ITEM = ['ninguno', 'linea', 'sombra'] as const;
export type BordeItem = (typeof BORDES_ITEM)[number];
export const ALINEACIONES = ['izquierda', 'centro'] as const;
export type Alineacion = (typeof ALINEACIONES)[number];

export const CLAVES_BENEFICIOS = {
  estilo: 'benefits_style',
  columnasCelular: 'columns_mobile',
  alineacion: 'align',
  lineas: 'dividers',
  mostrarDescripcion: 'show_description',
  modoColor: 'icon_color_mode',
  colorMarca: 'icon_brand_color',
  colorPropio: 'icon_color',
  fondo: 'icon_bg',
  forma: 'icon_shape',
  tamano: 'icon_size',
  borde: 'item_border',
  fondoItem: 'item_bg',
} as const;
/** Claves nuevas: con alguna, la tienda usa el pintado con opciones. */
export const CLAVES_NUEVAS_BENEFICIOS: readonly string[] = Object.values(CLAVES_BENEFICIOS);

/** Los cuatro de siempre (DEFAULT_BENEFITS de la tienda). */
export const BENEFICIOS_POR_DEFECTO = [
  { icon: 'Truck', title: 'Envío rápido', description: '24-48 horas' },
  { icon: 'Shield', title: 'Garantía', description: '30 días' },
  { icon: 'Package', title: 'Empaque seguro', description: 'Protección total' },
  { icon: 'Star', title: 'Calidad', description: '100% original' },
] as const;

export const MAX_BENEFICIOS = 8;

/** Los cuatro tonos de «Multicolor» (como hoy): verde, azul, morado, amarillo. */
export const TONOS_MULTICOLOR = ['#16A34A', '#2563EB', '#9333EA', '#CA8A04'] as const;

export interface BeneficioFichaItem {
  icon: string;
  title: string;
  description: string;
  /** Color propio del ítem (solo con «Multicolor»). */
  color: string | null;
}

export interface OpcionesBeneficios {
  /** `true` si el contenido trae alguna clave nueva (si no, la tienda pinta lo de hoy). */
  conOpciones: boolean;
  estilo: EstiloBeneficios;
  columnas: number;
  /** `null` = como en escritorio (hoy). */
  columnasCelular: 1 | 2 | null;
  alineacion: Alineacion;
  lineas: boolean;
  mostrarDescripcion: boolean;
  /** `null` = 16 px (hoy, `gap-4`). */
  gap: number | null;
  modoColor: ModoColorIcono;
  colorMarca: ColorMarcaIcono;
  colorPropio: string;
  fondo: FondoIcono;
  forma: FormaIcono;
  tamano: TamanoIcono;
  borde: BordeItem;
  fondoItem: string | null;
}

export const COLOR_PROPIO_ICONO_POR_DEFECTO = '#2B3A4A';

export function leerItemsBeneficios(contenido: Contenido): BeneficioFichaItem[] {
  const crudos = contenido && Array.isArray(contenido.items) ? (contenido.items as unknown[]) : [];
  const items: BeneficioFichaItem[] = [];
  for (const crudo of crudos.slice(0, MAX_BENEFICIOS)) {
    if (!crudo || typeof crudo !== 'object') continue;
    const f = crudo as Record<string, unknown>;
    items.push({
      icon: typeof f.icon === 'string' && f.icon ? f.icon : 'Star',
      title: typeof f.title === 'string' ? f.title : '',
      description: typeof f.description === 'string' ? f.description : '',
      color: hexValido(f.color),
    });
  }
  return items;
}

export function leerOpcionesBeneficios(contenido: Contenido): OpcionesBeneficios {
  const c = (contenido ?? {}) as Record<string, unknown>;
  const k = CLAVES_BENEFICIOS;
  const celular = entero(c[k.columnasCelular], 1, 2);
  return {
    conOpciones: tieneAlguna(c, CLAVES_NUEVAS_BENEFICIOS),
    estilo: uno(c[k.estilo], ESTILOS_BENEFICIOS, 'lista'),
    columnas: entero(c.columns, 1, 4) ?? 2,
    columnasCelular: celular === 1 || celular === 2 ? celular : null,
    alineacion: uno(c[k.alineacion], ALINEACIONES, 'izquierda'),
    lineas: bool(c[k.lineas], false),
    mostrarDescripcion: bool(c[k.mostrarDescripcion], true),
    gap: typeof c.gap === 'number' && Number.isFinite(c.gap) ? Math.max(0, Math.min(64, c.gap)) : null,
    modoColor: uno(c[k.modoColor], MODOS_COLOR_ICONO, 'multicolor'),
    colorMarca: uno(c[k.colorMarca], COLORES_MARCA_ICONO, 'primario'),
    colorPropio: hexValido(c[k.colorPropio]) ?? COLOR_PROPIO_ICONO_POR_DEFECTO,
    fondo: uno(c[k.fondo], FONDOS_ICONO, 'suave'),
    forma: uno(c[k.forma], FORMAS_ICONO, 'circulo'),
    tamano: uno(c[k.tamano], TAMANOS_ICONO, 'md'),
    borde: uno(c[k.borde], BORDES_ITEM, 'linea'),
    fondoItem: hexValido(c[k.fondoItem]),
  };
}

/** Lado del cuadro del ícono y del ícono, en px, por tamaño (md = 40/20, el de hoy). */
export const MEDIDAS_ICONO: Readonly<Record<TamanoIcono, { caja: number; icono: number }>> = {
  sm: { caja: 32, icono: 16 },
  md: { caja: 40, icono: 20 },
  lg: { caja: 48, icono: 24 },
};

/** En «Insignias» el ícono va dentro de la pastilla: un punto más chico (md = 32/16, el de siempre). */
export const MEDIDAS_ICONO_INSIGNIA: Readonly<Record<TamanoIcono, { caja: number; icono: number }>> = {
  sm: { caja: 24, icono: 14 },
  md: { caja: 32, icono: 16 },
  lg: { caja: 40, icono: 20 },
};

/** Espacio entre ítems si no se eligió: 16 px (hoy, `gap-4`); en «Insignias», 12 px. */
export function espacioBeneficios(o: Pick<OpcionesBeneficios, 'gap' | 'estilo'>): number {
  return o.gap ?? (o.estilo === 'insignias' ? 12 : 16);
}

/** ¿Algún beneficio trae su propio color? (no existía antes: enciende el pintado con opciones) */
export function beneficiosConColorPropio(contenido: Contenido): boolean {
  return leerItemsBeneficios(contenido).some((b) => b.color !== null);
}

// ─── Qué opción se usa en cada estilo ──────────────────────────────────────────────────────
//
// Las opciones que solo se usan en algunos estilos. El panel oculta las demás y dice cuáles no se
// usan con el estilo elegido (nunca una opción sin efecto en silencio); las pruebas comparan esto
// con lo que pinta la tienda. Opción sin entrada = se usa en todos los estilos.

export const SOLO_EN_ESTILOS_BENEFICIOS: Readonly<Record<string, readonly EstiloBeneficios[]>> = {
  columnas: ['lista', 'tarjetas'],
  columnasCelular: ['lista', 'tarjetas'],
  lineas: ['lista', 'franja'],
  mostrarDescripcion: ['lista', 'tarjetas', 'franja'],
  borde: ['tarjetas', 'insignias'],
  fondoItem: ['tarjetas', 'insignias'],
};

export const SOLO_EN_ESTILOS_RESENAS: Readonly<Record<string, readonly EstiloResenas[]>> = {
  filtros: ['clasico'],
  colorBarras: ['clasico'],
  resumen: ['clasico'],
  // «Compacta» no lleva título salvo en el estado vacío: el título y su tamaño no se ocultan (el
  // panel lo explica).
};

export const SOLO_EN_ESTILOS_RELACIONADOS: Readonly<Record<string, readonly EstiloRelacionados[]>> = {
  columnas: ['carrusel', 'rejilla'],
  celular: ['carrusel'],
  cantidad: ['carrusel', 'rejilla', 'lista'],
  flechas: ['carrusel'],
  puntos: ['carrusel'],
  verTodos: ['carrusel', 'rejilla'],
  formaFlechas: ['carrusel'],
  cajaTotal: ['juntos'],
};

export const SOLO_EN_ESTILOS_DESCRIPCION: Readonly<Record<string, readonly EstiloDescripcion[]>> = {
  abierta: ['pestanas', 'acordeon'],
  lineas: ['ver_mas'],
  celular: ['pestanas'],
  variasAbiertas: ['acordeon'],
  colorPestana: ['pestanas'],
  ancho: ['ver_mas', 'pestanas', 'acordeon'],
};

/**
 * Lo mismo cuando la ficha tiene «Pestañas de la ficha» y la descripción va en ellas: el estilo
 * (`tabs_style`) decide cómo se presenta todo el bloque de información. El texto de la descripción
 * lleva «Ver más» en Pestañas, Acordeón y Texto con «Ver más»; «Varias abiertas» vale también en
 * Pestañas (el celular pasa a acordeón).
 */
export const SOLO_EN_ESTILOS_DESCRIPCION_EN_PESTANAS: Readonly<Record<string, readonly EstiloDescripcion[]>> = {
  abierta: ['pestanas', 'acordeon'],
  lineas: ['ver_mas', 'pestanas', 'acordeon'],
  celular: ['pestanas'],
  variasAbiertas: ['pestanas', 'acordeon'],
  colorPestana: ['pestanas'],
  ancho: ['ver_mas', 'pestanas', 'acordeon'],
};

/** ¿`opcion` se usa con `estilo`? (sin entrada en el mapa: en todos) */
export function seUsaEnEstilo<E extends string>(mapa: Readonly<Record<string, readonly E[]>>, opcion: string, estilo: E): boolean {
  const estilos = mapa[opcion];
  return !estilos || estilos.includes(estilo);
}

// ─── Reseñas (`product_reviews`) ───────────────────────────────────────────────────────────

export const ESTILOS_RESENAS = ['clasico', 'carrusel', 'compacta', 'fotos'] as const;
export type EstiloResenas = (typeof ESTILOS_RESENAS)[number];
export const POR_PAGINA_RESENAS = [5, 10, 20] as const;
export const ORDENES_RESENAS = ['recent', 'helpful', 'highest', 'lowest'] as const;
export type OrdenResenas = (typeof ORDENES_RESENAS)[number];
export const FILTROS_RESENAS = ['estrellas', 'fotos', 'verificada'] as const;
export type FiltroResenas = (typeof FILTROS_RESENAS)[number];
export const QUIEN_OPINA = ['cualquiera', 'compradores'] as const;
export type QuienOpina = (typeof QUIEN_OPINA)[number];
export const COLORES_ESTRELLA = ['amarillo', 'tienda'] as const;
export type ColorEstrella = (typeof COLORES_ESTRELLA)[number];
export const COLORES_BARRA = ['tienda', 'gris'] as const;
export type ColorBarra = (typeof COLORES_BARRA)[number];
export const ESTILOS_BOTON_RESENA = ['relleno', 'borde', 'enlace'] as const;
export type EstiloBotonResena = (typeof ESTILOS_BOTON_RESENA)[number];
export const TARJETAS_RESENA = ['borde', 'sin_borde', 'suave'] as const;
export type TarjetaResena = (typeof TARJETAS_RESENA)[number];
export const FONDOS_RESUMEN = ['suave', 'ninguno'] as const;
export type FondoResumen = (typeof FONDOS_RESUMEN)[number];
export const TAMANOS_TITULO = ['sm', 'md', 'lg'] as const;
export type TamanoTitulo = (typeof TAMANOS_TITULO)[number];

export const CLAVES_RESENAS = {
  estilo: 'reviews_style',
  porPagina: 'per_page',
  orden: 'sort_default',
  filtros: 'filters',
  fotos: 'show_photos',
  respuesta: 'show_reply',
  util: 'show_helpful',
  ciudad: 'show_city',
  titulo: 'title',
  textoBoton: 'write_button_text',
  quienOpina: 'who_can_review',
  colorEstrellas: 'star_color',
  colorBarras: 'bar_color',
  boton: 'write_button_style',
  tarjeta: 'review_card',
  resumen: 'summary_bg',
  avatar: 'avatar_initial',
  tamanoTitulo: 'title_size',
} as const;
export const CLAVES_NUEVAS_RESENAS: readonly string[] = Object.values(CLAVES_RESENAS);

export const TITULO_RESENAS_POR_DEFECTO = 'Opiniones de clientes';
export const BOTON_RESENAS_POR_DEFECTO = 'Escribir una opinión';

export interface OpcionesResenas {
  conOpciones: boolean;
  estilo: EstiloResenas;
  porPagina: number;
  orden: OrdenResenas;
  filtros: FiltroResenas[];
  fotos: boolean;
  respuesta: boolean;
  util: boolean;
  ciudad: boolean;
  titulo: string;
  textoBoton: string;
  quienOpina: QuienOpina;
  colorEstrellas: ColorEstrella;
  colorBarras: ColorBarra;
  boton: EstiloBotonResena;
  tarjeta: TarjetaResena;
  resumen: FondoResumen;
  avatar: boolean;
  tamanoTitulo: TamanoTitulo;
}

export function leerOpcionesResenas(contenido: Contenido): OpcionesResenas {
  const c = (contenido ?? {}) as Record<string, unknown>;
  const k = CLAVES_RESENAS;
  const porPagina = entero(c[k.porPagina], 1, 50);
  const filtros = Array.isArray(c[k.filtros])
    ? FILTROS_RESENAS.filter((f) => (c[k.filtros] as unknown[]).includes(f))
    : (['estrellas'] as FiltroResenas[]);
  return {
    conOpciones: tieneAlguna(c, CLAVES_NUEVAS_RESENAS),
    estilo: uno(c[k.estilo], ESTILOS_RESENAS, 'clasico'),
    porPagina: porPagina && (POR_PAGINA_RESENAS as readonly number[]).includes(porPagina) ? porPagina : 10,
    orden: uno(c[k.orden], ORDENES_RESENAS, 'recent'),
    filtros,
    fotos: bool(c[k.fotos], true),
    respuesta: bool(c[k.respuesta], true),
    util: bool(c[k.util], true),
    ciudad: bool(c[k.ciudad], true),
    titulo: texto(c[k.titulo], 120) ?? TITULO_RESENAS_POR_DEFECTO,
    textoBoton: texto(c[k.textoBoton], 60) ?? BOTON_RESENAS_POR_DEFECTO,
    quienOpina: uno(c[k.quienOpina], QUIEN_OPINA, 'cualquiera'),
    colorEstrellas: uno(c[k.colorEstrellas], COLORES_ESTRELLA, 'amarillo'),
    colorBarras: uno(c[k.colorBarras], COLORES_BARRA, 'tienda'),
    boton: uno(c[k.boton], ESTILOS_BOTON_RESENA, 'relleno'),
    tarjeta: uno(c[k.tarjeta], TARJETAS_RESENA, 'borde'),
    resumen: uno(c[k.resumen], FONDOS_RESUMEN, 'suave'),
    avatar: bool(c[k.avatar], true),
    tamanoTitulo: uno(c[k.tamanoTitulo], TAMANOS_TITULO, 'md'),
  };
}

/** Tamaño del título en px (md = 24, el `text-2xl` de hoy). */
export const PX_TITULO: Readonly<Record<TamanoTitulo, number>> = { sm: 20, md: 24, lg: 30 };

/** Orden de una lista de reseñas (copia ordenada; no muta). */
export function ordenarResenas<T extends { date: string; likes: number; rating: number }>(lista: readonly T[], orden: OrdenResenas): T[] {
  const copia = [...lista];
  if (orden === 'recent') copia.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  else if (orden === 'helpful') copia.sort((a, b) => b.likes - a.likes);
  else if (orden === 'highest') copia.sort((a, b) => b.rating - a.rating || b.likes - a.likes);
  else copia.sort((a, b) => a.rating - b.rating || b.likes - a.likes);
  return copia;
}

// ─── Productos relacionados (`related_products`) ───────────────────────────────────────────

export const ESTILOS_RELACIONADOS = ['carrusel', 'rejilla', 'lista', 'juntos'] as const;
export type EstiloRelacionados = (typeof ESTILOS_RELACIONADOS)[number];
export const FUENTES_RELACIONADOS = ['category', 'tag', 'manual', 'bought_together'] as const;
export type FuenteRelacionados = (typeof FUENTES_RELACIONADOS)[number];
export const CELULAR_RELACIONADOS = ['deslizable', 'dos'] as const;
export type CelularRelacionados = (typeof CELULAR_RELACIONADOS)[number];
export const FORMAS_FLECHA = ['circulo', 'cuadrado'] as const;
export type FormaFlecha = (typeof FORMAS_FLECHA)[number];
export const CAJAS_TOTAL = ['suave', 'borde'] as const;
export type CajaTotal = (typeof CAJAS_TOTAL)[number];

/** Clave de siempre del carrusel/rejilla (`defaultProductDetailSections`). */
export const CLAVE_LAYOUT_RELACIONADOS_ANTERIOR = 'related_products_layout';

export const CLAVES_RELACIONADOS = {
  estilo: 'related_style',
  celular: 'mobile_mode',
  verTodos: 'show_view_all',
  ocultarAgotados: 'hide_sold_out',
  alineacionTitulo: 'title_align',
  formaFlechas: 'arrow_shape',
  cajaTotal: 'bundle_box',
} as const;
export const CLAVES_NUEVAS_RELACIONADOS: readonly string[] = Object.values(CLAVES_RELACIONADOS);

export const TITULO_RELACIONADOS_POR_DEFECTO = 'Productos relacionados';
/** Productos de «Comprados juntos» además del de la ficha. */
export const MAX_COMPRADOS_JUNTOS = 3;

export interface OpcionesRelacionados {
  conOpciones: boolean;
  estilo: EstiloRelacionados;
  fuente: FuenteRelacionados;
  columnas: number;
  celular: CelularRelacionados;
  cantidad: number;
  flechas: boolean;
  puntos: boolean;
  verTodos: boolean;
  ocultarAgotados: boolean;
  titulo: string;
  alineacionTitulo: Alineacion;
  formaFlechas: FormaFlecha;
  cajaTotal: CajaTotal;
}

export function leerOpcionesRelacionados(contenido: Contenido): OpcionesRelacionados {
  const c = (contenido ?? {}) as Record<string, unknown>;
  const k = CLAVES_RELACIONADOS;
  const anterior = c[CLAVE_LAYOUT_RELACIONADOS_ANTERIOR] === 'grid' ? 'rejilla' : 'carrusel';
  return {
    conOpciones: tieneAlguna(c, CLAVES_NUEVAS_RELACIONADOS),
    estilo: uno(c[k.estilo], ESTILOS_RELACIONADOS, anterior),
    fuente: uno(c.source, FUENTES_RELACIONADOS, 'category'),
    columnas: entero(c.columns, 2, 6) ?? 4,
    celular: uno(c[k.celular], CELULAR_RELACIONADOS, 'deslizable'),
    cantidad: entero(c.max_items, 1, 24) ?? 8,
    flechas: bool(c.show_arrows, true),
    puntos: bool(c.show_dots, true),
    verTodos: bool(c[k.verTodos], false),
    ocultarAgotados: bool(c[k.ocultarAgotados], false),
    titulo: texto(c.title, 120) ?? TITULO_RELACIONADOS_POR_DEFECTO,
    alineacionTitulo: uno(c[k.alineacionTitulo], ALINEACIONES, 'izquierda'),
    formaFlechas: uno(c[k.formaFlechas], FORMAS_FLECHA, 'circulo'),
    cajaTotal: uno(c[k.cajaTotal], CAJAS_TOTAL, 'suave'),
  };
}

/** ¿La sección necesita los elegidos a mano o los comprados juntos? (la tienda solo los consulta entonces) */
export function relacionadosPideDatos(contenido: Contenido): { manual: boolean; juntos: boolean } {
  const o = leerOpcionesRelacionados(contenido);
  return {
    manual: o.fuente === 'manual',
    juntos: o.fuente === 'bought_together' || o.estilo === 'juntos',
  };
}

interface ConId {
  id: number | string;
}

/** Une listas sin repetir (por `id`), en orden de prioridad, sin el producto de la ficha. */
export function unirSinRepetir<T extends ConId>(listas: ReadonlyArray<readonly T[] | null | undefined>, excluirId: number | string | null, limite: number): T[] {
  const vistos = new Set<string>();
  if (excluirId !== null && excluirId !== undefined) vistos.add(String(excluirId));
  const salida: T[] = [];
  for (const lista of listas) {
    for (const p of lista ?? []) {
      const id = String(p.id);
      if (vistos.has(id)) continue;
      vistos.add(id);
      salida.push(p);
      if (salida.length >= limite) return salida;
    }
  }
  return salida;
}

/**
 * Productos a pintar según la fuente. Elegidos a mano primero y luego lo de siempre (categoría,
 * etiqueta, al azar). «Comprados juntos»: los elegidos a mano de ese tipo, después los calculados
 * con las ventas y, si aún faltan, los elegidos a mano como relacionados. Fuente «Misma
 * categoría» o «Misma etiqueta» = la lista de siempre (la página ya la ordena).
 */
export function productosRelacionados<T extends ConId>(
  fuente: FuenteRelacionados,
  datos: { siempre: readonly T[]; manuales?: readonly T[] | null; juntosManuales?: readonly T[] | null; juntosCalculados?: readonly T[] | null },
  productoId: number | string | null,
  limite: number,
): T[] {
  if (fuente === 'manual') return unirSinRepetir([datos.manuales, datos.siempre], productoId, limite);
  if (fuente === 'bought_together') {
    const juntos = unirSinRepetir([datos.juntosManuales, datos.juntosCalculados, datos.manuales], productoId, limite);
    return juntos.length > 0 ? juntos : unirSinRepetir([datos.siempre], productoId, limite);
  }
  return unirSinRepetir([datos.siempre], productoId, limite);
}

/** Productos de «Comprados juntos» (estilo): los de esa fuente, o los de la fuente elegida. */
export function productosCompradosJuntos<T extends ConId>(
  datos: { siempre: readonly T[]; manuales?: readonly T[] | null; juntosManuales?: readonly T[] | null; juntosCalculados?: readonly T[] | null },
  productoId: number | string | null,
): T[] {
  return productosRelacionados('bought_together', datos, productoId, MAX_COMPRADOS_JUNTOS);
}

/** Suma de los precios elegidos (los `null` no suman). */
export function sumaPrecios(precios: ReadonlyArray<number | null | undefined>): number {
  return precios.reduce<number>((suma, p) => suma + (typeof p === 'number' && Number.isFinite(p) ? p : 0), 0);
}

// ─── Descripción (`product_description`) ───────────────────────────────────────────────────

export const ESTILOS_DESCRIPCION = ['ver_mas', 'pestanas', 'acordeon', 'tabla'] as const;
export type EstiloDescripcion = (typeof ESTILOS_DESCRIPCION)[number];
export const PARTES_DESCRIPCION = ['descripcion', 'especificaciones', 'envio', 'preguntas'] as const;
export type ParteDescripcion = (typeof PARTES_DESCRIPCION)[number];
export const LINEAS_VER_MAS = [3, 5, 8] as const;
export const CELULAR_DESCRIPCION = ['igual', 'acordeon'] as const;
export type CelularDescripcion = (typeof CELULAR_DESCRIPCION)[number];
export const FILAS_FICHA = ['marca', 'referencia', 'medidas', 'peso', 'garantia', 'categoria'] as const;
export type FilaFicha = (typeof FILAS_FICHA)[number];
export const COLORES_PESTANA = ['tienda', 'texto'] as const;
export type ColorPestana = (typeof COLORES_PESTANA)[number];
export const VINETAS = ['punto', 'check', 'numero'] as const;
export type Vineta = (typeof VINETAS)[number];
export const TABLAS_FICHA = ['rayada', 'lineas', 'sin'] as const;
export type TablaFicha = (typeof TABLAS_FICHA)[number];
export const ANCHOS_TEXTO = ['comodo', 'completo'] as const;
export type AnchoTexto = (typeof ANCHOS_TEXTO)[number];
export const TAMANOS_TEXTO = ['sm', 'md', 'lg'] as const;
export type TamanoTexto = (typeof TAMANOS_TEXTO)[number];

export const CLAVES_DESCRIPCION = {
  estilo: 'description_style',
  partes: 'parts',
  abierta: 'open_first',
  lineas: 'lines_before_more',
  celular: 'mobile_mode',
  variasAbiertas: 'multi_open',
  tituloDescripcion: 'title_description',
  tituloEspecificaciones: 'title_specs',
  tituloEnvio: 'title_shipping',
  tituloPreguntas: 'title_faq',
  filas: 'spec_rows',
  ocultarVacias: 'hide_empty_rows',
  filasPropias: 'show_custom_rows',
  colorPestana: 'active_tab_color',
  vinetas: 'bullets',
  tabla: 'specs_table',
  ancho: 'text_width',
  tamanoTexto: 'text_size',
  /** Con «Pestañas de la ficha»: cómo se presenta el bloque de información (sin clave, pestañas). */
  estiloEnPestanas: 'tabs_style',
} as const;
export const CLAVES_NUEVAS_DESCRIPCION: readonly string[] = Object.values(CLAVES_DESCRIPCION);

export const TITULOS_PARTES_POR_DEFECTO: Readonly<Record<ParteDescripcion, string>> = {
  descripcion: 'Descripción',
  especificaciones: 'Especificaciones',
  envio: 'Envío y devoluciones',
  preguntas: 'Preguntas frecuentes',
};

export const ETIQUETAS_FILA_FICHA: Readonly<Record<FilaFicha, string>> = {
  marca: 'Marca',
  referencia: 'Referencia',
  medidas: 'Medidas (largo × ancho × alto)',
  peso: 'Peso',
  garantia: 'Garantía',
  categoria: 'Categoría',
};

export interface OpcionesDescripcion {
  conOpciones: boolean;
  estilo: EstiloDescripcion;
  partes: ParteDescripcion[];
  abierta: ParteDescripcion;
  /** `null` = corte por letras (hoy, `max_height` = 180). */
  lineas: number | null;
  letras: number;
  celular: CelularDescripcion;
  variasAbiertas: boolean;
  titulos: Record<ParteDescripcion, string>;
  filas: FilaFicha[];
  ocultarVacias: boolean;
  filasPropias: boolean;
  colorPestana: ColorPestana;
  vinetas: Vineta;
  tabla: TablaFicha;
  ancho: AnchoTexto;
  tamanoTexto: TamanoTexto;
  /**
   * Con «Pestañas de la ficha» en la página (y la descripción en ellas): cómo se presenta el bloque
   * de información. Sin clave, `pestanas` (lo de siempre).
   */
  estiloEnPestanas: EstiloDescripcion;
}

export function leerOpcionesDescripcion(contenido: Contenido): OpcionesDescripcion {
  const c = (contenido ?? {}) as Record<string, unknown>;
  const k = CLAVES_DESCRIPCION;
  const estilo = uno(c[k.estilo], ESTILOS_DESCRIPCION, 'ver_mas');
  const partesCrudas = Array.isArray(c[k.partes]) ? (c[k.partes] as unknown[]) : null;
  const partes = partesCrudas
    ? (partesCrudas.filter((p, i) => (PARTES_DESCRIPCION as readonly unknown[]).includes(p) && partesCrudas.indexOf(p) === i) as ParteDescripcion[])
    : (['descripcion', 'especificaciones', 'envio'] as ParteDescripcion[]);
  const partesFinales: ParteDescripcion[] = partes.length > 0 ? partes : ['descripcion'];
  const abierta = uno(c[k.abierta], PARTES_DESCRIPCION, partesFinales[0]);
  const lineas = entero(c[k.lineas], 1, 20);
  const filasCrudas = Array.isArray(c[k.filas]) ? (c[k.filas] as unknown[]) : null;
  return {
    conOpciones: tieneAlguna(c, CLAVES_NUEVAS_DESCRIPCION),
    estilo,
    partes: partesFinales,
    abierta: partesFinales.includes(abierta) ? abierta : partesFinales[0],
    lineas: lineas && (LINEAS_VER_MAS as readonly number[]).includes(lineas) ? lineas : null,
    letras: entero(c.max_height, 20, 5000) ?? 180,
    celular: uno(c[k.celular], CELULAR_DESCRIPCION, 'igual'),
    variasAbiertas: bool(c[k.variasAbiertas], false),
    titulos: {
      descripcion: texto(c[k.tituloDescripcion], 60) ?? TITULOS_PARTES_POR_DEFECTO.descripcion,
      especificaciones: texto(c[k.tituloEspecificaciones], 60) ?? TITULOS_PARTES_POR_DEFECTO.especificaciones,
      envio: texto(c[k.tituloEnvio], 60) ?? TITULOS_PARTES_POR_DEFECTO.envio,
      preguntas: texto(c[k.tituloPreguntas], 60) ?? TITULOS_PARTES_POR_DEFECTO.preguntas,
    },
    filas: filasCrudas ? FILAS_FICHA.filter((f) => filasCrudas.includes(f)) : [...FILAS_FICHA],
    ocultarVacias: bool(c[k.ocultarVacias], true),
    filasPropias: bool(c[k.filasPropias], true),
    colorPestana: uno(c[k.colorPestana], COLORES_PESTANA, 'tienda'),
    vinetas: uno(c[k.vinetas], VINETAS, 'punto'),
    tabla: uno(c[k.tabla], TABLAS_FICHA, 'rayada'),
    ancho: uno(c[k.ancho], ANCHOS_TEXTO, 'comodo'),
    tamanoTexto: uno(c[k.tamanoTexto], TAMANOS_TEXTO, 'md'),
    estiloEnPestanas: uno(c[k.estiloEnPestanas], ESTILOS_DESCRIPCION, 'pestanas'),
  };
}

// ─── Descripción con «Pestañas de la ficha» ─────────────────────────────────────────────────
//
// Una sola fuente de verdad para qué partes salen y en qué orden: las pestañas guardadas en el
// bloque «Pestañas de la ficha» (`items`). «Partes que se muestran» de la descripción las refleja y
// las cambia (y copia el resultado en `parts`, para que sin el bloque de pestañas se vea lo mismo).
// Cada parte de la descripción es el bloque que tiene su pestaña.

/** Parte de la descripción → bloque de la ficha que es su pestaña. */
export const PESTANA_DE_PARTE: Readonly<Record<ParteDescripcion, string>> = {
  descripcion: 'product_description',
  especificaciones: 'product_specs',
  envio: 'product_shipping',
  preguntas: 'product_faq',
};

/** Bloque de una pestaña → parte de la descripción (o `null`: Reseñas no es parte). */
export function parteDePestana(target: unknown): ParteDescripcion | null {
  const par = Object.entries(PESTANA_DE_PARTE).find(([, t]) => t === target);
  return par ? (par[0] as ParteDescripcion) : null;
}

/** Una pestaña guardada en «Pestañas de la ficha». */
export interface ItemPestanaFicha {
  label: string;
  target: string;
}

/**
 * Pestañas con los bloques elegidos (`elegidos`, por bloque): las que siguen, en su orden; las
 * desmarcadas salen; las nuevas van al final con `nombre(target)`. Nunca vacío: sin ninguna, la
 * descripción.
 */
export function pestanasConElegidas(
  actuales: readonly ItemPestanaFicha[],
  elegidos: readonly string[],
  nombre: (target: string) => string,
): ItemPestanaFicha[] {
  const quedan = actuales.filter((i) => elegidos.includes(i.target)).map((i) => ({ ...i }));
  for (const t of elegidos) {
    if (!quedan.some((i) => i.target === t)) quedan.push({ label: nombre(t), target: t });
  }
  return quedan.length > 0 ? quedan : [{ label: nombre(PESTANA_DE_PARTE.descripcion), target: PESTANA_DE_PARTE.descripcion }];
}

/** Partes de la descripción en el orden de las pestañas (para copiarlas en `parts`). */
export function partesDePestanas(items: readonly ItemPestanaFicha[]): ParteDescripcion[] {
  const partes = items.map((i) => parteDePestana(i.target)).filter((p): p is ParteDescripcion => p !== null);
  return partes.length > 0 ? partes : ['descripcion'];
}

/** Tamaño del texto en px (md = 15, Figma). */
export const PX_TEXTO: Readonly<Record<TamanoTexto, number>> = { sm: 14, md: 15, lg: 17 };

// ─── Filas propias de la ficha técnica (`products.specifications`) ─────────────────────────

export interface FilaFichaPropia {
  nombre: string;
  valor: string;
}

export const MAX_FILAS_PROPIAS = 30;
export const MAX_NOMBRE_FILA = 60;
export const MAX_VALOR_FILA = 200;

/** Filas válidas de `products.specifications` (nunca lanza; descarta las vacías). */
export function leerFilasPropias(valor: unknown): FilaFichaPropia[] {
  if (!Array.isArray(valor)) return [];
  const filas: FilaFichaPropia[] = [];
  for (const crudo of valor) {
    if (!crudo || typeof crudo !== 'object') continue;
    const f = crudo as Record<string, unknown>;
    const nombre = texto(f.nombre, MAX_NOMBRE_FILA);
    const v = texto(f.valor, MAX_VALOR_FILA);
    if (nombre && v) filas.push({ nombre, valor: v });
    if (filas.length >= MAX_FILAS_PROPIAS) break;
  }
  return filas;
}

/** Lo que se guarda en `products.specifications`: filas limpias o `null` si no queda ninguna. */
export function filasParaGuardar(filas: readonly { nombre: string; valor: string }[]): FilaFichaPropia[] | null {
  const limpias = leerFilasPropias(filas);
  return limpias.length > 0 ? limpias : null;
}

// ─── Envío y devoluciones (`product_shipping`) ─────────────────────────────────────────────
//
// Figma «16 Sitio web», bloque 2, opción B del dueño (2026-11-25): cada línea usa el dato real
// del ERP si existe (tiempo de entrega de las zonas de envío, «envío gratis desde»); si no, la
// frase de siempre, que ahora el comercio puede cambiar desde el editor. Nada desaparece.

/** Las frases de siempre (lo que la tienda pintaba fijo). Vacío en el editor = estas. */
export const TEXTOS_ENVIO_FICHA = {
  entrega: '24-48 horas hábiles',
  costo: 'Calculado al finalizar la compra',
  devoluciones: '30 días para devoluciones',
  cobertura: 'Envíos a todo el país',
} as const;

export const CLAVES_TEXTOS_ENVIO = ['delivery_time_text', 'shipping_cost_text', 'return_policy_text', 'coverage_text', 'show_coverage'] as const;

export interface TextosEnvioFicha {
  entrega: string;
  costo: string;
  devoluciones: string;
  cobertura: string;
  /** «Cobertura» se pinta (hoy siempre). */
  conCobertura: boolean;
}

export function leerTextosEnvio(content: Record<string, unknown> | null | undefined): TextosEnvioFicha {
  const c = content ?? {};
  const t = (v: unknown, porDefecto: string) => texto(v, MAX_VALOR_FILA) || porDefecto;
  return {
    entrega: t(c.delivery_time_text, TEXTOS_ENVIO_FICHA.entrega),
    costo: t(c.shipping_cost_text, TEXTOS_ENVIO_FICHA.costo),
    devoluciones: t(c.return_policy_text, TEXTOS_ENVIO_FICHA.devoluciones),
    cobertura: t(c.coverage_text, TEXTOS_ENVIO_FICHA.cobertura),
    conCobertura: c.show_coverage !== false,
  };
}

// ─── Especificaciones «Por defecto» (`product_specs · default`) ─────────────────────────────
//
// Figma «16 Sitio web», bloque 5 (2026-11-25): la variante «Por defecto» buscaba una tabla de
// atributos que no existe (`product_attributes`) y nunca pintaba nada. Ahora lee la misma ficha
// técnica que la Descripción: las columnas del producto (Inventario › producto) y sus filas propias
// (`products.specifications`). El editor elige qué filas salen y en qué orden (`spec_rows`).

/** Id de la fila que trae las filas propias del producto. */
export const FILA_PROPIAS = 'propias' as const;
export type FilaEspecificacion = FilaFicha | typeof FILA_PROPIAS;
export const FILAS_ESPECIFICACIONES: readonly FilaEspecificacion[] = [...FILAS_FICHA, FILA_PROPIAS];

export interface EspecificacionesFicha {
  /** Columnas del producto que salen, en orden. */
  filas: FilaFicha[];
  /** Filas propias del producto (y dónde van: después de la columna en la posición `posicionPropias`). */
  filasPropias: boolean;
  /** Índice en `filas` donde van las propias (al final si no se movieron). */
  posicionPropias: number;
}

/** `spec_rows` = `[{ id, visible }]`. Sin lista: las seis columnas y las filas propias, en ese orden. */
export function normalizarEspecificacionesFicha(content: Record<string, unknown> | null | undefined): EspecificacionesFicha {
  const lista = (content ?? {}).spec_rows;
  if (!Array.isArray(lista)) return { filas: [...FILAS_FICHA], filasPropias: true, posicionPropias: FILAS_FICHA.length };
  const vistas = new Set<string>();
  const orden: { id: FilaEspecificacion; visible: boolean }[] = [];
  for (const crudo of lista) {
    if (!crudo || typeof crudo !== 'object') continue;
    const id = (crudo as Record<string, unknown>).id;
    if (typeof id !== 'string' || !(FILAS_ESPECIFICACIONES as readonly string[]).includes(id) || vistas.has(id)) continue;
    vistas.add(id);
    orden.push({ id: id as FilaEspecificacion, visible: (crudo as Record<string, unknown>).visible !== false });
  }
  // Las que la lista no nombra van al final, encendidas (una fila nueva del catálogo no se pierde).
  for (const id of FILAS_ESPECIFICACIONES) if (!vistas.has(id)) orden.push({ id, visible: true });
  const filas: FilaFicha[] = [];
  let posicionPropias = -1;
  for (const f of orden) {
    if (!f.visible) continue;
    if (f.id === FILA_PROPIAS) posicionPropias = filas.length;
    else filas.push(f.id);
  }
  return { filas, filasPropias: posicionPropias >= 0, posicionPropias: posicionPropias >= 0 ? posicionPropias : filas.length };
}

// ─── Etiquetas de la ficha (`product_info`) ─────────────────────────────────────────────────
//
// Figma «16 Sitio web», sección 3036:78040 (aprobada por el dueño el 2026-11-24): las etiquetas de
// la tarjeta de producto también en la ficha. A = sobre la foto (esquinas de la galería); B = una
// fila junto al título y el precio, donde «2 X 1» y «Precio por volumen» se tocan para explicarse.
// El dueño aprobó las dos: se elige A, B o ambas.
//
// Viven en el contenido del bloque `product_info` (Información del producto). Sin `labels_show:
// true` la ficha se pinta EXACTAMENTE como hoy. Cuándo sale cada etiqueta, su texto y su color los
// decide la misma regla de la tarjeta (`etiquetasProducto.ts` en la tienda): una etiqueta apagada
// en «Estilo de tarjeta › Etiquetas» tampoco sale en la ficha. Aquí solo se elige dónde, cuáles,
// en qué orden y esquina, y el estilo (forma, relleno, tamaño y colores propios opcionales).
// `labels_custom` (etiquetas propias de la ficha) tiene la forma de `labels_custom` del estilo de
// tarjeta y se normaliza con `tarjetaProducto.ts`; sin lista, la ficha usa las del sitio.

export const TIPOS_ETIQUETA_FICHA = ['free_shipping', 'discount', 'promotion', 'volume', 'sales_count', 'new', 'sold_out', 'custom'] as const;
export type TipoEtiquetaFicha = (typeof TIPOS_ETIQUETA_FICHA)[number];

/** `foto` = A (sobre la foto), `titulo` = B (junto al título), `ambas` = A y B. */
export const UBICACIONES_ETIQUETAS_FICHA = ['foto', 'titulo', 'ambas'] as const;
export type UbicacionEtiquetasFicha = (typeof UBICACIONES_ETIQUETAS_FICHA)[number];

export const ESQUINAS_ETIQUETA_FICHA = ['top_left', 'top_right', 'bottom_left', 'bottom_right'] as const;
export type EsquinaEtiquetaFicha = (typeof ESQUINAS_ETIQUETA_FICHA)[number];

/**
 * `tarjeta` = la forma o el relleno de «Estilo de tarjeta › Etiquetas». `circle` (pedido del dueño,
 * 2026-11-25): diámetro fijo para textos cortos («-83 %», «2x1», «Nuevo»); si el texto no cabe
 * ({@link cabeEnCirculo}), esa etiqueta sale como píldora.
 */
export const FORMAS_ETIQUETA_FICHA = ['tarjeta', 'pill', 'rounded', 'semi', 'square', 'circle'] as const;
export type FormaEtiquetaFicha = (typeof FORMAS_ETIQUETA_FICHA)[number];
/** Forma ya resuelta (sin «De la tarjeta»). */
export type FormaEtiquetaPintada = Exclude<FormaEtiquetaFicha, 'tarjeta'>;

/**
 * Radio de cada forma, en `em` para que se distingan igual en «Chico» y «Mediano». Antes «Redonda»
 * (6 px) y «Semi» (10 px) se veían como la píldora en una etiqueta de 20 px de alto: elegir otra
 * forma parecía no hacer nada. Lo usan la tienda y la muestra del editor.
 */
export const RADIO_FORMA_ETIQUETA: Readonly<Record<FormaEtiquetaPintada, string>> = {
  pill: '9999px',
  rounded: '0.3em',
  semi: '0.55em',
  square: '0px',
  circle: '9999px',
};

/** Caracteres que caben en el círculo (con espacios: «-83 %» son 5). */
export const MAX_CARACTERES_CIRCULO = 6;

/** ¿El texto cabe en el círculo? Si no, la etiqueta sale como píldora. */
export function cabeEnCirculo(texto: string): boolean {
  const t = texto.trim();
  return t.length > 0 && t.length <= MAX_CARACTERES_CIRCULO;
}
export const RELLENOS_ETIQUETA_FICHA = ['tarjeta', 'solid', 'soft', 'outline'] as const;
export type RellenoEtiquetaFicha = (typeof RELLENOS_ETIQUETA_FICHA)[number];
export const TAMANOS_ETIQUETA_FICHA = ['sm', 'md'] as const;
export type TamanoEtiquetaFicha = (typeof TAMANOS_ETIQUETA_FICHA)[number];

export const CLAVES_ETIQUETAS_FICHA = {
  mostrar: 'labels_show',
  ubicacion: 'labels_placement',
  items: 'labels_items',
  forma: 'labels_shape',
  relleno: 'labels_style',
  tamano: 'labels_size',
  propias: 'labels_custom',
} as const;
export const CLAVES_NUEVAS_ETIQUETAS: readonly string[] = Object.values(CLAVES_ETIQUETAS_FICHA);

/** Esquina de cada etiqueta en A (Figma 3037:78060). Las propias usan la suya. */
export const ESQUINA_ETIQUETA_POR_DEFECTO: Readonly<Record<TipoEtiquetaFicha, EsquinaEtiquetaFicha>> = {
  free_shipping: 'top_left',
  discount: 'top_left',
  promotion: 'top_right',
  volume: 'top_right',
  sales_count: 'bottom_left',
  new: 'top_left',
  sold_out: 'top_left',
  custom: 'top_right',
};

export interface EtiquetaFichaItem {
  id: TipoEtiquetaFicha;
  visible: boolean;
  /** Esquina en A (B es una fila: solo cuenta el orden). */
  esquina: EsquinaEtiquetaFicha;
  /** Colores propios de la ficha; null = los de la tarjeta. */
  bg: string | null;
  text: string | null;
}

export interface OpcionesEtiquetasFicha {
  /** `labels_show === true`. Sin él, la ficha de hoy. */
  mostrar: boolean;
  ubicacion: UbicacionEtiquetasFicha;
  /** Los 8 tipos, en el orden guardado (los que falten, al final en el orden por defecto). */
  items: EtiquetaFichaItem[];
  forma: FormaEtiquetaFicha;
  relleno: RellenoEtiquetaFicha;
  tamano: TamanoEtiquetaFicha;
  /** `labels_custom` tal cual (lo normaliza `tarjetaProducto.ts`); null = las del sitio. */
  propias: unknown[] | null;
}

export const UBICACION_ETIQUETAS_POR_DEFECTO: UbicacionEtiquetasFicha = 'titulo';

/** ¿La ubicación pinta A (foto) o B (título)? */
export function etiquetasEn(ubicacion: UbicacionEtiquetasFicha, donde: 'foto' | 'titulo'): boolean {
  return ubicacion === 'ambas' || ubicacion === donde;
}

/** Lista de etiquetas de la ficha: orden guardado y, al final, las que falten (visibles). */
export function leerItemsEtiquetasFicha(valor: unknown): EtiquetaFichaItem[] {
  const vistos = new Set<string>();
  const items: EtiquetaFichaItem[] = [];
  if (Array.isArray(valor)) {
    for (const crudo of valor) {
      if (!crudo || typeof crudo !== 'object') continue;
      const o = crudo as Record<string, unknown>;
      const id = typeof o.id === 'string' && (TIPOS_ETIQUETA_FICHA as readonly string[]).includes(o.id) ? (o.id as TipoEtiquetaFicha) : null;
      if (!id || vistos.has(id)) continue;
      vistos.add(id);
      items.push({
        id,
        visible: o.visible !== false,
        esquina: uno(o.corner, ESQUINAS_ETIQUETA_FICHA, ESQUINA_ETIQUETA_POR_DEFECTO[id]),
        bg: hexValido(o.bg),
        text: hexValido(o.text),
      });
    }
  }
  for (const id of TIPOS_ETIQUETA_FICHA) {
    if (!vistos.has(id)) items.push({ id, visible: true, esquina: ESQUINA_ETIQUETA_POR_DEFECTO[id], bg: null, text: null });
  }
  return items;
}

/** Lo que se guarda en `labels_items` (solo lo que difiere de lo de por defecto en cada item). */
export function itemsEtiquetasParaGuardar(items: readonly EtiquetaFichaItem[]): Array<Record<string, unknown>> {
  return items.map((i) => {
    const fila: Record<string, unknown> = { id: i.id };
    if (!i.visible) fila.visible = false;
    if (i.esquina !== ESQUINA_ETIQUETA_POR_DEFECTO[i.id]) fila.corner = i.esquina;
    if (i.bg) fila.bg = i.bg;
    if (i.text) fila.text = i.text;
    return fila;
  });
}

export function leerOpcionesEtiquetasFicha(contenido: Contenido): OpcionesEtiquetasFicha {
  const c = (contenido && typeof contenido === 'object' ? contenido : {}) as Record<string, unknown>;
  const k = CLAVES_ETIQUETAS_FICHA;
  return {
    mostrar: c[k.mostrar] === true,
    ubicacion: uno(c[k.ubicacion], UBICACIONES_ETIQUETAS_FICHA, UBICACION_ETIQUETAS_POR_DEFECTO),
    items: leerItemsEtiquetasFicha(c[k.items]),
    forma: uno(c[k.forma], FORMAS_ETIQUETA_FICHA, 'tarjeta'),
    relleno: uno(c[k.relleno], RELLENOS_ETIQUETA_FICHA, 'tarjeta'),
    tamano: uno(c[k.tamano], TAMANOS_ETIQUETA_FICHA, 'md'),
    propias: Array.isArray(c[k.propias]) ? (c[k.propias] as unknown[]) : null,
  };
}

// ─── Origen de las reseñas y «Compra verificada» en las de ejemplo (Figma 3123-88477) ───────────
//
// El origen (`reviews_source`) va en el contenido de la sección, sin columna nueva. Sin él manda el
// de la tienda (`website_settings.reviews_default_source`): NULL en las tiendas anteriores al
// 2026-11-25 (= ejemplos, como siempre) y `real` en las nuevas. El switch NO cuenta como «opción
// nueva» del pintado (`CLAVES_NUEVAS_RESENAS`): ponerlo no cambia el aspecto de la sección.

export const ORIGENES_RESENAS = ['real', 'mixed', 'auto', 'generated'] as const;
export type OrigenResenas = (typeof ORIGENES_RESENAS)[number];
/** Grupos del editor: «Solo reales», «Reales + ejemplos hasta tener N» (mixed o auto) y «Solo ejemplos». */
export type GrupoOrigenResenas = 'real' | 'hasta_n' | 'generated';
/** `false` = las reseñas de ejemplo sin «Compra verificada». Sin clave = como hoy (con la insignia). */
export const CLAVE_EJEMPLOS_VERIFICADA = 'examples_verified_badge';

export function esOrigenResenas(v: unknown): v is OrigenResenas {
  return typeof v === 'string' && (ORIGENES_RESENAS as readonly string[]).includes(v);
}

/** Origen con que se pinta la sección: el suyo, si no el de la tienda, si no ejemplos (lo de siempre). */
export function origenEfectivoResenas(contenido: Contenido, porDefectoTienda: unknown): OrigenResenas {
  const c = (contenido ?? {}) as Record<string, unknown>;
  if (esOrigenResenas(c.reviews_source)) return c.reviews_source;
  if (esOrigenResenas(porDefectoTienda)) return porDefectoTienda;
  return 'generated';
}

export function grupoOrigenResenas(o: OrigenResenas): GrupoOrigenResenas {
  return o === 'real' ? 'real' : o === 'generated' ? 'generated' : 'hasta_n';
}

export function origenIncluyeEjemplos(o: OrigenResenas): boolean {
  return o !== 'real';
}

/** N de «hasta tener N»: `min_visible` en mixed (10 por defecto) y `auto_switch_threshold` en auto (3). */
export function umbralOrigenResenas(contenido: Contenido, o: OrigenResenas): number {
  const c = (contenido ?? {}) as Record<string, unknown>;
  if (o === 'auto') return entero(c.auto_switch_threshold, 1, 100) ?? 3;
  return entero(c.min_visible, 1, 100) ?? 10;
}

export function ejemplosConVerificada(contenido: Contenido): boolean {
  const c = (contenido ?? {}) as Record<string, unknown>;
  return c[CLAVE_EJEMPLOS_VERIFICADA] !== false;
}

// ─── Un bloque de cada cosa en la ficha (2026-12-01) ───────────────────────────────────────
//
// Descripción, Especificaciones, Envío y devoluciones, Reseñas y Preguntas frecuentes son las
// piezas que pueden ir en «Pestañas de la ficha». Si la página trae dos bloques del mismo tipo
// (p. ej. una segunda «Descripción de Producto» añadida con «Añadir sección»), los dos dicen lo
// mismo: la ficha pinta UNO, el primero visible en el orden de la página, con o sin pestañas. El
// otro sigue en la lista del editor con la nota «Repetida» y su propio ojo: al ocultar el primero,
// pasa a pintarse él. Antes, con pestañas, la primera iba a las pestañas y la segunda quedaba
// suelta; ocultar cualquiera de las dos dejaba una sola, que se iba a las pestañas, y desaparecía
// siempre el mismo bloque suelto («el ojo de una oculta la otra», org 338, 2026-12-01).
//
// Las partes de la descripción (Especificaciones, Envío y devoluciones, Preguntas) son el bloque
// de su pestaña (`PESTANA_DE_PARTE`): si la página tiene ese bloque visible, lo pinta él y la
// descripción no lo repite. Es la misma regla de las pestañas, donde una parte solo se usa cuando
// falta su bloque. La opción «Partes que se muestran» no se quita: vuelve a aplicar en cuanto el
// bloque se oculta o se elimina.

/** Bloques de la ficha que se pintan una sola vez (los que pueden ser pestaña). */
export const TIPOS_FICHA_UNA_VEZ = ['product_description', 'product_specs', 'product_shipping', 'product_reviews', 'product_faq'] as const;

/** Lo mínimo de una sección para estas reglas (sirve la del editor y la de la tienda). */
export interface BloqueFichaMinimo {
  id: string;
  section_type: string;
  is_visible?: boolean | null;
}

/**
 * Ids de los bloques visibles que repiten un tipo de `TIPOS_FICHA_UNA_VEZ`: de cada tipo, todos
 * menos el primero visible. La tienda no los pinta y el editor los marca «Repetida».
 */
export function bloquesFichaRepetidos(secciones: readonly BloqueFichaMinimo[] | null | undefined): Set<string> {
  const vistos = new Set<string>();
  const repetidos = new Set<string>();
  for (const s of secciones ?? []) {
    if (s.is_visible === false || !(TIPOS_FICHA_UNA_VEZ as readonly string[]).includes(s.section_type)) continue;
    if (vistos.has(s.section_type)) repetidos.add(s.id);
    else vistos.add(s.section_type);
  }
  return repetidos;
}

/**
 * Partes de la descripción que ya pinta su propio bloque visible en la página: la descripción no
 * las repite (ver arriba). Nunca incluye `descripcion`.
 */
export function partesConBloquePropio(secciones: readonly BloqueFichaMinimo[] | null | undefined): ParteDescripcion[] {
  const tipos = new Set((secciones ?? []).filter((s) => s.is_visible !== false).map((s) => s.section_type));
  return PARTES_DESCRIPCION.filter((p) => p !== 'descripcion' && tipos.has(PESTANA_DE_PARTE[p]));
}

/** Opciones de la descripción sin las partes que pinta su propio bloque. Sin partes: lista vacía. */
export function descripcionSinPartesConBloque(o: OpcionesDescripcion, fuera: readonly ParteDescripcion[]): OpcionesDescripcion {
  if (fuera.length === 0) return o;
  const partes = o.partes.filter((p) => !fuera.includes(p));
  return { ...o, partes, abierta: partes.includes(o.abierta) ? o.abierta : (partes[0] ?? o.abierta) };
}

// ─── Texto de la etiqueta de una promoción («3 X 2», «−20 %») ─────────────────────────────
//
// Una sola regla para la tienda (`textoEtiquetaPromo`, tarjetas y ficha) y para la muestra del
// editor (Información del producto › Etiquetas › Cuáles › Promociones), que antes decía «2 X 1»
// fijo aunque la tienda no tuviera ningún 2x1 (2026-12-01).

/** Lo que hace falta de una promoción para escribir su etiqueta. */
export interface DatosTextoPromocion {
  tipo: string;
  /** `discount_value`: % o monto según el tipo. */
  valor: number;
  /** Compra X Lleva Y. */
  compra: number;
  lleva: number;
  /** Precio del combo (`bundle_price`); 0 = combo por porcentaje. */
  precioCombo: number;
  minCantidad: number | null;
}

function pctPromo(v: number): string {
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r).replace('.', ',');
}

/** «Lleva X, paga Y» con la misma regla del cobro (`unidadesGratisCompraLleva`). */
export function llevaPaga(compra: number, lleva: number): { lleva: number; paga: number } {
  // Y < X: «XxY» (llevas X, pagas Y). Y ≥ X: Y gratis además de las X que se pagan.
  return lleva < compra ? { lleva: compra, paga: lleva } : { lleva: compra + lleva, paga: compra };
}

/** Texto de la etiqueta: «2 X 1», «−20 %», «Desde 3: −10 %», «−$ 5.000», «Combo». Tipo sin etiqueta: null. */
export function textoEtiquetaPromocion(p: DatosTextoPromocion, formatear: (n: number) => string): string | null {
  const desde = p.minCantidad != null && p.minCantidad > 1 ? `Desde ${p.minCantidad}: ` : '';
  switch (p.tipo) {
    case 'buy_x_get_y': {
      const { lleva, paga } = llevaPaga(p.compra, p.lleva);
      return `${lleva} X ${paga}`;
    }
    case 'percentage':
      return `${desde}−${pctPromo(p.valor)} %`;
    case 'fixed_amount':
      return `${desde}−${formatear(p.valor)}`;
    case 'bundle':
      return p.precioCombo > 0 ? 'Combo' : `Combo −${pctPromo(p.valor)} %`;
    default:
      return null;
  }
}
