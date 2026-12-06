/**
 * Catálogo de Meta (Facebook / Instagram) — SOLO SERVIDOR.
 *
 * - `generateFacebookFeedCSV(org, moneda?)`: el CSV del feed público por token
 *   y de la exportación con sesión. Mismo generador para ambos (formato en
 *   `facebookCatalog/formatoMeta.ts`, fuente única).
 * - Diagnóstico (`generarFeedMeta` → resumen, excluidos con motivo, familias): el
 *   mismo generador, así que respeta la misma selección que el CSV y el feed.
 * - Selección de productos del feed (`cargarSeleccionFeed`, `guardarSeleccionFeed`,
 *   `guardarModoSeleccionFeed`): modo en `organization_preferences.settings`
 *   (`facebook_feed_seleccion_modo`) y marcas por producto en `product_feed_selections`.
 *   Si la tabla todavía no existe (migración sin aplicar), el feed sale como siempre.
 * - Token por organización en `organization_preferences.settings`
 *   (`facebook_feed_token`, `facebook_feed_token_created_at`) y última lectura
 *   del feed (`facebook_feed_last_read`).
 *
 * Usa el cliente service role: la organización llega SIEMPRE ya validada
 * (token del feed comparado en tiempo constante, o sesión + membresía en las
 * rutas con `withOrg`). Toda consulta filtra por `organization_id` o por ids de
 * productos de esa organización.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID, timingSafeEqual } from 'crypto';
import { getServiceClient } from '@/lib/supabase/server-service';
import { leerPorLotes } from '@/lib/supabase/leerPorLotes';
import { hostPublicoOrg } from '@/lib/website/urlPublicaOrg.server';
import { resolveOrgCurrency } from '@/lib/ai/assistant/orgCurrency';
import {
  COLUMNAS_META,
  construirFeedMeta,
  csvMeta,
  type ProductoMeta,
  type ResultadoFeedMeta,
} from '@/lib/services/facebookCatalog/formatoMeta';
import {
  CANAL_META,
  CLAVE_MODO_SELECCION,
  MODO_SELECCION_POR_DEFECTO,
  conDescendientes,
  gruposParciales,
  modoDesdeAjustes,
  type GrupoParcial,
  type ModoSeleccionFeed,
  type SeleccionFeed,
} from '@/lib/services/facebookCatalog/seleccionFeed';

/** @deprecated usar `COLUMNAS_META` de `facebookCatalog/formatoMeta`. */
export const FACEBOOK_CATALOG_HEADERS: readonly string[] = COLUMNAS_META;

const BUCKET_IMAGENES = 'product-images';
const PAGINA = 1000;
/**
 * Ids por consulta al leer precios, fotos, existencias y etiquetas del feed. El lector pagina
 * cada lote (`leerPorLotes`), así que un lote más grande no pierde filas: solo hace menos
 * consultas. Con el valor por defecto (100), un catálogo de 7.700 productos eran ~308
 * consultas por generación; 300 ids caben de sobra en la URL (~2 KB).
 */
const LOTE_FEED = { lote: 300 } as const;

function db(): SupabaseClient {
  return getServiceClient();
}

// ─── Datos del catálogo ─────────────────────────────────────────────────────

interface FilaProducto {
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
  categories: { name: string } | { name: string }[] | null;
}

