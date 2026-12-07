import { bloquesExtras } from '../extrasPlanLogica';

describe('SG-38 fase 2 — bloques de Recargas y paquetes', () => {
  it('sin catálogos no se muestra nada (SQL sin aplicar)', () => {
    expect(bloquesExtras(null)).toEqual({ minutos: false, facturas: false, telefono: false });
    expect(bloquesExtras({ telefono: null, recargasMinutos: [], paquetesFacturas: [], ivaRecargasPct: 19 })).toEqual({
      minutos: false,
      facturas: false,
      telefono: false,
    });
  });
  it('muestra cada bloque que tiene filas', () => {
    expect(
      bloquesExtras({
        telefono: { unitarioCentavos: 4900, moneda: 'usd' },
        recargasMinutos: [{ code: 'voz_100', amount: 100, priceCents: 2700, currency: 'usd' }],
        paquetesFacturas: [],
        ivaRecargasPct: 19,
      }),
    ).toEqual({ minutos: true, facturas: false, telefono: true });
  });
});
