// ============================================================
// Puntos por ciudad de los mapas de la analítica web (Figma 16 Sitio web ›
// 3336:98648): azul «en el periodo», verde con anillo que late «ahora».
//
// Un punto por ciudad, en el centro de la ciudad del catálogo fijo
// (`ciudadesCatalogo.ts`). Ciudad sin coordenada = sin punto. Varias filas que
// caen en la misma ciudad del catálogo (alias, «Bogotá» y «Bogotá D.C.») se
// suman en un solo punto. Sin React.
// ============================================================
import { coordenadaCiudad } from './ciudadesCatalogo';

export interface FilaCiudadMapa {
  pais: string;
  region: string | null;
  ciudad: string;
  /** Visitantes del periodo (filas del periodo) o personas ahora (filas «ahora»). */
  n: number;
}

export interface PuntoCiudad {
  clave: string;
  nombre: string;
  pais: string;
  lat: number;
  lon: number;
  /** Visitantes del periodo (0 si solo está «ahora»). */
  visitantes: number;
  /** Personas ahora (últimos 5 minutos). */
  ahora: number;
}

/**
 * Une las ciudades del periodo y las de «ahora» en puntos del catálogo.
 * `pais`: solo las de ese país (el mapa de Colombia). Orden: de más a menos
 * visitantes, para que los puntos grandes queden debajo de los pequeños.
 */
export function puntosCiudades(periodo: readonly FilaCiudadMapa[], ahora: readonly FilaCiudadMapa[], pais?: string | null): PuntoCiudad[] {
  const filtro = pais ? pais.toUpperCase() : null;
  const puntos = new Map<string, PuntoCiudad>();
  const sumar = (f: FilaCiudadMapa, campo: 'visitantes' | 'ahora') => {
    if (!(f.n > 0)) return;
    if (filtro && f.pais.toUpperCase() !== filtro) return;
    const c = coordenadaCiudad(f.pais, f.region, f.ciudad);
    if (!c) return;
    const clave = `${c.pais}|${c.region ?? ''}|${c.nombre}`;
    const p = puntos.get(clave) ?? { clave, nombre: c.nombre, pais: c.pais, lat: c.lat, lon: c.lon, visitantes: 0, ahora: 0 };
    p[campo] += f.n;
    puntos.set(clave, p);
  };
  periodo.forEach((f) => sumar(f, 'visitantes'));
  ahora.forEach((f) => sumar(f, 'ahora'));
  return Array.from(puntos.values()).sort((a, b) => b.visitantes - a.visitantes || b.ahora - a.ahora || a.clave.localeCompare(b.clave));
}

/** Radio del punto (unidades del viewBox): proporcional a la raíz de los visitantes. */
export function radioPunto(p: Pick<PuntoCiudad, 'visitantes'>, max: number, base = 2.5, extra = 7): number {
  if (!(max > 0) || !(p.visitantes > 0)) return base;
  return Math.round((base + extra * Math.sqrt(Math.min(p.visitantes, max) / max)) * 10) / 10;
}