/** Todos los productos no eliminados de la organización, con precio vigente, stock, imágenes y etiquetas. */
export async function cargarProductosMeta(organizationId: number, sb: SupabaseClient = db()): Promise<ProductoMeta[]> {
  const productos: FilaProducto[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb
      .from('products')
      .select('id, uuid, sku, name, description, brand, barcode, status, product_type, track_stock, is_parent, parent_product_id, variant_data, categories(name)')
      .eq('organization_id', organizationId)
      .neq('status', 'deleted')
      .order('id', { ascending: true })
      .range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    const pagina = (data ?? []) as unknown as FilaProducto[];
    productos.push(...pagina);
    if (pagina.length < PAGINA) break;
  }
  if (productos.length === 0) return [];
  const ids = productos.map((p) => p.id);
  const ahoraIso = new Date().toISOString();

  const [precios, imagenes, stock, etiquetas] = await Promise.all([
    leerPorLotes<{ product_id: number; price: number | string; compare_price: number | string | null; effective_from: string; effective_to: string | null }>(ids, (lote, desde, hasta) =>
      sb.from('product_prices').select('product_id, price, compare_price, effective_from, effective_to').in('product_id', [...lote]).or(`effective_to.is.null,effective_to.gt.${ahoraIso}`).order('id', { ascending: true }).range(desde, hasta),
      LOTE_FEED,
    ),
    leerPorLotes<{ product_id: number; storage_path: string; is_primary: boolean | null; display_order: number | null }>(ids, (lote, desde, hasta) =>
      // Solo fotos cuyo archivo existe en el bucket (`archivo_disponible`, igual que la tienda).
      // Las perdidas en el cambio de proyecto (2026-11-03) daban 404 y el robot de Meta las
      // reintentaba en ráfaga (2026-11-25: ~28.000 peticiones en 10 min, el pool de Storage
      // se agotó y respondió 500/544 también a las imágenes que sí existen).
      sb.from('product_images').select('product_id, storage_path, is_primary, display_order').in('product_id', [...lote]).eq('archivo_disponible', true).order('id', { ascending: true }).range(desde, hasta),
      LOTE_FEED,
    ),
    leerPorLotes<{ product_id: number; qty_on_hand: number | null; qty_reserved: number | null }>(ids, (lote, desde, hasta) =>
      sb.from('stock_levels').select('product_id, qty_on_hand, qty_reserved').in('product_id', [...lote]).order('id', { ascending: true }).range(desde, hasta),
      LOTE_FEED,
    ),
    leerPorLotes<{ product_id: number; product_tags: { name: string } | { name: string }[] | null }>(ids, (lote, desde, hasta) =>
      sb.from('product_tag_relations').select('product_id, product_tags(name)').in('product_id', [...lote]).order('product_id', { ascending: true }).order('tag_id', { ascending: true }).range(desde, hasta),
      LOTE_FEED,
    ),
  ]);

  const precioVigente = new Map<number, (typeof precios)[number]>();
  for (const p of precios) {
    const actual = precioVigente.get(p.product_id);
    if (!actual || new Date(p.effective_from) > new Date(actual.effective_from)) precioVigente.set(p.product_id, p);
  }
  const urlPublica = (ruta: string) => (/^https?:\/\//.test(ruta) ? ruta : sb.storage.from(BUCKET_IMAGENES).getPublicUrl(ruta).data.publicUrl);
  const imagenesPor = new Map<number, (typeof imagenes)[number][]>();
  for (const i of imagenes) if (i.storage_path) imagenesPor.set(i.product_id, [...(imagenesPor.get(i.product_id) ?? []), i]);
  const stockPor = new Map<number, number>();
  for (const s of stock) stockPor.set(s.product_id, (stockPor.get(s.product_id) ?? 0) + Number(s.qty_on_hand ?? 0) - Number(s.qty_reserved ?? 0));
  const etiquetasPor = new Map<number, string[]>();
  for (const e of etiquetas) {
    const t = Array.isArray(e.product_tags) ? e.product_tags[0] : e.product_tags;
    if (t?.name) etiquetasPor.set(e.product_id, [...(etiquetasPor.get(e.product_id) ?? []), t.name]);
  }

  return productos.map((p): ProductoMeta => {
    const precio = precioVigente.get(p.id);
    const cat = Array.isArray(p.categories) ? p.categories[0] : p.categories;
    const imgs = (imagenesPor.get(p.id) ?? [])
      .slice()
      .sort((a, b) => Number(!!b.is_primary) - Number(!!a.is_primary) || (a.display_order ?? 0) - (b.display_order ?? 0))
      .map((i) => urlPublica(i.storage_path))
      .filter(Boolean);
    return {
      id: p.id,
      uuid: p.uuid,
      sku: p.sku,
      name: p.name,
      description: p.description,
      brand: p.brand,
      barcode: p.barcode,
      status: p.status,
      product_type: p.product_type,
      track_stock: p.track_stock,
      is_parent: p.is_parent,
      parent_product_id: p.parent_product_id,
      variant_data: p.variant_data,
      categoria: cat?.name ?? null,
      precio: precio ? Number(precio.price) || 0 : 0,
      precioComparacion: precio?.compare_price ? Number(precio.compare_price) || 0 : 0,
      precioDesde: precio?.effective_from ?? null,
      precioHasta: precio?.effective_to ?? null,
      stock: stockPor.get(p.id) ?? 0,
      imagenes: Array.from(new Set(imgs)),
      etiquetas: etiquetasPor.get(p.id) ?? [],
    };
  });
}

async function dominioVerificado(organizationId: number, sb: SupabaseClient): Promise<string | null> {
  return hostPublicoOrg(sb, organizationId);
}

async function nombreOrganizacion(organizationId: number, sb: SupabaseClient): Promise<string | null> {
  const { data } = await sb.from('organizations').select('name').eq('id', organizationId).maybeSingle();
  return (data as { name?: string } | null)?.name ?? null;
}

export interface ContextoMonedaFeed {
  moneda: string;
  decimales: number;
  monedaBase: string;
  factor: number;
  rateDate?: string;
}

/**
 * Moneda del feed: la base de la organización (fuente única `resolveOrgCurrency`,
 * nunca 'COP' fijo) o, si se pide otra, la conversión con la tasa más reciente.
 */
export async function resolverMonedaFeed(organizationId: number, destino: string | null | undefined, sb: SupabaseClient = db()): Promise<ContextoMonedaFeed> {
  const base = await resolveOrgCurrency(sb, organizationId);
  const monedaBase = base.code.toUpperCase();
  const pedido = destino?.trim().toUpperCase();
  if (!pedido || pedido === monedaBase) return { moneda: monedaBase, decimales: base.decimals, monedaBase, factor: 1 };
  const maestra = await getCurrencyMaster(sb, pedido);
  if (!maestra) throw new InvalidCurrencyError(pedido);
  const tasas = await getLatestRates(sb, monedaBase, pedido);
  if (!tasas) throw new RateUnavailableError(pedido);
  return { moneda: pedido, decimales: maestra.decimals, monedaBase, factor: tasas.rateTarget / tasas.rateBase, rateDate: tasas.rateDate };
}

export interface FeedGenerado extends ResultadoFeedMeta {
  csv: string;
  moneda: string;
  monedaBase: string;
  rateDate?: string;
  /** `false` si la selección de productos no está activa (migración sin aplicar). */
  seleccionDisponible: boolean;
}

export async function generarFeedMeta(organizationId: number, monedaDestino?: string | null): Promise<FeedGenerado> {
  const sb = db();
  const [moneda, productos, dominio, nombre, seleccion] = await Promise.all([
    resolverMonedaFeed(organizationId, monedaDestino, sb),
    cargarProductosMeta(organizationId, sb),
    dominioVerificado(organizationId, sb),
    nombreOrganizacion(organizationId, sb),
    cargarSeleccionFeed(organizationId, sb),
  ]);
  const resultado = construirFeedMeta(
    productos,
    {
      moneda: moneda.moneda,
      decimales: moneda.decimales,
      factor: moneda.factor,
      dominio,
      nombreOrganizacion: nombre,
    },
    seleccion.seleccion,
  );
  return {
    ...resultado,
    csv: csvMeta(resultado.filas),
    moneda: moneda.moneda,
    monedaBase: moneda.monedaBase,
    rateDate: moneda.rateDate,
    seleccionDisponible: seleccion.disponible,
  };
}

// ─── Selección de productos del feed ────────────────────────────────────────

/** Tabla de marcas por producto (migración `20261206150000_feed_meta_seleccion_productos`). */
const TABLA_SELECCION = 'product_feed_selections';

export class SeleccionNoDisponibleError extends Error {
  code = 'SELECCION_NO_DISPONIBLE' as const;
  constructor() {
    super('La selección de productos del feed todavía no está activa: falta aplicar la migración «product_feed_selections».');
    this.name = 'SeleccionNoDisponibleError';
  }
}

export class ProductosAjenosError extends Error {
  code = 'FOREIGN_PRODUCTS' as const;
  constructor(public cantidad: number) {
    super(`${cantidad} producto(s) no son de esta organización`);
    this.name = 'ProductosAjenosError';
  }
}

export interface SeleccionCargada {
  seleccion: SeleccionFeed;
  /** `false` si la tabla no existe o no se pudo leer: el feed sale en el modo por defecto. */
  disponible: boolean;
  /** Modo guardado en la organización (aunque la tabla no esté disponible). */
  modoGuardado: ModoSeleccionFeed;
}

async function leerMarcas(organizationId: number, modo: ModoSeleccionFeed, sb: SupabaseClient): Promise<Map<number, boolean>> {
  const marcas = new Map<number, boolean>();
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb
      .from(TABLA_SELECCION)
      .select('product_id, included')
      .eq('organization_id', organizationId)
      .eq('channel', CANAL_META)
      .eq('mode', modo)
      .order('product_id', { ascending: true })
      .range(desde, desde + PAGINA - 1);
    if (error) throw new SeleccionNoDisponibleError();
    const pagina = (data ?? []) as { product_id: number; included: boolean }[];
    for (const f of pagina) marcas.set(Number(f.product_id), !!f.included);
    if (pagina.length < PAGINA) break;
  }
  return marcas;
}

