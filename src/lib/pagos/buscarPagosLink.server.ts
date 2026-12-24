/**
 * Pagos que llegaron a la cuenta de Mercado Pago de la tienda, para «Verificar pago» de un pedido
 * pagado con link. Solo LEE (`/v1/payments/search` y `/v1/payments/{id}`): quien confirma es la
 * persona, con `fn_web_order_pago_link_verificar`.
 * Recibe un cliente service role y la organización YA validada por la sesión. El Access Token no
 * sale de aquí, y del pago solo se devuelven número, valor, fecha y medio (nada del pagador).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolverSecretos } from '@/lib/services/integrations/conexiones/secretosConexion';
import { resolveOrgCurrency } from '@/lib/services/monedaOrganizacion';
import {
  METODO_PAGO_LINK,
  cuentaDeToken,
  numeroOperacion,
  ordenarParaVerificar,
  pagoParaVerificar,
  puedeSerDelLink,
  type PagoMercadoPago,
  type RespuestaPagosLink,
} from './pagoLinkMercadoPago';

const API = 'https://api.mercadopago.com/v1/payments';
const POR_PAGINA = 50;
const MAX_PAGINAS = 3;
const MAX_PAGOS = 30;
const ESPERA_MS = 8000;

type Fetch = typeof fetch;

/** Token de la conexión del link o, si no tiene, el de la conexión con credenciales. */
export async function tokenParaBuscar(db: SupabaseClient, organizationId: number): Promise<string | null> {
  const { data: cons, error: errCons } = await db.from('integration_connectors').select('id, code').in('code', [METODO_PAGO_LINK, 'mp_checkout']);
  if (errCons) throw new Error(`integration_connectors: ${errCons.message}`);
  const codigos = new Map(((cons ?? []) as { id: string; code: string }[]).map((c) => [c.id, c.code]));
  if (codigos.size === 0) return null;
  const { data, error } = await db
    .from('integration_connections')
    .select('id, connector_id')
    .eq('organization_id', organizationId)
    .eq('environment', 'production')
    .in('connector_id', [...codigos.keys()])
    .in('status', ['connected', 'active', 'error'])
    .order('created_at', { ascending: true });
  if (error) throw new Error(`integration_connections: ${error.message}`);
  const esLink = (c: { connector_id: string }) => Number(codigos.get(c.connector_id) === METODO_PAGO_LINK);
  const lista = ((data ?? []) as { id: string; connector_id: string }[]).sort((a, b) => esLink(b) - esLink(a));
  for (const c of lista) {
    const { data: filas } = await db
      .from('integration_credentials')
      .select('purpose, secret_ref')
      .eq('connection_id', c.id)
      .eq('purpose', 'access_token')
      .eq('status', 'active');
    const token = (await resolverSecretos(db, c.id, (filas ?? []) as { purpose: string; secret_ref: string }[])).access_token?.trim();
    if (token) return token;
  }
  return null;
}

async function pedir(url: string, token: string, fetchImpl: Fetch): Promise<{ ok: boolean; status: number; json: unknown }> {
  try {
    const r = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(ESPERA_MS) });
    return { ok: r.ok, status: r.status, json: await r.json().catch(() => null) };
  } catch {
    return { ok: false, status: 0, json: null };
  }
}

export interface PedidoPorVerificar {
  id: string;
  total: number;
  abonado: number;
  creadoEn: string;
}

export async function buscarPagosDelLink(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoPorVerificar,
  operacion: string | null,
  fetchImpl: Fetch = fetch,
): Promise<RespuestaPagosLink> {
  const saldo = Math.max(pedido.total - pedido.abonado, 0);
  const base = { total: pedido.total, abonado: pedido.abonado, saldo };
  const token = await tokenParaBuscar(db, organizationId);
  if (!token) return { ...base, conToken: false, sinRespuesta: false, pagos: [] };

  const encontrados: PagoMercadoPago[] = [];
  let sinRespuesta = false;
  if (operacion) {
    const r = await pedir(`${API}/${operacion}`, token, fetchImpl);
    if (r.ok && r.json) encontrados.push(r.json as PagoMercadoPago);
    else sinRespuesta = r.status !== 404;
  } else {
    for (let pagina = 0; pagina < MAX_PAGINAS; pagina += 1) {
      const q = new URLSearchParams({
        status: 'approved',
        range: 'date_created',
        begin_date: new Date(pedido.creadoEn).toISOString(),
        end_date: 'NOW',
        sort: 'date_created',
        criteria: 'desc',
        limit: String(POR_PAGINA),
        offset: String(pagina * POR_PAGINA),
      });
      const r = await pedir(`${API}/search?${q}`, token, fetchImpl);
      if (!r.ok) {
        sinRespuesta = true;
        break;
      }
      const filas = (r.json as { results?: PagoMercadoPago[] } | null)?.results ?? [];
      encontrados.push(...filas);
      if (filas.length < POR_PAGINA) break;
    }
  }

  const cuenta = cuentaDeToken(token);
  const moneda = (await resolveOrgCurrency(db, organizationId)).code;
  const vistos = new Set<string>();
  const candidatos = encontrados
    .filter((p) => {
      const id = numeroOperacion(p.id);
      if (!id || vistos.has(id) || !puedeSerDelLink(p, cuenta, moneda)) return false;
      vistos.add(id);
      return true;
    })
    // Más pagos de los que caben: primero los de valor más parecido al que falta.
    .sort((a, b) => Math.abs(Number(a.transaction_amount) - saldo) - Math.abs(Number(b.transaction_amount) - saldo))
    .slice(0, MAX_PAGOS);

  const pagos = await Promise.all(
    candidatos.map(async (p) => {
      const { data, error } = await db.rpc('fn_mp_operacion_usada', { p_operacion: String(p.id) });
      if (error) throw new Error(`fn_mp_operacion_usada: ${error.message}`);
      const uso = (Array.isArray(data) ? data[0] : data) as { organization_id?: number; order_number?: string | null } | null | undefined;
      return pagoParaVerificar(p, saldo, {
        usado: !!uso,
        pedido: uso && Number(uso.organization_id) === organizationId ? uso.order_number ?? null : null,
      });
    }),
  );
  return { ...base, conToken: true, sinRespuesta, pagos: ordenarParaVerificar(pagos) };
}
