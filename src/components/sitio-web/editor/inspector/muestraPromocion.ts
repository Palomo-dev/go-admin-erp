'use client';

/**
 * Muestra de la fila «Promociones» en «Información del producto › Etiquetas › Cuáles»: la etiqueta
 * de una promoción REAL de la organización («3 X 2», «−20 %»), la que la tienda pinta en la ficha.
 * Antes decía «2 X 1» fijo aunque la tienda no tuviera ningún 2x1 (queja del dueño, 2026-12-01).
 * Sin promociones con etiqueta, `null`: el panel usa el texto genérico traducido («Promoción»).
 *
 * El texto sale de `textoEtiquetaPromocion` (contrato `seccionesFicha.ts`, la misma regla que usa
 * la tienda en tarjetas y ficha). Cuál se toma: la que gana al competir en la tienda, entre las
 * activas para la web, ya empezadas y sin terminar, sin compra mínima (la tienda no las promete):
 * mayor prioridad y, en empate, la más antigua. Es una muestra: no revisa horario, sede ni usos.
 */
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/config';
import { getOrganizationId } from '@/lib/hooks/useOrganization';
import { textoEtiquetaPromocion } from '@/lib/website/v2/seccionesFicha';

/** Tipos de promoción con etiqueta en la tienda (`TIPOS_PROMO_ETIQUETA`). */
export const TIPOS_PROMO_CON_ETIQUETA = ['buy_x_get_y', 'percentage', 'fixed_amount', 'bundle'] as const;

/** Columnas verificadas por MCP en `promotions` (taqjemqjtumhwptchcxk, 2026-12-01). */
export interface FilaPromoMuestra {
  promotion_type: string | null;
  discount_value: number | string | null;
  buy_quantity: number | null;
  get_quantity: number | null;
  bundle_price: number | string | null;
  min_quantity: number | null;
  min_purchase_amount: number | string | null;
  priority: number | null;
  start_date: string | null;
  end_date: string | null;
  created_at: string | null;
}

const numero = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const entero = (v: unknown): number | null => {
  const n = Math.trunc(Number(v));
  return v !== null && v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : null;
};
const tiempo = (v: string | null): number => {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
};

const pesos = (n: number) => `$ ${Math.round(n).toLocaleString('es-CO')}`;

/** Etiqueta de la primera promoción que la tienda mostraría, o `null` si no hay ninguna. */
export function muestraDePromociones(filas: readonly FilaPromoMuestra[] | null | undefined, ahora: Date = new Date(), formatear: (n: number) => string = pesos): string | null {
  const hoy = ahora.getTime();
  const candidatas = (filas ?? [])
    .filter((p) => (TIPOS_PROMO_CON_ETIQUETA as readonly string[]).includes(String(p.promotion_type)))
    .filter((p) => !(numero(p.min_purchase_amount) > 0))
    .filter((p) => !p.start_date || tiempo(p.start_date) <= hoy)
    .filter((p) => !p.end_date || tiempo(p.end_date) > hoy)
    .sort((a, b) => numero(b.priority) - numero(a.priority) || tiempo(a.created_at) - tiempo(b.created_at));
  for (const p of candidatas) {
    const datos = {
      tipo: String(p.promotion_type),
      valor: numero(p.discount_value),
      compra: entero(p.buy_quantity) ?? 0,
      lleva: entero(p.get_quantity) ?? 0,
      precioCombo: Math.max(0, numero(p.bundle_price)),
      minCantidad: entero(p.min_quantity),
    };
    // Sin valor no dice nada cierto (la tienda tampoco la pinta).
    if (datos.tipo === 'buy_x_get_y' && (datos.compra === 0 || datos.lleva === 0)) continue;
    if ((datos.tipo === 'percentage' || datos.tipo === 'fixed_amount') && datos.valor <= 0) continue;
    if (datos.tipo === 'bundle' && datos.precioCombo <= 0 && datos.valor <= 0) continue;
    const texto = textoEtiquetaPromocion(datos, formatear);
    if (texto) return texto;
  }
  return null;
}

/** Lee las promociones de la organización activa (RLS por pertenencia) y devuelve la muestra. */
export function useMuestraPromocion(): string | null {
  const [texto, setTexto] = useState<string | null>(null);
  useEffect(() => {
    let vivo = true;
    try {
      const orgId = getOrganizationId();
      if (!orgId) return;
      void Promise.resolve(
        supabase
          .from('promotions')
          .select('promotion_type, discount_value, buy_quantity, get_quantity, bundle_price, min_quantity, min_purchase_amount, priority, start_date, end_date, created_at')
          .eq('organization_id', orgId)
          .eq('is_active', true)
          .eq('applies_to_web', true)
          .in('promotion_type', [...TIPOS_PROMO_CON_ETIQUETA])
          .limit(50),
      )
        .then(({ data }) => {
          if (vivo) setTexto(muestraDePromociones((data ?? []) as FilaPromoMuestra[]));
        })
        .catch(() => {
          /* Sin red o sin permiso: el texto genérico. */
        });
    } catch {
      /* Cliente no disponible (pruebas, vista sin sesión): el texto genérico. */
    }
    return () => {
      vivo = false;
    };
  }, []);
  return texto;
}
