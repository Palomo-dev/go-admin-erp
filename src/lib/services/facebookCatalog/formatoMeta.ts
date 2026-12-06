/**
 * Formato del catálogo de Meta (Facebook / Instagram Commerce Manager) —
 * FUENTE ÚNICA. La usan la exportación CSV (sesión del usuario) y el feed
 * público por token; antes `buildFacebookRow` estaba duplicada en
 * `facebookCatalogExport.ts` (navegador) y `facebookFeedService.ts` (servidor).
 *
 * Correcciones respecto a la versión anterior (verificadas contra la
 * especificación de Meta):
 *   - `price` es el precio regular y `sale_price` el rebajado. Antes `sale_price`
 *     recibía el precio de comparación (el MAYOR): quedaba invertido.
 *   - Solo productos `active`. Antes entraban los `inactive`/`discontinued`
 *     (el filtro era `status <> 'deleted'`), también en las variantes.
 *   - Un producto que no controla stock está «in stock» (antes salía «out of stock»).
 *   - Un padre con variantes activas no sale como artículo propio: sus variantes
 *     salen con `item_group_id` = SKU del padre y heredan descripción, marca,
 *     categoría, imágenes y precio.
 *   - `gtin` solo si es un código numérico de 8 a 14 dígitos (si no, Meta rechaza la fila).
 *   - `description` vacía → el título (Meta la exige).
 *   - Precio sin separador de miles, con los decimales de la moneda: «100000 COP», «9.99 USD».
 *   - Nueva columna `additional_image_link` (el resto de las imágenes, hasta 20, separadas por coma).
 * Lo que Meta no puede publicar se EXCLUYE con su motivo (el diálogo lo muestra).
 */

import { decisionEfectiva, SELECCION_POR_DEFECTO, type GrupoParcial, type ModoSeleccionFeed, type SeleccionFeed } from './seleccionFeed';

export type { GrupoParcial, ModoSeleccionFeed, SeleccionFeed } from './seleccionFeed';

/** Columnas del CSV. Las 31 de siempre, en el mismo orden, más `additional_image_link` al final. */
export const COLUMNAS_META = [
  'id',
  'title',
  'description',
  'availability',
  'condition',
  'price',
  'link',
  'image_link',
  'brand',
  'google_product_category',
  'fb_product_category',
  'quantity_to_sell_on_facebook',
  'sale_price',
  'sale_price_effective_date',
  'item_group_id',
  'gender',
  'color',
  'size',
  'age_group',
  'material',
  'pattern',
  'shipping',
  'shipping_weight',
  'offer_disclaimer',
  'offer_disclaimer_url',
  'video[0].url',
  'video[0].tag[0]',
  'gtin',
  'product_tags[0]',
  'product_tags[1]',
  'style[0]',
  'additional_image_link',
] as const;

export type ColumnaMeta = (typeof COLUMNAS_META)[number];
export type FilaMeta = Record<ColumnaMeta, string>;

/** Producto ya resuelto (precio vigente, stock sumado, URLs públicas de imágenes). */
export interface ProductoMeta {
  id: number;
  uuid: string | null;
  sku: string;
  name: string;
  description: string | null;
  brand: string | null;
  barcode: string | null;
  status: string | null;
  product_type: string | null;
  track_stock: boolean | null;
  is_parent: boolean | null;
  parent_product_id: number | null;
  variant_data: unknown;
  categoria: string | null;
  /** Precio vigente de venta (0 si no hay). */
  precio: number;
  /** Precio de comparación vigente (0 si no hay). */
  precioComparacion: number;
  precioDesde: string | null;
  precioHasta: string | null;
  /** Disponible = en mano − reservado, sumado en todas las sucursales. */
  stock: number;
  /** URLs públicas, la principal primero. */
  imagenes: string[];
  etiquetas: string[];
}

export interface ContextoMeta {
  moneda: string;
  decimales: number;
  /** Dominio verificado de la tienda (sin protocolo). Sin él no hay `link`. */
  dominio?: string | null;
  nombreOrganizacion?: string | null;
  /** Conversión a otra moneda: precio × factor. */
  factor?: number;
  /** Para `sale_price_effective_date` sin fecha de fin. */
  ahora?: Date;
}

export type MotivoExclusion =
  | 'inactivo'
  | 'servicio'
  | 'sinPrecio'
  | 'sinImagen'
  | 'padreConVariantes'
  | 'padreInactivo'
  /** La organización lo dejó fuera del feed (pestaña Productos de «Meta y canales» o el catálogo). */
  | 'excluidoOrganizacion';

