/**
 * Tiempos de despacho configurados (Configuración › Ventas › Pedidos online › Tiempos por
 * defecto, `organization_settings` con `key = 'pedidos_online_tiempos'`) para el prompt del chat
 * de atención y el Laboratorio de IA. SOLO lectura. Sin imports (Deno + Next + Jest).
 *
 * La lectura y la resolución son COPIA de `src/lib/pos/pedidosWeb/tiemposPedidos.ts`
 * (`leerTiempo`, `normalizarAjustesTiempos`, `tiemposDeFabrica`, `tiemposGenerales`,
 * `tiemposDeSede`, `verticalDeTipo`, `FABRICA_ENTREGA_COMERCIO`): ese archivo importa `@/…` y no
 * se puede cargar en la Edge Function. La prueba `tiemposDespachoChat.test.ts` compara las dos
 * con los mismos datos; si cambias la original, copia el cambio aquí.
 *
 * El texto es orientativo: la fecha guardada en el pedido manda (lo dice el prompt).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

export const CLAVE_TIEMPOS_PEDIDOS = 'pedidos_online_tiempos';

type UnidadTiempo = 'minutos' | 'horas' | 'dias';
export interface Tiempo {
  valor: number;
  unidad: UnidadTiempo;
}
export const TIPOS_TIEMPO = ['domicilio', 'transportadora', 'recoger'] as const;
export type TipoTiempo = (typeof TIPOS_TIEMPO)[number];
interface TiemposDeTipo {
  alistar?: Tiempo;
  entrega?: Tiempo;
}
export interface TiemposResueltos {
  alistar: Tiempo;
  entrega: Tiempo | null;
}
type TiemposPorTipo = Partial<Record<TipoTiempo, TiemposDeTipo>>;
export interface AjustesTiemposPedidos {
  por_tipo: TiemposPorTipo;
  por_sede: Record<string, TiemposPorTipo>;
  usar_en_confirmacion_automatica: boolean;
  contar_desde_apertura: boolean;
}
export type VerticalTiempos = 'comercio' | 'restaurante';

// ─── Copia de tiemposPedidos.ts ───────────────────────────────────────────────────────────────

const VALOR_MAXIMO = 999;

export function verticalDeTipo(typeId: number | null | undefined): VerticalTiempos {
  return (typeId ?? 3) === 3 ? 'comercio' : 'restaurante';
}

const DIA: Tiempo = { valor: 1, unidad: 'dias' };
export const FABRICA_ENTREGA_COMERCIO: Readonly<Tiempo> = Object.freeze({ valor: 15, unidad: 'dias' as const });
const MEDIA_HORA: Tiempo = { valor: 30, unidad: 'minutos' };

export function tiemposDeFabrica(vertical: VerticalTiempos): Record<TipoTiempo, TiemposResueltos> {
  if (vertical === 'comercio') {
    return {
      domicilio: { alistar: { ...DIA }, entrega: { ...FABRICA_ENTREGA_COMERCIO } },
      transportadora: { alistar: { ...DIA }, entrega: { ...FABRICA_ENTREGA_COMERCIO } },
      recoger: { alistar: { ...DIA }, entrega: null },
    };
  }
  return {
    domicilio: { alistar: { ...MEDIA_HORA }, entrega: { ...MEDIA_HORA } },
    transportadora: { alistar: { ...MEDIA_HORA }, entrega: { ...MEDIA_HORA } },
    recoger: { alistar: { ...MEDIA_HORA }, entrega: null },
  };
}

const AJUSTES_TIEMPOS_VACIOS: AjustesTiemposPedidos = {
  por_tipo: {},
  por_sede: {},
  usar_en_confirmacion_automatica: false,
  contar_desde_apertura: false,
};

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function leerTiempo(raw: unknown, minimo = 0): Tiempo | null {
  if (!esObjeto(raw)) return null;
  const n = typeof raw.valor === 'string' && raw.valor.trim() !== '' ? Number(raw.valor) : raw.valor;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const valor = Math.round(n);
  if (valor < minimo || valor > VALOR_MAXIMO) return null;
  const u = typeof raw.unidad === 'string' ? raw.unidad.trim().toLowerCase() : '';
  const unidad = ({ minutos: 'minutos', minutes: 'minutos', horas: 'horas', hours: 'horas', dias: 'dias', días: 'dias', days: 'dias' } as Record<string, UnidadTiempo>)[u];
  return unidad ? { valor, unidad } : null;
}

function leerTipo(raw: unknown, tipo: TipoTiempo): TiemposDeTipo | null {
  if (!esObjeto(raw)) return null;
  const alistar = leerTiempo(raw.alistar, 1);
  const entrega = tipo === 'recoger' ? null : leerTiempo(raw.entrega, 0);
  if (!alistar && !entrega) return null;
  return { ...(alistar ? { alistar } : {}), ...(entrega ? { entrega } : {}) };
}

function leerPorTipo(raw: unknown): TiemposPorTipo {
  const salida: TiemposPorTipo = {};
  if (!esObjeto(raw)) return salida;
  for (const tipo of TIPOS_TIEMPO) {
    const t = leerTipo(raw[tipo], tipo);
    if (t) salida[tipo] = t;
  }
  return salida;
}

export function normalizarAjustesTiempos(raw: unknown): AjustesTiemposPedidos {
  if (!esObjeto(raw)) return { ...AJUSTES_TIEMPOS_VACIOS, por_tipo: {}, por_sede: {} };
  const por_sede: Record<string, TiemposPorTipo> = {};
  if (esObjeto(raw.por_sede)) {
    for (const [clave, valor] of Object.entries(raw.por_sede)) {
      if (!/^[1-9]\d{0,9}$/.test(clave)) continue;
      const t = leerPorTipo(valor);
      if (Object.keys(t).length > 0) por_sede[clave] = t;
    }
  }
  return {
    por_tipo: leerPorTipo(raw.por_tipo),
    por_sede,
    usar_en_confirmacion_automatica: raw.usar_en_confirmacion_automatica === true,
    contar_desde_apertura: raw.contar_desde_apertura === true,
  };
}

export function tiemposGenerales(ajustes: AjustesTiemposPedidos | null, vertical: VerticalTiempos): Record<TipoTiempo, TiemposResueltos> {
  const fabrica = tiemposDeFabrica(vertical);
  const salida = {} as Record<TipoTiempo, TiemposResueltos>;
  for (const tipo of TIPOS_TIEMPO) {
    const g = ajustes?.por_tipo[tipo];
    salida[tipo] = {
      alistar: g?.alistar ?? fabrica[tipo].alistar,
      entrega: tipo === 'recoger' ? null : g?.entrega ?? fabrica[tipo].entrega,
    };
  }
  return salida;
}

export function tiemposDeSede(
  ajustes: AjustesTiemposPedidos | null,
  sedeId: number | string,
  vertical: VerticalTiempos,
): Record<TipoTiempo, TiemposResueltos> {
  const generales = tiemposGenerales(ajustes, vertical);
  const propios = ajustes?.por_sede[String(sedeId)];
  if (!propios) return generales;
  const salida = {} as Record<TipoTiempo, TiemposResueltos>;
  for (const tipo of TIPOS_TIEMPO) {
    salida[tipo] = {
      alistar: propios[tipo]?.alistar ?? generales[tipo].alistar,
      entrega: tipo === 'recoger' ? null : propios[tipo]?.entrega ?? generales[tipo].entrega,
    };
  }
  return salida;
}

// ─── Fin de la copia ──────────────────────────────────────────────────────────────────────────

export interface TiemposChat {
  generales: Record<TipoTiempo, TiemposResueltos>;
  /** Qué tipos tiene guardados la organización (el resto es valor de fábrica). */
  propios: Partial<Record<TipoTiempo, boolean>>;
  /** Sedes con tiempos propios. */
  porSede: Array<{ sedeId: number; nombre: string; tiempos: Record<TipoTiempo, TiemposResueltos> }>;
}

