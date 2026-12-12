import { supabase } from '@/lib/supabase/config';
import { Branch, OpeningHours } from '@/types/branch';
import { GeocodingService, type GeocodingError } from './geocodingService';
import { validateWebIdentityFormat } from '@/lib/utils/webIdentityValidation';
import { ORG_ADMIN_ROLE_IDS } from '@/lib/utils/orgAdmin';
import { isSupportedTimeZone } from '@/lib/utils/timezone';
import {
  invalidateBranchTimezoneCache,
  notifyTimezonesUpdated,
} from '@/lib/services/branchTimezoneService';
import { guardarZonaSucursal } from '@/lib/services/timezoneSettingsService';
import { errorDeCupo } from '@/lib/services/cupoPlanService';
import { normalizarHorario } from '@/lib/organizacion/horarioSede';
import { sincronizarPlantillaSede } from '@/lib/website/v2/sincronizarPlantillaSede';

/** Código de Postgres para «la columna no existe» (branches.timezone, fase A1). */
const UNDEFINED_COLUMN = '42703';

/**
 * Normaliza y valida la zona propia de una sucursal antes de escribirla.
 * '' y espacios se guardan como NULL (= hereda de la organización). Solo se
 * aceptan nombres IANA canónicos, igual que en `organizations.timezone`:
 * PostgREST acepta cualquier texto y `at time zone` fallaría luego con 22023.
 */
function normalizarZonaSucursal(timezone: string | null | undefined): string | null {
  const valor = typeof timezone === 'string' ? timezone.trim() : '';
  if (valor.length === 0) return null;
  if (!isSupportedTimeZone(valor)) {
    throw new Error(`Zona horaria no reconocida: ${valor}`);
  }
  return valor;
}

// Helper function to normalize opening hours format
// Conserva los turnos partidos (`tramos`) y deja open/close como envolvente:
// misma regla que el formulario (lib/organizacion/horarioSede.ts).
const normalizeOpeningHours = (entrada: unknown): OpeningHours | null => normalizarHorario(entrada);