export interface ProductoExcluido {
  id: number;
  sku: string;
  nombre: string;
  motivo: MotivoExclusion;
}

/**
 * Un producto de primer nivel (simple o padre con sus variantes) visto desde el feed:
 * lo que lista la pestaña Productos para elegir y la vista «Los que sí entran».
 */
export interface FamiliaFeed {
  id: number;
  sku: string;
  nombre: string;
  categoria: string | null;
  etiquetas: string[];
  /** Tiene variantes activas (sale por ellas). */
  esPadre: boolean;
  /** Filas que aporta al feed (0 = no entra). */
  filas: number;
  /** Variantes que entran (filas con `item_group_id`). */
  variantes: number;
  /** Precio vigente más bajo de sus filas, en la moneda del feed (0 si no entra). */
  precio: number;
  /** Ya con moneda y decimales del feed («100000 COP»); vacío si no entra. */
  precioTexto: string;
  /** Marca propia de la organización en el modo vigente (`null` = sin marca). */
  marca: boolean | null;
  /** Por qué no entra (o por qué no entra alguna variante), si aplica. */
  motivo: MotivoExclusion | null;
}

export interface ResultadoFeedMeta {
  filas: FilaMeta[];
  /** Mismo orden que `filas`: de qué producto sale cada una y su producto de primer nivel. */
  origen: { productoId: number; raizId: number }[];
  excluidos: ProductoExcluido[];
  familias: FamiliaFeed[];
  /** Padres con variantes mezcladas por la selección (unas entran y otras no). */
  gruposParciales: GrupoParcial[];
  resumen: {
    incluidos: number;
    excluidos: number;
    porMotivo: Partial<Record<MotivoExclusion, number>>;
    variantes: number;
    agotados: number;
    sinEnlace: boolean;
    /** Productos de primer nivel que aportan al menos una fila. */
    productos: number;
    modo: ModoSeleccionFeed;
  };
}

export function formatearPrecioMeta(monto: number, moneda: string, decimales: number): string {
  const d = Math.max(0, Math.min(4, Math.round(decimales)));
  return `${(Math.round(monto * 10 ** d) / 10 ** d).toFixed(d)} ${moneda.toUpperCase()}`;
}

export function disponibilidadMeta(trackStock: boolean | null | undefined, stock: number): 'in stock' | 'out of stock' {
  if (trackStock === false) return 'in stock';
  return stock > 0 ? 'in stock' : 'out of stock';
}

export function gtinValido(codigo?: string | null): string {
  const c = (codigo ?? '').trim();
  return /^\d{8}$|^\d{12,14}$/.test(c) ? c : '';
}

interface AtributosVariante {
  gender?: string;
  color?: string;
  size?: string;
  age_group?: string;
  material?: string;
  pattern?: string;
}

function asignar(info: AtributosVariante, tipo: string, valor: string): void {
  const t = tipo.toLowerCase();
  if (!valor) return;
  if (t.includes('color') || t.includes('colour')) info.color = valor;
  else if (t.includes('size') || t.includes('talla') || t.includes('tamaño') || t.includes('tamano')) info.size = valor;
  else if (t.includes('gender') || t.includes('género') || t.includes('genero')) info.gender = valor;
  else if (t.includes('age') || t.includes('edad')) info.age_group = valor;
  else if (t.includes('material')) info.material = valor;
  else if (t.includes('pattern') || t.includes('patrón') || t.includes('patron') || t.includes('estampado')) info.pattern = valor;
}

/** `{Color: 'Rojo'}`, `[{type, value}]` o `{attributes: [...]}` → atributos de Meta. */
export function atributosVariante(datos: unknown): AtributosVariante {
  const info: AtributosVariante = {};
  let vd: unknown = datos;
  if (typeof vd === 'string') {
    try {
      vd = JSON.parse(vd);
    } catch {
      return info;
    }
  }
  if (!vd || typeof vd !== 'object') return info;
  const lista = Array.isArray(vd) ? vd : Array.isArray((vd as { attributes?: unknown }).attributes) ? (vd as { attributes: unknown[] }).attributes : null;
  if (lista) {
    for (const a of lista as Array<{ type?: string; name?: string; value?: unknown }>) asignar(info, String(a?.type ?? a?.name ?? ''), String(a?.value ?? ''));
    return info;
  }
  for (const [k, v] of Object.entries(vd as Record<string, unknown>)) {
    if (typeof v === 'string' || typeof v === 'number') asignar(info, k, String(v));
  }
  return info;
}

