/**
 * GET /api/organizacion/plan/consumos — SG-38 (9-dic-2026), SOLO LECTURA.
 *
 * Lo que «Uso del plan» y «Mis números» muestran además de usuarios,
 * sucursales y créditos (que siguen en `GET /api/me/plan`):
 * - facturas electrónicas: `fn_facturas_cupo` (la misma función con la que la
 *   cola retiene por cupo) + vencimiento del paquete y de la firma;
 * - minutos de voz: `comm_settings.voice_minutes_remaining` y comprados;
 * - números: `phone_numbers` + `comm_settings.phone_number`/`whatsapp_number`,
 *   tope de `src/lib/planes/cupoTelefonos.ts` y números comprados pendientes.
 *
 * La organización sale de la sesión (`withOrg`) y todo se filtra por ella. No
 * escribe nada, no llama a Twilio ni a Stripe.
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { getServiceClient } from '@/lib/supabase/server-service';
import { leerConsumosPlan } from '@/lib/planes/consumosPlan.server';

export const dynamic = 'force-dynamic';

export const GET = withOrg(async (ctx) => {
  try {
    const datos = await leerConsumosPlan(getServiceClient(), ctx.organizationId);
    return NextResponse.json(datos, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    console.error('[api/organizacion/plan/consumos]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'No se pudieron leer los consumos del plan' }, { status: 500 });
  }
});
