/**
 * Ubicación de la tienda para el chat de atención (widget, WhatsApp, Instagram, Facebook →
 * `ai-auto-response`), el Laboratorio de IA y el GO Assistant: ciudad y departamento de la
 * organización y de la sede que despacha los pedidos web («¿desde qué ciudad envían?»).
 *
 * SOLO lectura y SIN imports (Deno lo importa con `.ts`; Next y Jest sin extensión). El cargador
 * recibe el cliente de Supabase y filtra SIEMPRE por la organización que recibe. Nada fijo por
 * tienda: si la organización y sus sedes no tienen ciudad, el bloque dice «no configurada» y la
 * IA no inventa (cuando se cargue en el ERP, sale sola).
 *
 * Privacidad: por defecto solo ciudad y departamento. La dirección exacta solo sale cuando la
 * tienda ofrece «Recoger en tienda» (`pickup` en `website_settings.available_delivery_types`) y la
 * sede tiene dirección cargada: es un punto de retiro público.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

export interface SedeUbicacion {
  id: number;
  name?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  address?: string | null;
  is_main?: boolean | null;
  is_web_stock_source?: boolean | null;
  is_active?: boolean | null;
}

export interface OrgUbicacion {
  city?: string | null;
  state?: string | null;
  country?: string | null;
}

// ─── Copia de goadmin-websites `lib/orders/pedidoWeb.ts` (`sedePorDefectoPedido`, 29-nov-2026) ──
// La misma regla está en `pagosYPromosChat.ts`; aquí va otra copia porque los módulos de
// `_shared/ai-chat` no se importan entre sí (Deno exige `.ts`, Next no lo acepta).

/** Sede por defecto de pedidos web: fuente de inventario, si no la principal, si no la primera activa. */
export function sedePorDefectoPedido<T extends { id: number; is_main?: boolean | null; is_web_stock_source?: boolean | null; is_active?: boolean | null }>(
  sedes: T[] | null | undefined,
): T | null {
  const activas = (sedes || []).filter((b) => b.is_active !== false).sort((a, b) => a.id - b.id);
  return activas.find((b) => b.is_web_stock_source) ?? activas.find((b) => b.is_main) ?? activas[0] ?? null;
}

// ─── Fin de la copia ──────────────────────────────────────────────────────────────────────────

