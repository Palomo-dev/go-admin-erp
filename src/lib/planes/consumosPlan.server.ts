/**
 * SG-38 (9-dic-2026) — lecturas de solo lectura para Plan y facturación y
 * Configuración › Facturación electrónica: cupo de facturas con vencimientos,
 * minutos de voz y «Mis números». Siempre por la organización YA validada
 * (`withOrg`); nunca por un id que venga del cliente. Solo servidor.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { leerCupoFacturas } from '@/lib/services/einvoicing/cupoFacturas.server';
import { leerCupoTelefonos } from '@/lib/planes/cupoTelefonos';
import { listaNumeros, type CupoFacturasVista, type FilaPhoneNumber, type NumeroOrg } from '@/lib/planes/consumosPlan';

export async function leerCupoFacturasVista(sb: SupabaseClient, org: number): Promise<CupoFacturasVista | null> {
  const [cupo, paquetes] = await Promise.all([
    leerCupoFacturas(sb, org),
    sb
      .from('invoice_pack_purchases')
      .select('kind, quantity, consumed, expires_at')
      .eq('organization_id', org)
      .eq('status', 'completed'),
  ]);
  if (!cupo) return null;
  const ahora = Date.now();
  const vigentes = ((paquetes.data ?? []) as Array<{ kind: string; quantity: number | null; consumed: number | null; expires_at: string | null }>).filter(
    (p) => !p.expires_at || new Date(p.expires_at).getTime() > ahora,
  );
  const primero = (filas: typeof vigentes) =>
    filas
      .map((p) => p.expires_at)
      .filter((v): v is string => !!v)
      .sort()[0] ?? null;
  return {
    aplica: !!cupo.aplica,
    ilimitado: !!cupo.ilimitado,
    planMensual: cupo.plan_mensual ?? null,
    usadasMesPlan: Number(cupo.usadas_mes_plan) || 0,
    planRestante: cupo.plan_restante ?? null,
    paquetesRestante: Number(cupo.paquetes_restante) || 0,
    totalRestante: cupo.total_restante ?? null,
    firmaVigente: !!cupo.firma_vigente,
    paquetesVencen: primero(vigentes.filter((p) => p.kind === 'pack' && (Number(p.quantity) || 0) - (Number(p.consumed) || 0) > 0)),
    firmaVence: primero(vigentes.filter((p) => p.kind === 'certificate')),
  };
}

export interface MinutosVoz {
  restantes: number;
  comprados: number;
  /** Minutos que trae el plan cada mes (`plans.features.voice_minutes_month`) o null si no lo dice. */
  incluidosMes: number | null;
}

export interface NumerosOrg {
  /** null = sin tope. */
  maximo: number | null;
  usados: number;
  comprados: number;
  lista: NumeroOrg[];
}

async function featuresDelPlan(sb: SupabaseClient, org: number): Promise<Record<string, unknown> | null> {
  const { data } = await sb
    .from('subscriptions')
    .select('plans(features)')
    .eq('organization_id', org)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const planes = (data as { plans?: { features?: Record<string, unknown> | null } | Array<{ features?: Record<string, unknown> | null }> | null } | null)?.plans;
  return (Array.isArray(planes) ? planes[0]?.features : planes?.features) ?? null;
}

export async function leerConsumosPlan(
  sb: SupabaseClient,
  org: number,
): Promise<{ facturas: CupoFacturasVista | null; minutos: MinutosVoz | null; numeros: NumerosOrg }> {
  const [facturas, features, comm, filas, addons, cupoTel] = await Promise.all([
    leerCupoFacturasVista(sb, org),
    featuresDelPlan(sb, org),
    sb.from('comm_settings').select('voice_minutes_remaining, voice_minutes_purchased, phone_number, whatsapp_number').eq('organization_id', org).maybeSingle(),
    sb.from('phone_numbers').select('id, e164, label, capabilities, assigned_user_id, is_active').eq('organization_id', org).order('created_at', { ascending: true }),
    sb.from('subscription_addons').select('quantity').eq('organization_id', org).eq('addon_type', 'phone_number').eq('status', 'active'),
    leerCupoTelefonos(sb, org),
  ]);
  const c = comm.data as { voice_minutes_remaining: number | null; voice_minutes_purchased: number | null; phone_number: string | null; whatsapp_number: string | null } | null;
  const incluidos = Number(features?.voice_minutes_month);
  const minutos: MinutosVoz | null = c
    ? {
        restantes: Math.max(0, Number(c.voice_minutes_remaining) || 0),
        comprados: Math.max(0, Number(c.voice_minutes_purchased) || 0),
        incluidosMes: features?.voice_minutes_month != null && Number.isFinite(incluidos) ? incluidos : null,
      }
    : null;
  const filasTel = (filas.data ?? []) as FilaPhoneNumber[];
  const comprados = ((addons.data ?? []) as Array<{ quantity: number | null }>).reduce((s, f) => s + (Number(f.quantity) || 0), 0);
  const ids = [...new Set(filasTel.map((f) => f.assigned_user_id).filter((v): v is string => !!v))];
  const nombres: Record<string, string> = {};
  if (ids.length > 0) {
    const { data: perfiles } = await sb.from('profiles').select('id, first_name, last_name, email').in('id', ids);
    for (const p of (perfiles ?? []) as Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null }>) {
      nombres[p.id] = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || '';
    }
  }
  const lista = listaNumeros({ filas: filasTel, nombres, telefonoComm: c?.phone_number ?? null, whatsappComm: c?.whatsapp_number ?? null, comprados });
  const usados = lista.filter((n) => n.estado === 'activo' && !n.id.startsWith('comm:whatsapp')).length;
  return {
    facturas,
    minutos,
    numeros: { maximo: cupoTel.maximo, usados: Math.max(usados, cupoTel.usados), comprados, lista },
  };
}
