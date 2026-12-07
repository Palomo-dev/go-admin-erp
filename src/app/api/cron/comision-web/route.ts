/**
 * GET|POST /api/cron/comision-web — SG-38 fase 3: cobro mensual del 1 % por ventas web.
 *
 * Patrón `fn_crm_cron_post` / `withCron` (CRON_SECRET). Pensado para el día 1 de
 * cada mes: calcula el libro (`fn_fee_web_calcular`, solo lee web_orders),
 * anula los pedidos cancelados no facturados y cobra lo pendiente de meses
 * anteriores en una factura de Stripe INDEPENDIENTE por organización.
 *
 * NO ESTÁ ACTIVADO: no hay entrada en vercel.json, ni pg_cron, ni
 * fn_crm_cron_post que lo dispare (Juan lo aprueba después). Aunque alguien lo
 * llame, sin `SG38_COMISION_WEB_COBRO_ACTIVO=true` solo hace un ensayo y no
 * toca Stripe.
 */
import { NextResponse } from 'next/server';
import { withCron } from '@/lib/utils/orgContext';
import { getServiceClient } from '@/lib/supabase/server-service';
import { stripe } from '@/lib/stripe/server';
import { cobrarComisionWeb } from '@/lib/stripe/comisionWeb.server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function procesar(): Promise<NextResponse> {
  try {
    const resumen = await cobrarComisionWeb(stripe ?? null, getServiceClient());
    return NextResponse.json(resumen, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[cron/comision-web]', err instanceof Error ? err.message : 'error');
    return NextResponse.json({ error: 'No se pudo procesar la comisión web', code: 'ERROR_INTERNO' }, { status: 500 });
  }
}

export const GET = withCron(procesar);
export const POST = withCron(procesar);
