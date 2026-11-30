/**
 * Cupones de la tienda web para el chat de atención al cliente final (`ai-auto-response`). SOLO
 * lectura y SIN imports (Deno con `.ts`; Next y Jest sin extensión).
 *
 * Réplica de las reglas de la tienda (goadmin-websites, solo leído):
 * - `lib/coupons/validar-cupon.ts` (`validarCupon`): activo, ya empezó, sin vencer, con usos,
 *   cliente específico, usos por cliente, primera compra, compra mínima, porcentaje o valor fijo y
 *   tope de descuento. El orden de las comprobaciones es el mismo.
 * - `app/api/orders/route.ts`: UN cupón por pedido (`couponCode`), calculado sobre el subtotal, y
 *   el descuento del cupón se SUMA al de las promociones automáticas
 *   (`totalDiscountAmount = cupón + promociones`): no compiten entre sí.
 *
 * Privacidad: la IA nunca lista códigos. Solo describe el cupón cuyo código ESCRIBIÓ el cliente;
 * uno personal (`customer_id`) o de primera compra se describe sin confirmar a quién pertenece: el
 * checkout lo valida con la cuenta del cliente.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

export type MensajeChat = { content: string; role: string };

export interface FilaCupon {
  code: string;
  name?: string | null;
  discount_type?: string | null;
  discount_value?: number | string | null;
  min_purchase_amount?: number | string | null;
  max_discount_amount?: number | string | null;
  usage_limit?: number | string | null;
  usage_limit_per_customer?: number | string | null;
  usage_count?: number | string | null;
  start_date?: string | null;
  end_date?: string | null;
  is_active?: boolean | null;
  applies_to_first_purchase?: boolean | null;
  customer_id?: string | null;
  archived_at?: string | null;
}

/** El cliente habla de cupones o códigos de descuento (solo entonces se consulta la tabla). */
export function hablaDeCupones(mensajes: MensajeChat[]): boolean {
  const ultimos = mensajes.filter((m) => m.role === 'customer').slice(-3);
  return ultimos.some((m) => /cup[oó]n|c[oó]digo\s+(de\s+)?(descuento|promo)|bono\s+de\s+descuento/i.test(m.content || ''));
}

/** Cupones cuyo código escribió el cliente (palabra completa, sin importar mayúsculas). */
export function cuponesMencionados(filas: FilaCupon[], mensajes: MensajeChat[]): FilaCupon[] {
  const texto = mensajes
    .filter((m) => m.role === 'customer')
    .slice(-6)
    .map((m) => (m.content || '').toUpperCase())
    .join('\n');
  if (!texto) return [];
  return filas.filter((c) => {
    const code = String(c.code ?? '').trim().toUpperCase();
    if (code.length < 3) return false;
    const re = new RegExp(`(^|[^A-Z0-9_-])${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Z0-9_-])`);
    return re.test(texto);
  });
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function pesos(v: number): string {
  return `$${v.toLocaleString('es-CO')}`;
}

function fecha(v: string, zona: string | null | undefined): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: zona || 'America/Bogota' });
  } catch {
    return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Bogota' });
  }
}

/**
 * Un cupón escrito por el cliente, en una línea: si sirve hoy (mismo orden de `validarCupon`) y
 * sus condiciones. Lo que depende de la cuenta (personal, usos por cliente, primera compra) se
 * dice como condición: lo comprueba el checkout.
 */