/**
 * Modo y marcas de la organización. Nunca rompe el feed: si la tabla no existe o
 * falla, devuelve el modo por defecto sin marcas (= el feed de siempre).
 */
export async function cargarSeleccionFeed(organizationId: number, sb: SupabaseClient = db()): Promise<SeleccionCargada> {
  let modoGuardado: ModoSeleccionFeed = MODO_SELECCION_POR_DEFECTO;
  try {
    const { ajustes } = await leerAjustes(organizationId, sb);
    modoGuardado = modoDesdeAjustes(ajustes);
  } catch (err) {
    console.warn('[facebookFeed] No se pudo leer el modo de selección:', err instanceof Error ? err.message : err);
  }
  try {
    const decisiones = await leerMarcas(organizationId, modoGuardado, sb);
    return { seleccion: { modo: modoGuardado, decisiones }, disponible: true, modoGuardado };
  } catch (err) {
    if (!(err instanceof SeleccionNoDisponibleError)) console.warn('[facebookFeed] No se pudo leer la selección del feed:', err instanceof Error ? err.message : err);
    return { seleccion: { modo: MODO_SELECCION_POR_DEFECTO, decisiones: new Map() }, disponible: false, modoGuardado };
  }
}

interface NodoSeleccion {
  id: number;
  parent_product_id: number | null;
  sku: string | null;
  name: string | null;
  status: string | null;
}

