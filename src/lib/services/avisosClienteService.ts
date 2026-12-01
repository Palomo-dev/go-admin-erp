/**
 * Avisos al cliente de los pedidos web — SOLO servidor.
 *
 * Un único punto que decide qué sale en cada cambio de estado (regla 7): los
 * ajustes de la organización (`web_order_notice_settings`, Configuración › POS
 * › Avisos al cliente), el correo de estado de siempre
 * (`orderStatusEmailService`) y el WhatsApp del CRM (`sendWhatsApp`, el mismo
 * camino que el resto de mensajes salientes, con sus créditos y su ventana).
 * Cada aviso queda en `web_order_notices` con su estado, que es lo que el
 * detalle del pedido muestra como historial y lo que «Reenviar» repite.
 *
 * Si las migraciones 20261006170220/170233/170832 aún no están aplicadas
 * (no hay tablas), se comporta exactamente como antes: correo en cada estado
 * con aviso, sin WhatsApp y sin registro.
 *
 * Nunca lanza: un aviso que no sale no puede tumbar un cambio de estado. La
 * organización la pone quien llama (sesión o el propio pedido), nunca un body.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AJUSTES_POR_DEFECTO,
  textoAvisoNovedad,
  type DatosNovedad,
  type MomentoAvisoEnvio,
  momentoDeEstado,
  normalizarMomentos,
  rubroDeTipoOrg,
  textoAviso,
  type AjustesAvisos,
  type CanalAviso,
  type DatosAviso,
  type EstadoRegistroAviso,
  type MomentoAviso,
} from '@/lib/pos/pedidosWeb/avisosCliente';
import { getOrganizationTimezone } from '@/lib/services/organizationTimezoneService';
import { PLANTILLA_WHATSAPP, TIPOS_RECORDATORIO, normalizarRecordatorios, recordatoriosParaGuardar, type TipoRecordatorio } from '@/lib/correo/recordatoriosComprador';
import { estimacionEnZona } from '@/lib/utils/dateDisplay';
import { formatCurrency } from '@/utils/Utils';

const TABLA_NO_EXISTE = /does not exist|could not find the table|schema cache/i;

function tablaAusente(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || TABLA_NO_EXISTE.test(error.message ?? ''));
}

export async function leerAjustesAvisos(db: SupabaseClient, organizationId: number): Promise<{ ajustes: AjustesAvisos; disponible: boolean; guardados: boolean }> {
  const { data, error } = await db
    .from('web_order_notice_settings')
    .select('moments, sender_name, reply_to_email, whatsapp_number, reminders')
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) {
    return { ajustes: AJUSTES_POR_DEFECTO, disponible: !tablaAusente(error), guardados: false };
  }
  if (!data) return { ajustes: AJUSTES_POR_DEFECTO, disponible: true, guardados: false };
  return {
    disponible: true,
    guardados: true,
    ajustes: {
      momentos: normalizarMomentos(data.moments),
      nombreVisible: data.sender_name ?? null,
      responderA: data.reply_to_email ?? null,
      whatsapp: data.whatsapp_number ?? null,
      recordatorios: normalizarRecordatorios((data as { reminders?: unknown }).reminders),
    },
  };
}

/**
 * WhatsApp de los recordatorios (Figma 3336:98648): solo con un canal de WhatsApp activo y la
 * plantilla aprobada por Meta (`PLANTILLA_WHATSAPP`). Sin canal, la columna se ve «sin canal».
 */
export async function estadoWhatsappRecordatorios(
  db: SupabaseClient,
  organizationId: number,
): Promise<{ conectado: boolean; plantillas: Record<TipoRecordatorio, boolean> }> {
  const sin = { conectado: false, plantillas: { compra_pendiente: false, carrito: false } };
  const { data: canales, error } = await db
    .from('channels')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('type', 'whatsapp')
    .eq('status', 'active')
    .limit(1);
  if (error || !canales?.length) return sin;
  const nombres = TIPOS_RECORDATORIO.map((t) => PLANTILLA_WHATSAPP[t]);
  const { data: plantillas } = await db
    .from('templates')
    .select('name')
    .eq('organization_id', organizationId)
    .eq('channel', 'whatsapp')
    .eq('metadata->>status', 'APPROVED')
    .in('name', nombres);
  const aprobadas = new Set(((plantillas ?? []) as { name: string }[]).map((p) => p.name));
  return {
    conectado: true,
    plantillas: {
      compra_pendiente: aprobadas.has(PLANTILLA_WHATSAPP.compra_pendiente),
      carrito: aprobadas.has(PLANTILLA_WHATSAPP.carrito),
    },
  };
}

