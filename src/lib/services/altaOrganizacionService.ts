/**
 * Alta de organización — ÚNICO punto (acceso v3, docs/design/AUTH-ACCESO-V2.md §13).
 *
 * Lo usan el asistente del registro (/auth/signup/organizacion) y el de
 * «Nueva organización» dentro de la app. Antes había tres copias con tablas de
 * planes distintas y sin transacción (regla 7 de CLAUDE.md).
 *
 * 1. `fn_alta_organizacion` (RPC transaccional, SECURITY INVOKER): organización,
 *    membresía del dueño, sucursal principal, suscripción con el plan y la
 *    prueba del catálogo y última organización del perfil.
 * 2. Después, sin bloquear el alta: tarifa por defecto, referido del vendedor
 *    (`?ref=`) y la suscripción de Stripe (con la tarjeta del paso de pago).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { setOrganizationDefaultTaxByCode, type CodigoTarifaPorDefecto } from '@/lib/services/defaultTaxService';
import {
  anioGratisSinTarjeta,
  codigoDeSeleccion,
  esPlanSoloAnual,
  planPorDefecto,
  type FilaPlan,
} from '@/lib/planes/catalogoPlanes';

export interface DatosAltaOrganizacion {
  organizacion: {
    nombre: string;
    razonSocial?: string;
    tipoId?: number | null;
    descripcion?: string;
    correo?: string;
    telefono?: string;
    sitioWeb?: string;
    nit?: string;
    dv?: string;
    direccion?: string;
    ciudad?: string;
    departamento?: string;
    paisCodigo: string;
    paisNombre?: string;
    municipioId?: string;
    codigoPostal?: string;
    colorPrimario?: string;
    colorSecundario?: string;
    subdominio?: string;
    logoUrl?: string | null;
  };
  sucursal: {
    nombre?: string;
    codigo?: string;
    direccion?: string;
    ciudad?: string;
    departamento?: string;
    departamentoCodigo?: string;
    paisCodigo?: string;
    paisNombre?: string;
    municipioId?: string;
    codigoPostal?: string;
    telefono?: string;
    correo?: string;
    nit?: string;
  };
  planCodigo: string;
  periodo: 'monthly' | 'yearly';
  sinPrueba: boolean;
  /** Zona horaria IANA del navegador (solo si coincide con el país elegido). */
  zonaHoraria?: string | null;
  tarifaPorDefecto?: CodigoTarifaPorDefecto;
  referido?: string | null;
  stripe?: {
    customerId?: string;
    paymentMethodId?: string;
    cupon?: string;
    nombreCliente?: string;
  };
}

export interface OrganizacionCreada {
  id: number;
  nombre: string;
  sucursalId: number;
}

/**
 * Plan del selector (`pro`, `business-yearly`, `esencial-yearly`…) → código del
 * catálogo. Sin lista fija de códigos (SG-38): si viene vacío o no está activo,
 * `resolverPlanDeAlta` usa el plan activo más barato.
 */
export function codigoPlan(seleccion: string): string {
  return codigoDeSeleccion(seleccion);
}

/**
 * Plan con que se da de alta: el elegido si está activo; si no, el activo más
 * barato. Ajusta el periodo (plan solo anual → 'yearly') y la prueba (año
 * gratis sin tarjeta → con prueba). PURO.
 */
export function resolverPlanDeAlta(
  datos: Pick<DatosAltaOrganizacion, 'planCodigo' | 'periodo' | 'sinPrueba'>,
  catalogo: FilaPlan[] | null | undefined,
): { planCodigo: string; periodo: 'monthly' | 'yearly'; sinPrueba: boolean; anioGratis: boolean } {
  const filas = catalogo ?? [];
  const elegido = filas.find((p) => p.code === datos.planCodigo && p.is_active !== false && !p.is_custom_enterprise);
  const plan = elegido ?? planPorDefecto(filas);
  if (!plan) return { planCodigo: datos.planCodigo, periodo: datos.periodo, sinPrueba: datos.sinPrueba, anioGratis: false };
  const anioGratis = anioGratisSinTarjeta(plan);
  return {
    planCodigo: plan.code,
    periodo: esPlanSoloAnual(plan) ? 'yearly' : datos.periodo,
    sinPrueba: anioGratis ? false : datos.sinPrueba,
    anioGratis,
  };
}

