'use client';

/**
 * Aviso de «hay una visita nueva» para la analítica en vivo: Realtime sobre
 * INSERT en `website_visits` filtrado por organización, igual que el «en vivo»
 * de Inicio (`useLiveVisitors`). Solo avisa; las cifras siempre se vuelven a
 * pedir al servidor (nunca se suman a ciegas). Aparte del hook para poder
 * sustituirlo en las pruebas (sin sockets).
 */
import { supabase } from '@/lib/supabase/config';

export function suscribirVisitasNuevas(organizationId: number, alInsertar: () => void): () => void {
  const canal = supabase
    .channel(`analitica_en_vivo_${organizationId}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'website_visits', filter: `organization_id=eq.${organizationId}` }, () => alInsertar())
    .subscribe();
  return () => {
    void supabase.removeChannel(canal);
  };
}