export async function guardarAjustesAvisos(
  db: SupabaseClient,
  organizationId: number,
  userId: string,
  ajustes: Omit<AjustesAvisos, 'recordatorios'> & { recordatorios?: AjustesAvisos['recordatorios'] },
): Promise<{ ok: true } | { ok: false; codigo: 'no_disponible' | 'error' }> {
  const { error } = await db.from('web_order_notice_settings').upsert(
    {
      organization_id: organizationId,
      moments: ajustes.momentos,
      sender_name: ajustes.nombreVisible,
      reply_to_email: ajustes.responderA,
      whatsapp_number: ajustes.whatsapp,
      // Sin `recordatorios` en el cuerpo no se tocan los guardados.
      ...(ajustes.recordatorios ? { reminders: recordatoriosParaGuardar(ajustes.recordatorios) } : {}),
      updated_at: new Date().toISOString(),
      updated_by: userId,
    },
    { onConflict: 'organization_id' },
  );
  if (error) return { ok: false, codigo: tablaAusente(error) ? 'no_disponible' : 'error' };
  return { ok: true };
}

export interface AvisoRegistrado {
  id: string;
  moment: MomentoAviso;
  channel: CanalAviso;
  status: EstadoRegistroAviso;
  recipient: string | null;
  detail: string | null;
  created_at: string;
  attempts?: number | null;
  next_retry_at?: string | null;
}

export async function listarAvisosPedido(db: SupabaseClient, organizationId: number, orderId: string): Promise<{ avisos: AvisoRegistrado[]; disponible: boolean }> {
  const { data, error } = await db
    .from('web_order_notices')
    .select('id, moment, channel, status, recipient, detail, created_at, attempts, next_retry_at')
    .eq('organization_id', organizationId)
    .eq('web_order_id', orderId)
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) return { avisos: [], disponible: !tablaAusente(error) };
  return { avisos: (data ?? []) as AvisoRegistrado[], disponible: true };
}

async function registrar(
  db: SupabaseClient,
  fila: {
    organizationId: number;
    orderId: string;
    momento: MomentoAviso | MomentoAvisoEnvio;
    canal: CanalAviso;
    estado: EstadoRegistroAviso;
    destinatario?: string | null;
    detalle?: string | null;
    proveedorId?: string | null;
    actor?: string | null;
    /** Llave de idempotencia del correo (una por pedido + aviso en los automáticos). */
    idempotencia?: string | null;
    /** Reintento programado (estado `retrying`): lo que hay que volver a mandar. */
    reintento?: { payload: CorreoArmado & { idempotencia: string }; proximo: string } | null;
  },
) {
  const { error } = await db.from('web_order_notices').insert({
    organization_id: fila.organizationId,
    web_order_id: fila.orderId,
    moment: fila.momento,
    channel: fila.canal,
    status: fila.estado,
    recipient: fila.destinatario ?? null,
    detail: fila.detalle ? fila.detalle.slice(0, 300) : null,
    provider_message_id: fila.proveedorId ?? null,
    created_by: fila.actor ?? null,
    ...(fila.idempotencia ? { idempotency_key: fila.idempotencia } : {}),
    ...(fila.reintento ? { payload: fila.reintento.payload, next_retry_at: fila.reintento.proximo, attempts: 0 } : {}),
  });
  if (error && !tablaAusente(error)) console.warn('[avisosCliente] no se registró el aviso', { orderId: fila.orderId, message: error.message });
}

