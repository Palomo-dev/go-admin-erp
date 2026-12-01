/**
 * Organización › Módulos: qué puede hacer la organización con cada módulo y
 * cómo se agrupan en pantalla.
 *
 * - Los módulos BÁSICOS (`modules.is_core`) van siempre: candado «Incluido
 *   siempre», sin interruptor.
 * - El plan no elige cuáles módulos se pueden encender. `available_modules`
 *   no se usa como candado: cualquier opcional se enciende si queda cupo
 *   (la misma cuenta que `validate_module_activation`: tope del plan menos
 *   los básicos activos).
 * - Sin plan: «Disponible en el plan X», con X el plan activo más barato.
 * - Los módulos del TIPO de la organización (`organization_type_modules`,
 *   leídos con `fn_modulos_del_tipo`) no cuentan contra el cupo y se pueden
 *   encender sin importar el plan: es la misma regla de
 *   `validate_module_activation` (migración 20261201070000).
 *
 * Los grupos («verticales») salen de la sección del módulo en el catálogo de
 * navegación (`src/lib/navigation/catalog.ts`): no hay otra lista de módulos.
 */
import { CATALOGO_NAV, SECCIONES, moduloPorCodigo, type CodigoSeccion } from '@/lib/navigation/catalog';

export interface ModuloBase {
  code: string;
  name: string;
  description?: string | null;
  is_core?: boolean | null;
  rank?: number | null;
}

/**
 * `plans.module_config`. Decisión del dueño (2026-11-08, docs/design/
 * MODULO-NO-HABILITADO.md, pregunta 5): `available_modules` NO bloquea nada,
 * no se usa como candado y tampoco se borra (migraciones aditivas, sin DROP).
 * Ningún plan elige qué módulos trae: el único límite real es la CANTIDAD de
 * opcionales, `plans.max_modules` (`cupoOpcionales`). Por eso no existe una
 * causa «no incluido en tu plan» en la pantalla de módulo no habilitado: lo
 * que hay es «no cabe» (`limite`). Si algún día vuelve a usarse, esa pantalla
 * necesitará una causa nueva distinta de `limite`.
 */
export interface ConfigModulosPlan {
  available_modules?: string[] | null;
}

export interface PlanModulos {
  code: string;
  name: string;
  max_modules: number | null;
  price_cop_month?: number | string | null;
  is_active?: boolean | null;
  is_custom_enterprise?: boolean | null;
  module_config?: ConfigModulosPlan | null;
}

/** Códigos que el catálogo de planes escribe distinto que `modules.code`. */
const ALIAS: Record<string, string> = { transporte: 'transport', gym: 'memberships' };

export function codigoCanonico(codigo: string): string {
  return ALIAS[codigo] ?? codigo;
}

/**
 * Cualquier plan incluye todos los módulos. El tope es la cantidad
 * (`max_modules`), no `module_config.available_modules`. Sin plan, ninguno.
 */
export function planIncluye(plan: PlanModulos | null | undefined, codigo: string): boolean {
  return Boolean(plan) && codigoCanonico(codigo) !== '';
}

/** El plan activo más barato que incluye el módulo (excluye los «a medida»). */
export function planMinimoPara(planes: readonly PlanModulos[], codigo: string): PlanModulos | null {
  const candidatos = planes
    .filter((p) => p.is_active !== false && !p.is_custom_enterprise && Array.isArray(p.module_config?.available_modules))
    .filter((p) => planIncluye(p, codigo))
    .sort((a, b) => Number(a.price_cop_month ?? Infinity) - Number(b.price_cop_month ?? Infinity));
  return candidatos[0] ?? null;
}

export type EstadoModulo =
  | { tipo: 'basico' }
  | { tipo: 'activo' }
  | { tipo: 'disponible' }
  | { tipo: 'limite' }
  | { tipo: 'otroPlan'; plan: string | null };

