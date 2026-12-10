'use client';

/**
 * SG-38 (9-dic-2026) — facturas electrónicas, minutos de voz y números de la
 * organización de la sesión (`GET /api/organizacion/plan/consumos`, solo
 * lectura). Si la ruta falla, `datos = null` y la pantalla simplemente no
 * dibuja esos medidores (no inventa cifras).
 */
import { useCallback, useEffect, useState } from 'react';
import type { CupoFacturasVista, NumeroOrg } from '@/lib/planes/consumosPlan';

export interface ConsumosPlan {
  facturas: CupoFacturasVista | null;
  minutos: { restantes: number; comprados: number; incluidosMes: number | null } | null;
  numeros: { maximo: number | null; usados: number; comprados: number; lista: NumeroOrg[] };
}

export function useConsumosPlan(organizationId: number | null | undefined) {
  const [datos, setDatos] = useState<ConsumosPlan | null>(null);
  const [cargando, setCargando] = useState(true);

  const cargar = useCallback(async () => {
    if (!organizationId) return;
    setCargando(true);
    try {
      const r = await fetch('/api/organizacion/plan/consumos', { credentials: 'same-origin', cache: 'no-store' });
      setDatos(r.ok ? ((await r.json()) as ConsumosPlan) : null);
    } catch {
      setDatos(null);
    } finally {
      setCargando(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return { datos, cargando, recargar: cargar };
}