/** Perfil del gerente que trae `getBranchesWithManagers`. */
export interface GerenteSucursal {
  id: string;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

export const branchService = {
  /**
   * Generate the next branch code for an organization
   * Format: SUC-{orgId}-{sequentialNumber} (e.g. SUC-125-002)
   * Main branch uses MAIN-001
   */
  async generateBranchCode(organizationId: number, isMain: boolean = false): Promise<string> {
    if (isMain) {
      return 'MAIN-001';
    }

    const { data, error } = await supabase
      .from('branches')
      .select('branch_code')
      .eq('organization_id', organizationId);

    if (error) {
      console.error('Error fetching branch codes:', error);
      return `SUC-${organizationId}-001`;
    }

    const codes = (data || []).map(b => b.branch_code).filter(Boolean);
    let maxNum = 0;

    codes.forEach(code => {
      const match = code?.match(/SUC-\d+-(\d+)/);
      if (match) {
        const num = parseInt(match[1], 10);
        if (num > maxNum) maxNum = num;
      }
    });

    const nextNum = maxNum + 1;
    return `SUC-${organizationId}-${String(nextNum).padStart(3, '0')}`;
  },

  /**
   * Get all branches for an organization
   */
  async getBranches(organizationId: number): Promise<Branch[]> {
    const { data, error } = await supabase
      .from('branches')
      .select('*')
      .eq('organization_id', organizationId)
      
    if (error) {
      console.error('Error fetching branches:', error);
      throw new Error(error.message);
    }

    return data || [];
  },

  /**
   * Get branches accessible to the current authenticated user.
   * - Admins / super admins: all organization branches.
   * - Regular members: only branches assigned in member_branches.
   * canSelectAll indica si tiene sentido ofrecer "Todas las sucursales" (>1 accesible).
   */
  async getAccessibleBranches(
    organizationId: number
  ): Promise<{ branches: Branch[]; canSelectAll: boolean }> {
    // SG-48: sucursales y membresía en paralelo, y el usuario de la sesión ya
    // cargada (getSession, local) en vez de auth.getUser() (viaje de red). Esto
    // solo decide qué se DIBUJA en el selector: el acceso real lo siguen
    // validando el servidor y RLS.
    const [all, member] = await Promise.all([
      this.getBranches(organizationId),
      (async () => {
        const { data: sessionData } = await supabase.auth.getSession();
        const userId = sessionData?.session?.user?.id;
        if (!userId) return null;
        const { data } = await supabase
          .from('organization_members')
          .select('id, role_id, is_super_admin')
          .eq('user_id', userId)
          .eq('organization_id', organizationId)
          .eq('is_active', true)
          .maybeSingle();
        return data;
      })(),
    ]);

    // Sin sesión o sin membresía activa: no restringimos (fail-open de UX, igual que antes)
    if (!member) {
      return { branches: all, canSelectAll: all.length > 1 };
    }

    // Regla 6: nunca por el nombre del rol. Mismo criterio que el servidor
    // (`isOrgAdminLike`) y que `GET /api/me/capacidades`.
    const isAdmin = member.is_super_admin === true || ORG_ADMIN_ROLE_IDS.includes(Number(member.role_id));

    if (isAdmin) {
      return { branches: all, canSelectAll: all.length > 1 };
    }

    const { data: assignments } = await supabase
      .from('member_branches')
      .select('branch_id')
      .eq('organization_member_id', member.id);

    const allowedIds = new Set((assignments || []).map((a: { branch_id: number }) => a.branch_id));
    // Fail-open: sin asignaciones mostramos todas (coincide con RLS legacy)
    const branches = allowedIds.size > 0 ? all.filter((b) => b.id != null && allowedIds.has(b.id)) : all;

    return { branches, canSelectAll: branches.length > 1 };
  },

  /**
   * Get a single branch by ID
   */
  async getBranchById(branchId: number): Promise<Branch> {
    const { data, error } = await supabase
      .from('branches')
      .select('*')
      .eq('id', branchId)
      .single();

    if (error) {
      console.error('Error fetching branch:', error);
      throw new Error(error.message);
    }

    return data;
  },

  /**
   * Create a new branch
   */
  async createBranch(branch: Branch): Promise<Branch> {
    try {
      // --- Validación de identidad web (Fase 6) ---
      // 1. Formato (defensa en profundidad — no confiar solo en el frontend)
      const formatErrors = validateWebIdentityFormat({
        slug: branch.slug,
        subdomain: branch.subdomain,
        custom_domain: branch.custom_domain,
      });
      if (formatErrors.length > 0) {
        throw new Error(`Formato inválido: ${formatErrors.join(', ')}`);
      }
      // 2. Unicidad contra la BD
      await this.validateWebIdentity(
        { slug: branch.slug, subdomain: branch.subdomain, custom_domain: branch.custom_domain },
        branch.organization_id
      );

      // Clean and format the branch data - only include columns that exist in DB
      const formattedBranch: Record<string, unknown> = {
        organization_id: branch.organization_id,
        name: branch.name,
        address: branch.address || null,
        city: branch.city || null,
        state: branch.state || null,
        country: branch.country || null,
        postal_code: branch.postal_code || null,
        latitude: branch.latitude || null,
        longitude: branch.longitude || null,
        phone: branch.phone || null,
        email: branch.email || null,
        manager_id: branch.manager_id || null,
        is_main: branch.is_main ?? false,
        tax_identification: branch.tax_identification || null,
        // Handle JSON fields - normalize opening hours
        opening_hours: normalizeOpeningHours(
          typeof branch.opening_hours === 'string' && branch.opening_hours
            ? JSON.parse(branch.opening_hours)
            : branch.opening_hours
        ),
        features: typeof branch.features === 'string' && branch.features
          ? JSON.parse(branch.features)
          : branch.features || null,
        capacity: branch.capacity || null,
        // Corrección QA R9: normalizar branch_type '' a null
        branch_type: branch.branch_type || null,
        zone: branch.zone || null,
        branch_code: branch.branch_code,
        is_active: branch.is_active ?? true,
        is_web_stock_source: branch.is_web_stock_source ?? false,
        // --- Identidad Web (Fase 6) ---
        slug: branch.slug || null,
        subdomain: branch.subdomain || null,
        custom_domain: branch.custom_domain || null,
        website_logo_url: branch.website_logo_url || null,
        website_cover_url: branch.website_cover_url || null,
        is_web_published: branch.is_web_published ?? false,
        // Al CREAR sí viaja en la fila: la sucursal todavía no tiene id, así
        // que no hay nada a lo que apuntar con PUT /api/organization/timezone,
        // y separarlo dejaría una ventana con la sucursal ya creada y sin
        // zona. Al EDITAR va por la ruta (permiso en servidor). El trigger
        // `trg_validate_branch_timezone` valida la zona en los dos caminos.
        timezone: normalizarZonaSucursal(branch.timezone),
      };

      // Corrección QA R2: validar que publicar requiera branch_type + slug.
      // Defensa en profundidad — el frontend también valida, pero un bypass
      // directo al service (script, otro consumidor) no debe poder persistir
      // un outlet publicado sin identidad resoluble.
      if (formattedBranch.is_web_published === true) {
        if (!formattedBranch.branch_type) {
          throw new Error('El tipo de negocio (branch_type) es obligatorio para publicar el outlet en la web');
        }
        if (!formattedBranch.slug) {
          throw new Error('El slug es obligatorio para publicar el outlet en la web');
        }
      }

      let { data, error } = await supabase
        .from('branches')
        .insert([formattedBranch])
        .select()
        .single();

      // Igual que en updateBranch: sin la columna de la fase A1 todavía,
      // se crea la sucursal sin zona propia (hereda) en vez de fallar.
      if (error && error.code === UNDEFINED_COLUMN) {
        console.warn('[timezone] branches.timezone todavía no existe; se crea sin zona propia.');
        delete formattedBranch.timezone;
        ({ data, error } = await supabase
          .from('branches')
          .insert([formattedBranch])
          .select()
          .single());
      }

      // Sin cupo en el plan (disparador de la base, auditoría 2026-10 P0-4):
      // el mensaje de la base ya dice cuántas permite el plan y qué hacer.
      const cupo = errorDeCupo(error);
      if (cupo) throw new Error(cupo.mensaje);
      if (error) {
        console.error('Error creating branch:', error, error.details, error.hint);
        throw new Error(`Error al crear sucursal: ${error.message}`);
      }

      invalidateBranchTimezoneCache(branch.organization_id);
      notifyTimezonesUpdated();

      // Con tipo de negocio, el sitio de la sede nace con la plantilla de ese tipo (en borrador).
      // No bloquea ni hace fallar el alta: ver `sincronizarPlantillaSede`.
      if (data?.branch_type) void sincronizarPlantillaSede(data.id);

      return data;
    } catch (err) {
      console.error('Error in createBranch:', err);
      const mensaje = err instanceof Error ? err.message : '';
      if (mensaje.includes('invalid input syntax for type uuid')) {
        throw new Error('Error: El ID del gerente debe ser un UUID válido o estar vacío');
      }
      throw new Error(mensaje || 'Error al crear la sucursal');
    }
  },

  /**
   * Update an existing branch.
   * `organizationId` es opcional: se usa para validar unicidad del slug por
   * org. Si no se pasa y hay campos web, se hace un getBranchById previo para
   * inferirlo.
   */
  async updateBranch(
    branchId: number,
    branch: Partial<Branch>,
    organizationId?: number
  ): Promise<Branch> {
    // --- Validación de identidad web (Fase 6) ---
    if (branch.slug !== undefined || branch.subdomain !== undefined || branch.custom_domain !== undefined) {
      // 1. Formato (defensa en profundidad)
      const formatErrors = validateWebIdentityFormat({
        slug: branch.slug,
        subdomain: branch.subdomain,
        custom_domain: branch.custom_domain,
      });
      if (formatErrors.length > 0) {
        throw new Error(`Formato inválido: ${formatErrors.join(', ')}`);
      }
      // 2. Unicidad contra la BD
      let orgId = organizationId;
      if (!orgId) {
        const existing = await this.getBranchById(branchId);
        orgId = existing.organization_id;
      }
      await this.validateWebIdentity(
        { slug: branch.slug, subdomain: branch.subdomain, custom_domain: branch.custom_domain },
        orgId,
        branchId
      );
    }

    // Format branch data - only include columns that exist in DB
    const formattedBranch: Record<string, unknown> = {};
    
    // Only include fields that are provided and exist in the database
    if (branch.name !== undefined) formattedBranch.name = branch.name;
    if (branch.address !== undefined) formattedBranch.address = branch.address;
    if (branch.city !== undefined) formattedBranch.city = branch.city;
    if (branch.state !== undefined) formattedBranch.state = branch.state;
    if (branch.country !== undefined) formattedBranch.country = branch.country;
    if (branch.postal_code !== undefined) formattedBranch.postal_code = branch.postal_code;
    if (branch.latitude !== undefined) formattedBranch.latitude = branch.latitude;
    if (branch.longitude !== undefined) formattedBranch.longitude = branch.longitude;
    if (branch.phone !== undefined) formattedBranch.phone = branch.phone;
    if (branch.email !== undefined) formattedBranch.email = branch.email;
    if (branch.manager_id !== undefined) formattedBranch.manager_id = branch.manager_id;
    if (branch.is_main !== undefined) formattedBranch.is_main = branch.is_main;
    if (branch.tax_identification !== undefined) formattedBranch.tax_identification = branch.tax_identification;
    if (branch.capacity !== undefined) formattedBranch.capacity = branch.capacity;
    // Corrección QA R9: normalizar branch_type '' a null
    if (branch.branch_type !== undefined) formattedBranch.branch_type = branch.branch_type || null;
    if (branch.zone !== undefined) formattedBranch.zone = branch.zone;
    // Cierre de fase A: la zona NO viaja en este UPDATE. Se escribe aparte,
    // por PUT /api/organization/timezone, que comprueba el permiso en el
    // servidor por id de rol y la pertenencia de la sucursal a la organización
    // de la SESIÓN (reglas duras 5 y 6). Se valida aquí igualmente para fallar
    // antes de tocar nada si el valor no es una zona IANA canónica.
    const zonaPedida =
      branch.timezone !== undefined ? normalizarZonaSucursal(branch.timezone) : undefined;
    if (branch.branch_code !== undefined) formattedBranch.branch_code = branch.branch_code;
    if (branch.is_active !== undefined) formattedBranch.is_active = branch.is_active;
    if (branch.is_web_stock_source !== undefined) formattedBranch.is_web_stock_source = branch.is_web_stock_source;
    // --- Identidad Web (Fase 6) ---
    if (branch.slug !== undefined) formattedBranch.slug = branch.slug || null;
    if (branch.subdomain !== undefined) formattedBranch.subdomain = branch.subdomain || null;
    if (branch.custom_domain !== undefined) formattedBranch.custom_domain = branch.custom_domain || null;
    if (branch.website_logo_url !== undefined) formattedBranch.website_logo_url = branch.website_logo_url || null;
    if (branch.website_cover_url !== undefined) formattedBranch.website_cover_url = branch.website_cover_url || null;
    if (branch.is_web_published !== undefined) formattedBranch.is_web_published = branch.is_web_published;

    // Corrección QA R2: validar que publicar requiera branch_type + slug.
    // Corrección QA R3 (Issue 2): resolver el valor efectivo de
    // is_web_published desde el payload o la branch existente, de modo que la
    // invariante se mantenga incluso cuando el caller no envía el flag en un
    // update parcial (la branch ya estaba publicada y se edita otro campo).
    // Corrección QA R3 (Issue 5): si se publica, re-validar el FORMATO de los
    // campos de identidad web existentes (no solo los que vienen en el payload).
    const needExistingForPublish =
      formattedBranch.is_web_published === undefined ||
      formattedBranch.branch_type === undefined ||
      formattedBranch.slug === undefined;
    let existingForPublish: Branch | null = null;
    if (needExistingForPublish) {
      existingForPublish = await this.getBranchById(branchId);
    }
    const effectiveIsWebPublished =
      formattedBranch.is_web_published ?? existingForPublish?.is_web_published ?? false;
    if (effectiveIsWebPublished === true) {
      const effectiveBranchType =
        formattedBranch.branch_type !== undefined
          ? formattedBranch.branch_type
          : existingForPublish?.branch_type;
      const effectiveSlug =
        formattedBranch.slug !== undefined
          ? formattedBranch.slug
          : existingForPublish?.slug;
      if (!effectiveBranchType) {
        throw new Error('El tipo de negocio (branch_type) es obligatorio para publicar el outlet en la web');
      }
      if (!effectiveSlug) {
        throw new Error('El slug es obligatorio para publicar el outlet en la web');
      }
      // Re-validar formato de los campos existentes cuando la publicación se
      // activa sin cambiar slug/subdomain/domain (defensa en profundidad).
      if (formattedBranch.is_web_published === true && existingForPublish) {
        const formatErrors = validateWebIdentityFormat({
          slug: existingForPublish.slug,
          subdomain: existingForPublish.subdomain,
          custom_domain: existingForPublish.custom_domain,
        });
        if (formatErrors.length > 0) {
          throw new Error(formatErrors.join(', '));
        }
      }
    }

    // Handle JSON fields - normalize opening hours
    if (branch.opening_hours !== undefined) {
      const parsedHours = typeof branch.opening_hours === 'string' 
        ? JSON.parse(branch.opening_hours) 
        : branch.opening_hours;
      formattedBranch.opening_hours = normalizeOpeningHours(parsedHours);
    }
    if (branch.features !== undefined) {
      formattedBranch.features = typeof branch.features === 'string' 
        ? JSON.parse(branch.features) 
        : branch.features;
    }

    // Primero la zona (igual que `organizations.timezone` se escribe antes que
    // `organization_settings`): si el servidor devuelve 403, o el trigger de la
    // base rechaza la zona con 22023, no debe quedar ya guardado el resto de
    // la ficha diciendo que todo fue bien.
    if (zonaPedida !== undefined) {
      await guardarZonaSucursal(branchId, zonaPedida);
    }

    // Tipo anterior: si cambia, el sitio de la sede pasa a la plantilla del tipo nuevo (o se
    // ofrece aplicarla si ya tiene contenido propio). Solo se lee cuando el tipo viaja.
    let tipoAnterior: string | null | undefined;
    if (formattedBranch.branch_type !== undefined) {
      tipoAnterior =
        existingForPublish?.branch_type ??
        ((await supabase.from('branches').select('branch_type').eq('id', branchId).maybeSingle()).data as { branch_type: string | null } | null)
          ?.branch_type ??
        null;
    }

    const { data, error } = await supabase
      .from('branches')
      .update(formattedBranch)
      .eq('id', branchId)
      .select()
      .single();

    if (error) {
      console.error('Error updating branch:', error);
      throw new Error(error.message);
    }

    if (tipoAnterior !== undefined && data?.branch_type && data.branch_type !== tipoAnterior) {
      void sincronizarPlantillaSede(branchId);
    }

    // Invalidar el caché de zonas: si no, la UI sigue formateando con la vieja.
    invalidateBranchTimezoneCache(data?.organization_id ?? organizationId);
    notifyTimezonesUpdated();

    return data;
  },

  /**
   * Valida unicidad de slug (por org), subdomain y custom_domain (globales).
   * Lanza Error si hay conflicto. Solo valida los campos presentes (no vacíos).
   * `excludeBranchId` permite excluir la propia branch al editar.
   *
   * Nota: esta función valida UNICIDAD. La validación de FORMATO se hace con
   * `validateWebIdentityFormat` (importada de webIdentityValidation.ts), que
   * debe llamarse junto con esta para defensa en profundidad.
   */
  async validateWebIdentity(
    data: { slug?: string | null; subdomain?: string | null; custom_domain?: string | null },
    organizationId: number,
    excludeBranchId?: number
  ): Promise<void> {
    // F6 R4 (Issue 2) — Normalizar subdomain y custom_domain a minúsculas
    // antes de validar unicidad, para que "MiSub" y "misub" se detecten como
    // duplicados (DNS es case-insensitive). El slug ya se valida en minúsculas
    // por regex, pero lo normalizamos por consistencia.
    const normalizedSlug = data.slug?.toLowerCase().trim();
    const normalizedSubdomain = data.subdomain?.toLowerCase().trim();
    const normalizedCustomDomain = data.custom_domain?.toLowerCase().trim();

    // Validar slug único por organización
    if (normalizedSlug) {
      let query = supabase
        .from('branches')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('slug', normalizedSlug);
      if (typeof excludeBranchId === 'number') query = query.neq('id', excludeBranchId);
      const { data: existing } = await query.maybeSingle();
      if (existing) {
        throw new Error(`El slug "${normalizedSlug}" ya lo usa otra sucursal de esta organización: ${existing.name}`);
      }
    }

    // Validar subdomain único global
    if (normalizedSubdomain) {
      let query = supabase
        .from('branches')
        .select('id, name, organization_id')
        .eq('subdomain', normalizedSubdomain);
      if (typeof excludeBranchId === 'number') query = query.neq('id', excludeBranchId);
      const { data: existing } = await query.maybeSingle();
      if (existing) {
        throw new Error(`El subdominio "${normalizedSubdomain}" ya está en uso por otra sucursal: ${existing.name}`);
      }
    }

    // Validar custom_domain único global
    if (normalizedCustomDomain) {
      let query = supabase
        .from('branches')
        .select('id, name, organization_id')
        .eq('custom_domain', normalizedCustomDomain);
      if (typeof excludeBranchId === 'number') query = query.neq('id', excludeBranchId);
      const { data: existing } = await query.maybeSingle();
      if (existing) {
        throw new Error(`El dominio "${normalizedCustomDomain}" ya está en uso por otra sucursal: ${existing.name}`);
      }
    }
  },

  /**
   * Activa/desactiva la publicación web de una sucursal (Fase 6).
   *
   * Antes de activar `is_web_published=true` valida que la branch tenga
   * `branch_type` y `slug` definidos (reglas de F4/F6): un outlet sin tipo de
   * negocio ni slug no es resoluble por el router público.
   *
   * `organizationId` es opcional (se infiere via getBranchById si no se pasa).
   */
  async setWebPublished(
    branchId: number,
    published: boolean,
    organizationId?: number
  ): Promise<Branch> {
    if (published) {
      // Si pasan organizationId podríamos validar unicidad, pero aquí solo
      // necesitamos la branch para verificar branch_type + slug.
      const branch = await this.getBranchById(branchId);
      if (!branch.branch_type) {
        throw new Error('El tipo de negocio (branch_type) es obligatorio para publicar el outlet en la web');
      }
      if (!branch.slug) {
        throw new Error('El slug es obligatorio para publicar el outlet en la web');
      }
      // F6 R4 (Issue 1) — Re-validar formato de identidad web antes de
      // activar is_web_published=true. Defensa en profundidad: un outlet
      // cuyo slug/subdomain/custom_domain fue guardado con formato inválido
      // (via bypass del service) no debe poder publicarse.
      const formatErrors = validateWebIdentityFormat({
        slug: branch.slug,
        subdomain: branch.subdomain,
        custom_domain: branch.custom_domain,
      });
      if (formatErrors.length > 0) {
        throw new Error(formatErrors.join(', '));
      }
      // organizationId se acepta para compatibilidad futura (validación de
      // unicidad al publicar); por ahora no se requiere una query extra.
      void organizationId;
    }

    const { data, error } = await supabase
      .from('branches')
      .update({ is_web_published: published })
      .eq('id', branchId)
      .select()
      .single();

    if (error) {
      console.error('Error setting web published:', error);
      throw new Error(error.message);
    }

    return data;
  },

  /**
   * Delete a branch
   */
  async deleteBranch(branchId: number): Promise<void> {
    const { error } = await supabase
      .from('branches')
      .delete()
      .eq('id', branchId);

    if (error) {
      console.error('Error deleting branch:', error);
      throw new Error(error.message);
    }
  },

  /**
   * Toggle branch active status
   */
  async toggleBranchStatus(branchId: number, isActive: boolean): Promise<Branch> {
    const { data, error } = await supabase
      .from('branches')
      .update({ is_active: isActive })
      .eq('id', branchId)
      .select()
      .single();

    if (error) {
      console.error('Error toggling branch status:', error);
      throw new Error(error.message);
    }

    return data;
  },

  /**
   * Set a branch as the main branch
   */
  async setMainBranch(organizationId: number, branchId: number): Promise<void> {
    // First, unset all branches as main
    const { error: resetError } = await supabase
      .from('branches')
      .update({ is_main: false })
      .eq('organization_id', organizationId);

    if (resetError) {
      console.error('Error resetting main branch status:', resetError);
      throw new Error(resetError.message);
    }

    // Then set the selected branch as main
    const { error } = await supabase
      .from('branches')
      .update({ is_main: true })
      .eq('id', branchId);

    if (error) {
      console.error('Error setting main branch:', error);
      throw new Error(error.message);
    }
  },

  /**
   * Assign or update a manager for a branch
   */
  async assignManager(branchId: number, managerId: string | null): Promise<Branch> {
    try {
      const { data, error } = await supabase
        .from('branches')
        .update({ manager_id: managerId })
        .eq('id', branchId)
        .select('*')
        .single();

      if (error) {
        console.error('Error assigning manager to branch:', error);
        throw new Error(error.message);
      }

      // Sincronizar member_branches: asignar el gerente como miembro de la sucursal
      if (managerId) {
        // Buscar el organization_member_id del usuario en la organización de la sucursal
        const { data: branch } = await supabase
          .from('branches')
          .select('organization_id')
          .eq('id', branchId)
          .single();

        if (branch?.organization_id) {
          const { data: member } = await supabase
            .from('organization_members')
            .select('id')
            .eq('user_id', managerId)
            .eq('organization_id', branch.organization_id)
            .maybeSingle();

          if (member?.id) {
            // Verificar si ya existe la asignación para no duplicar
            const { data: existing } = await supabase
              .from('member_branches')
              .select('id')
              .eq('organization_member_id', member.id)
              .eq('branch_id', branchId)
              .maybeSingle();

            if (!existing) {
              await supabase
                .from('member_branches')
                .insert({
                  organization_member_id: member.id,
                  branch_id: branchId,
                });
            }
          }
        }
      }

      return data;
    } catch (error) {
      console.error('Error assigning manager:', error);
      throw error;
    }
  },

  /**
   * Get branches with their manager information
   */
  async getBranchesWithManagers(organizationId: number): Promise<(Branch & { manager?: GerenteSucursal | null })[]> {
    const { data, error } = await supabase
      .from('branches')
      .select(`
        *,
        manager:profiles(id, first_name, last_name, email, avatar_url)
      `)
      .eq('organization_id', organizationId);
      
    if (error) {
      console.error('Error fetching branches with managers:', error);
      throw new Error(error.message);
    }

    return data || [];
  },

  /**
   * Geocode a branch and update its coordinates
   */
  async geocodeBranch(branchId: number): Promise<Branch> {
    try {
      // First get the branch
      const branch = await this.getBranchById(branchId);
      
      // Use the geocoding service
      const updatedBranch = await GeocodingService.geocodeBranch(branch);
      
      return updatedBranch;
    } catch (error) {
      console.error('Error geocoding branch:', error);
      throw error;
    }
  },

  /**
   * Geocode multiple branches for an organization
   */
  async geocodeOrganizationBranches(
    organizationId: number,
    onProgress?: (current: number, total: number, branchName: string) => void
  ): Promise<{ success: Branch[], errors: GeocodingError[] }> {
    try {
      const branches = await this.getBranches(organizationId);
      const branchesWithoutCoords = branches.filter(b => !b.latitude || !b.longitude);
      
      if (branchesWithoutCoords.length === 0) {
        return { success: branches, errors: [] };
      }

      const result = await GeocodingService.geocodeMultipleBranches(
        branchesWithoutCoords,
        onProgress
      );

      return result;
    } catch (error) {
      console.error('Error geocoding organization branches:', error);
      throw error;
    }
  },

  /**
   * Update branch coordinates manually
   */
  async updateBranchCoordinates(
    branchId: number, 
    latitude: number, 
    longitude: number
  ): Promise<Branch> {
    try {
      const { data, error } = await supabase
        .from('branches')
        .update({ latitude, longitude })
        .eq('id', branchId)
        .select()
        .single();

      if (error) {
        console.error('Error updating branch coordinates:', error);
        throw new Error(error.message);
      }

      return data;
    } catch (error) {
      console.error('Error updating branch coordinates:', error);
      throw error;
    }
  },

  /**
   * Find the nearest branch to given coordinates
   */
  async findNearestBranch(
    organizationId: number,
    targetLat: number,
    targetLng: number
  ): Promise<{ branch: Branch, distance: number } | null> {
    try {
      const branches = await this.getBranches(organizationId);
      return GeocodingService.findNearestBranch(targetLat, targetLng, branches);
    } catch (error) {
      console.error('Error finding nearest branch:', error);
      throw error;
    }
  },

  /**
   * Get branches with coordinate status
   */
  async getBranchesWithLocationStatus(organizationId: number): Promise<{
    withCoordinates: Branch[],
    withoutCoordinates: Branch[],
    total: number
  }> {
    try {
      const branches = await this.getBranches(organizationId);
      
      const withCoordinates = branches.filter(b => b.latitude && b.longitude);
      const withoutCoordinates = branches.filter(b => !b.latitude || !b.longitude);
      
      return {
        withCoordinates,
        withoutCoordinates,
        total: branches.length
      };
    } catch (error) {
      console.error('Error getting branches location status:', error);
      throw error;
    }
  },

};