export function lineaCupon(c: FilaCupon, ctx: { ahora: Date; zona?: string | null }): string {
  const code = String(c.code).trim().toUpperCase();
  const ahora = ctx.ahora.getTime();
  let estado: string | null = null;
  if (c.archived_at || !c.is_active) estado = 'NO VÁLIDO (inactivo)';
  else if (c.start_date && new Date(c.start_date).getTime() > ahora) estado = `TODAVÍA NO VIGENTE (empieza el ${fecha(c.start_date, ctx.zona)})`;
  else if (c.end_date && new Date(c.end_date).getTime() < ahora) estado = 'VENCIDO';
  else if (num(c.usage_limit) && (num(c.usage_count) ?? 0) >= (num(c.usage_limit) as number)) estado = 'AGOTADO (alcanzó su límite de usos)';
  if (estado) return `- Cupón ${code}: ${estado}. No lo ofrezcas como válido.`;

  const partes: string[] = [];
  const valor = num(c.discount_value) ?? 0;
  partes.push(c.discount_type === 'percentage' ? `${valor}% de descuento sobre el subtotal` : `${pesos(valor)} de descuento`);
  const tope = num(c.max_discount_amount);
  if (tope && tope > 0) partes.push(`descuento máximo ${pesos(tope)}`);
  const minimo = num(c.min_purchase_amount);
  if (minimo && minimo > 0) partes.push(`compra mínima ${pesos(minimo)}`);
  if (c.customer_id) partes.push('es un cupón personal: solo sirve con la cuenta del cliente al que se le dio (lo valida el checkout)');
  if (c.applies_to_first_purchase) partes.push('solo para la primera compra');
  const porCliente = num(c.usage_limit_per_customer);
  if (porCliente && porCliente > 0) partes.push(`máximo ${porCliente} ${porCliente === 1 ? 'uso' : 'usos'} por cliente`);
  const limite = num(c.usage_limit);
  if (limite && limite > 0) partes.push(`quedan ${Math.max(0, limite - (num(c.usage_count) ?? 0))} usos`);
  partes.push(c.end_date ? `hasta el ${fecha(c.end_date, ctx.zona)}` : 'sin fecha de fin');
  return `- Cupón ${code}: VÁLIDO hoy; ${partes.join('; ')}.`;
}

/** Regla de combinación del checkout para los cupones (`app/api/orders/route.ts`). */
export const REGLA_CUPONES =
  'CUPONES: se escribe UN cupón por pedido en el checkout. Su descuento se calcula sobre el subtotal y SE SUMA al de las promociones automáticas que apliquen (no compite con ellas); el valor exacto lo calcula el checkout. Nunca reveles ni inventes códigos: habla solo del cupón que el cliente escribió.';

/**
 * Bloque de cupones para el CONTEXTO ACTUAL: solo si el cliente habla de cupones en sus últimos
 * mensajes. Vacío si no aplica o si la lectura falla (queda console.error).
 */
export async function textoCuponesDelChat(
  supabase: ClienteDatos,
  organizationId: number,
  mensajes: MensajeChat[],
  ctx: { ahora?: Date; zona?: string | null } = {},
): Promise<string> {
  // Sin hablar de cupones no se consulta la tabla (cada mensaje del chat pasa por aquí).
  if (!hablaDeCupones(mensajes)) return '';
  try {
    const { data, error } = await supabase
      .from('coupons')
      .select('code, name, discount_type, discount_value, min_purchase_amount, max_discount_amount, usage_limit, usage_limit_per_customer, usage_count, start_date, end_date, is_active, applies_to_first_purchase, customer_id, archived_at')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .limit(500);
    if (error) throw error;
    const filas = (data ?? []) as FilaCupon[];
    const mencionados = cuponesMencionados(filas, mensajes);
    const ahora = ctx.ahora ?? new Date();
    let t = 'CUPONES ESCRITOS POR EL CLIENTE:\n';
    t += mencionados.length
      ? `${mencionados.slice(0, 3).map((c) => lineaCupon(c, { ahora, zona: ctx.zona })).join('\n')}\n`
      : '- El cliente no ha escrito un código que exista en la tienda. Si tiene uno, que lo escriba; no confirmes ni inventes códigos.\n';
    return `${t}${REGLA_CUPONES}\n\n`;
  } catch (e) {
    console.error('No se pudieron leer los cupones del chat:', e);
    return '';
  }
}
