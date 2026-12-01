import { CLAVE_COBRAR_EN_TIENDA, MEDIOS_MERCADOPAGO_EN_TIENDA, USOS_TIENDA, admiteCobroEnTienda, claveErrorMetodoPago, cobrarEnTienda, esMercadoPagoCobroEnTienda, marcaCobroEnTienda, usoTienda } from '@/lib/finanzas/metodosPagoOrganizacion';

describe('«Usar en la tienda para» (website_usage, 20261126120000)', () => {
  test('sin valor o desconocido = ambos (lo de siempre)', () => {
    expect(usoTienda(undefined)).toBe('ambos');
    expect(usoTienda(null)).toBe('ambos');
    expect(usoTienda('otro')).toBe('ambos');
  });

  test('los tres usos se conservan', () => {
    for (const u of USOS_TIENDA) expect(usoTienda(u)).toBe(u);
    expect(USOS_TIENDA).toEqual(['ambos', 'solo_anticipo', 'solo_pago_completo']);
  });

  test('el rechazo del trigger se traduce a su clave', () => {
    expect(claveErrorMetodoPago({ code: 'P0001', message: 'La contraentrega con anticipo está activa…', hint: 'uso_tienda_sin_anticipo' })).toBe('usoSinAnticipo');
    expect(claveErrorMetodoPago({ code: 'P0001', message: 'otra cosa' })).toBeNull();
  });
});

describe('«Cobrar dentro de la tienda» (settings.cobrar_en_tienda, sin migración)', () => {
  test('APAGADO por defecto en todas las pasarelas (el dueño, 2026-11-30): sin settings o sin la clave', () => {
    expect(cobrarEnTienda(undefined)).toBe(false);
    expect(cobrarEnTienda(null)).toBe(false);
    expect(cobrarEnTienda({ gateway: 'Bold', usar_en_pos: true })).toBe(false);
  });

  test('solo true lo prende (si no, la tienda redirige, como hoy)', () => {
    expect(cobrarEnTienda({ cobrar_en_tienda: true })).toBe(true);
    expect(cobrarEnTienda({ cobrar_en_tienda: false })).toBe(false);
    expect(cobrarEnTienda({ cobrar_en_tienda: 'true' })).toBe(false);
    expect(cobrarEnTienda({ cobrar_en_tienda: 1 })).toBe(false);
    expect(CLAVE_COBRAR_EN_TIENDA).toBe('cobrar_en_tienda');
  });

  test('Bold (bold_link) y Wompi (wompi, wompi_co) lo muestran', () => {
    expect(admiteCobroEnTienda('bold_link')).toBe(true);
    expect(marcaCobroEnTienda('bold_link')).toBe('Bold');
    expect(admiteCobroEnTienda('wompi')).toBe(true);
    expect(marcaCobroEnTienda('wompi')).toBe('Wompi');
    expect(marcaCobroEnTienda('wompi_co')).toBe('Wompi');
    for (const c of ['bold_qr', 'payu', 'cash', '', null, undefined, 'toString']) {
      expect(admiteCobroEnTienda(c)).toBe(false);
      expect(marcaCobroEnTienda(c)).toBe('');
    }
  });

  test('Mercado Pago (mp, mercadopago, mp_checkout): lo muestra, con su lista de medios', () => {
    for (const c of ['mp', 'mercadopago', 'mp_checkout']) {
      expect(admiteCobroEnTienda(c)).toBe(true);
      expect(marcaCobroEnTienda(c)).toBe('Mercado Pago');
      expect(esMercadoPagoCobroEnTienda(c)).toBe(true);
    }
    expect(esMercadoPagoCobroEnTienda('bold_link')).toBe(false);
    expect(esMercadoPagoCobroEnTienda('wompi')).toBe(false);
    expect(MEDIOS_MERCADOPAGO_EN_TIENDA).toEqual(['tarjeta', 'pse', 'bancolombia', 'efecty', 'nequi']);
  });
});