function rangoOferta(desde: string | null, hasta: string | null, ahora: Date): string {
  if (!desde) return '';
  const inicio = new Date(desde);
  const fin = hasta ? new Date(hasta) : new Date(ahora.getTime() + 365 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fin.getTime())) return '';
  return `${inicio.toISOString()}/${fin.toISOString()}`;
}

function vacia(): FilaMeta {
  return Object.fromEntries(COLUMNAS_META.map((c) => [c, ''])) as FilaMeta;
}

/** Fotos de las variantes activas, sin repetir, en el orden en que llegan. */
function imagenesDeVariantes(variantes: readonly ProductoMeta[]): string[] {
  const vistas = new Set<string>();
  const salida: string[] = [];
  for (const variante of variantes) {
    for (const url of variante.imagenes) {
      if (!url || vistas.has(url)) continue;
      vistas.add(url);
      salida.push(url);
    }
  }
  return salida;
}

function fila(p: ProductoMeta, padre: ProductoMeta | null, ctx: ContextoMeta): FilaMeta {
  const factor = ctx.factor ?? 1;
  const precioBase = (p.precio > 0 ? p.precio : padre?.precio ?? 0) * factor;
  const comparacionBase = (p.precio > 0 ? p.precioComparacion : padre?.precioComparacion ?? 0) * factor;
  const hayOferta = comparacionBase > precioBase && precioBase > 0;
  const fuentePrecio = p.precio > 0 ? p : padre ?? p;
  const imagenes = p.imagenes.length ? p.imagenes : padre?.imagenes ?? [];
  const etiquetas = p.etiquetas.length ? p.etiquetas : padre?.etiquetas ?? [];
  const uuid = p.uuid || padre?.uuid || '';
  const titulo = p.name.trim().slice(0, 150);
  const atributos = atributosVariante(p.variant_data);
  const rastrea = p.track_stock ?? padre?.track_stock ?? true;
  const r = vacia();
  r.id = p.sku || String(p.id);
  r.title = titulo;
  r.description = (p.description || padre?.description || titulo).slice(0, 9999);
  r.availability = disponibilidadMeta(rastrea, p.stock);
  r.condition = 'new';
  r.price = formatearPrecioMeta(hayOferta ? comparacionBase : precioBase, ctx.moneda, ctx.decimales);
  r.sale_price = hayOferta ? formatearPrecioMeta(precioBase, ctx.moneda, ctx.decimales) : '';
  r.sale_price_effective_date = hayOferta ? rangoOferta(fuentePrecio.precioDesde, fuentePrecio.precioHasta, ctx.ahora ?? new Date()) : '';
  r.link = ctx.dominio && uuid ? `https://${ctx.dominio}/productos/${uuid}` : '';
  r.image_link = imagenes[0] ?? '';
  r.additional_image_link = imagenes.slice(1, 21).join(',');
  r.brand = p.brand || padre?.brand || ctx.nombreOrganizacion || '';
  r.google_product_category = p.categoria || padre?.categoria || '';
  r.fb_product_category = r.google_product_category;
  r.quantity_to_sell_on_facebook = rastrea === false ? '' : String(Math.max(0, Math.floor(p.stock)));
  r.item_group_id = padre ? padre.sku || String(padre.id) : '';
  r.gender = atributos.gender ?? '';
  r.color = atributos.color ?? '';
  r.size = atributos.size ?? '';
  r.age_group = atributos.age_group ?? 'adult';
  r.material = atributos.material ?? '';
  r.pattern = atributos.pattern ?? '';
  r.gtin = gtinValido(p.barcode);
  r['product_tags[0]'] = etiquetas[0] ?? '';
  r['product_tags[1]'] = etiquetas[1] ?? '';
  return r;
}

/**
 * La variante-padre completada con lo de su padre (para sus propias variantes): precio
 * (con su comparación y vigencia) si no tiene, descripción, marca, categoría, etiquetas,
 * tipo y control de stock. Si el padre está inactivo, ella cuenta como inactiva.
 */
