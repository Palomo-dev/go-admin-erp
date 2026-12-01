import {
  enmascararCelular,
  enmascararCorreo,
  estadoCarrito,
  filaParaNavegador,
  fuenteDeVisita,
  dispositivoDe,
  listarCarritos,
  MINUTOS_ACTIVO,
  numeroInternacional,
  numeroPaso,
  pasoDeLista,
  recordatorioCarrito,
  recorridoCarrito,
} from '../carritosService';
import { opcionesDeQuery } from '@/lib/pos/carritos/carritosServidor';

jest.mock('@/lib/organizacion/accesoModulo.server', () => ({ resolverAccesoModulo: jest.fn() }));
jest.mock('@/lib/website/urlPublicaOrg.server', () => ({ urlPublicaOrg: jest.fn() }));

const AHORA = new Date('2026-11-30T20:00:00Z');
const hace = (min: number) => new Date(AHORA.getTime() - min * 60_000).toISOString();

function clienteRpc(respuesta: unknown) {
  const llamadas: [string, Record<string, unknown>][] = [];
  const db = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      llamadas.push([fn, args]);
      return Promise.resolve({ data: respuesta, error: null });
    },
  };
  return { db: db as never, llamadas };
}

describe('Ventas › Carritos: reloj y pasos', () => {
  it('1 h sin movimiento = abandonado; con pedido, recuperado', () => {
    expect(MINUTOS_ACTIVO).toBe(60);
    expect(estadoCarrito({ recovered_order_id: 'x', updated_at: hace(5) }, AHORA)).toBe('recuperado');
    expect(estadoCarrito({ updated_at: hace(59) }, AHORA)).toBe('activo');
    expect(estadoCarrito({ updated_at: hace(61) }, AHORA)).toBe('abandonado');
  });

  it('tres pasos en la página: «entrega» cuenta como «Llenando datos»', () => {
    expect(pasoDeLista('entrega')).toBe('datos');
    expect(pasoDeLista('pago')).toBe('pago');
    expect(pasoDeLista(null)).toBe('carrito');
    expect(numeroPaso('pago')).toBe(3);
  });
});

describe('Ventas › Carritos: el celular nunca sale completo en la lista', () => {
  it('enmascara «300 ••• •• 47», también con indicativo', () => {
    expect(enmascararCelular('3001234547')).toBe('300 ••• •• 47');
    expect(enmascararCelular('573001234547')).toBe('300 ••• •• 47');
    expect(enmascararCelular('12')).toBeNull();
    expect(enmascararCorreo('cliente@correo.com')).toBe('c•••••@correo.com');
  });

  it('filaParaNavegador quita el número completo', () => {
    const fila = {
      id: 'a', actualizado: hace(2), creado: hace(9), estado: 'activo' as const, paso: 'pago' as const, productos: 3, total: 1,
      lineas: 3, miniaturas: [], sucursalId: 1, pedidoId: null, pedidoNumero: null, recuperadoEn: null, abandonadoEn: null,
      contacto: { nombre: 'Laura', celular: '573001234547', tieneCorreo: true },
    };
    const vista = filaParaNavegador(fila);
    expect(JSON.stringify(vista)).not.toContain('3001234547');
    expect(vista.contacto).toEqual({ nombre: 'Laura', celularOculto: '300 ••• •• 47', tieneCelular: true, tieneCorreo: true });
  });

  it('WhatsApp: número con indicativo (10 dígitos = Colombia)', () => {
    expect(numeroInternacional('3001234547')).toBe('573001234547');
    expect(numeroInternacional('573001234547')).toBe('573001234547');
    expect(numeroInternacional(null)).toBeNull();
  });
});

