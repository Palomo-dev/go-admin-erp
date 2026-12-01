/**
 * Apoyo de pruebas: sustituye a `MapaVisitas` con cuadrados en lugar de la
 * geometría real (que se prueba aparte en lib/analiticaWeb/__tests__/mapa.test.ts).
 */
import { MapaCoropletico, type MapaCoropleticoProps } from '../mapas/MapaCoropletico';
import { dibujarPuntos } from '../mapas/puntos';
import type { PuntoCiudad } from '@/lib/analiticaWeb/puntosCiudad';
import type { FormaDibujada } from '../mapas/proyeccion';

const cuadrado = (codigo: string, nombre: string, x: number): FormaDibujada => ({
  codigo,
  nombre,
  d: `M${x},0h90v90h-90Z`,
  centro: [x + 45, 45],
});

export const FORMAS_PRUEBA: FormaDibujada[] = [cuadrado('CO', 'Colombia', 0), cuadrado('MX', 'México', 100), cuadrado('PE', 'Perú', 200)];

const FORMAS_CO: FormaDibujada[] = [cuadrado('CO-DC', 'Bogotá, D. C.', 0), cuadrado('CO-ANT', 'Antioquia', 100), cuadrado('CO-VAC', 'Valle del Cauca', 200)];

/** Proyección de prueba: lineal y sin recortes (la real es d3-geo, en `proyeccion.ts`). */
const proyectarPrueba = (lon: number, lat: number): [number, number] => [lon + 180, 90 - lat];

export function MapaFalso(props: Omit<MapaCoropleticoProps, 'formas' | 'ancho' | 'alto' | 'puntos'> & { tipo: 'mundo' | 'colombia'; puntos?: PuntoCiudad[] }) {
  const { tipo, puntos, ...resto } = props;
  return (
    <MapaCoropletico
      {...resto}
      formas={tipo === 'mundo' ? FORMAS_PRUEBA : FORMAS_CO}
      ancho={300}
      alto={100}
      puntos={puntos ? dibujarPuntos(puntos, proyectarPrueba) : undefined}
      puntosConPais={tipo === 'mundo'}
    />
  );
}
