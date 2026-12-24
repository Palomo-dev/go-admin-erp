/**
 * Avisos automáticos al cliente (correo y WhatsApp) para el chat de atención (`ai-auto-response`),
 * el Laboratorio de IA y el GO Assistant (`consultar_avisos_cliente`): en qué momentos, por qué
 * canal, con qué condiciones y si DE VERDAD están saliendo.
 *
 * SOLO lectura y SIN imports (Deno con `.ts`; Next y Jest sin extensión). Filtra SIEMPRE por la
 * organización que recibe. No envía, no reenvía ni escribe nada: describe lo que ya hace
 * `src/lib/services/avisosClienteService.ts` (que NO se toca).
 *
 * Fuentes (las mismas del envío real):
 * - `web_order_notice_settings.moments`, normalizado con `normalizarMomentos` y
 *   `MOMENTOS_POR_DEFECTO` (copia de `src/lib/pos/pedidosWeb/avisosCliente.ts`, que importa zod y
 *   `@/…` y no se puede importar desde la Edge Function).
 * - Canal de WhatsApp: el envío (`sendWhatsApp` → `resolveChannel`/`listChannels` en
 *   `src/lib/services/crm/whatsapp/channelService.ts`) solo sale por un `channels` con
 *   `type = 'whatsapp'` y `status = 'active'` de la organización; si no hay, `NO_CHANNEL`.
 * - Lo que pasó de verdad: `web_order_notices` de los últimos 30 días (solo conteos; nunca el
 *   correo ni el teléfono del destinatario).
 * - Condiciones (`avisarClientePedido`): el correo solo si el pedido tiene `customer_email`
 *   (si no, `no_data`/`sin_correo`); el WhatsApp solo con `customer_phone` y canal activo.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

// ─── Copia de src/lib/pos/pedidosWeb/avisosCliente.ts (29-nov-2026) ───────────────────────────

export const MOMENTOS_AVISO = ['recibido', 'confirmado', 'listo', 'en_camino', 'entregado', 'rechazado'] as const;
export type MomentoAviso = (typeof MOMENTOS_AVISO)[number];

export type MomentosAviso = Record<MomentoAviso, Record<'email' | 'whatsapp', boolean>>;

/** Los valores del Figma (464:241318) cuando la organización no ha guardado nada. */
export const MOMENTOS_POR_DEFECTO: MomentosAviso = {
  recibido: { email: true, whatsapp: false },
  confirmado: { email: true, whatsapp: true },
  listo: { email: true, whatsapp: true },
  en_camino: { email: true, whatsapp: true },
  entregado: { email: true, whatsapp: false },
  rechazado: { email: true, whatsapp: true },
};

/** Normaliza el jsonb guardado: claves desconocidas fuera, las que falten con el valor por defecto. */
export function normalizarMomentos(valor: unknown): MomentosAviso {
  const fuente = valor && typeof valor === 'object' ? (valor as Record<string, unknown>) : {};
  const out = {} as MomentosAviso;
  for (const m of MOMENTOS_AVISO) {
    const fila = fuente[m] && typeof fuente[m] === 'object' ? (fuente[m] as Record<string, unknown>) : {};
    out[m] = {
      email: typeof fila.email === 'boolean' ? fila.email : MOMENTOS_POR_DEFECTO[m].email,
      whatsapp: typeof fila.whatsapp === 'boolean' ? fila.whatsapp : MOMENTOS_POR_DEFECTO[m].whatsapp,
    };
  }
  return out;
}

// ─── Fin de la copia ──────────────────────────────────────────────────────────────────────────

/** Pantalla donde se configuran (enlace de `AvisosClienteEnlace.tsx`). */
export const RUTA_AVISOS_CLIENTE = '/app/configuracion/pos/avisos-cliente';
/** Donde se conecta un canal de WhatsApp (Chat › Canales). */
export const RUTA_CANALES_CHAT = '/app/chat/canales';

/** Días hacia atrás de los conteos. */
export const DIAS_CONTEO_AVISOS = 30;

/** `sí` = configurado y hay canal; `sin_canal` = encendido pero sin canal de WhatsApp activo. */
export type EstadoWhatsappAviso = 'si' | 'no' | 'sin_canal';

