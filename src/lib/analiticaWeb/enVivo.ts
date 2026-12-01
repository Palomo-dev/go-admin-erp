// ============================================================
// Analítica web «en vivo» (Figma 16 Sitio web › 3336:98648, aprobado
// 2026-11-30): lógica pura sobre la RPC `fn_analitica_web_en_vivo`.
//
//   - «Ahora» = sesiones con alguna visita en los últimos 5 minutos, por el
//     reloj del servidor (el mismo criterio que el «en vivo» de Inicio). Cada
//     sesión cuenta una vez, en su ÚLTIMA página.
//   - Pasos del checkout: la tienda registra /checkout/datos,
//     /checkout/entrega y /checkout/pago como páginas; «en carrito» es la
//     última página /carrito.
//   - Ciudades: país, región y ciudad de la última visita (cabeceras de
//     Vercel). El mapa las ubica con el catálogo fijo `ciudadesCatalogo.ts`:
//     nunca coordenadas del visitante.
// Sin React ni red.
// ============================================================

export interface PaginaEnVivo {
  ruta: string;
  sesiones: number;
}

export interface CiudadEnVivo {
  pais: string;
  region: string | null;
  ciudad: string;
  sesiones: number;
}

export interface CiudadPeriodo {
  pais: string;
  region: string | null;
  ciudad: string;
  visitantes: number;
}

export interface PasosEnVivo {
  carrito: number;
  datos: number;
  pago: number;
}

export interface DatosEnVivo {
  minutos: number;
  total: number;
  paginas: PaginaEnVivo[];
  pasos: PasosEnVivo;
  ciudades: CiudadEnVivo[];
  /** Solo cuando se pidió con periodo (`desde`/`hasta`); si no, `null`. */
  ciudadesPeriodo: CiudadPeriodo[] | null;
}

type Crudo = Record<string, unknown>;
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
const obj = (v: unknown): Crudo => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Crudo) : {});
const lista = (v: unknown): Crudo[] => (Array.isArray(v) ? (v as Crudo[]).filter((x) => x && typeof x === 'object') : []);
const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const region = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** Respuesta de la RPC → forma del cliente. Tolera campos ausentes o raros. */
export function mapearEnVivo(crudo: unknown): DatosEnVivo {
  const o = obj(crudo);
  const pasos = obj(o.pasos);
  return {
    minutos: num(o.minutos) || 5,
    total: num(o.total),
    paginas: lista(o.paginas)
      .map((p) => ({ ruta: texto(p.ruta) || '/', sesiones: num(p.sesiones) }))
      .filter((p) => p.sesiones > 0),
    pasos: { carrito: num(pasos.carrito), datos: num(pasos.datos), pago: num(pasos.pago) },
    ciudades: lista(o.ciudades)
      .map((c) => ({ pais: texto(c.pais).toUpperCase(), region: region(c.region), ciudad: texto(c.ciudad), sesiones: num(c.sesiones) }))
      .filter((c) => c.pais !== '' && c.ciudad !== '' && c.sesiones > 0),
    ciudadesPeriodo: Array.isArray(o.ciudades_periodo)
      ? lista(o.ciudades_periodo)
          .map((c) => ({ pais: texto(c.pais).toUpperCase(), region: region(c.region), ciudad: texto(c.ciudad), visitantes: num(c.visitantes) }))
          .filter((c) => c.pais !== '' && c.ciudad !== '' && c.visitantes > 0)
      : null,
  };
}

/** Personas ahora por ruta (la ruta ya viene normalizada igual que «Páginas más vistas»). */
export function enVivoPorRuta(datos: Pick<DatosEnVivo, 'paginas'> | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of datos?.paginas ?? []) m.set(p.ruta, (m.get(p.ruta) ?? 0) + p.sesiones);
  return m;
}

/** Clave de una ciudad para cruzar la tabla con «ahora»: país, región y nombre tal cual. */
export const claveCiudad = (pais: string, region: string | null | undefined, ciudad: string): string =>
  `${pais.toUpperCase()}\u0000${region ?? ''}\u0000${ciudad}`;

/** Personas ahora por ciudad (para «● N ahora» junto a la ciudad). */
export function enVivoPorCiudad(datos: Pick<DatosEnVivo, 'ciudades'> | null | undefined): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of datos?.ciudades ?? []) {
    const k = claveCiudad(c.pais, c.region, c.ciudad);
    m.set(k, (m.get(k) ?? 0) + c.sesiones);
  }
  return m;
}

/**
 * URL pública de una página de la tienda: dominio principal + ruta. `null` sin
 * dominio o con una ruta que no empieza por «/» (nunca se arma un enlace a otro
 * sitio con lo que venga en la visita).
 */
export function urlPaginaTienda(host: string | null | undefined, ruta: string): string | null {
  const h = (host ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!h || !/^[a-z0-9.-]+(:\d+)?$/i.test(h)) return null;
  if (!ruta.startsWith('/') || ruta.startsWith('//')) return null;
  return `https://${h}${ruta}`;
}