export interface ContextoModulos {
  modulos: readonly ModuloBase[];
  activos: ReadonlySet<string>;
  plan: PlanModulos | null;
  planes: readonly PlanModulos[];
  /**
   * Módulos del tipo de la organización (`fn_modulos_del_tipo`). No cuentan
   * contra el cupo y se encienden sin importar el plan. Ausente = ninguno.
   */
  delTipo?: ReadonlySet<string>;
}

/** ¿Es un módulo del tipo de la organización? (fuera del cupo del plan). */
export function esDelTipo(ctx: Pick<ContextoModulos, 'delTipo'>, codigo: string): boolean {
  return ctx.delTipo?.has(codigoCanonico(codigo)) === true;
}

/** Cuántos opcionales caben (tope del plan − básicos activos), `null` = sin tope. */
export function cupoOpcionales(ctx: Pick<ContextoModulos, 'modulos' | 'plan'>): number | null {
  const max = ctx.plan?.max_modules;
  if (max == null) return null;
  const basicos = ctx.modulos.filter((m) => m.is_core).length;
  return Math.max(0, max - basicos);
}

/** Opcionales encendidos que cuentan contra el cupo: ni básicos ni del tipo de la organización. */
export function opcionalesActivos(ctx: Pick<ContextoModulos, 'modulos' | 'activos' | 'delTipo'>): number {
  return ctx.modulos.filter((m) => !m.is_core && ctx.activos.has(m.code) && !esDelTipo(ctx, m.code)).length;
}

export function estadoModulo(m: ModuloBase, ctx: ContextoModulos): EstadoModulo {
  if (m.is_core) return { tipo: 'basico' };
  if (ctx.activos.has(m.code)) return { tipo: 'activo' };
  // Del tipo de la organización: se enciende siempre, sin importar plan ni cupo.
  if (esDelTipo(ctx, m.code)) return { tipo: 'disponible' };
  if (!planIncluye(ctx.plan, m.code)) {
    return { tipo: 'otroPlan', plan: planMinimoPara(ctx.planes, m.code)?.name ?? null };
  }
  const cupo = cupoOpcionales(ctx);
  if (cupo !== null && opcionalesActivos(ctx) >= cupo) return { tipo: 'limite' };
  return { tipo: 'disponible' };
}

export interface GrupoModulos<T extends ModuloBase = ModuloBase> {
  /** `nucleo` para los básicos; si no, la sección del catálogo o `otros`. */
  clave: 'nucleo' | CodigoSeccion | 'otros';
  modulos: T[];
}

function seccionDe(codigo: string): CodigoSeccion | 'otros' {
  return moduloPorCodigo(codigoCanonico(codigo))?.seccion ?? 'otros';
}

/** Básicos primero; luego por sección del menú (Ventas, Gestión, Sistema…); dentro, por `rank`. */
export function agruparPorVertical<T extends ModuloBase>(modulos: readonly T[]): GrupoModulos<T>[] {
  const porRank = [...modulos].sort((a, b) => (a.rank ?? 9999) - (b.rank ?? 9999) || a.name.localeCompare(b.name, 'es'));
  const grupos: GrupoModulos<T>[] = [{ clave: 'nucleo', modulos: porRank.filter((m) => m.is_core) }];
  const orden: (CodigoSeccion | 'otros')[] = [...SECCIONES.map((s) => s.codigo), 'otros'];
  for (const clave of orden) {
    const lista = porRank.filter((m) => !m.is_core && seccionDe(m.code) === clave);
    if (lista.length) grupos.push({ clave, modulos: lista });
  }
  return grupos.filter((g) => g.modulos.length > 0);
}

/** ¿El catálogo conoce el módulo? (los que no, no tienen páginas que mostrar). */
export function moduloEnCatalogo(codigo: string): boolean {
  return CATALOGO_NAV.some((m) => m.codigo === codigoCanonico(codigo));
}

/** Filtro del buscador: nombre, descripción o nombre de alguna página. */
export function coincideModulo(m: ModuloBase, texto: string, paginas: readonly { name: string }[] = []): boolean {
  const q = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!q) return true;
  const pajar = `${m.name} ${m.description ?? ''} ${paginas.map((p) => p.name).join(' ')}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return pajar.includes(q);
}