export interface MomentoAvisoChat {
  correo: boolean;
  whatsapp: EstadoWhatsappAviso;
}

export interface ConteoCanalAviso {
  enviados: number;
  fallidos: number;
  sinDatos: number;
  /** `detail` de los fallidos / sin datos (NO_CHANNEL, sin_telefono, rate_limit_exceeded…). */
  motivos: Record<string, number>;
  /** Enviados por momento. */
  enviadosPorMomento: Record<string, number>;
}

export interface ConteosAvisos {
  dias: number;
  total: number;
  email: ConteoCanalAviso;
  whatsapp: ConteoCanalAviso;
  /** Se leyeron solo los más recientes (límite de filas). */
  truncado: boolean;
}

export interface AvisosChat {
  /** La org guardó su configuración (si no, la de fábrica). */
  guardados: boolean;
  whatsappActivo: boolean;
  momentos: Record<MomentoAviso, MomentoAvisoChat>;
  /** null si no se pudieron leer. */
  conteos: ConteosAvisos | null;
}

export interface FilaAvisoRegistrado {
  moment?: string | null;
  channel?: string | null;
  status?: string | null;
  detail?: string | null;
}

function conteoVacio(): ConteoCanalAviso {
  return { enviados: 0, fallidos: 0, sinDatos: 0, motivos: {}, enviadosPorMomento: {} };
}

/** Conteos por canal y estado (`sent`/`delivered` = enviado; `failed`; `no_data`). */
export function contarAvisos(filas: FilaAvisoRegistrado[], opciones: { dias?: number; truncado?: boolean } = {}): ConteosAvisos {
  const c: ConteosAvisos = { dias: opciones.dias ?? DIAS_CONTEO_AVISOS, total: 0, email: conteoVacio(), whatsapp: conteoVacio(), truncado: !!opciones.truncado };
  for (const f of filas) {
    const canal = f.channel === 'email' ? c.email : f.channel === 'whatsapp' ? c.whatsapp : null;
    if (!canal) continue;
    c.total += 1;
    if (f.status === 'sent' || f.status === 'delivered') {
      canal.enviados += 1;
      const m = f.moment || 'otro';
      canal.enviadosPorMomento[m] = (canal.enviadosPorMomento[m] ?? 0) + 1;
    } else if (f.status === 'failed' || f.status === 'no_data') {
      if (f.status === 'failed') canal.fallidos += 1;
      else canal.sinDatos += 1;
      const motivo = (f.detail || 'sin_detalle').slice(0, 60);
      canal.motivos[motivo] = (canal.motivos[motivo] ?? 0) + 1;
    }
  }
  return c;
}

export function armarAvisosChat(e: { moments: unknown; guardados: boolean; whatsappActivo: boolean; conteos?: ConteosAvisos | null }): AvisosChat {
  const normalizados = normalizarMomentos(e.guardados ? e.moments : null);
  const momentos = {} as Record<MomentoAviso, MomentoAvisoChat>;
  for (const m of MOMENTOS_AVISO) {
    momentos[m] = {
      correo: normalizados[m].email,
      whatsapp: !normalizados[m].whatsapp ? 'no' : e.whatsappActivo ? 'si' : 'sin_canal',
    };
  }
  return { guardados: e.guardados, whatsappActivo: e.whatsappActivo, momentos, conteos: e.conteos ?? null };
}

const MOMENTO_PALABRAS: Record<string, string> = {
  recibido: 'cuando recibimos el pedido',
  confirmado: 'cuando lo confirmamos',
  listo: 'cuando está listo (alistado)',
  en_camino: 'cuando sale a domicilio (en camino)',
  entregado: 'cuando se entrega',
  rechazado: 'si no podemos atenderlo',
  novedad: 'si hay una novedad en la entrega',
};

const MOMENTO_CORTO: Record<string, string> = {
  recibido: 'recibido',
  confirmado: 'confirmado',
  listo: 'listo',
  en_camino: 'en camino',
  entregado: 'entregado',
  rechazado: 'rechazado',
  novedad: 'novedad',
};

