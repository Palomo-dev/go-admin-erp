/**
 * GET /api/cron/avisos-comprador
 *
 * Cada minuto corre la cola de correos al comprador (`avisosColaComprador`): los avisos que la base
 * encoló al cambiar el estado del pedido o del envío (listo, en camino, entregado, novedad) y los
 * reintentos de un correo que el proveedor rechazó por exceso de envíos (1, 2, 5, 15 y 60 min).
 * Service role tras el secreto del cron; la organización sale de cada fila, nunca de la petición.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecret, webhookErrorResponse } from '@/lib/security/webhookSignatures';
import { getServiceClient } from '@/lib/supabase/server-service';
import { procesarColaAvisosComprador } from '@/lib/services/avisosColaComprador';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  try {
    verifyCronSecret(request);
  } catch (err) {
    return webhookErrorResponse(err);
  }
  try {
    const resultado = await procesarColaAvisosComprador(getServiceClient());
    return NextResponse.json({ success: true, ...resultado });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Error interno';
    console.error('[avisos-comprador]', message);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