/** Estructura padre/variantes de la organización (sin eliminados), solo lo necesario para marcar. */
async function cargarEstructura(organizationId: number, sb: SupabaseClient): Promise<NodoSeleccion[]> {
  const nodos: NodoSeleccion[] = [];
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb
      .from('products')
      .select('id, parent_product_id, sku, name, status')
      .eq('organization_id', organizationId)
      .neq('status', 'deleted')
      .order('id', { ascending: true })
      .range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    const pagina = (data ?? []) as NodoSeleccion[];
    nodos.push(...pagina);
    if (pagina.length < PAGINA) break;
  }
  return nodos;
}

/** Comprueba que la tabla exista (lectura de 0 filas). */
async function seleccionDisponible(sb: SupabaseClient): Promise<boolean> {
  const { error } = await sb.from(TABLA_SELECCION).select('product_id').limit(1);
  return !error;
}

/**
 * Cambia el modo de la organización. Exige la tabla: sin ella, «Solo los
 * seleccionados» dejaría el feed vacío.
 */
export async function guardarModoSeleccionFeed(organizationId: number, modo: ModoSeleccionFeed): Promise<{ modo: ModoSeleccionFeed }> {
  const sb = db();
  if (!(await seleccionDisponible(sb))) throw new SeleccionNoDisponibleError();
  await guardarAjustes(organizationId, { [CLAVE_MODO_SELECCION]: modo }, sb);
  return { modo };
}

