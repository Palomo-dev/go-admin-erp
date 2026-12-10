/**
 * SG-38 · decisiones de Juan (10-dic-2026): equivalente en USD con la tasa del
 * servidor, bonificación de créditos de IA y firma Factus opcional para activar.
 */
import { creditosDeBono, equivalenteUsdCentavos } from '../compraResumen';
import { pasosActivacion, puedeSolicitarActivacion } from '@/lib/finanzas/facturacionElectronica/servicioLogica';

describe('equivalenteUsdCentavos', () => {
  const tasas = { cop: { porUsd: 3495.255758, fecha: '2026-12-09' } };
  test('pesos → centavos de USD con la tasa recibida', () => {
    expect(equivalenteUsdCentavos(800000, 'cop', tasas)).toBe(229);
    expect(equivalenteUsdCentavos(13000000, 'COP', tasas)).toBe(3719);
  });
  test('sin tasa, sin moneda o ya en USD → null (solo se muestra la moneda del cobro)', () => {
    expect(equivalenteUsdCentavos(800000, 'cop', {})).toBeNull();
    expect(equivalenteUsdCentavos(800000, 'cop', undefined)).toBeNull();
    expect(equivalenteUsdCentavos(500, 'usd', tasas)).toBeNull();
    expect(equivalenteUsdCentavos(800000, 'mxn', tasas)).toBeNull();
  });
});

describe('creditosDeBono', () => {
  test('entero hacia abajo, como el trigger de la base', () => {
    expect(creditosDeBono(50, 10)).toBe(5);
    expect(creditosDeBono(100, 15)).toBe(15);
    expect(creditosDeBono(250, 20)).toBe(50);
    expect(creditosDeBono(25, 15)).toBe(3);
  });
  test('sin bono o datos inválidos → 0', () => {
    expect(creditosDeBono(50, 0)).toBe(0);
    expect(creditosDeBono(0, 10)).toBe(0);
    expect(creditosDeBono(Number.NaN, 10)).toBe(0);
  });
});

describe('activación de facturación electrónica sin firma Factus', () => {
  test('ningún paso pide la firma: con emisor y resolución listos ya se puede solicitar', () => {
    const pasos = pasosActivacion({ faltanEmisor: [], tieneResolucionFactura: true, cuentaHabilitada: false, aceptados: 0 });
    expect(pasos.map((p) => p.id)).toEqual(['emisor', 'resolucion', 'cuenta', 'primerDocumento']);
    expect(pasos.some((p) => /firma|certific/i.test(p.id))).toBe(false);
    expect(puedeSolicitarActivacion(pasos)).toBe(true);
  });
});
