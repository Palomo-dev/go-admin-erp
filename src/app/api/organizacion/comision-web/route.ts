/**
 * GET /api/organizacion/comision-web — SG-38 fase 3: datos de la tarjeta
 * «Comisión por ventas web» de /app/plan (acumulado del mes y «gratis hasta»).
 *
 * El % y los meses gratis salen de `plans.features` del plan de la org; si el
 * plan no tiene `web_sales_commission_pct`, `aplica = false` y la tarjeta no
 * se muestra. El acumulado sale de `platform_fee_ledger`; sin el bloque E
 * aplicado, `libro = false` (la tarjeta muestra solo el % y la fecha).
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { getServiceClient } from '@/lib/supabase/server-service';
import { esTablaFaltante } from '@/lib/stripe/comisionWeb.server';
import { resolveOrgCurrency } from '@/lib/services/monedaOrganizacion';
import {
  gratisHasta,
  inicioDeMes,
  pctComisionDePlan,
  resumenDelMes,
  type FilaLedger,
} from '@/lib/stripe/comisionWeb';

export const dynamic = 'force-dynamic';

const ESTADOS_VIGENTES = ['active', 'trialing', 'past_due'];

export const GET = withOrg(async (ctx) => {
  const sb = getServiceClient();
  try {
    const { data: sub } = await sb
      .from('subscriptions')
      .select('trial_end, created_at, status, plans(features)')
      .eq('organization_id', ctx.organizationId)
      .in('status', ESTADOS_VIGENTES)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const plan = (sub as { plans?: { features?: Record<string, unknown> } | { features?: Record<string, unknown> }[] } | null)?.plans;
    const features = (Array.isArray(plan) ? plan[0] : plan)?.features ?? null;
    const pct = pctComisionDePlan(features);
    if (!sub || pct === null) {
      return NextResponse.json({ aplica: false }, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const meses = Number(features?.web_sales_commission_free_months);
    const hasta = gratisHasta(sub as { trial_end?: string | null; created_at?: string | null }, Number.isFinite(meses) ? meses : null);
    const ahora = new Date();
    const inicioMes = inicioDeMes(ahora);

    // Filas del mes en curso + las pendientes de meses anteriores (aún sin cobrar).
    const { data: filas, error } = await sb
      .from('platform_fee_ledger')
      .select('id, organization_id, source_id, base_amount, currency, fee_rate, fee_amount, status, accrued_on, invoiced_at, stripe_invoice_item_id')
      .eq('organization_id', ctx.organizationId)
      .or(`accrued_on.gte.${inicioMes.toISOString()},status.eq.pending`)
      .limit(5000);
    if (error && !esTablaFaltante(error)) throw new Error(error.message);
    const libro = !error;
    const mes = resumenDelMes(libro ? ((filas ?? []) as FilaLedger[]) : [], inicioMes);
    // Sin filas aún, el acumulado se muestra en la moneda base de la org.
    const moneda = mes.moneda ?? (await resolveOrgCurrency(sb, ctx.organizationId)).code.toLowerCase();

    return NextResponse.json(
      {
        aplica: true,
        pct,
        gratisHasta: hasta ? hasta.toISOString() : null,
        enAnoGratis: hasta ? hasta.getTime() > ahora.getTime() : false,
        libro,
        mes: { ...mes, moneda },
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (err) {
    console.error('[api/organizacion/comision-web]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'No se pudo leer la comisión web' }, { status: 500 });
  }
});