export type AccionSeleccionFeed = 'incluir' | 'excluir' | 'restablecer';

export interface ResultadoGuardarSeleccion {
  modo: ModoSeleccionFeed;
  accion: AccionSeleccionFeed;
  /** Productos pedidos (de esta organización). */
  pedidos: number;
  /** Filas marcadas o desmarcadas, contando las variantes arrastradas. */
  afectados: number;
  /** Variantes añadidas por arrastre (marcar un padre marca todas sus variantes). */
  arrastrados: number;
  /** Padres que, tras el cambio, quedan con variantes mezcladas (unas entran y otras no). */
  gruposParciales: GrupoParcial[];
}

const LOTE_ESCRITURA = 500;

/**
 * Marca (incluir/excluir) o quita la marca (restablecer) de productos en el modo
 * vigente de la organización. Los padres arrastran a todas sus variantes, de todos
 * los niveles. `todos: true` con `restablecer` borra todas las marcas del modo.
 *
 * Solo escribe en `product_feed_selections` (filtrado por `organization_id`): nunca
 * toca el producto, su estado, la tienda web, precios, stock, imágenes ni pedidos.
 */
export async function guardarSeleccionFeed(
  organizationId: number,
  accion: AccionSeleccionFeed,
  productIds: readonly number[],
  opciones: { todos?: boolean; userId?: string | null } = {},
): Promise<ResultadoGuardarSeleccion> {
  const sb = db();
  if (!(await seleccionDisponible(sb))) throw new SeleccionNoDisponibleError();
  const { ajustes } = await leerAjustes(organizationId, sb);
  const modo = modoDesdeAjustes(ajustes);
  const estructura = await cargarEstructura(organizationId, sb);
  const propios = new Set(estructura.map((n) => n.id));

  if (accion === 'restablecer' && opciones.todos) {
    const { error, count } = await sb
      .from(TABLA_SELECCION)
      .delete({ count: 'exact' })
      .eq('organization_id', organizationId)
      .eq('channel', CANAL_META)
      .eq('mode', modo);
    if (error) throw new Error(error.message);
    return { modo, accion, pedidos: 0, afectados: count ?? 0, arrastrados: 0, gruposParciales: [] };
  }

  const pedidos = Array.from(new Set(productIds.filter((id) => Number.isInteger(id) && id > 0)));
  const ajenos = pedidos.filter((id) => !propios.has(id));
  if (ajenos.length) throw new ProductosAjenosError(ajenos.length);
  const ids = conDescendientes(pedidos, estructura);

  if (accion === 'restablecer') {
    for (let i = 0; i < ids.length; i += LOTE_ESCRITURA) {
      const { error } = await sb
        .from(TABLA_SELECCION)
        .delete()
        .eq('organization_id', organizationId)
        .eq('channel', CANAL_META)
        .eq('mode', modo)
        .in('product_id', ids.slice(i, i + LOTE_ESCRITURA));
      if (error) throw new Error(error.message);
    }
  } else {
    const ahora = new Date().toISOString();
    const filas = ids.map((product_id) => ({
      organization_id: organizationId,
      channel: CANAL_META,
      mode: modo,
      product_id,
      included: accion === 'incluir',
      updated_by: opciones.userId ?? null,
      updated_at: ahora,
    }));
    for (let i = 0; i < filas.length; i += LOTE_ESCRITURA) {
      const { error } = await sb.from(TABLA_SELECCION).upsert(filas.slice(i, i + LOTE_ESCRITURA), { onConflict: 'organization_id,channel,mode,product_id' });
      if (error) throw new Error(error.message);
    }
  }

  // Aviso de variantes sueltas: solo los grupos tocados por este cambio.
  const marcas = await leerMarcas(organizationId, modo, sb);
  const tocados = new Set<number>();
  const porId = new Map(estructura.map((n) => [n.id, n]));
  for (const id of ids) {
    let actual = porId.get(id)?.parent_product_id ?? null;
    while (actual != null && !tocados.has(actual)) {
      tocados.add(actual);
      actual = porId.get(actual)?.parent_product_id ?? null;
    }
    tocados.add(id);
  }
  const parciales = gruposParciales(estructura, { modo, decisiones: marcas }).filter((g) => tocados.has(g.id));
  return { modo, accion, pedidos: pedidos.length, afectados: ids.length, arrastrados: ids.length - pedidos.length, gruposParciales: parciales };
}