describe('Ventas › Carritos: lista desde fn_carritos_listar', () => {
  it('manda filtros, página y organización; devuelve activos ahora', async () => {
    const { db, llamadas } = clienteRpc({
      total: 42,
      activos: 7,
      filas: [
        {
          id: 'a', estado: 'recuperado', paso: 'entrega', item_count: 4, total: 312600, lineas: 5,
          items: [{ name: 'Botas', imageUrl: 'https://x/y.jpg' }, { name: 'Cinturón' }], updated_at: hace(60), created_at: hace(80),
          recovered_order_id: 'wo-1', order_number: 'WO-000123', abandoned_at: hace(70), consentimiento: true,
          contact_name: 'Sara', contact_phone: '573180000007', tiene_correo: true,
        },
        { id: 'b', estado: 'activo', paso: 'carrito', item_count: 1, total: 45000, items: [], updated_at: hace(2), created_at: hace(3), consentimiento: false, contact_name: null },
      ],
    });
    const r = await listarCarritos(db, 120, { estados: ['abandonado', 'recuperado'], pasos: ['pago'], contacto: true, busqueda: ' botas ', pagina: 2, porPagina: 10, sucursalId: 5 });
    expect(llamadas[0][0]).toBe('fn_carritos_listar');
    expect(llamadas[0][1]).toMatchObject({ p_org: 120, p_estados: ['abandonado', 'recuperado'], p_pasos: ['pago'], p_contacto: true, p_q: 'botas', p_limite: 10, p_offset: 10, p_branch: 5 });
    expect(r).toMatchObject({ total: 42, activos: 7, pagina: 2, porPagina: 10 });
    expect(r.filas[0]).toMatchObject({ estado: 'recuperado', paso: 'datos', lineas: 5, pedidoNumero: 'WO-000123', miniaturas: [{ nombre: 'Botas', imagen: 'https://x/y.jpg' }, { nombre: 'Cinturón', imagen: null }] });
    expect(r.filas[1].contacto).toBeNull();
  });

  it('sin filtros manda null (no listas vacías)', async () => {
    const { db, llamadas } = clienteRpc({ filas: [], total: 0, activos: 0 });
    await listarCarritos(db, 120);
    expect(llamadas[0][1]).toMatchObject({ p_estados: null, p_pasos: null, p_contacto: null, p_q: null, p_limite: 25, p_offset: 0 });
  });

  it('la query de la API solo acepta valores conocidos', () => {
    const o = opcionesDeQuery(new URL('http://x/api/pos/carritos?estado=activo,borrado&paso=pago,otro&contacto=si&sucursal=abc&pagina=3&q=%20gorra%20'));
    expect(o).toMatchObject({ estados: ['activo'], pasos: ['pago'], contacto: true, sucursalId: null, pagina: 3, busqueda: 'gorra' });
  });
});

describe('Ventas › Carritos: hoja', () => {
  it('«Llegó desde»: utm, red social o directo (como la analítica web)', () => {
    expect(fuenteDeVisita('/?utm_source=ig', null)).toBe('instagram');
    expect(fuenteDeVisita('/', 'http://m.facebook.com/')).toBe('facebook');
    expect(fuenteDeVisita('/', '')).toBe('directo');
    expect(fuenteDeVisita('/', 'https://checkout.wompi.co/p')).toBe('directo');
    expect(fuenteDeVisita('/', 'https://blog.ejemplo.co/')).toBe('otros');
  });

  it('dispositivo: tipo de la analítica y sistema del navegador', () => {
    expect(dispositivoDe('mobile', 'Mozilla/5.0 (Linux; Android 14)')).toEqual({ tipo: 'celular', sistema: 'android' });
    expect(dispositivoDe('desktop', 'Mozilla/5.0 (Windows NT 10.0)')).toEqual({ tipo: 'computador', sistema: 'windows' });
  });

  it('recorrido ordenado por hora, con los pasos del checkout y el abandono', () => {
    const ev = recorridoCarrito({
      visitas: [
        { ruta: '/productos/x', en: hace(80), referente: 'https://instagram.com/' },
        { ruta: '/checkout/datos?x=1', en: hace(70) },
        { ruta: '/checkout/pago', en: hace(65) },
      ],
      creado: hace(78),
      primerProducto: 'Botas',
      lineas: 4,
      consentimientoEn: hace(68),
      ultimoMovimiento: hace(64),
      estado: 'abandonado',
      abandonadoEn: hace(4),
      clicEn: null,
      recuperadoEn: null,
      pedidoNumero: null,
    });
    expect(ev.map((e) => e.tipo)).toEqual(['entro', 'agrego', 'datos', 'recordar', 'pago', 'ultimo', 'abandono']);
    expect(ev[0]).toMatchObject({ fuente: 'instagram', destacado: false });
    expect(ev[1]).toMatchObject({ producto: 'Botas', mas: 3, destacado: true });
  });

  it('recordatorio: anónimo no se envía; con correo sale 1 h después; enviado; cerrado', () => {
    const base = { consentimiento: true, correo: 'l@correo.com', enviadoEn: null, segundoEn: null, clicEn: null, cierre: null, recuperado: false, ultimoMovimiento: hace(5) };
    expect(recordatorioCarrito({ ...base, consentimiento: false }, null, AHORA).estado).toBe('noSeEnvia');
    const p = recordatorioCarrito(base, null, AHORA);
    expect(p).toMatchObject({ estado: 'pendiente', desde: 8, hasta: 20, correoOculto: 'l•••••@correo.com' });
    expect(p.saleEn).toBe(new Date(AHORA.getTime() + 55 * 60_000).toISOString());
    expect(recordatorioCarrito({ ...base, enviadoEn: hace(1) }, null, AHORA).estado).toBe('enviado');
    expect(recordatorioCarrito({ ...base, cierre: 'baja' }, null, AHORA)).toMatchObject({ estado: 'cerrado', motivo: 'baja' });
    expect(recordatorioCarrito({ ...base, correo: null }, null, AHORA).estado).toBe('soloCelular');
    expect(recordatorioCarrito(base, { carrito: { email: false } }, AHORA).estado).toBe('apagado');
    expect(recordatorioCarrito({ ...base, ultimoMovimiento: hace(25 * 60) }, null, AHORA).estado).toBe('noSalio');
  });
});
