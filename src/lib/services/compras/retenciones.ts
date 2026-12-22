/**
 * Retenciones de compra/venta y autorretenciones en el navegador.
 *
 * Todo pasa por RPC con guarda en la base; la organización es la de la sesión
 * y la base la vuelve a validar:
 * - `fn_retenciones_configuracion`: tipo, cuenta contable en compras (pasivo),
 *   cuenta en ventas / contrapartida (activo 1355), base de cálculo (subtotal/iva),
 *   bandera de autorretención, cuenta guardada (incluso si ya no existe o es de título)
 *   y base mínima en UVT.
 * - `fn_retencion_configurar`: cuenta pasivo, cuenta ventas/activo, base de cálculo,
 *   autorretención y base mínima. Exige finance.create o finance.approve.
 * - `fn_impuesto_vincular_cuenta`: cuenta de IVA generado / impuesto en ventas y
 *   cuenta de IVA descontable en compras.
 * - `fn_retenciones_cargar_plantilla`: las retenciones del país que falten.
 * - `fn_factura_compra_asiento_previo`: el asiento que armaría la confirmación.
 * - `fn_certificado_retenciones_proveedor`: lo retenido a un proveedor en un periodo.
 */
import { supabase } from '@/lib/supabase/config';
import type { BaseCalculoRetencion } from './logica';

export type { BaseCalculoRetencion };
export type ClaseRetencion = 'retefuente' | 'reteiva' | 'reteica';

export interface RetencionConfigurada {
  id: string;
  nombre: string;
  tarifa: number;
  activo: boolean;
  descripcion: string | null;
  plantillaId: number | null;
  codigo: string | null;
  clase: ClaseRetencion;
  baseMinimaUvt: number | null;
  /** Cuenta pasivo en compras (o crédito en autorretención). */
  cuenta: string;
  cuentaNombre: string | null;
  /** true si la organización eligió la cuenta; false si venía sin mapeo propio. */
  cuentaPropia: boolean;
  /** Código guardado en tax_account_mapping aunque ya no exista en PUC o sea de título. */
  cuentaGuardada?: string | null;
  /** false si la cuenta guardada ya no existe en chart_of_accounts. */
  cuentaExiste?: boolean;
  /** false si la cuenta guardada es de título (no de movimiento). */
  cuentaEsMovimiento?: boolean;
  /** Cuenta activo en ventas (1355xx) o contrapartida débito de autorretención. */
  cuentaVentas?: string | null;
  cuentaVentasNombre?: string | null;
  cuentaVentasEsMovimiento?: boolean;
  /** 'subtotal' (ReteFuente/ReteICA/Autorretención) o 'iva' (ReteIVA). */
  baseCalculo?: BaseCalculoRetencion;
  /** Autorretención Especial en Renta (Art. 114-1 E.T. / Dec. 2201). */
  esAutorretencion?: boolean;
}

export interface UvtVigente {
  anio: number;
  valor: number;
  norma: string | null;
}

export interface ConfiguracionRetenciones {
  pais: string;
  paisNombre: string | null;
  uvt: UvtVigente | null;
  plantillasPendientes: number;
  retenciones: RetencionConfigurada[];
}

export interface CuentaPasivo {
  codigo: string;
  nombre: string;
  parent_code: string | null;
}

export type CuentaActivo = CuentaPasivo;

export interface LineaAsientoPrevio {
  cuenta: string;
  nombre: string | null;
  descripcion: string | null;
  debito: number;
  credito: number;
}

export interface AsientoPrevio {
  ok: boolean;
  /** Por qué no hay asiento: no_borrador, no_rule, period_closed, error… */
  motivo: string | null;
  /** El asiento sale, pero con una advertencia (p. ej. withholding_exceeds_total). */
  aviso: string | null;
  detalle: string | null;
  lineas: LineaAsientoPrevio[];
  debitos: number;
  creditos: number;
  cuadra: boolean;
}

export interface ResumenCertificadoRetenciones {
  desde: string;
  hasta: string;
  facturas: number;
  conceptos: number;
  retefuente: number;
  reteiva: number;
  reteica: number;
  retenido: number;
}