/** Cuerpo de la RPC (claves en español, las que lee `fn_alta_organizacion`). */
export function cuerpoRpcAlta(d: DatosAltaOrganizacion): Record<string, unknown> {
  const o = d.organizacion;
  const s = d.sucursal;
  return {
    plan_codigo: d.planCodigo,
    periodo: d.periodo,
    sin_prueba: d.sinPrueba,
    zona_horaria: d.zonaHoraria ?? null,
    organizacion: {
      nombre: o.nombre,
      razon_social: o.razonSocial,
      tipo_id: o.tipoId ?? null,
      descripcion: o.descripcion,
      correo: o.correo,
      telefono: o.telefono,
      sitio_web: o.sitioWeb,
      nit: o.nit,
      dv: o.dv,
      direccion: o.direccion,
      ciudad: o.ciudad,
      departamento: o.departamento,
      pais_codigo: o.paisCodigo,
      pais_nombre: o.paisNombre,
      municipio_id: o.municipioId,
      codigo_postal: o.codigoPostal,
      color_primario: o.colorPrimario,
      color_secundario: o.colorSecundario,
      subdominio: o.subdominio,
      logo_url: o.logoUrl ?? null,
    },
    sucursal: {
      nombre: s.nombre,
      codigo: s.codigo,
      direccion: s.direccion,
      ciudad: s.ciudad,
      departamento: s.departamento,
      departamento_codigo: s.departamentoCodigo,
      pais_codigo: s.paisCodigo,
      pais_nombre: s.paisNombre,
      municipio_id: s.municipioId,
      codigo_postal: s.codigoPostal,
      telefono: s.telefono,
      correo: s.correo,
      nit: s.nit,
    },
  };
}

export async function crearOrganizacionInicial(
  supabase: SupabaseClient,
  datos: DatosAltaOrganizacion,
  opciones: { fetchImpl?: typeof fetch } = {},
): Promise<OrganizacionCreada> {
  // SG-38: el plan sale del catálogo (sin 'pro' fijo de respaldo).
  let catalogo: FilaPlan[] | null = null;
  try {
    const { data: filas, error: errPlanes } = await supabase
      .from('plans')
      .select('id, code, name, is_active, is_custom_enterprise, price_usd_month, price_usd_year, trial_days, features')
      .eq('is_active', true);
    if (!errPlanes) catalogo = (filas ?? []) as FilaPlan[];
  } catch (e) {
    console.warn('[alta] No se pudo leer el catálogo de planes (se usa el elegido):', e);
  }
  const resuelto = resolverPlanDeAlta(datos, catalogo);
  datos = { ...datos, planCodigo: resuelto.planCodigo, periodo: resuelto.periodo, sinPrueba: resuelto.sinPrueba };

  const { data, error } = await supabase.rpc('fn_alta_organizacion', { p_datos: cuerpoRpcAlta(datos) });
  if (error) throw new Error(error.message);
  const r = data as { organization_id: number; branch_id: number } | null;
  if (!r?.organization_id) throw new Error('fn_alta_organizacion no devolvió la organización');
  const orgId = Number(r.organization_id);

  // Lo que sigue no bloquea el alta: si falla, se registra y se sigue.
  if (datos.tarifaPorDefecto) {
    try {
      await setOrganizationDefaultTaxByCode(supabase, orgId, datos.tarifaPorDefecto);
    } catch (e) {
      console.warn('[alta] No se pudo guardar la tarifa por defecto:', e);
    }
  }
  if (datos.referido) {
    try {
      const { error: errRef } = await supabase.rpc('fn_registrar_referido_vendedor', {
        p_referral_code: datos.referido,
        p_organization_id: orgId,
      });
      if (errRef) console.warn('[alta] No se pudo registrar el referido:', errRef.message);
    } catch (e) {
      console.warn('[alta] Error registrando el referido:', e);
    }
  }
  try {
    const f = opciones.fetchImpl ?? fetch;
    const res = await f('/api/stripe/create-subscription', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        organizationId: orgId,
        planCode: datos.planCodigo,
        billingPeriod: datos.periodo,
        useTrial: !datos.sinPrueba,
        customerName: datos.stripe?.nombreCliente,
        ...(datos.stripe?.customerId ? { existingCustomerId: datos.stripe.customerId } : {}),
        ...(datos.stripe?.paymentMethodId ? { paymentMethodId: datos.stripe.paymentMethodId } : {}),
        ...(datos.stripe?.cupon ? { couponCode: datos.stripe.cupon } : {}),
      }),
    });
    const cuerpo = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      subscriptionId?: string;
      customerId?: string;
      trialEnd?: string | null;
    };
    // Los datos de Stripe los guarda la propia ruta en el servidor: `subscriptions` no
    // admite escritura desde el navegador. Con el año gratis sin tarjeta la ruta NO
    // llama a Stripe: deja la suscripción local en prueba con la marca gratis_365_*
    // (cliente de servicio), igual que el trigger create_default_subscription.
    if (!(res.ok && cuerpo.success)) {
      console.warn('[alta] Stripe no creó la suscripción (la organización queda en prueba):', res.status);
    }
  } catch (e) {
    console.warn('[alta] Error llamando a Stripe (no bloquea):', e);
  }

  return { id: orgId, nombre: datos.organizacion.nombre, sucursalId: Number(r.branch_id) };
}