/** Compatibilidad con la firma anterior (la usa la ruta del feed). */
export async function generateFacebookFeedCSV(
  organizationId: number,
  targetCurrency?: string | null,
): Promise<{ csv: string; count: number; rateDate?: string }> {
  const feed = await generarFeedMeta(organizationId, targetCurrency);
  return { csv: feed.filas.length ? feed.csv : '', count: feed.filas.length, rateDate: feed.rateDate };
}

/**
 * Formato con decimales y separador de miles (Intl). Se conserva por
 * compatibilidad; el feed usa `formatearPrecioMeta` (sin separador de miles,
 * como pide Meta).
 */
export function formatPriceWithDecimals(amount: number, currency: string, decimals: number): string {
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: true,
  }).format(amount);
  return `${formatted} ${currency}`;
}

// ─── Monedas ────────────────────────────────────────────────────────────────

export async function getCurrencyMaster(supabase: SupabaseClient, code: string): Promise<{ code: string; name: string; decimals: number } | null> {
  const { data, error } = await supabase.from('currencies').select('code, name, decimals').eq('code', code).eq('is_active', true).maybeSingle();
  if (error) throw error;
  return data;
}

interface OrgCurrency {
  code: string;
  name: string;
  decimals: number;
  is_base: boolean;
}

export async function getOrgCurrencies(supabase: SupabaseClient, organizationId: number): Promise<OrgCurrency[]> {
  const { data: orgRows, error: orgError } = await supabase.from('organization_currencies').select('currency_code, is_base').eq('organization_id', organizationId);
  if (orgError) throw orgError;
  if (!orgRows || orgRows.length === 0) return [];
  const { data: curRows, error: curError } = await supabase.from('currencies').select('code, name, decimals').in('code', orgRows.map((r) => r.currency_code));
  if (curError) throw curError;
  const curMap = new Map<string, { name: string; decimals: number }>();
  for (const c of curRows || []) curMap.set(c.code, { name: c.name, decimals: c.decimals });
  return orgRows.map((row) => {
    const cur = curMap.get(row.currency_code);
    return { code: row.currency_code, name: cur?.name || row.currency_code, decimals: typeof cur?.decimals === 'number' ? cur.decimals : 2, is_base: !!row.is_base };
  });
}

/**
 * Tasas más recientes (misma fecha) de la moneda base y la destino, ambas por 1 USD.
 * `null` si no hay una fecha con las dos.
 */
export async function getLatestRates(supabase: SupabaseClient, baseCode: string, targetCode: string): Promise<{ rateBase: number; rateTarget: number; rateDate: string } | null> {
  const base = baseCode.toUpperCase();
  const target = targetCode.toUpperCase();
  const { data: rates, error } = await supabase
    .from('currency_rates')
    .select('code, rate_date, rate')
    .in('code', [base, target])
    .eq('base_currency_code', 'USD')
    .order('rate_date', { ascending: false })
    .limit(60);
  if (error) throw error;
  if (!rates || rates.length === 0) return null;
  const porFecha = new Map<string, { base?: number; target?: number }>();
  for (const r of rates) {
    const fecha = String(r.rate_date);
    const e = porFecha.get(fecha) ?? {};
    if (String(r.code).toUpperCase() === base) e.base = Number(r.rate);
    if (String(r.code).toUpperCase() === target) e.target = Number(r.rate);
    porFecha.set(fecha, e);
  }
  for (const [fecha, e] of porFecha) {
    if (e.base !== undefined && e.target !== undefined) return { rateBase: e.base, rateTarget: e.target, rateDate: fecha };
  }
  return null;
}