type Crudo = Record<string, unknown>;

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const numONulo = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : num(v));
const textoONulo = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const esClase = (v: unknown): v is ClaseRetencion => v === 'retefuente' || v === 'reteiva' || v === 'reteica';
const esBaseCalculo = (v: unknown): v is BaseCalculoRetencion => v === 'subtotal' || v === 'iva';

function esErrorFirmaRpcAntigua(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  return e.code === 'PGRST202' || (typeof e.message === 'string' && e.message.includes('Could not find the function'));
}

export function aConfiguracionRetenciones(data: unknown): ConfiguracionRetenciones {
  const d = (data ?? {}) as Crudo;
  const uvt = (d.uvt ?? null) as Crudo | null;
  const filas = Array.isArray(d.retenciones) ? (d.retenciones as Crudo[]) : [];
  return {
    pais: textoONulo(d.pais) ?? '',
    paisNombre: textoONulo(d.pais_nombre),
    uvt: uvt && numONulo(uvt.valor) ? { anio: num(uvt.anio), valor: num(uvt.valor), norma: textoONulo(uvt.norma) } : null,
    plantillasPendientes: num(d.plantillas_pendientes),
    retenciones: filas.map((f) => {
      const clase: ClaseRetencion = esClase(f.clase) ? f.clase : 'retefuente';
      const cuenta = String(f.cuenta ?? '');
      const cuentaGuardada = textoONulo(f.cuenta_guardada) ?? (f.cuenta_propia === true ? textoONulo(cuenta) : null);
      const baseCalculo: BaseCalculoRetencion = esBaseCalculo(f.base_calculo)
        ? f.base_calculo
        : clase === 'reteiva'
          ? 'iva'
          : 'subtotal';
      return {
        id: String(f.id),
        nombre: String(f.nombre ?? ''),
        tarifa: num(f.tarifa),
        activo: f.activo === true,
        descripcion: textoONulo(f.descripcion),
        plantillaId: numONulo(f.plantilla_id),
        codigo: textoONulo(f.codigo),
        clase,
        baseMinimaUvt: numONulo(f.base_minima_uvt),
        cuenta,
        cuentaNombre: textoONulo(f.cuenta_nombre),
        cuentaPropia: f.cuenta_propia === true,
        cuentaGuardada,
        cuentaExiste: typeof f.cuenta_existe === 'boolean' ? f.cuenta_existe : true,
        cuentaEsMovimiento: typeof f.cuenta_es_movimiento === 'boolean' ? f.cuenta_es_movimiento : true,
        cuentaVentas: textoONulo(f.cuenta_ventas),
        cuentaVentasNombre: textoONulo(f.cuenta_ventas_nombre),
        cuentaVentasEsMovimiento:
          typeof f.cuenta_ventas_es_movimiento === 'boolean' ? f.cuenta_ventas_es_movimiento : true,
        baseCalculo,
        esAutorretencion: f.es_autorretencion === true,
      };
    }),
  };
}

export function aAsientoPrevio(data: unknown): AsientoPrevio {
  const d = (data ?? {}) as Crudo;
  const lineas = Array.isArray(d.lineas) ? (d.lineas as Crudo[]) : [];
  return {
    ok: d.ok === true,
    motivo: textoONulo(d.motivo),
    aviso: textoONulo(d.aviso),
    detalle: textoONulo(d.detalle),
    lineas: lineas.map((l) => ({
      cuenta: String(l.cuenta ?? ''),
      nombre: textoONulo(l.nombre),
      descripcion: textoONulo(l.descripcion),
      debito: num(l.debito),
      credito: num(l.credito),
    })),
    debitos: num(d.debitos),
    creditos: num(d.creditos),
    cuadra: d.cuadra === true,
  };
}

export function aResumenCertificado(data: unknown): ResumenCertificadoRetenciones {
  const d = (data ?? {}) as Crudo;
  const totales = (d.totales ?? {}) as Crudo;
  return {
    desde: String(d.desde ?? ''),
    hasta: String(d.hasta ?? ''),
    facturas: Array.isArray(d.facturas) ? d.facturas.length : 0,
    conceptos: Array.isArray(d.conceptos) ? d.conceptos.length : 0,
    retefuente: num(totales.retefuente),
    reteiva: num(totales.reteiva),
    reteica: num(totales.reteica),
    retenido: num(totales.retenido),
  };
}

