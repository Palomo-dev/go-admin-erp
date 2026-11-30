/**
 * Cola de correos al comprador (encargo «Correos al comprador — arreglo», 2026-11-25; retomado el
 * 2026-11-30: «si las guías de despacho cambian de estado, que le lleguen correos a la persona»).
 * SOLO servidor: la corre el cron `/api/cron/avisos-comprador` cada minuto con service role.
 *
 * Dos tipos de fila de `web_order_notices` (canal correo):
 * - `queued`: la encoló la BASE cuando cambió el estado (migración 20261130120000:
 *   `trg_web_orders_aviso_comprador` para listo / en camino / entregado, que también se mueven
 *   desde Logística por la sincronización envío ↔ pedido, y `trg_shipments_aviso_comprador` para
 *   la novedad o intento de entrega). Una por pedido y aviso (la novedad, una por intento): la
 *   llave de idempotencia es ÚNICA, así que un cambio repetido, un reintento del webhook de la
 *   transportadora o el aviso directo de Pedidos online no la duplican.
 * - `retrying`: un envío que el proveedor rechazó por exceso de envíos o una caída. Se vuelve a
 *   mandar el MISMO mensaje con la MISMA llave a los 1, 2, 5, 15 y 60 minutos; si se agotan, queda
 *   «No salió» (`failed`, detalle `agotado`) con «Reenviar» en el pedido y un aviso en la campana.
 *
 * Antes de mandar una fila `queued` se revisa que siga teniendo sentido: el aviso encendido en los
 * ajustes de la tienda y el pedido todavía en ese estado (si en el minuto de espera ya se entregó,
 * no sale «en camino»). Si no, la fila se borra: era solo un turno en la cola.
 *
 * Nunca envía dos veces: la fila se reclama antes de enviar (`next_retry_at` + estado) y el
 * proveedor recibe la llave de idempotencia.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import { defaultLocale, isValidLocale, type Locale } from '@/i18n/config';
import { ESPERAS_REINTENTO_MIN, leerAjustesAvisos, type CorreoArmado, type ExtraCorreo } from '@/lib/services/avisosClienteService';
import { armarCorreoAviso, enviarAvisoEstado, pedidoParaCorreo } from '@/lib/services/orderStatusEmailService';
import { datosEnvioParaAviso } from '@/lib/services/logistica/avisosEnvioService';
import type { MomentoAviso } from '@/lib/pos/pedidosWeb/avisosCliente';
import type { EstadoCorreoPedido } from '@/lib/pos/pedidosWeb/correosComprador';

/** Momentos que encola la base. */
export const MOMENTOS_COLA = ['listo', 'en_camino', 'entregado', 'novedad'] as const;
export type MomentoCola = (typeof MOMENTOS_COLA)[number];

const ESTADO_DE_MOMENTO: Record<MomentoCola, EstadoCorreoPedido> = {
  listo: 'ready',
  en_camino: 'in_delivery',
  entregado: 'delivered',
  novedad: 'novedad',
};

/** Reintentos máximos (uno por espera). */
export const MAX_REINTENTOS = ESPERAS_REINTENTO_MIN.length;

/** Reclamo: mientras se envía, nadie más toma la fila (y si el proceso muere, vuelve en 10 min). */
const RECLAMO_MS = 10 * 60_000;

interface FilaCola {
  id: string;
  organization_id: number;
  web_order_id: string;
  moment: string;
  status: 'queued' | 'retrying';
  attempts: number | null;
  payload: (CorreoArmado & { idempotencia?: string }) | null;
  idempotency_key: string | null;
  shipment_id: string | null;
  next_retry_at: string | null;
}

export interface ResultadoCola {
  revisadas: number;
  enviadas: number;
  reintentando: number;
  agotadas: number;
  omitidas: number;
  fallidas: number;
}

/**
 * ¿El aviso encolado sigue vigente? Puro. Listo, en camino y entregado: el pedido sigue en ese
 * estado. Novedad: el envío sigue en intento fallido.
 */
export function avisoVigente(momento: string, estadoPedido: string | null | undefined, estadoEnvio: string | null | undefined): boolean {
  switch (momento) {
    case 'listo':
      return estadoPedido === 'ready';
    case 'en_camino':
      return estadoPedido === 'in_delivery';
    case 'entregado':
      return estadoPedido === 'delivered';
    case 'novedad':
      return estadoEnvio === 'failed_attempt';
    default:
      return false;
  }
}

/**
 * Qué hacer tras un intento fallido. Puro. `reintentosHechos`: reintentos ya hechos ANTES de este
 * intento (0 para el primer envío de una fila `queued`, que aún no es un reintento).
 */
export function siguienteIntento(
  primerEnvio: boolean,
  reintentosHechos: number,
  ahora: Date,
): { estado: 'retrying'; attempts: number; proximo: string } | { estado: 'failed'; attempts: number } {
  const hechos = primerEnvio ? 0 : reintentosHechos + 1;
  if (hechos >= MAX_REINTENTOS) return { estado: 'failed', attempts: hechos };
  return { estado: 'retrying', attempts: hechos, proximo: new Date(ahora.getTime() + ESPERAS_REINTENTO_MIN[hechos] * 60_000).toISOString() };
}