/** Correo ya armado por `orderStatusEmailService`: remitente (ajustes + correo de la tienda) y mensaje. */
export interface CorreoArmado {
  remitente: { nombreOrg: string; nombreVisible: string | null; responderA: string | null; correoTienda?: string | null };
  mensaje: { to: string; subject: string; html: string; text: string };
}

/** Resultado del proveedor. `transitorio`: exceso de envíos o caída: se reintenta. */
export interface ResultadoEnvioCorreo {
  ok: boolean;
  id?: string | null;
  error?: string | null;
  transitorio?: boolean;
}

/** Datos para armar el correo: ajustes del remitente y, en «en camino» y «entregado», los del envío. */
export interface ExtraCorreo {
  nombreVisible: string | null;
  responderA: string | null;
  whatsapp?: string | null;
  datos?: DatosAviso;
}

/** Esperas entre reintentos de un correo (decisión 10): 1, 2, 5, 15 y 60 minutos. */
export const ESPERAS_REINTENTO_MIN = [1, 2, 5, 15, 60] as const;

/**
 * Llave de idempotencia del correo. Automática = una por pedido + aviso (la misma que usa la cola
 * de Logística: `fn_aviso_comprador_encolar`); manual («Reenviar») = una por clic.
 */
export function llaveIdempotencia(orderId: string, momento: string, automatico: boolean, ahora: number = Date.now()): string {
  return `aviso:${orderId}:${momento}:email${automatico ? '' : `:${ahora}`}`;
}

/**
 * Arma, envía y registra un correo. Si el proveedor lo rechaza de forma transitoria, queda
 * «Reintentando» con lo que hay que volver a mandar (`avisosColaComprador` lo retoma); si no, el
 * resultado tal cual.
 */
async function enviarYRegistrarCorreo(
  db: SupabaseClient,
  base: { organizationId: number; orderId: string; momento: MomentoAviso | MomentoAvisoEnvio; destinatario: string; actor?: string | null },
  armar: () => Promise<CorreoArmado | null>,
  enviar: (armado: CorreoArmado, idempotencia: string) => Promise<ResultadoEnvioCorreo>,
  idempotencia: string,
): Promise<EstadoRegistroAviso> {
  const armado = await armar().catch((err: unknown) => {
    console.warn('[avisosCliente] no se pudo armar el correo', { orderId: base.orderId, err: err instanceof Error ? err.message : err });
    return null;
  });
  if (!armado) {
    await registrar(db, { ...base, canal: 'email', estado: 'failed', destinatario: base.destinatario, detalle: 'sin_plantilla' });
    return 'failed';
  }
  const r = await enviar(armado, idempotencia);
  if (r.ok) {
    await registrar(db, { ...base, canal: 'email', estado: 'sent', destinatario: base.destinatario, proveedorId: r.id ?? null, idempotencia });
    return 'sent';
  }
  if (r.transitorio) {
    await registrar(db, {
      ...base,
      canal: 'email',
      estado: 'retrying',
      destinatario: base.destinatario,
      detalle: r.error ?? 'proveedor',
      idempotencia,
      reintento: { payload: { ...armado, idempotencia }, proximo: new Date(Date.now() + ESPERAS_REINTENTO_MIN[0] * 60_000).toISOString() },
    });
    return 'retrying';
  }
  await registrar(db, { ...base, canal: 'email', estado: 'failed', destinatario: base.destinatario, detalle: r.error ?? 'proveedor' });
  return 'failed';
}

export interface PedidoParaAviso {
  id: string;
  organization_id: number;
  branch_id: number | null;
  order_number: string;
  status: string;
  customer_id: string | null;
  customer_email: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  estimated_ready_at: string | null;
  estimated_delivery_at: string | null;
  cancellation_reason: string | null;
  total: number | null;
  payment_status: string | null;
  /** `delivery_own` | `pickup`…; opcional para no romper a quien no lo lee. */
  delivery_type?: string | null;
}

/** `organization_types(name)` llega como objeto o como arreglo según el cliente. */
export function nombreTipoOrg(org: unknown): string | null {
  const t = (org as { organization_types?: unknown } | null)?.organization_types;
  const fila = Array.isArray(t) ? t[0] : t;
  return (fila as { name?: string | null } | null | undefined)?.name ?? null;
}

