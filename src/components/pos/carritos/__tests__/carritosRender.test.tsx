/**
 * @jest-environment jsdom
 *
 * Ventas › Carritos (Figma 3353:212911): render en es, en, fr y pt con el proveedor real de
 * next-intl (una clave que falte rompe la prueba) y `fetch` simulado. Sin red.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderConIdioma, type IdiomaPrueba } from '@/test-utils/renderConIdioma';
import { DEFAULT_TIMEZONE, todayInTz } from '@/lib/utils/dateCore';
import { formatDateInTz, formatTimeInTz, toPlainDate } from '@/lib/utils/dateDisplay';
import es from '../../../../../messages/es.json';
import en from '../../../../../messages/en.json';
import fr from '../../../../../messages/fr.json';
import pt from '../../../../../messages/pt.json';
import { CarritosPage } from '../CarritosPage';
import { CATALOGO_NAV } from '@/lib/navigation/catalog';
import { ShoppingBasket } from 'lucide-react';

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => '/app/pos/carritos' }));
jest.mock('@/lib/context/BranchContext', () => ({
  useBranch: () => ({ branches: [{ id: 21, name: 'Sede Centro' }], branchFilter: 21, isLoading: false }),
}));
jest.mock('@/lib/hooks/useOrgCurrency', () => ({ useMonedaOrganizacion: () => ({ formatear: (v: number) => `$${Number(v)}` }) }));
jest.mock('@/lib/hooks/useOrganization', () => ({ useOrganization: () => ({ organization: { id: 333, name: 'Tienda de prueba' } }) }));
jest.mock('@/lib/context/OrganizationTimezoneContext', () => ({
  useOrgTimezone: () => ({ timezone: DEFAULT_TIMEZONE }),
  useFormatDate: () => ({
    timezone: DEFAULT_TIMEZONE,
    formatTime: (v: string) => formatTimeInTz(v, DEFAULT_TIMEZONE),
    formatDate: (v: string) => formatDateInTz(v, DEFAULT_TIMEZONE),
    toDate: (d: Date) => toPlainDate(d, DEFAULT_TIMEZONE),
    getToday: () => todayInTz(DEFAULT_TIMEZONE),
  }),
}));
jest.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));

const IDIOMAS: IdiomaPrueba[] = ['es', 'en', 'fr', 'pt'];
const MENSAJES = { es, en, fr, pt } as const;
// «En vivo ahora»: movimiento en los últimos 5 minutos, el mismo criterio de Inicio.
const ACTIVOS: Record<IdiomaPrueba, string> = { es: '7 carritos en vivo ahora', en: '7 carts live now', fr: '7 paniers en direct', pt: '7 carrinhos ao vivo agora' };
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const LISTA = {
  total: 2,
  activos: 7,
  pagina: 1,
  porPagina: 25,
  tienda: { activa: true, url: 'https://tienda.example.co', sedes: [{ id: 21, nombre: 'Sede Centro' }], hayCarritos: true },
  filas: [
    {
      id: '11111111-1111-4111-8111-111111111111', actualizado: hace(2), creado: hace(9), estado: 'activo', paso: 'pago', productos: 3, total: 189900,
      lineas: 3, miniaturas: [{ nombre: 'Tenis', imagen: null }], sucursalId: 21, pedidoId: null, pedidoNumero: null, recuperadoEn: null, abandonadoEn: null, contacto: null,
    },
    {
      id: '22222222-2222-4222-8222-222222222222', actualizado: hace(120), creado: hace(200), estado: 'recuperado', paso: 'datos', productos: 5, total: 420300,
      lineas: 5, miniaturas: [{ nombre: 'Botas', imagen: null }, { nombre: 'Morral', imagen: null }, { nombre: 'Medias', imagen: null }],
      sucursalId: 21, pedidoId: 'wo-1', pedidoNumero: 'WO-000123', recuperadoEn: hace(100), abandonadoEn: hace(150),
      contacto: { nombre: 'Sara Quintero', celularOculto: '318 ••• •• 07', tieneCelular: true, tieneCorreo: true },
    },
  ],
};

const DETALLE = {
  id: '22222222-2222-4222-8222-222222222222', estado: 'recuperado', paso: 'datos', creado: hace(200), actualizado: hace(100), ultimoMovimiento: hace(210),
  lineas: [{ productId: 1, nombre: 'Botas', cantidad: 1, precio: 189900, imagen: null }], productos: 1, total: 189900, sucursalId: 21,
  pedido: { id: 'wo-1', numero: 'WO-000123' }, recuperadoEn: hace(100),
  contacto: { nombre: 'Sara Quintero', celularOculto: '318 ••• •• 07', tieneCelular: true, correoOculto: 's•••••@correo.com' },
  recorrido: [
    { tipo: 'entro', en: hace(205), destacado: false, fuente: 'google' },
    { tipo: 'abandono', en: hace(150), destacado: true },
    { tipo: 'compro', en: hace(100), destacado: true, pedido: 'WO-000123' },
  ],
  visita: { dispositivo: 'computador', sistema: 'windows', ciudad: 'Bogotá', fuente: 'google' },
  recordatorio: { estado: 'enviado', enviadoEn: hace(140), segundoEn: null, clicEn: hace(110), saleEn: null, desde: 8, hasta: 20, motivo: null, correoOculto: 's•••••@correo.com' },
};

let urls: string[];
beforeEach(() => {
  urls = [];
  global.fetch = jest.fn(async (url: string) => {
    urls.push(String(url));
    const cuerpo = String(url).includes('/api/pos/carritos/2222') ? DETALLE : LISTA;
    return { ok: true, status: 200, json: async () => cuerpo } as Response;
  }) as unknown as typeof fetch;
});

describe('Ventas › Carritos', () => {
  it('está en el menú de Ventas, grupo «Vender», con ShoppingBasket', () => {
    const ventas = CATALOGO_NAV.find((m) => m.codigo === 'pos');
    const pagina = ventas?.paginas.find((p) => p.href === '/app/pos/carritos');
    expect(pagina).toMatchObject({ nombre: 'Carritos', grupo: 'Vender' });
    expect(pagina?.icono).toBe(ShoppingBasket);
  });

  it.each(IDIOMAS)('%s: lista con «en vivo ahora», celular enmascarado, «+N» y hoja del recuperado', async (idioma) => {
    const t = MENSAJES[idioma].carritosVentas;
    renderConIdioma(<CarritosPage />, { idioma });
    await screen.findAllByText('318 ••• •• 07');
    expect(urls[0]).toContain('tienda=1');
    expect(urls[0]).not.toContain('sucursal=');
    expect(screen.getByText(ACTIVOS[idioma])).toBeTruthy();
    expect(screen.getAllByText('+2').length).toBeGreaterThan(0);
    expect(screen.getAllByText('WO-000123').length).toBeGreaterThan(0);
    // Solo la fila con contacto tiene «WhatsApp» (la tabla y la tarjeta móvil están en el DOM).
    const whatsapp = screen.getAllByRole('button', { name: /WhatsApp/ });
    expect(whatsapp.length).toBeGreaterThan(0);
    for (const b of whatsapp) expect(b.getAttribute('aria-label')).toBe(t.whatsappDe.replace('{nombre}', 'Sara Quintero'));
    expect(screen.getAllByText(t.anonimo).length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByText('Sara Quintero')[0]);
    const hoja = await screen.findByRole('dialog');
    await waitFor(() => expect(within(hoja).getByText(t.hoja.recorrido)).toBeTruthy());
    expect(within(hoja).getByText(t.hoja.verPedido)).toBeTruthy();
    expect(within(hoja).getByText(t.hoja.escribirWhatsapp)).toBeTruthy();
  });

  it('sin tienda web activa: invita a Sitio web y no muestra la lista', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ ...LISTA, total: 0, filas: [], activos: 0, tienda: { activa: false, url: null, sedes: [], hayCarritos: false } }) })) as unknown as typeof fetch;
    renderConIdioma(<CarritosPage />);
    expect(await screen.findByText(es.carritosVentas.sinTienda.titulo)).toBeTruthy();
    expect(screen.queryByPlaceholderText(es.carritosVentas.buscar.placeholder)).toBeNull();
  });
});