async function estadoEnvioDe(db: SupabaseClient, organizationId: number, fila: FilaCola): Promise<string | null> {
  let q = db.from('shipments').select('status').eq('organization_id', organizationId);
  q = fila.shipment_id ? q.eq('id', fila.shipment_id) : q.eq('source_type', 'web_order').eq('source_id', fila.web_order_id).order('created_at', { ascending: false }).limit(1);
  const { data } = await q.maybeSingle();
  return (data as { status?: string } | null)?.status ?? null;
}

async function borrar(db: SupabaseClient, fila: FilaCola): Promise<void> {
  await db.from('web_order_notices').delete().eq('id', fila.id).eq('status', 'queued');
}

async function mensajes(locale: Locale): Promise<AbstractIntlMessages> {
  const mod = (await import(`../../../messages/${locale}.json`)) as { default?: AbstractIntlMessages } & AbstractIntlMessages;
  return (mod.default ?? mod) as AbstractIntlMessages;
}

type Traductor = ((clave: string, valores?: Record<string, string | number>) => string) & { has: (clave: string) => boolean };

/** Aviso en la campana a dueños y administradores: el correo no salió tras los 5 reintentos. */
async function avisarCampana(db: SupabaseClient, fila: FilaCola, numero: string, correo: string | null): Promise<void> {
  try {
    const { data: personas } = await db.rpc('fn_avisos_miembro_destinatarios', { p_org: fila.organization_id, p_code: 'admin.full_access' });
    const ids = ((personas ?? []) as Array<{ user_id: string }>).map((p) => p.user_id).filter(Boolean).slice(0, 10);
    if (!ids.length) return;
    const { data: perfiles } = await db.from('profiles').select('id, preferred_language').in('id', ids);
    const idioma = new Map(((perfiles ?? []) as Array<{ id: string; preferred_language: string | null }>).map((p) => [p.id, p.preferred_language ?? '']));
    const cache = new Map<Locale, Traductor>();
    const filas = [];
    for (const id of ids) {
      const pref = idioma.get(id) ?? '';
      const locale: Locale = isValidLocale(pref) ? pref : defaultLocale;
      if (!cache.has(locale)) cache.set(locale, createTranslator({ locale, messages: await mensajes(locale), namespace: 'posAvisosCliente.campana' }) as unknown as Traductor);
      const t = cache.get(locale)!;
      const aviso = t.has(`avisos.${fila.moment}`) ? t(`avisos.${fila.moment}`) : fila.moment;
      filas.push({
        organization_id: fila.organization_id,
        recipient_user_id: id,
        channel: 'app',
        status: 'pending',
        payload: {
          type: 'aviso_comprador_no_salio',
          title: t('titulo', { numero }),
          content: t('contenido', { aviso, correo: correo ?? '—' }),
          link: `/app/pos/pedidos-online/${fila.web_order_id}`,
          href: `/app/pos/pedidos-online/${fila.web_order_id}`,
          web_order_id: fila.web_order_id,
        },
      });
    }
    const { error } = await db.from('notifications').insert(filas);
    if (error) console.warn('[avisosCola] no se creó el aviso de la campana', { id: fila.id, message: error.message });
  } catch (err) {
    console.warn('[avisosCola] no se creó el aviso de la campana', { id: fila.id, err: err instanceof Error ? err.message : err });
  }
}

