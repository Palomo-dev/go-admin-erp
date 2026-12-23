/** Búsqueda en Mercado Pago para «Verificar pago», con base y `fetch` falsos. Datos ficticios. */
import type { SupabaseClient } from '@supabase/supabase-js';
import { buscarPagosDelLink, tokenParaBuscar } from '../buscarPagosLink.server';
import { crearBaseFalsa } from '@/lib/services/integrations/conexiones/__tests__/baseFalsa';

const ORG = 7;
const TOKEN = 'APP_USR-prueba-1234567';
const PEDIDO = { id: 'o-1', total: 50000, abonado: 0, creadoEn: '2026-12-23T14:00:00Z' };

function base(conector: 'mp_link' | 'mp_checkout' | null, usadas: Record<string, { organization_id: number; order_number: string }> = {}): SupabaseClient {
  const b = crearBaseFalsa({
    organization_currencies: [{ organization_id: ORG, currency_code: 'COP', is_base: true }],
    integration_connectors: [{ id: 'c-link', code: 'mp_link' }, { id: 'c-cred', code: 'mp_checkout' }],
    integration_connections: conector ? [{ id: 'x-1', organization_id: ORG, connector_id: conector === 'mp_link' ? 'c-link' : 'c-cred', environment: 'production', status: 'connected' }] : [],
    integration_credentials: conector
      ? [{ id: 'k-1', connection_id: 'x-1', credential_type: 'api_key', purpose: 'access_token', status: 'active', secret_ref: TOKEN }]
      : [],
  });
  return Object.assign({}, b.db, {
    rpc: async (_: string, a: { p_operacion: string }) => ({ data: usadas[a.p_operacion] ? [usadas[a.p_operacion]] : [], error: null }),
  }) as unknown as SupabaseClient;
}

const responde = (status: number, json: unknown) => jest.fn(async () => ({ ok: status < 300, status, json: async () => json }) as Response);
const pago = (id: number, valor: number) => ({ id, status: 'approved', transaction_amount: valor, currency_id: 'COP', collector_id: 1234567, date_approved: '2026-12-23T15:00:00Z' });

it('sin Access Token no pregunta: se confirma a mano', async () => {
  const f = responde(200, {});
  const r = await buscarPagosDelLink(base(null), ORG, PEDIDO, null, f as never);
  expect(r).toMatchObject({ conToken: false, sinRespuesta: false, pagos: [], saldo: 50000 });
  expect(f).not.toHaveBeenCalled();
});

it.each(['mp_link', 'mp_checkout'] as const)('usa el token de la conexión %s', async (c) => {
  expect(await tokenParaBuscar(base(c), ORG)).toBe(TOKEN);
  expect(await tokenParaBuscar(base(c), ORG + 1)).toBeNull();
});

it('marca el usado (con el pedido solo si es de la misma organización) y propone el exacto', async () => {
  const f = responde(200, { results: [pago(100000001, 50000), pago(100000002, 50000), pago(100000003, 50000)] });
  const db = base('mp_link', { '100000002': { organization_id: ORG, order_number: 'WO-9' }, '100000003': { organization_id: 99, order_number: 'WO-AJENO' } });
  const r = await buscarPagosDelLink(db, ORG, PEDIDO, null, f as never);
  const por = Object.fromEntries(r.pagos.map((p) => [p.operacion, p]));
  expect(por['100000001'].calce).toBe('exacto');
  expect(por['100000002']).toMatchObject({ calce: 'usado', usadoEn: 'WO-9' });
  expect(por['100000003']).toMatchObject({ calce: 'usado', usadoEn: null });
  expect(JSON.stringify(r)).not.toContain(TOKEN);
});

it('por número: 404 es «no aparece»; 401 o 500 es «no respondió»', async () => {
  expect(await buscarPagosDelLink(base('mp_link'), ORG, PEDIDO, '100000001', responde(404, {}) as never)).toMatchObject({ sinRespuesta: false, pagos: [] });
  expect(await buscarPagosDelLink(base('mp_link'), ORG, PEDIDO, '100000001', responde(401, {}) as never)).toMatchObject({ sinRespuesta: true, pagos: [] });
});

it('con un abono previo compara contra lo que falta', async () => {
  const r = await buscarPagosDelLink(base('mp_link'), ORG, { ...PEDIDO, abonado: 20000 }, '100000001', responde(200, pago(100000001, 30000)) as never);
  expect(r).toMatchObject({ saldo: 30000, pagos: [{ calce: 'exacto' }] });
});
