import { bloquesExtras, bloquesQueSeVenden } from '../extrasPlanLogica';

describe('SG-38 — bloques de Recargas y paquetes', () => {
  it('sin datos no se muestra nada; con datos el número se ve siempre (9-dic: se vende en todos los planes)', () => {
    expect(bloquesExtras(null)).toEqual({ minutos: false, facturas: false, firma: false, telefono: false, telefonoDisponible: false });
    expect(bloquesExtras({ telefono: null, recargasMinutos: [], paquetesFacturas: [], ivaRecargasPct: 19 })).toEqual({
      minutos: false,
      facturas: false,
      firma: false,
      telefono: true,
      telefonoDisponible: false,
    });
  });
  it('muestra cada bloque que tiene filas y separa paquetes de facturas de la firma', () => {
    const p = {
      telefono: { unitarioCentavos: 4900, moneda: 'usd' },
      recargasMinutos: [{ code: 'voz_100', amount: 100, priceCents: 2700, currency: 'usd' }],
      paquetesFacturas: [
        { code: 'fe_100', kind: 'pack' as const, name: '100 facturas', quantity: 100, unitPriceCop: 80, priceCop: 8000, validMonths: 12 },
        { code: 'firma', kind: 'certificate' as const, name: 'Firma', quantity: null, unitPriceCop: null, priceCop: 130000, validMonths: 12 },
      ],
      ivaRecargasPct: 19,
    };
    expect(bloquesExtras(p)).toEqual({ minutos: true, facturas: true, firma: true, telefono: true, telefonoDisponible: true });
    expect(bloquesQueSeVenden(p)).toEqual(['minutos', 'facturas', 'firma', 'telefono']);
  });
  it('el texto de la tarjeta solo nombra lo que el plan vende (sin número si no tiene precio)', () => {
    expect(
      bloquesQueSeVenden({
        telefono: null,
        recargasMinutos: [{ code: 'voz_100', amount: 100, priceCents: 2700, currency: 'usd' }],
        paquetesFacturas: [],
        ivaRecargasPct: 19,
      }),
    ).toEqual(['minutos']);
  });
});
