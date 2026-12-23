/** Conectar «Mercado Pago con link»: convive con las credenciales y no exige llaves. Datos ficticios. */
import { crearBaseFalsa, type Fila } from './baseFalsa';
import { guardarMercadoPagoLink } from '../conexiones.server';

const ORG = 7;
const ACTOR = { organizationId: ORG, userId: 'u-1' };
const LINK = 'https://link.mercadopago.com.co/tiendaejemplo';
const TOKEN = 'APP_USR-prueba-ficticia-1234567';
const base = (extra: Record<string, Fila[]> = {}) =>
  crearBaseFalsa({
    integration_providers: [{ id: 'p-mp', code: 'mercadopago', name: 'Mercado Pago', category: 'payments', is_active: true }],
    integration_connectors: [
      { id: 'c-link', code: 'mp_link', name: 'Mercado Pago (link)', provider_id: 'p-mp', is_active: true },
      { id: 'c-cred', code: 'mp_checkout', name: 'Checkout', provider_id: 'p-mp', is_active: true },
    ],
    payment_methods: [{ code: 'mp_link', name: 'Mercado Pago (link)', is_active: true }, { code: 'mp', name: 'Mercado Pago', is_active: true }],
    ...extra,
  });
const respuesta = (status: number, json: unknown = {}) => ({ ok: status < 300, status, json: async () => json }) as Response;

afterEach(() => jest.restoreAllMocks());

it('sin Access Token: queda conectado, en la tienda y sin llamar a nadie', async () => {
  const b = base();
  const f = jest.spyOn(global, 'fetch').mockResolvedValue(respuesta(500));
  const r = await guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: '  Comercial   Ejemplo ' });
  expect(f).not.toHaveBeenCalled();
  expect(r).toMatchObject({ link: LINK, nombreCobro: 'Comercial Ejemplo', conToken: false, prueba: null });
  expect(b.tablas.integration_connections[0]).toMatchObject({
    organization_id: ORG, connector_id: 'c-link', status: 'connected', settings: { link_pago: LINK, nombre_cobro: 'Comercial Ejemplo' },
  });
  expect(b.tablas.organization_payment_methods).toEqual([
    expect.objectContaining({ organization_id: ORG, payment_method_code: 'mp_link', is_active: true, show_on_website: true, integration_connection_id: r.conexionId }),
  ]);
});

it('con credenciales ya conectadas no toca esa conexión ni su método, y usa su token para buscar', async () => {
  const cred = { id: 'x-cred', organization_id: ORG, connector_id: 'c-cred', environment: 'production', status: 'connected', settings: { a: 1 } };
  const metodo = { id: 5, organization_id: ORG, payment_method_code: 'mp', integration_connection_id: 'x-cred', is_active: true, show_on_website: true, settings: { propio: 1 } };
  const b = base({
    integration_connections: [{ ...cred }],
    integration_credentials: [{ id: 'k', connection_id: 'x-cred', purpose: 'access_token', secret_ref: TOKEN, status: 'active' }],
    organization_payment_methods: [{ ...metodo }],
  });
  const r = await guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: 'Comercial Ejemplo' });
  expect(r.conToken).toBe(true);
  expect(b.tablas.integration_connections[0]).toEqual(cred);
  expect(b.tablas.organization_payment_methods[0]).toEqual(metodo);
  expect(b.tablas.organization_payment_methods).toHaveLength(2);
});

it('un Access Token rechazado no guarda nada', async () => {
  const b = base();
  jest.spyOn(global, 'fetch').mockResolvedValue(respuesta(401));
  const r = await guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: 'Comercial Ejemplo', accessToken: TOKEN });
  expect(r.prueba?.resultado).toBe('rechazada');
  expect(b.tablas.integration_connections ?? []).toHaveLength(0);
  expect(b.tablas.organization_payment_methods ?? []).toHaveLength(0);
});

it('valida el link, el nombre, un segundo link y una conexión de otra organización', async () => {
  const b = base();
  await expect(guardarMercadoPagoLink(b.db, ACTOR, { link: 'https://otro.com/x', nombreCobro: 'A' })).rejects.toMatchObject({ codigo: 'LINK_INVALIDO' });
  await expect(guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: ' ' })).rejects.toMatchObject({ codigo: 'NOMBRE_REQUERIDO' });
  const { conexionId } = await guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: 'A' });
  await expect(guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: 'A' })).rejects.toMatchObject({ status: 409, codigo: 'YA_CONECTADO' });
  await expect(guardarMercadoPagoLink(b.db, { ...ACTOR, organizationId: 8 }, { link: LINK, nombreCobro: 'A', conexionId })).rejects.toMatchObject({ status: 404 });
  await expect(guardarMercadoPagoLink(b.db, ACTOR, { link: LINK, nombreCobro: 'Nuevo', conexionId })).resolves.toMatchObject({ nombreCobro: 'Nuevo' });
  expect(b.tablas.integration_connections).toHaveLength(1);
});