function unir(partes: string[]): string {
  if (partes.length <= 1) return partes.join('');
  return `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}`;
}

/**
 * ¿Se puede prometer el correo de ese momento? Configurado y, si la tienda ya tiene avisos
 * registrados, con al menos un correo enviado en ese momento en los últimos 30 días. Sin registros
 * (tienda sin pedidos recientes) manda la configuración.
 */
export function correoSeEnvia(a: AvisosChat, m: MomentoAviso): boolean {
  if (!a.momentos[m].correo) return false;
  if (!a.conteos || a.conteos.total === 0) return true;
  return (a.conteos.email.enviadosPorMomento[m] ?? 0) > 0;
}

/** ¿Se puede prometer el WhatsApp de ese momento? Canal activo y sin estar fallando todo. */
export function whatsappSeEnvia(a: AvisosChat, m: MomentoAviso): boolean {
  if (a.momentos[m].whatsapp !== 'si') return false;
  const w = a.conteos?.whatsapp;
  if (w && w.enviados === 0 && w.fallidos > 0) return false;
  return true;
}

/** Motivo de un aviso que no salió, en palabras, para el equipo (sin datos del cliente). */
export function motivoAviso(detalle: string | null | undefined): string {
  switch (detalle) {
    case 'NO_CHANNEL':
      return 'la tienda no tiene un canal de WhatsApp conectado';
    case 'sin_correo':
      return 'el pedido no tiene correo';
    case 'sin_telefono':
      return 'el pedido no tiene teléfono';
    case 'NO_PHONE':
      return 'el número de WhatsApp no es válido';
    case 'OPTED_OUT':
      return 'el cliente pidió no recibir WhatsApp';
    case 'rate_limit_exceeded':
      return 'falla temporal del servicio de correo';
    default:
      return 'no se pudo enviar';
  }
}

/** Motivos internos de la tienda: al cliente no se le cuentan (el aviso se omite). */
const MOTIVOS_INTERNOS = new Set(['NO_CHANNEL']);

/** Motivo de un aviso que no salió, dicho al cliente. `null` si es interno y no se menciona. */
function motivoParaCliente(detalle: string | null | undefined): string | null {
  if (detalle && MOTIVOS_INTERNOS.has(detalle)) return null;
  switch (detalle) {
    case 'sin_correo':
      return 'el pedido no tiene correo';
    case 'sin_telefono':
      return 'el pedido no tiene teléfono';
    case 'NO_PHONE':
      return 'el número de WhatsApp no es válido';
    case 'OPTED_OUT':
      return 'pediste no recibir WhatsApp';
    default:
      return 'no se pudo enviar';
  }
}

/**
 * Bloque `AVISOS AL CLIENTE (datos reales; …):` del prompt ESTABLE. Lo lee la IA que atiende al
 * comprador: solo dice qué le llega; ni canales sin conectar ni otros motivos internos.
 */
export function textoAvisosCliente(a: AvisosChat, opciones: { dominio?: string | null } = {}): string {
  const consulta = opciones.dominio ? ` en https://${opciones.dominio}/consultar-pedido` : '';
  const waSi = MOMENTOS_AVISO.filter((m) => whatsappSeEnvia(a, m));
  let s = `AVISOS AL CLIENTE (datos reales; llegan solo al correo${waSi.length ? ' y al WhatsApp' : ''} que el cliente dejó en el pedido):\n`;

  const correoSi = MOMENTOS_AVISO.filter((m) => correoSeEnvia(a, m));
  const correoSinEnvios = MOMENTOS_AVISO.filter((m) => a.momentos[m].correo && !correoSeEnvia(a, m));
  s += correoSi.length
    ? `- Por correo: ${unir(correoSi.map((m) => MOMENTO_PALABRAS[m]))}.\n`
    : '- Por correo: hoy no se envían avisos automáticos.\n';
  if (correoSinEnvios.length) {
    s += `- Por correo, sin envíos en los últimos ${a.conteos?.dias ?? DIAS_CONTEO_AVISOS} días (no lo prometas): ${unir(correoSinEnvios.map((m) => MOMENTO_PALABRAS[m]))}.\n`;
  }
  s += waSi.length
    ? `- Por WhatsApp: ${unir(waSi.map((m) => MOMENTO_PALABRAS[m]))}.\n`
    : '- Por WhatsApp: hoy no se envían avisos automáticos (no los prometas ni expliques por qué).\n';

  const enCamino = [correoSeEnvia(a, 'en_camino') ? 'un correo' : null, whatsappSeEnvia(a, 'en_camino') ? 'un WhatsApp' : null].filter(Boolean) as string[];
  s += enCamino.length
    ? `- Cuando sale a domicilio (en camino): le llega ${unir(enCamino)}.\n`
    : `- Cuando sale a domicilio (en camino): hoy no se envía aviso automático; el cliente puede seguirlo con su número de pedido o de guía${consulta}.\n`;
  s += waSi.length
    ? '- Condiciones: el correo solo llega si el pedido tiene correo; el WhatsApp, si el pedido tiene teléfono.\n'
    : '- Condiciones: el correo solo llega si el pedido tiene correo.\n';
  s += `- Siempre puede consultar el estado con su número de pedido o de guía${consulta}.\n`;
  return s;
}