/** Datos de la plantilla a partir del pedido real (también la vista previa). */
export async function datosDeAviso(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoParaAviso,
  negocio: string,
  url: string | null,
): Promise<DatosAviso> {
  const zona = await getOrganizationTimezone(organizationId, db);
  const [{ data: items }, { data: sede }, { data: org }] = await Promise.all([
    db.from('web_order_items').select('product_name, quantity').eq('web_order_id', pedido.id).limit(30),
    pedido.branch_id
      ? db.from('branches').select('name').eq('id', pedido.branch_id).eq('organization_id', organizationId).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from('organizations').select('organization_types(name)').eq('id', organizationId).maybeSingle(),
  ]);
  const lineas = ((items ?? []) as Array<{ product_name: string | null; quantity: number | null }>)
    .map((i) => `${Number(i.quantity ?? 1)} × ${i.product_name ?? ''}`.trim())
    .join(' · ');
  return {
    cliente: pedido.customer_name ?? '',
    numero: pedido.order_number,
    negocio,
    sucursal: (sede as { name?: string } | null)?.name ?? null,
    listoAprox: estimacionEnZona(pedido.estimated_ready_at, zona),
    entregaAprox: estimacionEnZona(pedido.estimated_delivery_at, zona),
    zonaHoraria: zona ? `hora de ${(zona.split('/').pop() ?? zona).replace(/_/g, ' ')}` : null,
    lineas: lineas || null,
    total: pedido.total != null ? formatCurrency(Number(pedido.total)) : null,
    pagado: pedido.payment_status === 'paid',
    rubro: rubroDeTipoOrg(nombreTipoOrg(org)),
    motivo: pedido.cancellation_reason,
    url,
  };
}

/** `ya_enviado`: aviso automático de un momento que ya salió (o está en cola) por ese canal; no se repite. */
export type ResultadoCanal = EstadoRegistroAviso | 'apagado' | 'ya_enviado' | null;

/** Estados del registro que cuentan como «ese aviso ya salió». Un `failed` o `no_data` no bloquea. */
const ESTADOS_YA_AVISADO: readonly EstadoRegistroAviso[] = ['queued', 'sent', 'delivered', 'retrying'];

/**
 * Canales por los que este momento ya se avisó en el pedido. Lo usa el aviso automático
 * (`unaVez`): el mismo «listo», «en camino» o «entregado» puede llegar por Pedidos online y por
 * Logística (sincronización envío ↔ pedido, migración 20261124233000) y el cliente no debe
 * recibirlo dos veces. Si la lectura falla, no se bloquea nada (mejor un repetido que uno perdido).
 */
export async function canalesYaAvisados(
  db: SupabaseClient,
  organizationId: number,
  orderId: string,
  momento: MomentoAviso,
): Promise<Set<CanalAviso>> {
  const { data, error } = await db
    .from('web_order_notices')
    .select('channel')
    .eq('organization_id', organizationId)
    .eq('web_order_id', orderId)
    .eq('moment', momento)
    .in('status', [...ESTADOS_YA_AVISADO]);
  if (error || !data) return new Set();
  return new Set((data as Array<{ channel: CanalAviso }>).map((f) => f.channel));
}

/**
 * Envía los avisos del estado ACTUAL del pedido por los canales encendidos.
 * `enviarCorreo` lo pone `orderStatusEmailService` (el correo de siempre).
 */
