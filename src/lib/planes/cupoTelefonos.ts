/**
 * SG-38 §2.4 — tope de teléfonos del plan. Mismo criterio que el trigger
 * `fn_cupo_plan_telefono` (bloque G): `plans.features.max_phones` + complementos
 * `phone_number` activos. Los planes sin `max_phones` no tienen tope (los
 * clientes actuales no cambian). Lo usa el camino que guarda
 * `comm_settings.phone_number`, que no pasa por el trigger de `phone_numbers`.
 * Solo servidor.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export const MENSAJE_TOPE_TELEFONOS = (max: number) =>
  `Tu plan incluye ${max} teléfono(s) y ya los usaste. Compra un teléfono adicional en Plan para continuar.`;

export interface CupoTelefonos {
  /** null = sin tope. */
  maximo: number | null;
  usados: number;
}

/** Puro: ¿cabe un número más? */
export function cabeOtroTelefono(cupo: CupoTelefonos): boolean {
  return cupo.maximo == null || cupo.usados < cupo.maximo;
}

export async function leerCupoTelefonos(sb: SupabaseClient, orgId: number): Promise<CupoTelefonos> {
  const { data: sub } = await sb
    .from('subscriptions')
    .select('plans(features)')
    .eq('organization_id', orgId)
    .in('status', ['active', 'trialing', 'past_due'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const planes = (sub as { plans?: { features?: Record<string, unknown> | null } | Array<{ features?: Record<string, unknown> | null }> | null } | null)?.plans;
  const features = (Array.isArray(planes) ? planes[0]?.features : planes?.features) ?? null;
  const base = Number(features?.max_phones);
  if (features?.max_phones == null || !Number.isFinite(base)) return { maximo: null, usados: 0 };

  const [{ data: extras }, { count }] = await Promise.all([
    sb.from('subscription_addons').select('quantity').eq('organization_id', orgId).eq('addon_type', 'phone_number').eq('status', 'active'),
    sb.from('phone_numbers').select('id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('is_active', true),
  ]);
  const extra = ((extras ?? []) as Array<{ quantity?: number | null }>).reduce((s, f) => s + (Number(f.quantity) || 0), 0);
  return { maximo: base + extra, usados: count ?? 0 };
}

/**
 * ¿Se puede guardar `numero` como teléfono de la org? Un número que ya está
 * registrado y activo en `phone_numbers` no ocupa cupo nuevo.
 */
export async function puedeGuardarTelefono(sb: SupabaseClient, orgId: number, numero: string): Promise<{ ok: true } | { ok: false; mensaje: string }> {
  const cupo = await leerCupoTelefonos(sb, orgId);
  if (cupo.maximo == null) return { ok: true };
  const { data: yaEsta } = await sb
    .from('phone_numbers')
    .select('id')
    .eq('organization_id', orgId)
    .eq('e164', numero)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  if (yaEsta) return { ok: true };
  return cabeOtroTelefono(cupo) ? { ok: true } : { ok: false, mensaje: MENSAJE_TOPE_TELEFONOS(cupo.maximo) };
}