/** Resumen para el GO Assistant (equipo interno): por momento y canal, con el motivo real. */
export function resumenAvisosInterno(a: AvisosChat): Array<{ momento: MomentoAviso; correo: string; whatsapp: string }> {
  return MOMENTOS_AVISO.map((m) => ({
    momento: m,
    correo: a.momentos[m].correo ? (correoSeEnvia(a, m) ? 'sí' : 'configurado, sin envíos recientes') : 'no',
    whatsapp: a.momentos[m].whatsapp === 'no' ? 'no' : a.momentos[m].whatsapp === 'sin_canal' ? 'configurado pero sin canal conectado' : whatsappSeEnvia(a, m) ? 'sí' : 'configurado, fallando',
  }));
}

const TABLA_NO_EXISTE = /does not exist|could not find the table|schema cache/i;
function tablaAusente(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || TABLA_NO_EXISTE.test(error.message ?? ''));
}

/** Filas por página de PostgREST (max-rows). */
const PAGINA = 1000;

/**
 * Lee configuración, canal y conteos. `maxFilas` acota la lectura de `web_order_notices` (los más
 * recientes); el chat usa el valor por defecto, el GO Assistant uno mayor. Si falla todo, `null`.
 */
export async function cargarAvisosChat(
  supabase: ClienteDatos,
  organizationId: number,
  opciones: { ahora?: Date; maxFilas?: number } = {},
): Promise<AvisosChat | null> {
  try {
    const ahora = opciones.ahora ?? new Date();
    const desde = new Date(ahora.getTime() - DIAS_CONTEO_AVISOS * 24 * 3600 * 1000).toISOString();
    const maxFilas = Math.max(PAGINA, opciones.maxFilas ?? 2000);

    const leerConteos = async (): Promise<ConteosAvisos | null> => {
      const filas: FilaAvisoRegistrado[] = [];
      for (let desdeFila = 0; desdeFila < maxFilas; desdeFila += PAGINA) {
        const { data, error } = await supabase
          .from('web_order_notices')
          .select('moment, channel, status, detail')
          .eq('organization_id', organizationId)
          .gte('created_at', desde)
          .order('created_at', { ascending: false })
          .range(desdeFila, desdeFila + PAGINA - 1);
        if (error) {
          if (!tablaAusente(error)) console.error('No se pudieron contar los avisos:', error.message ?? error);
          return tablaAusente(error) ? contarAvisos([]) : null;
        }
        const pagina = (data ?? []) as FilaAvisoRegistrado[];
        filas.push(...pagina);
        if (pagina.length < PAGINA) return contarAvisos(filas);
      }
      return contarAvisos(filas, { truncado: true });
    };

    const [ajustes, canal, conteos] = await Promise.all([
      supabase.from('web_order_notice_settings').select('moments').eq('organization_id', organizationId).maybeSingle(),
      supabase.from('channels').select('id').eq('organization_id', organizationId).eq('type', 'whatsapp').eq('status', 'active').limit(1),
      leerConteos(),
    ]);
    if (canal?.error) throw canal.error;
    const guardados = !ajustes?.error && !!ajustes?.data;
    if (ajustes?.error && !tablaAusente(ajustes.error)) console.error('No se pudieron leer los ajustes de avisos; se usan los de fábrica:', ajustes.error.message ?? ajustes.error);
    return armarAvisosChat({
      moments: ajustes?.data?.moments ?? null,
      guardados,
      whatsappActivo: Array.isArray(canal?.data) && canal.data.length > 0,
      conteos,
    });
  } catch (e) {
    console.error('No se pudieron leer los avisos al cliente:', e);
    return null;
  }
}