const UNIDAD_TEXTO: Record<UnidadTiempo, [string, string]> = {
  minutos: ['minuto', 'minutos'],
  horas: ['hora', 'horas'],
  dias: ['día', 'días'],
};

/** «2 días», «1 día», «30 minutos». */
export function tiempoEnPalabras(t: Tiempo): string {
  const [uno, varios] = UNIDAD_TEXTO[t.unidad];
  return `${t.valor} ${t.valor === 1 ? uno : varios}`;
}

/** Arma los tiempos del chat con lo guardado (o sin fila: todo de fábrica). */
export function armarTiemposChat(
  settings: unknown,
  typeId: number | null | undefined,
  sedes: Array<{ id: number; name?: string | null }> = [],
): TiemposChat {
  const ajustes = settings == null ? null : normalizarAjustesTiempos(settings);
  const vertical = verticalDeTipo(typeId);
  const propios: Partial<Record<TipoTiempo, boolean>> = {};
  for (const tipo of TIPOS_TIEMPO) propios[tipo] = !!ajustes?.por_tipo[tipo];
  const porSede = Object.keys(ajustes?.por_sede ?? {})
    .map((clave) => {
      const id = Number(clave);
      const sede = sedes.find((s) => Number(s.id) === id);
      if (!sede) return null;
      return { sedeId: id, nombre: sede.name || `Sede ${id}`, tiempos: tiemposDeSede(ajustes, id, vertical) };
    })
    .filter((x): x is { sedeId: number; nombre: string; tiempos: Record<TipoTiempo, TiemposResueltos> } => x !== null);
  return { generales: tiemposGenerales(ajustes, vertical), propios, porSede };
}

