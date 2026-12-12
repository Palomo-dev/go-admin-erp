/**
 * GET /api/me/organizaciones — las organizaciones de la persona, para el
 * selector del header (Figma `02 Componentes` › OrgPickerPanel / OrgRow).
 *
 * Cada fila lleva lo que el panel pinta: nombre, logo, rol, plan y estado
 * (activa / en prueba / suspendida). Antes el selector solo mostraba nombre y
 * rol, y el plan de otra organización no se podía leer desde el navegador: la
 * RLS de `subscriptions` solo deja ver las de la organización activa.
 *
 * Las membresías se leen con la sesión del usuario (RLS). Las suscripciones, con
 * el cliente de servicio, pero SOLO de las organizaciones de esas membresías:
 * nunca de un id que venga del cliente. El rol se devuelve como texto para
 * mostrarlo; no decide ningún permiso (regla 6).
 */
import { NextResponse } from 'next/server';
import { getServerUserClient } from '@/lib/supabase/server-user';
import { getServiceClient } from '@/lib/supabase/server-service';
import { isOrgAdminLike } from '@/lib/utils/orgAdmin';
import { elegirSuscripcionVigentePorOrganizacion } from '@/lib/subscriptions/suscripcionVigente';

export const dynamic = 'force-dynamic';

type EstadoOrg = 'activa' | 'prueba' | 'suspendida';

interface MembresiaFila {
  organization_id: number;
  role_id: number | null;
  is_super_admin: boolean | null;
  organizations: {
    id: number;
    name: string;
    logo_url: string | null;
    status: string | null;
    subdomain: string | null;
    owner_user_id: string | null;
  } | null;
  roles: { name: string | null } | null;
}

interface SuscripcionFila {
  organization_id: number;
  status: string | null;
  created_at: string;
  updated_at: string | null;
  plan_id: number | null;
  plans: { name: string | null; code: string | null } | null;
}

export async function GET() {
  const supabase = await getServerUserClient();
  const {
    data: { user },
    error: errorSesion,
  } = await supabase.auth.getUser();
  if (errorSesion || !user) {
    return NextResponse.json({ error: 'No hay sesión activa' }, { status: 401 });
  }

  const { data, error } = await supabase
    .from('organization_members')
    .select(
      'organization_id, role_id, is_super_admin, organizations:organizations (id, name, logo_url, status, subdomain, owner_user_id), roles:roles (name)'
    )
    .eq('user_id', user.id)
    .eq('is_active', true);

  if (error) {
    console.error('[api/me/organizaciones] membresías', error.message);
    return NextResponse.json({ error: 'No se pudieron leer las organizaciones' }, { status: 500 });
  }

  const membresias = ((data ?? []) as unknown as MembresiaFila[]).filter((m) => m.organizations);
  const ids = membresias.map((m) => m.organization_id);

  let suscripciones = new Map<number, SuscripcionFila>();
  if (ids.length > 0) {
    const { data: subs, error: errorSubs } = await getServiceClient()
      .from('subscriptions')
      .select('organization_id, status, created_at, updated_at, plan_id, plans(name, code)')
      .in('organization_id', ids)
      .order('created_at', { ascending: false });
    if (errorSubs) console.warn('[api/me/organizaciones] suscripciones', errorSubs.message);
    // La que rige en cada organización (como fn_plan_vigente): la más reciente activa, en prueba o con
    // pago pendiente; si no hay, la más reciente. Una cancelada más nueva no tapa a la vigente (SG-46).
    suscripciones = elegirSuscripcionVigentePorOrganizacion((subs ?? []) as unknown as SuscripcionFila[]);
  }

  const organizaciones = membresias
    .map((m) => {
      const org = m.organizations!;
      const sub = suscripciones.get(org.id);
      const plan = Array.isArray(sub?.plans) ? sub?.plans[0] : sub?.plans;
      const estado: EstadoOrg =
        org.status === 'suspended' || sub?.status === 'past_due' || sub?.status === 'unpaid' || sub?.status === 'canceled'
          ? 'suspendida'
          : sub?.status === 'trialing'
            ? 'prueba'
            : 'activa';
      return {
        id: org.id,
        nombre: org.name,
        logoUrl: org.logo_url,
        subdominio: org.subdomain,
        rol: m.roles?.name ?? null,
        plan: plan?.name ?? null,
        estado,
        // Decidido aquí, en el servidor, con el mismo criterio que
        // `requireOrgAdmin` (super admin o rol 1/2). «Mis organizaciones» lo
        // usa para ofrecer o no «Desactivar»; la ruta lo vuelve a comprobar.
        puedeAdministrar: isOrgAdminLike({ isSuperAdmin: m.is_super_admin === true, roleId: Number(m.role_id ?? 0) }),
        esPropietario: org.owner_user_id === user.id,
      };
    })
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));

  return NextResponse.json({ organizaciones }, { headers: { 'Cache-Control': 'private, no-store' } });
}