export async function leerConfiguracionRetenciones(org: number): Promise<ConfiguracionRetenciones> {
  const { data, error } = await supabase.rpc('fn_retenciones_configuracion', { p_organization_id: org });
  if (error) throw error;
  return aConfiguracionRetenciones(data);
}

export interface ValoresConfigurarRetencion {
  cuenta: string | null;
  baseMinimaUvt: number | null;
  cuentaVentas?: string | null;
  baseCalculo?: BaseCalculoRetencion;
  esAutorretencion?: boolean;
}

/**
 * Configura las cuentas contables, base de cálculo, autorretención y base mínima.
 * Compatible con la firma de 4 parámetros mientras la migración nueva no se aplique.
 */
export async function configurarRetencion(
  org: number,
  id: string,
  valores: ValoresConfigurarRetencion,
): Promise<void> {
  const usaCamposNuevos =
    valores.cuentaVentas !== undefined ||
    valores.baseCalculo !== undefined ||
    valores.esAutorretencion !== undefined;

  if (usaCamposNuevos) {
    const { error } = await supabase.rpc('fn_retencion_configurar', {
      p_organization_id: org,
      p_id: id,
      p_cuenta: valores.cuenta,
      p_base_minima_uvt: valores.baseMinimaUvt,
      p_cuenta_ventas: valores.cuentaVentas ?? null,
      p_base_calculo: valores.baseCalculo ?? 'subtotal',
      p_es_autorretencion: valores.esAutorretencion ?? false,
    });
    if (!error) return;
    if (!esErrorFirmaRpcAntigua(error)) throw error;
  }

  const { error } = await supabase.rpc('fn_retencion_configurar', {
    p_organization_id: org,
    p_id: id,
    p_cuenta: valores.cuenta,
    p_base_minima_uvt: valores.baseMinimaUvt,
  });
  if (error) throw error;
}

/**
 * Vincula un impuesto (IVA, INC u otro) a su cuenta de ventas/pasivo y, para IVA,
 * opcionalmente a su cuenta de IVA descontable en compras (240810xx).
 * Compatible con la firma de 3 parámetros mientras la migración nueva no se aplique.
 */
export interface CuentasIvaTransaccion {
  cuentaCompras?: string | null;
  cuentaDevolucionVentas?: string | null;
  cuentaGastosServicios?: string | null;
  cuentaDevolucionCompras?: string | null;
}

export async function vincularCuentaImpuesto(
  org: number,
  impuestoId: string,
  cuenta: string,
  cuentaComprasOTransacciones?: string | null | CuentasIvaTransaccion,
): Promise<void> {
  const esObjeto =
    cuentaComprasOTransacciones !== null &&
    typeof cuentaComprasOTransacciones === 'object';
  const compras = (
    esObjeto ? cuentaComprasOTransacciones.cuentaCompras : cuentaComprasOTransacciones
  )?.trim() || null;
  const devVentas = esObjeto ? cuentaComprasOTransacciones.cuentaDevolucionVentas?.trim() || null : null;
  const gastos = esObjeto ? cuentaComprasOTransacciones.cuentaGastosServicios?.trim() || null : null;
  const devCompras = esObjeto ? cuentaComprasOTransacciones.cuentaDevolucionCompras?.trim() || null : null;

  if (esObjeto) {
    const { error } = await supabase.rpc('fn_impuesto_vincular_cuenta', {
      p_organization_id: org,
      p_id: impuestoId,
      p_cuenta: cuenta,
      p_cuenta_compras: compras,
      p_cuenta_dev_ventas: devVentas,
      p_cuenta_gastos: gastos,
      p_cuenta_dev_compras: devCompras,
    });
    if (!error) return;
    if (!esErrorFirmaRpcAntigua(error)) throw error;
  }

  if (cuentaComprasOTransacciones !== undefined) {
    const { error } = await supabase.rpc('fn_impuesto_vincular_cuenta', {
      p_organization_id: org,
      p_id: impuestoId,
      p_cuenta: cuenta,
      p_cuenta_compras: compras,
    });
    if (!error) return;
    if (!esErrorFirmaRpcAntigua(error)) throw error;
  }

  const { error } = await supabase.rpc('fn_impuesto_vincular_cuenta', {
    p_organization_id: org,
    p_id: impuestoId,
    p_cuenta: cuenta,
  });
  if (error) throw error;
}