export async function avisarClientePedido(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoParaAviso,
  contexto: {
    negocio: string;
    url: string | null;
    actor?: string | null;
    soloCanal?: CanalAviso | null;
    /**
     * Aviso automático (cambio de estado, no «Reenviar»): no repite un momento que ya salió por
     * ese canal (`canalesYaAvisados`).
     */
    unaVez?: boolean;
    /** Arma el correo del estado actual con la plantilla única (`orderStatusEmailService`). */
    armarCorreo: (extra: ExtraCorreo) => Promise<CorreoArmado | null>;
    /** Lo manda al proveedor con la llave de idempotencia. */
    enviarCorreo: (armado: CorreoArmado, idempotencia: string) => Promise<ResultadoEnvioCorreo>;
    /** Legado (sin tablas): qué estados avisaban antes. */
    estadoConAvisoLegado: (estado: string) => boolean;
    /**
     * Logística Fase 1: datos del envío para «en camino» y «entregado» (domiciliario, código de
     * entrega si es contraentrega, valor a pagar). Opcional: sin envío el aviso es el de siempre.
     */
    datosEnvio?: (momento: MomentoAviso) => Promise<Partial<DatosAviso>>;
  },
): Promise<{ email: ResultadoCanal; whatsapp: ResultadoCanal; momento: MomentoAviso | null }> {
  const momento = momentoDeEstado(pedido.status);
  const { ajustes, disponible } = await leerAjustesAvisos(db, organizationId);

  // Sin la migración: exactamente lo de antes (solo correo, sin registro).
  if (!disponible) {
    if (!contexto.estadoConAvisoLegado(pedido.status) || !pedido.customer_email) return { email: null, whatsapp: null, momento };
    const armado = await contexto.armarCorreo({ nombreVisible: null, responderA: null }).catch(() => null);
    if (!armado) return { email: 'failed', whatsapp: null, momento };
    const r = await contexto.enviarCorreo(armado, llaveIdempotencia(pedido.id, pedido.status, !!contexto.unaVez));
    return { email: r.ok ? 'sent' : 'failed', whatsapp: null, momento };
  }
  // `recibido` lo manda el sitio al crear el pedido; aquí solo si se reenvía.
  if (!momento) return { email: null, whatsapp: null, momento };

  const yaAvisados = contexto.unaVez ? await canalesYaAvisados(db, organizationId, pedido.id, momento) : new Set<CanalAviso>();
  const pendientes = (canal: CanalAviso) =>
    ajustes.momentos[momento][canal] && (!contexto.soloCanal || contexto.soloCanal === canal) && !yaAvisados.has(canal);
  if (!pendientes('email') && !pendientes('whatsapp')) {
    return {
      email: yaAvisados.has('email') ? 'ya_enviado' : 'apagado',
      whatsapp: yaAvisados.has('whatsapp') ? 'ya_enviado' : 'apagado',
      momento,
    };
  }

  const base = await datosDeAviso(db, organizationId, pedido, ajustes.nombreVisible || contexto.negocio, contexto.url);
  const extraEnvio = (momento === 'en_camino' || momento === 'entregado') && contexto.datosEnvio
    ? await contexto.datosEnvio(momento).catch(() => ({}))
    : {};
  const datos: DatosAviso = { ...base, ...extraEnvio };
  const texto = textoAviso(momento, datos);
  const resultado: { email: ResultadoCanal; whatsapp: ResultadoCanal } = {
    email: yaAvisados.has('email') ? 'ya_enviado' : 'apagado',
    whatsapp: yaAvisados.has('whatsapp') ? 'ya_enviado' : 'apagado',
  };

  if (pendientes('email')) {
    if (!pedido.customer_email) {
      resultado.email = 'no_data';
      await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'email', estado: 'no_data', detalle: 'sin_correo', actor: contexto.actor });
    } else {
      resultado.email = await enviarYRegistrarCorreo(
        db,
        { organizationId, orderId: pedido.id, momento, destinatario: pedido.customer_email, actor: contexto.actor },
        () => contexto.armarCorreo({ nombreVisible: ajustes.nombreVisible, responderA: ajustes.responderA, whatsapp: ajustes.whatsapp, datos }),
        contexto.enviarCorreo,
        llaveIdempotencia(pedido.id, momento, !!contexto.unaVez),
      );
    }
  }

  if (pendientes('whatsapp')) {
    if (!pedido.customer_phone || !pedido.customer_id) {
      resultado.whatsapp = 'no_data';
      await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'no_data', detalle: 'sin_telefono', actor: contexto.actor });
    } else {
      try {
        const { sendWhatsApp } = await import('@/lib/services/crm/whatsapp/outboundService');
        const r = await sendWhatsApp(
          { orgId: organizationId, customerId: pedido.customer_id, text: texto, purpose: 'utility', source: 'platform_send', clientRequestId: `aviso:${pedido.id}:${momento}:${Date.now()}` },
          db,
          db,
        );
        resultado.whatsapp = 'sent';
        await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'sent', destinatario: pedido.customer_phone, proveedorId: r.message_id, actor: contexto.actor });
      } catch (err) {
        const codigo = (err as { code?: string })?.code ?? (err instanceof Error ? err.message : 'error');
        resultado.whatsapp = 'failed';
        await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'failed', destinatario: pedido.customer_phone, detalle: String(codigo), actor: contexto.actor });
      }
    }
  }
  return { ...resultado, momento };
}