function heredarDePadre(h: ProductoMeta, padre: ProductoMeta | null): ProductoMeta {
  if (!padre) return h;
  const precioPropio = h.precio > 0;
  return {
    ...h,
    status: (padre.status ?? 'active') === 'active' ? h.status : padre.status,
    product_type: h.product_type ?? padre.product_type,
    track_stock: h.track_stock ?? padre.track_stock,
    description: h.description || padre.description,
    brand: h.brand || padre.brand,
    categoria: h.categoria || padre.categoria,
    etiquetas: h.etiquetas.length ? h.etiquetas : padre.etiquetas,
    precio: precioPropio ? h.precio : padre.precio,
    precioComparacion: precioPropio ? h.precioComparacion : padre.precioComparacion,
    precioDesde: precioPropio ? h.precioDesde : padre.precioDesde,
    precioHasta: precioPropio ? h.precioHasta : padre.precioHasta,
  };
}

/** Precio vigente con el que sale la fila (el de la variante o, sin él, el del padre), en la moneda del feed. */
function precioFila(p: ProductoMeta, padre: ProductoMeta | null, ctx: ContextoMeta): number {
  return (p.precio > 0 ? p.precio : padre?.precio ?? 0) * (ctx.factor ?? 1);
}

/**
 * Filas del catálogo + excluidos con motivo. `productos` es la lista completa
 * de la organización (padres, simples y variantes, de cualquier estado); la
 * función decide.
 *
 * `seleccion` (opcional): lo que la organización eligió para el feed. Sin ella, o con
 * el modo «todos menos los excluidos» y sin marcas, el resultado es exactamente el de
 * siempre. Las reglas de Meta (activo, no servicio, precio, imagen) van primero: un
 * producto que no las cumple conserva su motivo aunque la organización lo haya marcado.
 */
