/** «Mercado Pago con link»: qué link se acepta, qué pagos se proponen y cómo queda el pedido. Datos ficticios. */
import {
  cuentaDeToken,
  esMetodoPagoLink,
  linkMercadoPago,
  numeroOperacion,
  ordenarParaVerificar,
  pagoParaVerificar,
  pagoPropuesto,
  puedeSerDelLink,
  resultadoDelPago,
  sePuedeElegir,
} from '../pagoLinkMercadoPago';

const LIBRE = { usado: false, pedido: null };
const pago = (p: object = {}) => ({ id: 100000001, status: 'approved', transaction_amount: 50000, currency_id: 'COP', date_approved: '2026-12-23T15:00:00Z', ...p });

describe('link y número de operación', () => {
  it('acepta solo enlaces https de Mercado Pago con ruta', () => {
    expect(linkMercadoPago(' https://link.mercadopago.com.co/tiendaejemplo ')).toBe('https://link.mercadopago.com.co/tiendaejemplo');
    expect(linkMercadoPago('https://mpago.la/2abCdE')).toBe('https://mpago.la/2abCdE');
    for (const malo of ['http://link.mercadopago.com.co/x', 'https://mercadopago.com.co.otro.com/x', 'https://link.mercadopago.com.co/', 'https://a:b@mpago.la/x', 'javascript:alert(1)', '', null, 5]) {
      expect(linkMercadoPago(malo)).toBeNull();
    }
  });

  it('limpia el número de operación y rechaza lo que no lo es', () => {
    expect(numeroOperacion('#100 000-001')).toBe('100000001');
    expect(numeroOperacion(100000001)).toBe('100000001');
    expect(numeroOperacion('12345')).toBeNull();
    expect(numeroOperacion('abc123456')).toBeNull();
  });

  it('el método y la cuenta del token', () => {
    expect(esMetodoPagoLink('MP_LINK ')).toBe(true);
    expect(esMetodoPagoLink('mp_checkout')).toBe(false);
    expect(cuentaDeToken('APP_USR-1-2-abc-1234567')).toBe('1234567');
    expect(cuentaDeToken('sin-formato')).toBeNull();
  });
});

describe('pagos para verificar', () => {
  it('descarta los de otra cuenta, otra moneda o con referencia (cobro con credenciales)', () => {
    expect(puedeSerDelLink(pago(), '9', 'COP')).toBe(true);
    expect(puedeSerDelLink(pago({ collector_id: 8 }), '9', 'COP')).toBe(false);
    expect(puedeSerDelLink(pago({ currency_id: 'USD' }), '9', 'COP')).toBe(false);
    expect(puedeSerDelLink(pago({ currency_id: 'PEN' }), '9', 'PEN')).toBe(true);
    expect(puedeSerDelLink(pago({ external_reference: 'pedido-1' }), '9', 'COP')).toBe(false);
  });

  it('calce contra lo que falta por cobrar', () => {
    expect(pagoParaVerificar(pago(), 50000, LIBRE).calce).toBe('exacto');
    expect(pagoParaVerificar(pago(), 60000, LIBRE).calce).toBe('falta');
    expect(pagoParaVerificar(pago(), 40000, LIBRE).calce).toBe('sobra');
    expect(pagoParaVerificar(pago({ status: 'in_process' }), 50000, LIBRE).calce).toBe('no_aprobado');
    expect(pagoParaVerificar(pago(), 50000, { usado: true, pedido: 'WO-1' })).toMatchObject({ calce: 'usado', usadoEn: 'WO-1' });
  });

  it('propone solo si hay UN pago exacto; usados y sin aprobar no se eligen', () => {
    const a = pagoParaVerificar(pago(), 50000, LIBRE);
    const b = pagoParaVerificar(pago({ id: 100000002 }), 50000, LIBRE);
    const usado = pagoParaVerificar(pago({ id: 100000003 }), 50000, { usado: true, pedido: null });
    expect(pagoPropuesto([usado, a])).toBe('100000001');
    expect(pagoPropuesto([a, b])).toBeNull();
    expect(pagoPropuesto([usado])).toBeNull();
    expect(sePuedeElegir(usado)).toBe(false);
  });

  it('ordena: exactos primero y el más reciente arriba, también sin fecha', () => {
    const p = (id: number, valor: number, fecha: string | null) => pagoParaVerificar(pago({ id, transaction_amount: valor, date_approved: fecha }), 50000, LIBRE);
    const orden = ordenarParaVerificar([p(100000001, 10000, null), p(100000002, 50000, '2026-12-23T10:00:00Z'), p(100000003, 50000, '2026-12-23T11:00:00Z')]);
    expect(orden.map((x) => x.operacion)).toEqual(['100000003', '100000002', '100000001']);
  });

  it('resultado: completo, abono o de más', () => {
    expect(resultadoDelPago(50000, 50000)).toEqual({ completo: true, falta: 0, sobra: 0 });
    expect(resultadoDelPago(20000, 50000)).toEqual({ completo: false, falta: 30000, sobra: 0 });
    expect(resultadoDelPago(55000, 50000)).toEqual({ completo: true, falta: 0, sobra: 5000 });
  });
});