/**
 * Aviso «novedad» (logística Fase 1, Figma 2805:5220): el domiciliario no pudo entregar. Lo
 * dispara quien registra la novedad (`logistica_registrar_novedad` devuelve `aviso: 'novedad'`).
 * Sin interruptor propio en los ajustes: sale por correo y WhatsApp (hoy WhatsApp falla con
 * NO_CHANNEL hasta que la organización reconecte su canal; queda registrado). Nunca lanza.
 */
export async function avisarNovedadPedido(
  db: SupabaseClient,
  organizationId: number,
  pedido: PedidoParaAviso,
  contexto: {
    negocio: string;
    novedad: Omit<DatosNovedad, 'cliente' | 'numero' | 'negocio'>;
    actor?: string | null;
    armarCorreo: (extra: ExtraCorreo) => Promise<CorreoArmado | null>;
    enviarCorreo: (armado: CorreoArmado, idempotencia: string) => Promise<ResultadoEnvioCorreo>;
    /** El correo lo encoló la base y lo manda la cola de avisos (`avisosColaComprador`): aquí no. */
    correoPorCola?: boolean;
  },
): Promise<{ email: ResultadoCanal; whatsapp: ResultadoCanal }> {
  const momento = 'novedad' as const;
  const { ajustes } = await leerAjustesAvisos(db, organizationId);
  const texto = textoAvisoNovedad({
    cliente: pedido.customer_name ?? '',
    numero: pedido.order_number,
    negocio: ajustes.nombreVisible || contexto.negocio,
    ...contexto.novedad,
  });
  const resultado: { email: ResultadoCanal; whatsapp: ResultadoCanal } = { email: null, whatsapp: null };

  if (!pedido.customer_email) {
    resultado.email = 'no_data';
    await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'email', estado: 'no_data', detalle: 'sin_correo', actor: contexto.actor });
  } else if (contexto.correoPorCola) {
    resultado.email = 'queued';
  } else {
    resultado.email = await enviarYRegistrarCorreo(
      db,
      { organizationId, orderId: pedido.id, momento, destinatario: pedido.customer_email, actor: contexto.actor },
      () => contexto.armarCorreo({ nombreVisible: ajustes.nombreVisible, responderA: ajustes.responderA, whatsapp: ajustes.whatsapp }),
      contexto.enviarCorreo,
      llaveIdempotencia(pedido.id, momento, false),
    );
  }

  if (!pedido.customer_phone || !pedido.customer_id) {
    resultado.whatsapp = 'no_data';
    await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'no_data', detalle: 'sin_telefono', actor: contexto.actor });
  } else {
    try {
      const { sendWhatsApp } = await import('@/lib/services/crm/whatsapp/outboundService');
      const r = await sendWhatsApp(
        { orgId: organizationId, customerId: pedido.customer_id, text: texto, purpose: 'utility', source: 'platform_send', clientRequestId: `aviso:${pedido.id}:${momento}:${Date.now()}` },
        db,
        db,
      );
      resultado.whatsapp = 'sent';
      await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'sent', destinatario: pedido.customer_phone, proveedorId: r.message_id, actor: contexto.actor });
    } catch (err) {
      const codigo = (err as { code?: string })?.code ?? (err instanceof Error ? err.message : 'error');
      resultado.whatsapp = 'failed';
      await registrar(db, { organizationId, orderId: pedido.id, momento, canal: 'whatsapp', estado: 'failed', destinatario: pedido.customer_phone, detalle: String(codigo), actor: contexto.actor });
    }
  }
  return resultado;
}