export function construirFeedMeta(productos: ProductoMeta[], ctx: ContextoMeta, seleccion: SeleccionFeed = SELECCION_POR_DEFECTO): ResultadoFeedMeta {
  const porId = new Map(productos.map((p) => [p.id, p]));
  const hijos = new Map<number, ProductoMeta[]>();
  for (const p of productos) {
    if (p.parent_product_id == null) continue;
    hijos.set(p.parent_product_id, [...(hijos.get(p.parent_product_id) ?? []), p]);
  }
  const padreDe = (id: number) => porId.get(id)?.parent_product_id ?? null;
  const activo = (p: ProductoMeta) => (p.status ?? 'active') === 'active';
  const filas: FilaMeta[] = [];
  const origen: ResultadoFeedMeta['origen'] = [];
  const excluidos: ProductoExcluido[] = [];
  const familias: FamiliaFeed[] = [];
  // Por padre directo: variantes que entran y variantes que la organización dejó fuera.
  const mezcla = new Map<number, { padre: ProductoMeta; incluidas: number; excluidas: number }>();
  let variantes = 0;
  let familia: FamiliaFeed | null = null;

  const excluir = (p: ProductoMeta, motivo: MotivoExclusion) => {
    excluidos.push({ id: p.id, sku: p.sku, nombre: p.name, motivo });
    if (familia && motivo !== 'padreConVariantes' && !familia.motivo) familia.motivo = motivo;
  };
  const contarMezcla = (padre: ProductoMeta | null, entra: boolean) => {
    if (!padre) return;
    const m = mezcla.get(padre.id) ?? { padre, incluidas: 0, excluidas: 0 };
    if (entra) m.incluidas++;
    else m.excluidas++;
    mezcla.set(padre.id, m);
  };

  const evaluar = (p: ProductoMeta, padre: ProductoMeta | null, raiz: ProductoMeta) => {
    if (!activo(p)) return excluir(p, 'inactivo');
    if (padre && !activo(padre)) return excluir(p, 'padreInactivo');
    if ((p.product_type ?? padre?.product_type) === 'service') return excluir(p, 'servicio');
    const precio = p.precio > 0 ? p.precio : padre?.precio ?? 0;
    if (!(precio > 0)) return excluir(p, 'sinPrecio');
    const imagenes = p.imagenes.length ? p.imagenes : padre?.imagenes ?? [];
    if (!imagenes.length) return excluir(p, 'sinImagen');
    if (!decisionEfectiva(p.id, padreDe, seleccion)) {
      contarMezcla(padre, false);
      return excluir(p, 'excluidoOrganizacion');
    }
    contarMezcla(padre, true);
    filas.push(fila(p, padre, ctx));
    origen.push({ productoId: p.id, raizId: raiz.id });
    if (padre) variantes++;
    if (familia) {
      familia.filas++;
      if (padre) familia.variantes++;
      const valor = precioFila(p, padre, ctx);
      if (familia.precio === 0 || valor < familia.precio) familia.precio = valor;
    }
  };

  /**
   * Una variante que a su vez tiene variantes (abuelo → variante-padre → «nietas», p. ej.
   * «Silla Playera» → «Silla Playera Baru» → colores): antes salía ella como artículo y
   * sus variantes se saltaban. Ahora sale por sus variantes, como cualquier padre: cada
   * nieta con `item_group_id` = SKU de su padre directo, heredando lo que le falte
   * (precio, fotos, descripción, marca, categoría, etiquetas) de su padre y, si este no
   * lo tiene, del abuelo. Un ancestro inactivo deja fuera a toda la rama (padreInactivo).
   */
  const evaluarRama = (h: ProductoMeta, padre: ProductoMeta | null, raiz: ProductoMeta) => {
    const propios = hijos.get(h.id) ?? [];
    if (propios.length === 0) return evaluar(h, padre, raiz);
    const heredado = heredarDePadre(h, padre);
    const activos = propios.filter(activo);
    if (activos.length > 0 && activo(heredado)) {
      excluir(h, 'padreConVariantes');
      const fotosHijas = imagenesDeVariantes(activos);
      const grupo = heredado.imagenes.length > 0 ? heredado : { ...heredado, imagenes: fotosHijas.length > 0 ? fotosHijas : padre?.imagenes ?? [] };
      for (const n of propios) evaluarRama(n, grupo, raiz);
    } else {
      evaluar(h, padre, raiz);
      for (const n of propios) evaluarRama(n, heredado, raiz);
    }
  };

  for (const p of productos) {
    if (p.parent_product_id != null && porId.has(p.parent_product_id)) continue; // se evalúa con su padre
    const propios = hijos.get(p.id) ?? [];
    const hijosActivos = propios.filter(activo);
    familia = {
      id: p.id,
      sku: p.sku,
      nombre: p.name,
      categoria: p.categoria,
      etiquetas: p.etiquetas,
      esPadre: hijosActivos.length > 0 && activo(p),
      filas: 0,
      variantes: 0,
      precio: 0,
      precioTexto: '',
      marca: seleccion.decisiones.get(p.id) ?? null,
      motivo: null,
    };
    if (hijosActivos.length > 0 && activo(p)) {
      excluir(p, 'padreConVariantes');
      // Sin fotos propias, el padre presta las de sus variantes activas.
      const padre = p.imagenes.length > 0 ? p : { ...p, imagenes: imagenesDeVariantes(hijosActivos) };
      for (const h of propios) evaluarRama(h, padre, p);
    } else {
      evaluar(p, null, p);
      for (const h of propios) evaluarRama(h, p, p);
    }
    if (familia.filas > 0) familia.precioTexto = formatearPrecioMeta(familia.precio, ctx.moneda, ctx.decimales);
    familias.push(familia);
    familia = null;
  }

  const gruposParciales: GrupoParcial[] = [];
  for (const m of mezcla.values()) {
    if (m.incluidas > 0 && m.excluidas > 0) gruposParciales.push({ id: m.padre.id, sku: m.padre.sku, nombre: m.padre.name, incluidas: m.incluidas, excluidas: m.excluidas });
  }
  gruposParciales.sort((a, b) => a.nombre.localeCompare(b.nombre));

  const porMotivo: Partial<Record<MotivoExclusion, number>> = {};
  for (const e of excluidos) porMotivo[e.motivo] = (porMotivo[e.motivo] ?? 0) + 1;
  return {
    filas,
    origen,
    excluidos,
    familias,
    gruposParciales,
    resumen: {
      incluidos: filas.length,
      excluidos: excluidos.filter((e) => e.motivo !== 'padreConVariantes').length,
      porMotivo,
      variantes,
      agotados: filas.filter((f) => f.availability === 'out of stock').length,
      sinEnlace: !ctx.dominio,
      productos: familias.filter((f) => f.filas > 0).length,
      modo: seleccion.modo,
    },
  };
}

function escapar(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** CSV sin BOM (Commerce Manager puede no reconocerlo). */
export function csvMeta(filas: FilaMeta[]): string {
  return [COLUMNAS_META.join(','), ...filas.map((f) => COLUMNAS_META.map((c) => escapar(f[c] ?? '')).join(','))].join('\n');
}
