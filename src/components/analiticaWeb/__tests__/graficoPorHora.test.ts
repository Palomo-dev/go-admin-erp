/**
 * «Visitantes y pedidos» con un solo día («Hoy», «Ayer»): la serie llega por hora y el
 * gráfico dibuja 24 puntos con etiqueta «HH:00»; las horas de hoy que aún no llegan van
 * vacías (sin caída falsa a 0). Con varios días sigue la etiqueta «dd/mm».
 */
jest.mock('recharts', () => ({}));
jest.mock('next-intl', () => ({ useLocale: () => 'es' }));
jest.mock('@/components/kit', () => ({}));
jest.mock('@/components/sitio-web/seoanalitica/textos', () => ({ useTextosSeoAnalitica: () => (k: string) => k }));

import { etiquetaPunto, puntosGrafico } from '../GraficoVisitas';
import { mapearRespuestaRpc, type PuntoSerie } from '@/lib/analiticaWeb/analiticaWeb';

const ZONA = 'America/Lima'; // UTC−5 sin horario de verano: horas fáciles de razonar.

function serieHoras(fecha: string): PuntoSerie[] {
  return Array.from({ length: 24 }, (_, h) => ({
    fecha,
    hora: h,
    visitantes: h + 1,
    pedidos: 0,
    visitantesAnterior: 2,
    pedidosAnterior: 0,
  }));
}

describe('gráfico por hora', () => {
  test('la RPC con «hora» se mapea; sin «hora» no la trae', () => {
    const d = mapearRespuestaRpc({
      serie: [
        { fecha: '2026-11-30', hora: 7, visitantes: 4, pedidos: 1, visitantes_anterior: 3, pedidos_anterior: 0 },
        { fecha: '2026-11-29', visitantes: 9, pedidos: 2, visitantes_anterior: 8, pedidos_anterior: 1 },
      ],
    });
    expect(d.serie[0].hora).toBe(7);
    expect(d.serie[1].hora ?? null).toBeNull();
  });

  test('etiquetas: «HH:00» por hora y «dd/mm» por día', () => {
    expect(etiquetaPunto({ fecha: '2026-11-30', hora: 8 })).toBe('08:00');
    expect(etiquetaPunto({ fecha: '2026-11-30', hora: null })).toBe('30/11');
  });

  test('hoy: las horas que aún no llegan van vacías; el día anterior completo', () => {
    // 2026-11-30 15:30 en Lima = 20:30 UTC.
    const ahora = new Date('2026-11-30T20:30:00Z');
    const puntos = puntosGrafico(serieHoras('2026-11-30'), 'visitantes', ZONA, ahora);
    expect(puntos).toHaveLength(24);
    expect(puntos[15].actual).toBe(16);
    expect(puntos[16].actual).toBeNull();
    expect(puntos[23].actual).toBeNull();
    expect(puntos.every((p) => p.anterior === 2)).toBe(true);
  });

  test('ayer: las 24 horas tienen valor', () => {
    const ahora = new Date('2026-11-30T20:30:00Z');
    const puntos = puntosGrafico(serieHoras('2026-11-29'), 'visitantes', ZONA, ahora);
    expect(puntos.every((p) => p.actual !== null)).toBe(true);
  });

  test('serie diaria: sin cambios', () => {
    const serie: PuntoSerie[] = [
      { fecha: '2026-11-29', visitantes: 10, pedidos: 1, visitantesAnterior: 5, pedidosAnterior: 0 },
      { fecha: '2026-11-30', visitantes: 20, pedidos: 2, visitantesAnterior: 5, pedidosAnterior: 1 },
    ];
    const puntos = puntosGrafico(serie, 'conversion', ZONA, new Date('2026-11-30T20:30:00Z'));
    expect(puntos.map((p) => p.actual)).toEqual([10, 10]);
    expect(puntos.map((p) => p.hora)).toEqual([null, null]);
  });
});