function limpio(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** «Medellín, Antioquia» (sin repetir si ciudad y departamento coinciden). null si no hay ciudad. */
export function lugarEnPalabras(l: { city?: string | null; state?: string | null }): string | null {
  const ciudad = limpio(l.city);
  if (!ciudad) return null;
  const depto = limpio(l.state);
  return depto && depto.toLowerCase() !== ciudad.toLowerCase() ? `${ciudad}, ${depto}` : ciudad;
}

export interface SedeChat {
  id: number;
  nombre: string;
  /** «Medellín, Antioquia» o null si la sede no tiene ciudad. */
  lugar: string | null;
  principal: boolean;
}

export interface UbicacionTienda {
  /** Ciudad de la organización; si está vacía, la de la sede de despacho o la principal. */
  ciudadTienda: string | null;
  pais: string | null;
  /** Sede que despacha los pedidos web (regla de `sedeDePedidoWeb` sin outlet ni sede elegida). */
  despacho: SedeChat | null;
  /** Sedes activas (para la lista y para «sale de la sede X» en un pedido). */
  sedes: SedeChat[];
  /** Puntos de retiro con dirección (solo si la tienda ofrece recoger en tienda). */
  puntosRetiro: Array<{ nombre: string; direccion: string; lugar: string | null }>;
}

export function armarUbicacionTienda(
  org: OrgUbicacion | null | undefined,
  sedesCrudas: SedeUbicacion[] | null | undefined,
  opciones: { deliveryTypes?: string[] | null } = {},
): UbicacionTienda {
  const activas = (sedesCrudas || []).filter((s) => s && s.is_active !== false).sort((a, b) => a.id - b.id);
  const sedes: SedeChat[] = activas.map((s) => ({
    id: Number(s.id),
    nombre: limpio(s.name) || `Sede ${s.id}`,
    lugar: lugarEnPalabras(s),
    principal: s.is_main === true,
  }));
  const idDespacho = sedePorDefectoPedido(activas)?.id ?? null;
  const despacho = idDespacho != null ? sedes.find((s) => s.id === Number(idDespacho)) ?? null : null;
  const principal = sedes.find((s) => s.principal) ?? null;
  const ciudadTienda = lugarEnPalabras(org ?? {}) ?? despacho?.lugar ?? principal?.lugar ?? null;
  const pais = limpio(org?.country) ?? limpio(activas.find((s) => s.id === idDespacho)?.country) ?? null;
  const conRetiro = Array.isArray(opciones.deliveryTypes) && opciones.deliveryTypes.includes('pickup');
  const puntosRetiro = conRetiro
    ? activas
        .filter((s) => limpio(s.address))
        .map((s) => ({ nombre: limpio(s.name) || `Sede ${s.id}`, direccion: limpio(s.address) as string, lugar: lugarEnPalabras(s) }))
    : [];
  return { ciudadTienda, pais, despacho, sedes, puntosRetiro };
}

/**
 * Líneas para el bloque `TIENDA:` del prompt ESTABLE (cambian solo cuando cambia la configuración).
 * Siempre traen la ciudad o «no configurada», para que la IA no invente.
 */
export function textoUbicacion(u: UbicacionTienda): string {
  let s = u.ciudadTienda
    ? `- Ciudad de la tienda: ${u.ciudadTienda}${u.pais ? ` (${u.pais})` : ''}\n`
    : '- Ciudad de la tienda: no configurada\n';
  if (u.despacho) {
    s += u.despacho.lugar
      ? `- Despachamos desde: ${u.despacho.lugar} (sede ${u.despacho.nombre})\n`
      : `- Despachamos desde: sede ${u.despacho.nombre} (ciudad de la sede no configurada)\n`;
  } else if (!u.ciudadTienda) {
    s += '- Despachamos desde: no configurada\n';
  }
  if (u.sedes.length > 1) {
    const lista = u.sedes.map((x) => `${x.lugar ?? 'ciudad no configurada'} (${x.nombre}${x.principal ? ', principal' : ''})`);
    s += `- Sedes: ${lista.join('; ')}\n`;
  }
  for (const p of u.puntosRetiro) {
    s += `- Punto de retiro: ${p.nombre}, ${p.direccion}${p.lugar ? `, ${p.lugar}` : ''}\n`;
  }
  return s;
}

/** «sede Sucursal 538 (Medellín, Antioquia)» para un pedido ya creado; null si la sede no es de la org. */
export function sedeDelPedido(u: Pick<UbicacionTienda, 'sedes'> | null | undefined, branchId: number | string | null | undefined): string | null {
  if (!u || branchId === null || branchId === undefined || branchId === '') return null;
  const s = u.sedes.find((x) => x.id === Number(branchId));
  if (!s) return null;
  return `sede ${s.nombre}${s.lugar ? ` (${s.lugar})` : ' (ciudad no configurada)'}`;
}

/**
 * Lee la ubicación de la organización y sus sedes activas. Si falla, `null`: el prompt sale sin
 * estas líneas (como antes) y queda `console.error`.
 */
export async function cargarUbicacionTienda(
  supabase: ClienteDatos,
  organizationId: number,
  opciones: { deliveryTypes?: string[] | null } = {},
): Promise<UbicacionTienda | null> {
  try {
    const [org, sedes] = await Promise.all([
      supabase.from('organizations').select('city, state, country').eq('id', organizationId).maybeSingle(),
      supabase
        .from('branches')
        .select('id, name, city, state, country, address, is_main, is_web_stock_source, is_active')
        .eq('organization_id', organizationId)
        .eq('is_active', true),
    ]);
    if (org?.error) throw org.error;
    if (sedes?.error) throw sedes.error;
    return armarUbicacionTienda(org?.data ?? null, (sedes?.data ?? []) as SedeUbicacion[], opciones);
  } catch (e) {
    console.error('No se pudo leer la ubicación de la tienda:', e);
    return null;
  }
}
