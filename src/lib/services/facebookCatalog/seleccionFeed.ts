/**
 * Selección de productos del feed de Meta (Commerce Manager) — FUENTE ÚNICA.
 *
 * Dos modos por organización (`organization_preferences.settings.facebook_feed_seleccion_modo`):
 *   - `todos_menos_excluidos` (por defecto, el de siempre): entra todo lo que cumple las
 *     reglas de Meta salvo lo que la organización marcó como excluido.
 *   - `solo_seleccionados`: entra solo lo que la organización marcó.
 *
 * Cada modo tiene su propia lista de marcas (`product_feed_selections`, una fila por
 * producto, canal y modo con `included` true/false). Así, desmarcar en «Solo los
 * seleccionados» y volver a «Todos menos los excluidos» deja el conteo de siempre.
 *
 * Decisión de un producto: su propia marca; si no tiene, la del ancestro más cercano
 * que la tenga (padre, abuelo…); si nadie tiene marca, la del modo (todos → entra,
 * solo seleccionados → no entra). Marcar un padre escribe la marca en el padre y en
 * todas sus variantes, de todos los niveles (`conDescendientes`).
 *
 * Nada de esto toca el producto: ni `status`, ni `website_branch_products`, ni
 * precios, stock, imágenes o pedidos. Solo decide qué filas van al feed.
 */

export const MODOS_SELECCION_FEED = ['todos_menos_excluidos', 'solo_seleccionados'] as const;
export type ModoSeleccionFeed = (typeof MODOS_SELECCION_FEED)[number];
export const MODO_SELECCION_POR_DEFECTO: ModoSeleccionFeed = 'todos_menos_excluidos';
/** Clave en `organization_preferences.settings`. */
export const CLAVE_MODO_SELECCION = 'facebook_feed_seleccion_modo';
/** Canal de la tabla `product_feed_selections` (hoy solo Meta). */
export const CANAL_META = 'meta';

export interface SeleccionFeed {
  modo: ModoSeleccionFeed;
  /** Marca propia por producto (solo las del modo vigente). */
  decisiones: ReadonlyMap<number, boolean>;
}

export function esModoSeleccion(v: unknown): v is ModoSeleccionFeed {
  return typeof v === 'string' && (MODOS_SELECCION_FEED as readonly string[]).includes(v);
}

export function modoDesdeAjustes(ajustes: Record<string, unknown> | null | undefined): ModoSeleccionFeed {
  const v = ajustes?.[CLAVE_MODO_SELECCION];
  return esModoSeleccion(v) ? v : MODO_SELECCION_POR_DEFECTO;
}

/** Selección vacía en el modo por defecto: el feed de siempre. */
export const SELECCION_POR_DEFECTO: SeleccionFeed = { modo: MODO_SELECCION_POR_DEFECTO, decisiones: new Map() };

export interface NodoProducto {
  id: number;
  parent_product_id: number | null;
}

/**
 * Decisión efectiva (marca propia → ancestro más cercano → modo). `padreDe` da el
 * padre de cada id; corta ciclos por si la base trae uno.
 */
export function decisionEfectiva(id: number, padreDe: (id: number) => number | null | undefined, seleccion: SeleccionFeed): boolean {
  const vistos = new Set<number>();
  let actual: number | null | undefined = id;
  while (actual != null && !vistos.has(actual)) {
    vistos.add(actual);
    const propia = seleccion.decisiones.get(actual);
    if (propia !== undefined) return propia;
    actual = padreDe(actual);
  }
  return seleccion.modo === 'todos_menos_excluidos';
}

/** Marca propia del producto o del ancestro más cercano (`null` si nadie la tiene). */
export function marcaHeredada(id: number, padreDe: (id: number) => number | null | undefined, decisiones: ReadonlyMap<number, boolean>): boolean | null {
  const vistos = new Set<number>();
  let actual: number | null | undefined = id;
  while (actual != null && !vistos.has(actual)) {
    vistos.add(actual);
    const propia = decisiones.get(actual);
    if (propia !== undefined) return propia;
    actual = padreDe(actual);
  }
  return null;
}

/** Los ids pedidos más todas sus variantes, de todos los niveles (sin repetir). */
export function conDescendientes(ids: readonly number[], nodos: readonly NodoProducto[]): number[] {
  const hijos = new Map<number, number[]>();
  for (const n of nodos) {
    if (n.parent_product_id == null) continue;
    const lista = hijos.get(n.parent_product_id);
    if (lista) lista.push(n.id);
    else hijos.set(n.parent_product_id, [n.id]);
  }
  const salida: number[] = [];
  const vistos = new Set<number>();
  const pila = [...ids];
  while (pila.length) {
    const id = pila.pop() as number;
    if (vistos.has(id)) continue;
    vistos.add(id);
    salida.push(id);
    for (const h of hijos.get(id) ?? []) pila.push(h);
  }
  return salida;
}

export interface GrupoParcial {
  /** Padre directo de las variantes mezcladas. */
  id: number;
  sku: string;
  nombre: string;
  incluidas: number;
  excluidas: number;
}

/**
 * Padres cuyas variantes quedaron mezcladas por la selección (unas entran y otras
 * no): en Meta el producto saldría con solo parte de sus opciones. Solo mira la
 * decisión de la organización, no las reglas de Meta (precio, imagen…).
 */
export function gruposParciales(
  nodos: readonly (NodoProducto & { sku?: string | null; name?: string | null; status?: string | null })[],
  seleccion: SeleccionFeed,
): GrupoParcial[] {
  const porId = new Map(nodos.map((n) => [n.id, n]));
  const padreDe = (id: number) => porId.get(id)?.parent_product_id ?? null;
  const hijos = new Map<number, number[]>();
  for (const n of nodos) {
    if (n.parent_product_id == null || (n.status ?? 'active') !== 'active') continue;
    hijos.set(n.parent_product_id, [...(hijos.get(n.parent_product_id) ?? []), n.id]);
  }
  const salida: GrupoParcial[] = [];
  for (const [padre, lista] of hijos) {
    // Solo hojas (las variantes que tienen variantes se cuentan en su propio grupo).
    const hojas = lista.filter((id) => !hijos.has(id));
    if (hojas.length < 2) continue;
    let incluidas = 0;
    for (const id of hojas) if (decisionEfectiva(id, padreDe, seleccion)) incluidas++;
    const excluidas = hojas.length - incluidas;
    if (incluidas > 0 && excluidas > 0) {
      const p = porId.get(padre);
      salida.push({ id: padre, sku: p?.sku ?? '', nombre: p?.name ?? '', incluidas, excluidas });
    }
  }
  return salida.sort((a, b) => a.nombre.localeCompare(b.nombre));
}
