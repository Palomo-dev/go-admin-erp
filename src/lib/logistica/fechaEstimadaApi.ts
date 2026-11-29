/**
 * Cliente (navegador) de `/api/logistica/envios/fecha-estimada`: la fecha estimada de entrega
 * contada desde el despacho. Nunca lanza: si la ruta falla, el envío sigue con la fecha que tenía
 * y el despacho no se detiene. En el servidor (sin `window`) no hace nada.
 */
import { getOrganizationId } from '@/lib/hooks/useOrganization';

const RUTA = '/api/logistica/envios/fecha-estimada';

function cabeceras(json: boolean): Record<string, string> {
  const h: Record<string, string> = {};
  if (json) h['Content-Type'] = 'application/json';
  const org = Number(getOrganizationId()) || null;
  if (org) h['x-organization-id'] = String(org);
  return h;
}

export interface SincronizarFecha {
  envios?: readonly string[];
  pedidos?: readonly string[];
  momento: 'asignar' | 'despacho';
  /** La hoja «Asignar» mandó una fecha cambiada a mano. */
  manual?: boolean;
}

/** Recalcula y deja envío y pedido con la misma fecha. Devuelve si la ruta respondió bien. */
export async function sincronizarFechaEstimada(cuerpo: SincronizarFecha): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (!cuerpo.envios?.length && !cuerpo.pedidos?.length) return false;
  try {
    const r = await fetch(RUTA, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: cabeceras(true), body: JSON.stringify(cuerpo) });
    if (!r.ok) console.warn('[fechaEstimada] sin recalcular', { estado: r.status });
    return r.ok;
  } catch (err) {
    console.warn('[fechaEstimada] sin recalcular', err);
    return false;
  }
}

/** Vista previa para la hoja «Asignar»: día calculado por envío (`YYYY-MM-DD`) o null. */
export async function previaFechasEstimadas(envioIds: readonly string[]): Promise<Record<string, string | null>> {
  if (typeof window === 'undefined' || envioIds.length === 0) return {};
  try {
    const r = await fetch(`${RUTA}?envios=${encodeURIComponent(envioIds.join(','))}`, { credentials: 'same-origin', cache: 'no-store', headers: cabeceras(false) });
    if (!r.ok) return {};
    const cuerpo = (await r.json()) as { fechas?: Record<string, string | null> };
    return cuerpo.fechas ?? {};
  } catch {
    return {};
  }
}

/**
 * Valor inicial del campo «Fecha estimada de entrega» de la hoja: si todos los envíos dan el mismo
 * día, ese; si no, el más lejano (nunca prometer antes de lo que da la cuenta). Puro.
 */
export function fechaInicialHoja(fechas: Readonly<Record<string, string | null>>, ids: readonly string[]): string {
  const dias = ids.map((id) => fechas[id]).filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d));
  const orden = [...dias].sort();
  return orden.length ? orden[orden.length - 1] : '';
}
