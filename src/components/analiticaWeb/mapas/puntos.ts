/**
 * Puntos por ciudad → coordenadas del viewBox (Figma 16 Sitio web ›
 * 3336:98648). Con la MISMA proyección de las formas del mapa (`Proyectar` de
 * `proyeccion.ts`); el tamaño, por visitantes del periodo. Sin d3 aquí: la
 * proyección llega hecha.
 */
import { radioPunto, type PuntoCiudad } from '@/lib/analiticaWeb/puntosCiudad';
import type { PuntoDibujado } from './MapaCoropletico';

export type ProyectarPunto = (lon: number, lat: number) => [number, number] | null;

export function dibujarPuntos(puntos: readonly PuntoCiudad[], proyectar: ProyectarPunto): PuntoDibujado[] {
  const max = puntos.reduce((m, p) => Math.max(m, p.visitantes), 0);
  const salida: PuntoDibujado[] = [];
  for (const p of puntos) {
    const xy = proyectar(p.lon, p.lat);
    if (!xy) continue;
    salida.push({ clave: p.clave, nombre: p.nombre, pais: p.pais, x: xy[0], y: xy[1], r: radioPunto(p, max), ahora: p.ahora, periodo: p.visitantes > 0 });
  }
  return salida;
}
