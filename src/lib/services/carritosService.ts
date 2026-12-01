/**
 * Carritos de la tienda (`carts`, migración 20261130220000): lectura paginada para la futura
 * página «Ventas › Carritos» (debajo de Pedidos online; su diseño se aprueba en Figma antes de
 * hacerla). Aquí solo la lectura: la tienda escribe por su servidor (`fn_guardar_carrito_web`).
 *
 * - Cliente con la sesión del usuario: RLS por pertenencia a la organización (`carts_miembros`).
 * - Índice (organization_id, updated_at desc): la página trae `porPagina` filas ordenadas por el
 *   último movimiento, con el total para paginar.
 * - El contacto (correo, celular, nombre) solo viene si la persona marcó «Recuérdame mi carrito»;
 *   la base no lo guarda de otro modo (CHECK `carts_contacto_solo_con_consentimiento`).
 *
 * Estado de cada fila (puro, `estadoCarrito`): recuperado (salió un pedido), activo (movimiento en
 * los últimos `MINUTOS_ACTIVO`) o abandonado.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const PASOS_CARRITO = ['carrito', 'datos', 'entrega', 'pago'] as const;
export type PasoCarrito = (typeof PASOS_CARRITO)[number];
export type EstadoCarrito = 'activo' | 'abandonado' | 'recuperado';
export type FiltroCarritos = 'todos' | EstadoCarrito;

/** Un carrito sin movimiento en 30 minutos se cuenta como abandonado. */
export const MINUTOS_ACTIVO = 30;
export const POR_PAGINA_CARRITOS = 25;

export interface LineaCarrito {
  productId: number;
  nombre: string;
  cantidad: number;
  precio: number;
}

export interface FilaCarrito {
  id: string;
  /** Último movimiento (timestamptz; se pinta con la zona de la organización). */
  actualizado: string;
  creado: string;
  estado: EstadoCarrito;
  paso: PasoCarrito | null;
  productos: number;
  total: number;
  lineas: LineaCarrito[];
  sucursalId: number | null;
  pedidoId: string | null;
  recuperadoEn: string | null;
  /** Solo con «Recuérdame mi carrito» marcada. */
  contacto: { correo: string | null; celular: string | null; nombre: string | null } | null;
  recordatorioEnviado: string | null;
  sesionAnalitica: string | null;
}

export interface PaginaCarritos {
  filas: FilaCarrito[];
  total: number;
  pagina: number;
  porPagina: number;
}

/** Puro. */
export function estadoCarrito(fila: { recovered_order_id?: string | null; updated_at: string }, ahora: Date = new Date()): EstadoCarrito {
  if (fila.recovered_order_id) return 'recuperado';
  const t = Date.parse(fila.updated_at);
  return Number.isFinite(t) && ahora.getTime() - t <= MINUTOS_ACTIVO * 60_000 ? 'activo' : 'abandonado';
}

function lineasDe(cartData: unknown): LineaCarrito[] {
  const items = cartData && typeof cartData === 'object' ? (cartData as { items?: unknown }).items : null;
  if (!Array.isArray(items)) return [];
  return items.flatMap((i) => {
    if (!i || typeof i !== 'object') return [];
    const r = i as Record<string, unknown>;
    const productId = Number(r.productId ?? r.id);
    const cantidad = Number(r.quantity);
    const precio = Number(r.price);
    if (!Number.isFinite(productId) || !Number.isFinite(cantidad) || !Number.isFinite(precio)) return [];
    return [{ productId, nombre: typeof r.name === 'string' ? r.name : '', cantidad, precio }];
  });
}

const COLUMNAS =
  'id, branch_id, step, item_count, total, cart_data, updated_at, created_at, recovered_order_id, recovered_at, contact_email, contact_phone, contact_name, reminder_consent_at, reminder_sent_at, session_id';

/**
 * Carritos de la organización, del más reciente al más viejo. `estado` filtra en la base:
 * recuperado = con pedido; activo = sin pedido y movimiento en los últimos 30 min; abandonado = el
 * resto. `desde`/`hasta` (ISO) acotan el último movimiento. `sucursalId` opcional.
 */
export async function listarCarritos(
  db: SupabaseClient,
  organizationId: number,
  opciones: { estado?: FiltroCarritos; pagina?: number; porPagina?: number; desde?: string | null; hasta?: string | null; sucursalId?: number | null; ahora?: Date } = {},
): Promise<PaginaCarritos> {
  const porPagina = Math.min(Math.max(Math.trunc(opciones.porPagina ?? POR_PAGINA_CARRITOS), 1), 100);
  const pagina = Math.max(Math.trunc(opciones.pagina ?? 1), 1);
  const ahora = opciones.ahora ?? new Date();
  const corte = new Date(ahora.getTime() - MINUTOS_ACTIVO * 60_000).toISOString();

  let q = db
    .from('carts')
    .select(COLUMNAS, { count: 'exact' })
    .eq('organization_id', organizationId)
    .eq('source', 'website')
    .order('updated_at', { ascending: false })
    .range((pagina - 1) * porPagina, pagina * porPagina - 1);
  if (opciones.estado === 'recuperado') q = q.not('recovered_order_id', 'is', null);
  if (opciones.estado === 'activo') q = q.is('recovered_order_id', null).gte('updated_at', corte);
  if (opciones.estado === 'abandonado') q = q.is('recovered_order_id', null).lt('updated_at', corte);
  if (opciones.desde) q = q.gte('updated_at', opciones.desde);
  if (opciones.hasta) q = q.lte('updated_at', opciones.hasta);
  if (opciones.sucursalId) q = q.eq('branch_id', opciones.sucursalId);

  const { data, error, count } = await q;
  if (error) throw error;
  const filas = ((data ?? []) as Record<string, any>[]).map((c): FilaCarrito => ({
    id: String(c.id),
    actualizado: String(c.updated_at),
    creado: String(c.created_at),
    estado: estadoCarrito({ recovered_order_id: c.recovered_order_id, updated_at: String(c.updated_at) }, ahora),
    paso: (PASOS_CARRITO as readonly string[]).includes(c.step) ? (c.step as PasoCarrito) : null,
    productos: Number(c.item_count ?? 0),
    total: Number(c.total ?? 0),
    lineas: lineasDe(c.cart_data),
    sucursalId: c.branch_id ?? null,
    pedidoId: c.recovered_order_id ?? null,
    recuperadoEn: c.recovered_at ?? null,
    contacto: c.reminder_consent_at ? { correo: c.contact_email ?? null, celular: c.contact_phone ?? null, nombre: c.contact_name ?? null } : null,
    recordatorioEnviado: c.reminder_sent_at ?? null,
    sesionAnalitica: c.session_id ?? null,
  }));
  return { filas, total: count ?? filas.length, pagina, porPagina };
}
