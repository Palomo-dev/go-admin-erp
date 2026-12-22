jest.mock('@/lib/supabase/config', () => ({ supabase: {} }));

import { calcularRetencionConBase } from '@/lib/services/compras/logica';
import { aConfiguracionRetenciones } from '@/lib/services/compras/retenciones';

describe('calcularRetencionConBase — ReteIVA, ReteFuente/ReteICA y Autorretención en Renta', () => {
  const UVT_2026 = 52374;

  test('ReteIVA 15 %: evalúa base mínima en UVT sobre el subtotal y liquida 15 % sobre el IVA', () => {
    // Subtotal = 2.000.000 (>= 27 UVT = 1.414.098), IVA 19 % = 380.000 -> ReteIVA = 57.000
    const aplica = calcularRetencionConBase({
      subtotal: 2_000_000,
      iva: 380_000,
      tarifa: 15,
      baseCalculo: 'iva',
      baseMinimaUvt: 27,
      valorUvt: UVT_2026,
    });
    expect(aplica.aplica).toBe(true);
    expect(aplica.baseAplicada).toBe(380_000);
    expect(aplica.baseReferenciaUvt).toBe(2_000_000);
    expect(aplica.valor).toBe(57_000);
    expect(aplica.descuentaDelTotal).toBe(true);

    // Subtotal = 1.000.000 (< 27 UVT = 1.414.098) -> no aplica aunque haya IVA
    const noAplica = calcularRetencionConBase({
      subtotal: 1_000_000,
      iva: 190_000,
      tarifa: 15,
      baseCalculo: 'iva',
      baseMinimaUvt: 27,
      valorUvt: UVT_2026,
    });
    expect(noAplica.aplica).toBe(false);
    expect(noAplica.valor).toBe(0);
  });

  test('ReteFuente 4 % servicios: evalúa UVT y liquida sobre subtotal, descontando del total', () => {
    const res = calcularRetencionConBase({
      subtotal: 1_000_000,
      iva: 190_000,
      tarifa: 4,
      baseCalculo: 'subtotal',
      baseMinimaUvt: 4,
      valorUvt: UVT_2026,
    });
    expect(res.aplica).toBe(true);
    expect(res.baseAplicada).toBe(1_000_000);
    expect(res.valor).toBe(40_000);
    expect(res.descuentaDelTotal).toBe(true);
  });

  test('Autorretención Especial en Renta 0.55 %: liquida sobre subtotal gravado antes de IVA y NO descuenta del total a cobrar', () => {
    const res = calcularRetencionConBase({
      subtotal: 10_000_000,
      iva: 1_900_000,
      tarifa: 0.55,
      baseCalculo: 'iva', // aunque llegue 'iva', autorretención siempre liquida sobre subtotal
      esAutorretencion: true,
    });
    expect(res.aplica).toBe(true);
    expect(res.baseAplicada).toBe(10_000_000);
    expect(res.valor).toBe(55_000);
    expect(res.descuentaDelTotal).toBe(false);
  });
});

describe('aConfiguracionRetenciones — compatibilidad hacia atrás antes de aplicar migración', () => {
  test('maneja con gracia el payload antiguo (sin cuenta_guardada, cuenta_ventas, base_calculo, es_autorretencion)', () => {
    const cfg = aConfiguracionRetenciones({
      pais: 'COL',
      pais_nombre: 'Colombia',
      uvt: { anio: 2026, valor: 52374, norma: 'Res. DIAN' },
      plantillas_pendientes: 0,
      retenciones: [
        {
          id: 'r1',
          nombre: 'ReteIVA 15 %',
          tarifa: 15,
          activo: true,
          descripcion: null,
          plantilla_id: 10,
          codigo: 'RETEIVA_15',
          clase: 'reteiva',
          base_minima_uvt: 27,
          cuenta: '23670501',
          cuenta_nombre: 'ReteIVA',
          cuenta_propia: true,
        },
      ],
    });
    expect(cfg.retenciones).toHaveLength(1);
    const r = cfg.retenciones[0];
    expect(r.baseCalculo).toBe('iva');
    expect(r.esAutorretencion).toBe(false);
    expect(r.cuentaGuardada).toBe('23670501');
    expect(r.cuentaVentas).toBeNull();
    expect(r.cuentaExiste).toBe(true);
    expect(r.cuentaEsMovimiento).toBe(true);
  });
});
