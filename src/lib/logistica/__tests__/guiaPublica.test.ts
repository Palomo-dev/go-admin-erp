/**
 * Guía pública del chat (`/g/<token>`): sin token válido no se lee nada; con token, todo se lee
 * con la organización del token y sale la MISMA plantilla de Logística (sin productos ni TRK).
 */
const consultas: Array<{ tabla: string; filtros: Array<[string, unknown]> }> = [];
const envioFila = {
  id: '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0',
  shipment_number: 'DEL-HP-0001',
  tracking_number: 'TRK123456',
  source_type: 'web_order',
  source_id: 'p1',
  fulfillment_mode: 'own',
  delivery_address: 'Cra 45 #12-34',
  delivery_city: 'Medellín',
  delivery_contact_name: 'Ana Gómez',
  package_count: 1,
  cod_amount: 50000,
  cod_status: 'pending',
  currency: 'COP',
  metadata: { web_order_number: 'HP-0001' },
  organization: { name: 'Tienda de prueba', logo_url: null, phone: null },
};

jest.mock('@/lib/supabase/server-service', () => ({
  getServiceClient: () => ({
    rpc: async () => ({ data: null, error: null }),
    from(tabla: string) {
      const registro = { tabla, filtros: [] as Array<[string, unknown]> };
      consultas.push(registro);
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'in', 'order', 'limit']) q[op] = () => q;
      q.eq = (c: string, v: unknown) => { registro.filtros.push([c, v]); return q; };
      q.maybeSingle = async () => ({ data: tabla === 'shipments' ? { status: 'out_for_delivery' } : null, error: null });
      return q;
    },
  }),
}));
jest.mock('@/lib/services/logistica/despachoService', () => ({
  enviosParaGuias: jest.fn(async (_db: unknown, org: number) => (org === 358 ? [envioFila] : [])),
}));
jest.mock('@/lib/logistica/datosServidorRotulos.server', () => ({
  datosServidorDeRotulos: jest.fn(async () => ({ [envioFila.id]: { seguimiento: 'https://tienda.test/pedido/HP-0001?t=x', anticipoPagado: false } })),
}));
jest.mock('@/lib/services/organizationTimezoneService', () => ({ getOrganizationTimezone: async () => 'America/Bogota' }));
jest.mock('@/lib/services/monedaOrganizacion', () => ({
  resolverContextoMoneda: async () => ({ code: 'COP', decimals: 0, locale: 'es-CO' }),
}));

import { cargarGuiaPublica } from '../guiaPublica.server';
import { enviosParaGuias } from '@/lib/services/logistica/despachoService';
import { firmarEnlaceGuia } from '../../../../supabase/functions/_shared/ai-chat/guiaEnvioChat';

const SECRETO = 'secreto-de-prueba-de-32-caracteres!!';

beforeAll(() => {
  process.env.AI_INTERNAL_SECRET = SECRETO;
});

beforeEach(() => {
  consultas.length = 0;
  (enviosParaGuias as jest.Mock).mockClear();
});

test('token inválido o vencido → null sin leer envíos', async () => {
  await expect(cargarGuiaPublica('basura')).resolves.toBeNull();
  const vencido = await firmarEnlaceGuia(SECRETO, { organizationId: 358, envioId: envioFila.id, expira: Math.floor(Date.now() / 1000) - 10 });
  await expect(cargarGuiaPublica(vencido)).resolves.toBeNull();
  expect(enviosParaGuias).not.toHaveBeenCalled();
  expect(consultas).toHaveLength(0);
});

test('token válido → la guía de Logística, leída con la organización del token', async () => {
  const token = await firmarEnlaceGuia(SECRETO, { organizationId: 358, envioId: envioFila.id, expira: Math.floor(Date.now() / 1000) + 3600 });
  const g = await cargarGuiaPublica(token);
  expect(g).not.toBeNull();
  expect(g!.guia).toBe('DEL-HP-0001');
  expect(g!.tienda).toBe('Tienda de prueba');
  expect(g!.rotulos).toHaveLength(1);
  const r = g!.rotulos[0];
  expect(r.guideNumber).toBe('DEL-HP-0001');
  expect(r.qrData).toBe('https://tienda.test/pedido/HP-0001?t=x');
  expect(JSON.stringify(r)).not.toContain('TRK123456');
  expect(r.charge.kind).toBe('collect');
  expect(enviosParaGuias).toHaveBeenCalledWith(expect.anything(), 358, [envioFila.id]);
  expect(consultas[0].filtros).toContainEqual(['organization_id', 358]);
});

test('el mismo envío firmado para otra organización no devuelve nada', async () => {
  const token = await firmarEnlaceGuia(SECRETO, { organizationId: 999, envioId: envioFila.id, expira: Math.floor(Date.now() / 1000) + 3600 });
  await expect(cargarGuiaPublica(token)).resolves.toBeNull();
});
