/**
 * Tiempos de despacho en el chat (tiemposDespachoChat.ts): la copia da lo mismo que
 * `src/lib/pos/pedidosWeb/tiemposPedidos.ts` y el texto del prompt sale de lo configurado.
 */
import * as copia from '../../../supabase/functions/_shared/ai-chat/tiemposDespachoChat';
import * as original from '@/lib/pos/pedidosWeb/tiemposPedidos';

const AJUSTES_358 = {
  por_tipo: {
    domicilio: { alistar: { valor: 2, unidad: 'dias' }, entrega: { valor: 10, unidad: 'dias' } },
    transportadora: { alistar: { valor: 2, unidad: 'dias' }, entrega: { valor: 13, unidad: 'dias' } },
    recoger: { alistar: { valor: 1, unidad: 'dias' } },
  },
  por_sede: {},
};

describe('copia de tiemposPedidos.ts', () => {
  test.each([
    [AJUSTES_358],
    [null],
    [{}],
    [{ por_tipo: { domicilio: { alistar: { valor: -1, unidad: 'x' } } } }],
    [{ por_tipo: {}, por_sede: { '5': { recoger: { alistar: { valor: 30, unidad: 'minutos' } } } } }],
  ])('mismos tiempos generales y por sede (%#)', (raw) => {
    for (const vertical of ['comercio', 'restaurante'] as const) {
      const a = raw == null ? null : copia.normalizarAjustesTiempos(raw);
      const b = raw == null ? null : original.normalizarAjustesTiempos(raw);
      expect(a).toEqual(b);
      expect(copia.tiemposGenerales(a, vertical)).toEqual(original.tiemposGenerales(b, vertical));
      expect(copia.tiemposDeSede(a, 5, vertical)).toEqual(original.tiemposDeSede(b, 5, vertical));
    }
  });

  test('misma clave y misma vertical por tipo de organización', () => {
    expect(copia.CLAVE_TIEMPOS_PEDIDOS).toBe(original.CLAVE_TIEMPOS_PEDIDOS);
    for (const t of [null, 1, 2, 3, 4, 5, 6, 7]) expect(copia.verticalDeTipo(t)).toBe(original.verticalDeTipo(t));
  });
});

describe('texto del prompt', () => {
  test('org 358: 2+10 a domicilio, 2+13 por transportadora, 1 día para recoger', () => {
    const t = copia.armarTiemposChat(AJUSTES_358, 1, [{ id: 562, name: 'Sucursal 562' }]);
    expect(copia.textoTiempos(t)).toBe(
      'TIEMPOS DE DESPACHO CONFIGURADOS (aproximados; si el pedido trae fecha estimada, manda esa fecha):\n' +
      '- Domicilio: 2 días de alistado + 10 días de entrega\n' +
      '- Envío por transportadora: 2 días de alistado + 13 días de entrega\n' +
      '- Recoger en tienda: listo en 1 día\n',
    );
    expect(copia.tiemposOrientativos(t, 562).domicilio).toEqual({ alistar: '2 días', entrega: '10 días' });
  });

  test('sin configuración: valores de fábrica, marcados como por defecto', () => {
    const s = copia.textoTiempos(copia.armarTiemposChat(null, 1));
    expect(s.match(/\(valor por defecto\)/g)).toHaveLength(3);
  });

  test('una sede con tiempos propios sale aparte', () => {
    const t = copia.armarTiemposChat({ ...AJUSTES_358, por_sede: { '562': { recoger: { alistar: { valor: 3, unidad: 'horas' } } } } }, 1, [{ id: 562, name: 'Centro' }]);
    expect(copia.textoTiempos(t)).toContain('- Sede Centro: ');
    expect(copia.tiemposOrientativos(t, 562).recoger).toEqual({ alistar: '3 horas', entrega: null });
  });
});
