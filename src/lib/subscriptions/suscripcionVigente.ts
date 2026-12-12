/**
 * Suscripción que rige a una organización — UNA sola regla para cliente, servidor y middleware (edge).
 *
 * Copia el criterio de la función SQL `fn_plan_vigente` (y de `get_current_plan`):
 *   1. la más reciente con estado active, trialing o past_due (y con plan);
 *   2. solo si no hay ninguna vigente, la más reciente de cualquier estado, para seguir mostrando
 *      «cancelada» cuando de verdad no queda ninguna vigente.
 * «Más reciente» = created_at desc, luego updated_at desc (igual que el SQL).
 *
 * Por qué existe: una organización puede tener varias filas (prueba/año gratis + Stripe). Leer «la más
 * reciente por created_at» sin mirar el estado hacía que una fila cancelada más nueva que la vigente
 * dejara la cuenta congelada (SG-46). Este archivo no importa nada, para que lo use también el edge.
 */

/** Estados que dan el plan (igual que fn_plan_vigente). */
export const ESTADOS_SUSCRIPCION_VIGENTE = ['active', 'trialing', 'past_due'] as const;

/** Orden «más reciente primero» (igual que fn_plan_vigente) para URLs de PostgREST (middleware/edge). */
export const ORDEN_SUSCRIPCION_RECIENTE_REST = 'order=created_at.desc,updated_at.desc';

/** Filtro de estados vigentes para URLs de PostgREST (middleware/edge). */
export const FILTRO_VIGENTE_REST = `status=in.(${ESTADOS_SUSCRIPCION_VIGENTE.join(',')})&plan_id=not.is.null`;

export interface FilaSuscripcionElegible {
  status?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  plan_id?: number | null;
}

export function esEstadoVigente(status: string | null | undefined): boolean {
  return status != null && (ESTADOS_SUSCRIPCION_VIGENTE as readonly string[]).includes(status);
}

function marca(valor: string | null | undefined): number {
  if (!valor) return Number.NEGATIVE_INFINITY;
  const t = Date.parse(valor);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
}

/** -1 si `a` es más reciente que `b` (orden descendente, estable con los empates). */
function masRecientePrimero(a: FilaSuscripcionElegible, b: FilaSuscripcionElegible): number {
  const porCreacion = marca(b.created_at) - marca(a.created_at);
  if (porCreacion !== 0) return porCreacion < 0 ? -1 : 1;
  const porCambio = marca(b.updated_at) - marca(a.updated_at);
  if (porCambio !== 0) return porCambio < 0 ? -1 : 1;
  return 0;
}

/**
 * Elige la suscripción que rige entre las filas de UNA organización.
 * Si las filas traen `plan_id` y es nulo, no cuentan como vigentes (igual que el SQL); si la consulta
 * no lo trae, no se exige.
 */
export function elegirSuscripcionVigente<T extends FilaSuscripcionElegible>(filas: readonly T[] | null | undefined): T | null {
  if (!filas || filas.length === 0) return null;
  const ordenadas = [...filas].sort(masRecientePrimero);
  const vigente = ordenadas.find((f) => esEstadoVigente(f.status) && f.plan_id !== null);
  return vigente ?? ordenadas[0] ?? null;
}

/** Igual que `elegirSuscripcionVigente`, para filas de VARIAS organizaciones (una por organization_id). */
export function elegirSuscripcionVigentePorOrganizacion<T extends FilaSuscripcionElegible & { organization_id: number | string }>(
  filas: readonly T[] | null | undefined,
): Map<number, T> {
  const grupos = new Map<number, T[]>();
  for (const fila of filas ?? []) {
    const org = Number(fila.organization_id);
    const lista = grupos.get(org);
    if (lista) lista.push(fila);
    else grupos.set(org, [fila]);
  }
  const elegidas = new Map<number, T>();
  for (const [org, lista] of grupos) {
    const elegida = elegirSuscripcionVigente(lista);
    if (elegida) elegidas.set(org, elegida);
  }
  return elegidas;
}

/** Lo mínimo que usa `leerSuscripcionVigente` del cliente de supabase-js (sirve para anon, usuario y service role). */
interface ConstructorConsulta {
  select(columnas: string): ConstructorConsulta;
  eq(columna: string, valor: unknown): ConstructorConsulta;
  in(columna: string, valores: readonly unknown[]): ConstructorConsulta;
  not(columna: string, operador: string, valor: unknown): ConstructorConsulta;
  order(columna: string, opciones: { ascending: boolean }): ConstructorConsulta;
  limit(n: number): ConstructorConsulta;
  maybeSingle(): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}
export interface ClienteConSuscripciones {
  from(tabla: string): unknown;
}

export interface ResultadoSuscripcion<T> {
  data: T | null;
  error: { message: string } | null;
}

/**
 * Lee la suscripción que rige a la organización con dos consultas acotadas (la segunda solo si no hay
 * ninguna vigente), sin traer todas las filas ni depender de un `limit` arbitrario:
 *   1) más reciente con status in (active, trialing, past_due) y plan;
 *   2) si no hay: la más reciente de cualquier estado.
 * `columnas` es el `select` de PostgREST (puede traer relaciones, p. ej. `plans(name)`).
 */
export async function leerSuscripcionVigente<T = Record<string, unknown>>(
  db: ClienteConSuscripciones,
  organizationId: number | string,
  columnas: string,
): Promise<ResultadoSuscripcion<T>> {
  const base = () =>
    (db.from('subscriptions') as ConstructorConsulta)
      .select(columnas)
      .eq('organization_id', organizationId);
  const recientes = (c: ConstructorConsulta) =>
    c.order('created_at', { ascending: false }).order('updated_at', { ascending: false }).limit(1);

  const vigente = await recientes(
    base().in('status', ESTADOS_SUSCRIPCION_VIGENTE).not('plan_id', 'is', null),
  ).maybeSingle();
  if (vigente.error) return { data: null, error: vigente.error };
  if (vigente.data) return { data: vigente.data as T, error: null };

  const cualquiera = await recientes(base()).maybeSingle();
  if (cualquiera.error) return { data: null, error: cualquiera.error };
  return { data: (cualquiera.data as T | null) ?? null, error: null };
}