// ─── Token y preferencias del feed ─────────────────────────────────────────

type Ajustes = Record<string, unknown>;

async function leerAjustes(organizationId: number, sb: SupabaseClient): Promise<{ existe: boolean; ajustes: Ajustes }> {
  const { data, error } = await sb.from('organization_preferences').select('organization_id, settings').eq('organization_id', organizationId).maybeSingle();
  if (error) throw new Error(error.message);
  return { existe: !!data, ajustes: ((data as { settings?: Ajustes } | null)?.settings ?? {}) as Ajustes };
}

/** Mezcla claves en `settings` sin pisar las demás. */
async function guardarAjustes(organizationId: number, cambios: Ajustes, sb: SupabaseClient): Promise<void> {
  const { existe, ajustes } = await leerAjustes(organizationId, sb);
  const settings = { ...ajustes, ...cambios };
  const { error } = existe
    ? await sb.from('organization_preferences').update({ settings, updated_at: new Date().toISOString() }).eq('organization_id', organizationId)
    : await sb.from('organization_preferences').insert({ organization_id: organizationId, settings });
  if (error) throw new Error(error.message);
}

function generateToken(organizationId: number): string {
  const orgHash = Buffer.from(`${organizationId}`).toString('base64url').substring(0, 8);
  return `${orgHash}-${randomUUID()}`;
}

export async function getOrCreateFeedToken(organizationId: number): Promise<string> {
  const sb = db();
  const { ajustes } = await leerAjustes(organizationId, sb);
  const existente = ajustes.facebook_feed_token;
  if (typeof existente === 'string' && existente) return existente;
  const token = generateToken(organizationId);
  await guardarAjustes(organizationId, { facebook_feed_token: token, facebook_feed_token_created_at: new Date().toISOString() }, sb);
  return token;
}