// ─── Avisos de UN pedido (contexto dinámico) ──────────────────────────────────────────────────

export interface AvisoDePedido {
  moment: string;
  channel: string;
  status: string;
  detail?: string | null;
}

/**
 * Pega a cada pedido sus avisos registrados (`web_order_notices.web_order_id`), en UNA consulta.
 * Sin destinatario: nunca se lee el correo ni el teléfono. Si falla, los pedidos salen sin avisos.
 */
export async function adjuntarAvisos<T extends { id?: string | null }>(
  supabase: ClienteDatos,
  organizationId: number,
  pedidos: T[],
): Promise<Array<T & { avisos?: AvisoDePedido[] }>> {
  const ids = pedidos.map((p) => p.id).filter((x): x is string => typeof x === 'string' && x.length > 0);
  if (ids.length === 0) return pedidos;
  try {
    const { data, error } = await supabase
      .from('web_order_notices')
      .select('web_order_id, moment, channel, status, detail')
      .eq('organization_id', organizationId)
      .in('web_order_id', ids)
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) throw error;
    const por = new Map<string, AvisoDePedido[]>();
    for (const f of (data ?? []) as Array<AvisoDePedido & { web_order_id: string }>) {
      const lista = por.get(f.web_order_id) ?? [];
      lista.push({ moment: f.moment, channel: f.channel, status: f.status, detail: f.detail ?? null });
      por.set(f.web_order_id, lista);
    }
    return pedidos.map((p) => ({ ...p, avisos: (p.id && por.get(p.id)) || [] }));
  } catch (e) {
    console.error('No se pudieron leer los avisos de los pedidos:', e);
    return pedidos;
  }
}

/**
 * Línea `AVISOS DE ESTE PEDIDO:` (vacía si no se leyeron). Dice qué salió y por qué canal, o por
 * qué no salió; nunca el correo ni el teléfono. Al cliente no se le cuentan los motivos internos;
 * el equipo (`audiencia: 'interno'`, GO Assistant) los ve todos.
 */
export function lineaAvisosPedido(
  p: { avisos?: AvisoDePedido[] | null; customer_email?: string | null },
  opciones: { audiencia?: 'cliente' | 'interno' } = {},
): string {
  const interno = opciones.audiencia === 'interno';
  if (!Array.isArray(p.avisos)) return '';
  const partes: string[] = [];
  const vistos = new Set<string>();
  // El último intento de cada momento y canal es el que vale.
  for (const a of [...p.avisos].reverse()) {
    const clave = `${a.moment}|${a.channel}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    const canal = a.channel === 'email' ? 'correo' : a.channel === 'whatsapp' ? 'WhatsApp' : a.channel;
    const momento = MOMENTO_CORTO[a.moment] ?? String(a.moment || '').replace(/_/g, ' ');
    if (a.status === 'sent' || a.status === 'delivered') partes.unshift(`${canal} «${momento}» enviado`);
    else if (a.status === 'queued') partes.unshift(`${canal} «${momento}» en cola`);
    else if (interno) partes.unshift(`${canal} «${momento}» no salió (${motivoAviso(a.detail)})`);
    else {
      const motivo = motivoParaCliente(a.detail);
      if (motivo) partes.unshift(`${canal} «${momento}» no salió (${motivo})`);
    }
  }
  let t = `  AVISOS DE ESTE PEDIDO: ${partes.length ? partes.join('; ') : 'ninguno registrado'}\n`;
  if ('customer_email' in p && !p.customer_email) t += '  (El pedido no tiene correo: no recibe avisos por correo.)\n';
  return t;
}