/** Lee los tiempos de la organización. Cualquier fallo = valores de fábrica (nunca rompe el chat). */
export async function cargarTiemposChat(supabase: ClienteDatos, organizationId: number): Promise<TiemposChat> {
  try {
    const [fila, org, sedes] = await Promise.all([
      supabase.from('organization_settings').select('settings').eq('organization_id', organizationId).eq('key', CLAVE_TIEMPOS_PEDIDOS).maybeSingle(),
      supabase.from('organizations').select('type_id').eq('id', organizationId).maybeSingle(),
      supabase.from('branches').select('id, name').eq('organization_id', organizationId).eq('is_active', true),
    ]);
    return armarTiemposChat(fila?.data?.settings ?? null, org?.data?.type_id ?? null, (sedes?.data ?? []) as Array<{ id: number; name?: string | null }>);
  } catch (e) {
    console.error('No se pudieron leer los tiempos de despacho; se usan los de fábrica:', e);
    return armarTiemposChat(null, null, []);
  }
}

const NOMBRE_TIPO: Record<TipoTiempo, string> = {
  domicilio: 'Domicilio',
  transportadora: 'Envío por transportadora',
  recoger: 'Recoger en tienda',
};

function lineaTipo(tipo: TipoTiempo, t: TiemposResueltos): string {
  return t.entrega
    ? `${NOMBRE_TIPO[tipo]}: ${tiempoEnPalabras(t.alistar)} de alistado + ${tiempoEnPalabras(t.entrega)} de entrega`
    : `${NOMBRE_TIPO[tipo]}: listo en ${tiempoEnPalabras(t.alistar)}`;
}

/** Tiempos en palabras para `estadoPedidoChat` (rango orientativo de un pedido sin fecha). */
export function tiemposOrientativos(t: TiemposChat, sedeId?: number | null): Partial<Record<TipoTiempo, { alistar: string; entrega: string | null }>> {
  const base = (sedeId != null && t.porSede.find((s) => s.sedeId === Number(sedeId))?.tiempos) || t.generales;
  const salida: Partial<Record<TipoTiempo, { alistar: string; entrega: string | null }>> = {};
  for (const tipo of TIPOS_TIEMPO) {
    salida[tipo] = { alistar: tiempoEnPalabras(base[tipo].alistar), entrega: base[tipo].entrega ? tiempoEnPalabras(base[tipo].entrega as Tiempo) : null };
  }
  return salida;
}

/** Bloque `TIEMPOS DE DESPACHO CONFIGURADOS:` del prompt estable. */
export function textoTiempos(t: TiemposChat): string {
  let s = 'TIEMPOS DE DESPACHO CONFIGURADOS (aproximados; si el pedido trae fecha estimada, manda esa fecha):\n';
  for (const tipo of TIPOS_TIEMPO) {
    s += `- ${lineaTipo(tipo, t.generales[tipo])}${t.propios[tipo] ? '' : ' (valor por defecto)'}\n`;
  }
  for (const sede of t.porSede) {
    s += `- Sede ${sede.nombre}: ${TIPOS_TIEMPO.map((tipo) => lineaTipo(tipo, sede.tiempos[tipo])).join('; ')}\n`;
  }
  return s;
}