/** Comparación en tiempo constante contra el token de ESA organización. */
export async function validateFeedToken(organizationId: number, token: string): Promise<boolean> {
  const { ajustes } = await leerAjustes(organizationId, db());
  const guardado = ajustes.facebook_feed_token;
  if (!guardado || typeof guardado !== 'string' || !token) return false;
  try {
    const a = Buffer.from(guardado);
    const b = Buffer.from(token);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Regenera el token: la URL anterior deja de funcionar. */
export async function regenerateFeedToken(organizationId: number): Promise<string> {
  const token = generateToken(organizationId);
  await guardarAjustes(organizationId, { facebook_feed_token: token, facebook_feed_token_created_at: new Date().toISOString() }, db());
  return token;
}

export interface LecturaFeed {
  at: string;
  productos: number;
  moneda: string;
  agente: string | null;
}

/**
 * Deja constancia de la última lectura del feed (lo que ve el diálogo como
 * «Última lectura de Meta»). Como mucho una escritura cada 5 minutos, y nunca
 * rompe la respuesta del feed.
 */
export async function registrarLecturaFeed(organizationId: number, lectura: Omit<LecturaFeed, 'at'>): Promise<void> {
  try {
    const sb = db();
    const { ajustes } = await leerAjustes(organizationId, sb);
    const previa = ajustes.facebook_feed_last_read as LecturaFeed | undefined;
    if (previa?.at && Date.now() - new Date(previa.at).getTime() < 5 * 60 * 1000) return;
    await guardarAjustes(organizationId, { facebook_feed_last_read: { ...lectura, at: new Date().toISOString(), agente: lectura.agente?.slice(0, 120) ?? null } }, sb);
  } catch (err) {
    console.warn('[facebookFeed] No se pudo registrar la lectura del feed:', err instanceof Error ? err.message : err);
  }
}

export interface FeedCurrency {
  code: string;
  name: string;
  decimals: number;
  is_base: boolean;
}

export interface FeedConfig {
  token: string;
  tokenCreadoEn: string | null;
  currencies: FeedCurrency[];
  rateDate: string | null;
  defaultCurrency: string | null;
  baseCurrency: string;
  ultimaLectura: LecturaFeed | null;
}

/**
 * Monedas del feed: solo las ACTIVAS de la organización (`organization_currencies`),
 * la base marcada, fecha de la última tasa y la moneda por defecto guardada.
 */
export async function getFeedCurrencies(organizationId: number, supabase: SupabaseClient = db()): Promise<Omit<FeedConfig, 'token' | 'tokenCreadoEn' | 'ultimaLectura'>> {
  const [orgCurrencies, base, rateRes, ajustes] = await Promise.all([
    getOrgCurrencies(supabase, organizationId),
    resolveOrgCurrency(supabase, organizationId),
    supabase.from('currency_rates').select('rate_date').order('rate_date', { ascending: false }).limit(1).maybeSingle(),
    leerAjustes(organizationId, supabase),
  ]);
  const baseCode = base.code.toUpperCase();
  const currencies: FeedCurrency[] = orgCurrencies.map((c) => ({ ...c, is_base: c.code.toUpperCase() === baseCode }));
  if (!currencies.some((c) => c.is_base)) currencies.unshift({ code: baseCode, name: baseCode, decimals: base.decimals, is_base: true });
  const porDefecto = ajustes.ajustes.facebook_feed_default_currency;
  return {
    currencies,
    rateDate: (rateRes.data as { rate_date?: string } | null)?.rate_date ?? null,
    defaultCurrency: typeof porDefecto === 'string' ? porDefecto : null,
    baseCurrency: baseCode,
  };
}

export async function getFeedConfig(organizationId: number): Promise<FeedConfig> {
  const sb = db();
  const token = await getOrCreateFeedToken(organizationId);
  const [monedas, { ajustes }] = await Promise.all([getFeedCurrencies(organizationId, sb), leerAjustes(organizationId, sb)]);
  return {
    token,
    tokenCreadoEn: typeof ajustes.facebook_feed_token_created_at === 'string' ? ajustes.facebook_feed_token_created_at : null,
    ultimaLectura: (ajustes.facebook_feed_last_read as LecturaFeed | undefined) ?? null,
    ...monedas,
  };
}

/** Moneda por defecto del feed: debe ser una moneda activa de la organización. */
export async function setDefaultFeedCurrency(organizationId: number, currency: string): Promise<{ success: true; default_currency: string }> {
  const sb = db();
  const codigo = currency.toUpperCase();
  const activas = await getOrgCurrencies(sb, organizationId);
  const base = await resolveOrgCurrency(sb, organizationId);
  if (!activas.some((c) => c.code.toUpperCase() === codigo) && base.code.toUpperCase() !== codigo) throw new InvalidCurrencyError(codigo);
  await guardarAjustes(organizationId, { facebook_feed_default_currency: codigo }, sb);
  return { success: true, default_currency: codigo };
}

/** Moneda por defecto guardada (o `null`). La usa el feed cuando la URL no trae `currency`. */
export async function monedaPorDefectoFeed(organizationId: number): Promise<string | null> {
  const { ajustes } = await leerAjustes(organizationId, db());
  const m = ajustes.facebook_feed_default_currency;
  return typeof m === 'string' && /^[A-Z]{3}$/i.test(m) ? m.toUpperCase() : null;
}

// ─── Errores ────────────────────────────────────────────────────────────────

export class InvalidCurrencyError extends Error {
  code = 'INVALID_CURRENCY' as const;
  currency: string;
  constructor(currency: string) {
    super(`La moneda ${currency} no está configurada para esta organización`);
    this.name = 'InvalidCurrencyError';
    this.currency = currency;
  }
}

export class RateUnavailableError extends Error {
  code = 'RATE_UNAVAILABLE' as const;
  currency: string;
  constructor(currency: string) {
    super(`No hay tasas de cambio disponibles para ${currency}`);
    this.name = 'RateUnavailableError';
    this.currency = currency;
  }
}
