'use client';

/**
 * «Ahora» de la analítica web (Figma 16 Sitio web › 3336:98648): personas de
 * los últimos 5 minutos por página, paso del checkout y ciudad
 * (`GET /api/sitio-web/analitica/en-vivo`, RPC `fn_analitica_web_en_vivo`).
 *
 * Se refresca solo, igual que el «en vivo» de Inicio:
 *  - al cambiar el periodo o la sucursal, una lectura CON fechas (trae además
 *    las ciudades del periodo para los puntos azules del mapa del mundo);
 *  - cada 30 s y ante cada visita nueva (Realtime, agrupando ráfagas: como
 *    mucho una lectura cada 10 s), una lectura SIN fechas, solo «ahora».
 * Las cifras siempre salen del servidor; un fallo deja las últimas que hubo.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DatosEnVivo } from '@/lib/analiticaWeb/enVivo';
import { suscribirVisitasNuevas } from './suscripcionVisitas';

export const RUTA_API_EN_VIVO = '/api/sitio-web/analitica/en-vivo';
const CADA_MS = 30_000;
const ESPERA_REALTIME_MS = 10_000;

export interface EnVivoEstado {
  /** `null` mientras no hay datos (o si la base aún no tiene la función). */
  datos: DatosEnVivo | null;
  /** Vuelve a leer con el periodo («Actualizar»). */
  recargar: () => void;
}

export function useEnVivo(rango: { desde: string; hasta: string }, sucursal: number | null, activo: boolean): EnVivoEstado {
  const [datos, setDatos] = useState<DatosEnVivo | null>(null);
  const [organizationId, setOrganizationId] = useState<number | null>(null);
  // `seq`: orden de las lecturas («ahora» más reciente gana); `periodo`: la última lectura con fechas.
  const seq = useRef(0);
  const aplicado = useRef(0);
  const periodo = useRef(0);

  const leer = useCallback(
    async (conPeriodo: boolean) => {
      const id = ++seq.current;
      const idPeriodo = conPeriodo ? ++periodo.current : periodo.current;
      const qs = new URLSearchParams();
      if (conPeriodo) {
        qs.set('desde', rango.desde);
        qs.set('hasta', rango.hasta);
        if (sucursal !== null) qs.set('sucursal', String(sucursal));
      }
      try {
        const res = await fetch(qs.toString() ? `${RUTA_API_EN_VIVO}?${qs.toString()}` : RUTA_API_EN_VIVO, { cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as { disponible?: boolean; organizationId?: number; enVivo?: DatosEnVivo | null };
        const vigenteVivo = id > aplicado.current;
        const vigentePeriodo = conPeriodo && idPeriodo === periodo.current;
        if (!vigenteVivo && !vigentePeriodo) return;
        if (typeof json.organizationId === 'number') setOrganizationId(json.organizationId);
        if (!json.disponible || !json.enVivo) {
          setDatos(null);
          return;
        }
        const nuevo = json.enVivo;
        if (vigenteVivo) aplicado.current = id;
        // Sin fechas no vienen las ciudades del periodo: se conservan las de la última lectura con periodo.
        setDatos((previo) => ({
          ...(vigenteVivo || !previo ? nuevo : previo),
          ciudadesPeriodo: vigentePeriodo ? nuevo.ciudadesPeriodo : (previo?.ciudadesPeriodo ?? null),
        }));
      } catch {
        // Silencioso: «ahora» es un añadido; sin él la pantalla sigue igual.
      }
    },
    [rango.desde, rango.hasta, sucursal],
  );

  // Periodo o sucursal: lectura completa.
  useEffect(() => {
    if (!activo) return;
    void leer(true);
  }, [leer, activo]);

  // Cada 30 s: solo «ahora».
  useEffect(() => {
    if (!activo) return;
    const t = setInterval(() => void leer(false), CADA_MS);
    return () => clearInterval(t);
  }, [leer, activo]);

  // Visita nueva (Realtime): solo «ahora», agrupando ráfagas.
  useEffect(() => {
    if (!activo || organizationId === null) return;
    let espera: ReturnType<typeof setTimeout> | null = null;
    let quitar: (() => void) | null = null;
    try {
      quitar = suscribirVisitasNuevas(organizationId, () => {
        if (espera) return;
        espera = setTimeout(() => {
          espera = null;
          void leer(false);
        }, ESPERA_REALTIME_MS);
      });
    } catch {
      // Sin Realtime: queda el refresco cada 30 s.
    }
    return () => {
      if (espera) clearTimeout(espera);
      quitar?.();
    };
  }, [organizationId, leer, activo]);

  const recargar = useCallback(() => void leer(true), [leer]);

  return { datos, recargar };
}