/** Procesa una fila ya reclamada. */
async function procesarFila(db: SupabaseClient, fila: FilaCola, ahora: Date, r: ResultadoCola): Promise<void> {
  const org = Number(fila.organization_id);
  const pedido = await pedidoParaCorreo(db, org, fila.web_order_id);
  if (!pedido) {
    await db.from('web_order_notices').update({ status: 'failed', detail: 'sin_pedido', payload: null, next_retry_at: null }).eq('id', fila.id);
    r.fallidas += 1;
    return;
  }

  let armado: CorreoArmado | null = null;
  let idempotencia = fila.payload?.idempotencia ?? fila.idempotency_key ?? `aviso:${fila.web_order_id}:${fila.moment}:email`;
  if (fila.status === 'retrying' && fila.payload?.mensaje && fila.payload.remitente) {
    armado = { remitente: fila.payload.remitente, mensaje: fila.payload.mensaje };
  } else {
    const momento = fila.moment as MomentoCola;
    if (!(MOMENTOS_COLA as readonly string[]).includes(momento)) {
      await borrar(db, fila);
      r.omitidas += 1;
      return;
    }
    const { ajustes, disponible } = await leerAjustesAvisos(db, org);
    const encendido = momento === 'novedad' || !disponible || ajustes.momentos[momento as MomentoAviso]?.email !== false;
    const vigente = avisoVigente(momento, pedido.status, momento === 'novedad' ? await estadoEnvioDe(db, org, fila) : null);
    if (!encendido || !vigente) {
      await borrar(db, fila);
      r.omitidas += 1;
      return;
    }
    if (!pedido.customer_email) {
      await db.from('web_order_notices').update({ status: 'no_data', detail: 'sin_correo', next_retry_at: null }).eq('id', fila.id);
      r.omitidas += 1;
      return;
    }
    const { data: o } = await db.from('organizations').select('name').eq('id', org).maybeSingle();
    const extra: ExtraCorreo = {
      nombreVisible: ajustes.nombreVisible,
      responderA: ajustes.responderA,
      whatsapp: ajustes.whatsapp,
      datos: momento === 'en_camino' || momento === 'entregado'
        ? ({ cliente: '', numero: '', negocio: '', ...(await datosEnvioParaAviso(db, org, fila.web_order_id, momento).catch(() => ({}))) })
        : undefined,
    };
    armado = await armarCorreoAviso(db, org, pedido, ESTADO_DE_MOMENTO[momento], extra, (o as { name?: string } | null)?.name ?? '');
    idempotencia = fila.idempotency_key ?? idempotencia;
  }
  if (!armado) {
    await db.from('web_order_notices').update({ status: 'failed', detail: 'sin_plantilla', payload: null, next_retry_at: null }).eq('id', fila.id);
    r.fallidas += 1;
    return;
  }

  const envio = await enviarAvisoEstado(db, org, armado.remitente, armado.mensaje, { orderId: fila.web_order_id, estado: fila.moment, idempotencia });
  if (envio.ok) {
    await db
      .from('web_order_notices')
      .update({
        status: 'sent',
        recipient: armado.mensaje.to,
        provider_message_id: envio.id ?? null,
        detail: null,
        payload: null,
        next_retry_at: null,
        attempts: fila.status === 'retrying' ? (fila.attempts ?? 0) + 1 : 0,
        updated_at: ahora.toISOString(),
      })
      .eq('id', fila.id);
    r.enviadas += 1;
    return;
  }
  if (!envio.transitorio) {
    await db.from('web_order_notices').update({ status: 'failed', recipient: armado.mensaje.to, detail: envio.error ?? 'proveedor', payload: null, next_retry_at: null, updated_at: ahora.toISOString() }).eq('id', fila.id);
    r.fallidas += 1;
    return;
  }
  const sig = siguienteIntento(fila.status === 'queued', fila.attempts ?? 0, ahora);
  if (sig.estado === 'retrying') {
    await db
      .from('web_order_notices')
      .update({ status: 'retrying', recipient: armado.mensaje.to, detail: envio.error ?? 'proveedor', attempts: sig.attempts, next_retry_at: sig.proximo, payload: { ...armado, idempotencia }, updated_at: ahora.toISOString() })
      .eq('id', fila.id);
    r.reintentando += 1;
    return;
  }
  await db
    .from('web_order_notices')
    .update({ status: 'failed', recipient: armado.mensaje.to, detail: 'agotado', attempts: sig.attempts, next_retry_at: null, payload: null, updated_at: ahora.toISOString() })
    .eq('id', fila.id);
  await avisarCampana(db, fila, pedido.order_number, armado.mensaje.to);
  r.agotadas += 1;
}

/** Corre la cola: hasta `limite` filas vencidas, una tras otra (el proveedor limita por segundo). */
export async function procesarColaAvisosComprador(db: SupabaseClient, ahora: Date = new Date(), limite = 20): Promise<ResultadoCola> {
  const r: ResultadoCola = { revisadas: 0, enviadas: 0, reintentando: 0, agotadas: 0, omitidas: 0, fallidas: 0 };
  const { data, error } = await db
    .from('web_order_notices')
    .select('id, organization_id, web_order_id, moment, status, attempts, payload, idempotency_key, shipment_id, next_retry_at')
    .eq('channel', 'email')
    .in('status', ['queued', 'retrying'])
    .lte('next_retry_at', ahora.toISOString())
    .order('next_retry_at', { ascending: true })
    .limit(limite);
  if (error) throw new Error(`No se pudo leer la cola de avisos: ${error.message}`);
  for (const fila of (data ?? []) as FilaCola[]) {
    // Reclamo optimista: solo quien cambia `next_retry_at` desde el valor leído se queda la fila.
    const { data: reclamada } = await db
      .from('web_order_notices')
      .update({ next_retry_at: new Date(ahora.getTime() + RECLAMO_MS).toISOString() })
      .eq('id', fila.id)
      .eq('status', fila.status)
      .eq('next_retry_at', fila.next_retry_at as string)
      .select('id');
    if (!Array.isArray(reclamada) || reclamada.length === 0) continue;
    r.revisadas += 1;
    try {
      await procesarFila(db, fila, ahora, r);
    } catch (err) {
      r.fallidas += 1;
      console.warn('[avisosCola] falló una fila; vuelve en 10 minutos', { id: fila.id, err: err instanceof Error ? err.message : err });
    }
    // Ritmo por debajo del límite del proveedor (2 por segundo).
    await new Promise((res) => setTimeout(res, 600));
  }
  return r;
}
