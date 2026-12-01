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
  test('prendido por defecto: sin settings, sin la clave o con true', () => {
    expect(cobrarEnTienda(undefined)).toBe(true);
    expect(cobrarEnTienda(null)).toBe(true);
    expect(cobrarEnTienda({ gateway: 'Bold', usar_en_pos: true })).toBe(true);
    expect(cobrarEnTienda({ cobrar_en_tienda: true })).toBe(true);
  });

  test('solo false lo apaga (y la tienda redirige, como antes)', () => {
    expect(cobrarEnTienda({ cobrar_en_tienda: false })).toBe(false);
    expect(cobrarEnTienda({ cobrar_en_tienda: 'false' })).toBe(true);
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

  test('Mercado Pago (mp, mercadopago, mp_checkout): lo muestra y viene APAGADO por defecto', () => {
    for (const c of ['mp', 'mercadopago', 'mp_checkout']) {
      expect(admiteCobroEnTienda(c)).toBe(true);
      expect(marcaCobroEnTienda(c)).toBe('Mercado Pago');
      expect(esMercadoPagoCobroEnTienda(c)).toBe(true);
      expect(cobrarEnTienda(undefined, c)).toBe(false);
      expect(cobrarEnTienda({ gateway: 'MP' }, c)).toBe(false);
      expect(cobrarEnTienda({ cobrar_en_tienda: 'true' }, c)).toBe(false);
      expect(cobrarEnTienda({ cobrar_en_tienda: false }, c)).toBe(false);
      expect(cobrarEnTienda({ cobrar_en_tienda: true }, c)).toBe(true);
    }
    // Bold y Wompi siguen prendidos por defecto aunque se pase su código.
    expect(cobrarEnTienda(undefined, 'bold_link')).toBe(true);
    expect(cobrarEnTienda({}, 'wompi')).toBe(true);
    expect(esMercadoPagoCobroEnTienda('bold_link')).toBe(false);
    expect(MEDIOS_MERCADOPAGO_EN_TIENDA).toEqual(['tarjeta', 'pse', 'bancolombia', 'efecty', 'nequi']);
  });
});