export async function cargarPlantillaRetenciones(org: number): Promise<number> {
  const { data, error } = await supabase.rpc('fn_retenciones_cargar_plantilla', { p_organization_id: org });
  if (error) throw error;
  return num((data as Crudo | null)?.creadas);
}

/** Cuentas de pasivo activas de la organización. */
export async function cuentasDePasivo(org: number): Promise<CuentaPasivo[]> {
  const { data, error } = await supabase
    .from('chart_of_accounts')
    .select('account_code, name, parent_code')
    .eq('organization_id', org)
    .eq('type', 'liability')
    .eq('is_active', true)
    .order('account_code');
  if (error) throw error;
  return ((data ?? []) as Array<{ account_code: string; name: string; parent_code: string | null }>).map((c) => ({
    codigo: c.account_code,
    nombre: c.name,
    parent_code: c.parent_code,
  }));
}

/** Cuentas de activo activas de la organización (retenciones en ventas 1355xx y contrapartida de autorretención). */
export async function cuentasDeActivo(org: number): Promise<CuentaActivo[]> {
  const { data, error } = await supabase
    .from('chart_of_accounts')
    .select('account_code, name, parent_code')
    .eq('organization_id', org)
    .eq('type', 'asset')
    .eq('is_active', true)
    .order('account_code');
  if (error) throw error;
  return ((data ?? []) as Array<{ account_code: string; name: string; parent_code: string | null }>).map((c) => ({
    codigo: c.account_code,
    nombre: c.name,
    parent_code: c.parent_code,
  }));
}

/** Moneda en la que se expresa la UVT de un país: la de `countries.default_currency_code`. */
export async function monedaDePais(pais: string): Promise<string | null> {
  const { data, error } = await supabase.from('countries').select('default_currency_code').eq('code', pais).maybeSingle();
  if (error) throw error;
  return textoONulo((data as { default_currency_code?: string | null } | null)?.default_currency_code)?.trim().toUpperCase() ?? null;
}

export interface UvtPais {
  pais: string;
  /** Moneda de la UVT; la base mínima solo se compara con documentos en esa moneda. */
  moneda: string | null;
  valores: Map<number, number>;
}

/** UVT por año del país de la organización (`fiscal_uvt`). */
export async function uvtPorAnio(org: number): Promise<UvtPais> {
  const { data: o, error: errorOrg } = await supabase.from('organizations').select('country_code').eq('id', org).maybeSingle();
  if (errorOrg) throw errorOrg;
  const pais = ((o as { country_code?: string | null } | null)?.country_code ?? '').trim().toUpperCase() || 'COL';
  const [{ data, error }, moneda] = await Promise.all([
    supabase.from('fiscal_uvt').select('year, value').eq('country_code', pais),
    monedaDePais(pais),
  ]);
  if (error) throw error;
  return {
    pais,
    moneda,
    valores: new Map(((data ?? []) as Array<{ year: number; value: number | string }>).map((u) => [Number(u.year), num(u.value)])),
  };
}

export async function asientoPrevioCompra(facturaId: string): Promise<AsientoPrevio> {
  const { data, error } = await supabase.rpc('fn_factura_compra_asiento_previo', { p_id: facturaId });
  if (error) throw error;
  return aAsientoPrevio(data);
}

/** Días calendario de la zona de la organización, ambos incluidos. */
export async function resumenCertificadoRetenciones(
  org: number,
  proveedorId: number,
  desde: string,
  hasta: string,
): Promise<ResumenCertificadoRetenciones> {
  const { data, error } = await supabase.rpc('fn_certificado_retenciones_proveedor', {
    p_organization_id: org,
    p_supplier_id: proveedorId,
    p_desde: desde,
    p_hasta: hasta,
  });
  if (error) throw error;
  return aResumenCertificado(data);
}
