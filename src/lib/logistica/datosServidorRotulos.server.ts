/**
 * Lo que el rótulo de envío solo puede saber en el servidor (Figma «21 Logística» 3223:15627): el
 * enlace de seguimiento firmado de la tienda para el QR (`/pedido/<n>?t=<token>`; el secreto vive
 * solo aquí) y si el anticipo de la contraentrega está pagado.
 *
 * Una sola implementación para `/api/logistica/envios/rotulos` (impresión desde Logística) y para
 * la guía pública que el chat de atención le manda al comprador (`/g/<token>`). Recibe envíos YA
 * validados de la organización; lee con service role solo sus pedidos web y los dominios de esa
 * organización.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { hostSitio, type DominioDelSitio } from '@/lib/website/hostSitio';
import { urlSeguimiento } from '@/lib/services/orderStatusEmailService';
import type { DatosServidorRotulo } from './rotuloEnvio';

export interface EnvioConPedido {
  id: string;
  source_type: string | null;
  source_id: string | null;
}

export async function datosServidorDeRotulos(
  db: SupabaseClient,
  organizationId: number,
  filas: readonly EnvioConPedido[],
): Promise<Record<string, DatosServidorRotulo>> {
  const rotulos: Record<string, DatosServidorRotulo> = {};
  for (const e of filas) rotulos[e.id] = { seguimiento: null, anticipoPagado: false };
  const pedidosIds = [...new Set(filas.filter((e) => e.source_type === 'web_order' && e.source_id).map((e) => e.source_id as string))];
  if (pedidosIds.length === 0) return rotulos;

  const [pedidosRes, orgRes, dominiosRes] = await Promise.all([
    db.from('web_orders').select('id, order_number, advance_amount, advance_status').eq('organization_id', organizationId).in('id', pedidosIds),
    db.from('organizations').select('subdomain').eq('id', organizationId).maybeSingle(),
    db.from('organization_domains').select('host, domain_type, status, is_primary, is_active').eq('organization_id', organizationId),
  ]);
  if (pedidosRes.error) {
    console.error('[logistica/rotulos] lectura de pedidos falló', { organizationId, message: pedidosRes.error.message });
    return rotulos;
  }
  const host = hostSitio((dominiosRes.data ?? []) as DominioDelSitio[], (orgRes.data as { subdomain?: string | null } | null)?.subdomain ?? null);
  const pedidos = new Map(
    ((pedidosRes.data ?? []) as { id: string; order_number: string | null; advance_amount: number | string | null; advance_status: string | null }[]).map((p) => [p.id, p]),
  );
  for (const e of filas) {
    const p = e.source_id ? pedidos.get(e.source_id) : undefined;
    if (!p) continue;
    rotulos[e.id] = {
      seguimiento: p.order_number ? urlSeguimiento({ id: organizationId, host }, { id: p.id, order_number: p.order_number }) : null,
      anticipoPagado: p.advance_status === 'paid' && Number(p.advance_amount) > 0,
    };
  }
  return rotulos;
}
