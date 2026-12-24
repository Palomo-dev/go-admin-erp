/**
 * GO Assistant — métodos de pago, promociones, pedidos web y tiempos de despacho, para que el
 * equipo pregunte lo mismo que responde el chat de la tienda. TODAS son de lectura (`low`,
 * `read`) y usan los MISMOS cargadores que `ai-auto-response` y el Laboratorio de IA
 * (`supabase/functions/_shared/ai-chat/*`), con el cliente de la SESIÓN (RLS) y SIEMPRE la
 * organización de la sesión: nunca una que llegue en los argumentos.
 *
 * - `consultar_metodos_pago`: formas de pago de la tienda web, pasarelas «solo anticipo» y las
 *   condiciones de la contraentrega (Finanzas › Métodos de pago).
 * - `consultar_promociones`: promociones vigentes en la web con sus condiciones y si se combinan.
 * - `consultar_pedido`: un pedido web por número de pedido o de guía: estado, pago (aparte),
 *   envío, fecha estimada y enlaces al envío y al pedido. La guía en PDF no se genera aquí: se
 *   imprime desde el detalle del envío (botón «Imprimir guía»), así que se devuelve ese enlace y
 *   los pasos.
 * - `consultar_tiempos_despacho`: tiempos configurados en Configuración › POS › Pedidos online.
 * - `consultar_avisos_cliente`: avisos automáticos al cliente por correo y WhatsApp (momentos,
 *   canal de WhatsApp conectado o no y lo que salió de verdad en los últimos 30 días).
 * - `consultar_ubicacion_tienda`: ciudad de la organización y sede que despacha los pedidos web.
 * - `consultar_carritos`: cuántos carritos de la tienda están activos ahora y el enlace a Ventas ›
 *   Carritos (la misma cifra «● N activos ahora» de la página, `fn_carritos_listar`). Solo lectura:
 *   no escribe por WhatsApp ni manda correos.
 */

import { cargarInfoOrganizacion } from '../../../../../supabase/functions/_shared/ai-chat/promptAtencion';
import {
  cargarMetodosPagoChat,
  cargarPromocionesChat,
  lineaPromocion,
  REGLA_COMBINACION,
  textoContraentrega,
} from '../../../../../supabase/functions/_shared/ai-chat/pagosYPromosChat';
import { cargarTiemposChat, textoTiempos, tiemposOrientativos } from '../../../../../supabase/functions/_shared/ai-chat/tiemposDespachoChat';
import { resolverEstadoPedido } from '../../../../../supabase/functions/_shared/ai-chat/estadoPedidoChat';
import {
  adjuntarEnvios,
  buscarPedidoPorGuia,
  buscarPedidoPorNumero,
  type PedidoWeb,
} from '../../../../../supabase/functions/_shared/ai-chat/pedidosCliente';
import { cargarUbicacionTienda, sedeDelPedido, textoUbicacion } from '../../../../../supabase/functions/_shared/ai-chat/ubicacionTiendaChat';
import {
  adjuntarAvisos,
  cargarAvisosChat,
  lineaAvisosPedido,
  motivoAviso,
  resumenAvisosInterno,
} from '../../../../../supabase/functions/_shared/ai-chat/avisosClienteChat';
import type { ToolContext, ToolDefinition, ToolPreview, ToolResult } from '../types';

const READ_PREVIEW: ToolPreview = {
  title: 'Consulta',
  summary: 'Consulta de solo lectura.',
  lines: [],
  warnings: [],
  estimatedCredits: 0,
  reversible: true,
};

/** Rutas reales (una prueba verifica que cada página existe en `src/app`). */
export const RUTA_METODOS_PAGO = '/app/finanzas/metodos-pago';
export const RUTA_PROMOCIONES = '/app/pos/promociones';
/** = `rutaSeccion('pos.pedidos-online')` (configSectionsRegistry; lo comprueba una prueba). */
export const RUTA_TIEMPOS_PEDIDOS = '/app/configuracion?modulo=pos&seccion=pedidos-online';
export const rutaEnvio = (id: string) => `/app/logistica/envios/${id}`;
export const rutaPedidoWeb = (id: string) => `/app/pos/pedidos-online/${id}`;
/** = `rutaSeccion('pos.avisos-cliente')` (Configuración › POS › Avisos al cliente; lo comprueba una prueba). */
export const RUTA_AVISOS_CLIENTE = '/app/configuracion?modulo=pos&seccion=avisos-cliente';
/** Chat › Canales: donde se conecta el canal de WhatsApp (el mismo enlace que usa el CRM al no haber canal). */
export const RUTA_CANALES_WHATSAPP = '/app/chat/canales';
/** Organización › Sucursales (ciudad de cada sede) e Información (ciudad de la organización). */
export const RUTA_SUCURSALES = '/app/organizacion/sucursales';
export const RUTA_INFO_ORGANIZACION = '/app/organizacion/informacion';
/** Ventas › Carritos (Figma 3353:212911). */
export const RUTA_CARRITOS = '/app/pos/carritos';

/** Pasos para imprimir la guía (detalle del envío: botón «Imprimir guía», 10×15 o A4). */
export const PASOS_IMPRIMIR_GUIA = [
  'Abre el envío con el enlace.',
  'Pulsa «Imprimir guía» y elige el formato (10×15 o A4).',
  'Se abre la guía lista para imprimir o guardar en PDF.',
];

async function zonaDeLaOrganizacion(ctx: ToolContext): Promise<string | null> {
  try {
    const { data } = await ctx.supabase.from('organizations').select('timezone').eq('id', ctx.organizationId).maybeSingle();
    return ((data as { timezone?: string | null } | null)?.timezone) ?? null;
  } catch {
    return null;
  }
}

function falla(message: string, errorCode = 'consulta_fallida'): ToolResult {
  return { ok: false, message, errorCode };
}

// ─── consultar_metodos_pago ───────────────────────────────────────────────────────────────────

export const consultarMetodosPago: ToolDefinition<Record<string, never>> = {
  name: 'consultar_metodos_pago',
  description:
    'Formas de pago REALES de la tienda web de la organización: las que el cliente puede elegir, las pasarelas que solo cobran el anticipo de la contraentrega y las condiciones de la contraentrega (anticipo, plazo, medios al recibir). Úsala ante «¿qué métodos de pago tenemos?», «¿cómo funciona la contraentrega?».',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  permissions: ['finance.view'],
  minLevel: 'read',
  requiredModule: 'finance',
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    const pagos = await cargarMetodosPagoChat(ctx.supabase, ctx.organizationId);
    if (!pagos) return falla('No pude leer los métodos de pago ahora. Revisa Finanzas › Métodos de pago.');
    const opciones = pagos.opcionesDePago.map((m) => m.name);
    const anticipo = pagos.soloAnticipo.map((m) => m.name);
    return {
      ok: true,
      message: opciones.length > 0 ? `Formas de pago en la tienda: ${opciones.join(', ')}.` : 'La tienda no tiene formas de pago activas en la web.',
      data: {
        opcionesDePago: pagos.opcionesDePago.map((m) => ({ codigo: m.code, nombre: m.name, tipo: m.type, uso: m.uso })),
        soloAnticipo: anticipo,
        contraentrega: pagos.contraentrega ? textoContraentrega(pagos.contraentrega) : null,
        ruta: RUTA_METODOS_PAGO,
      },
    };
  },
};

// ─── consultar_promociones ────────────────────────────────────────────────────────────────────

export const consultarPromociones: ToolDefinition<Record<string, never>> = {
  name: 'consultar_promociones',
  description:
    'Promociones VIGENTES en la tienda web con sus condiciones (tipo, valor, cantidad o compra mínima, productos, método de pago, días y horario, fin) y si se combinan entre sí. Úsala ante «¿qué promociones hay?», «¿se pueden combinar?».',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  permissions: [],
  minLevel: 'read',
  requiredModule: 'pos',
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    const [pagos, zona] = await Promise.all([cargarMetodosPagoChat(ctx.supabase, ctx.organizationId), zonaDeLaOrganizacion(ctx)]);
    const promos = await cargarPromocionesChat(ctx.supabase, ctx.organizationId, {
      zona,
      sedeId: pagos?.sedeId ?? null,
      codigosDisponibles: (pagos?.opcionesDePago ?? []).map((m) => m.code),
      nombresMetodos: pagos?.nombresMetodos,
    });
    if (!promos) return falla('No pude leer las promociones ahora. Revísalas en POS › Promociones.');
    return {
      ok: true,
      message: promos.length > 0 ? `${promos.length} promociones vigentes en la web.` : 'No hay promociones vigentes en la web.',
      data: {
        promociones: promos.map((p) => ({ ...p, resumen: lineaPromocion(p).replace(/^- /, '') })),
        reglaCombinacion: REGLA_COMBINACION,
        ruta: RUTA_PROMOCIONES,
      },
    };
  },
};

// ─── consultar_pedido ─────────────────────────────────────────────────────────────────────────

interface ConsultarPedidoArgs {
  numero: string;
}

export const consultarPedido: ToolDefinition<ConsultarPedidoArgs> = {
  name: 'consultar_pedido',
  description:
    'Un pedido de la tienda web por su número (WO-…, HP-…, EGO-…) o por su número de guía (DEL-… o el de la transportadora): estado real, pago (aparte del estado), envío, fecha estimada y enlaces al envío y al pedido. Para la guía en PDF devuelve el enlace del envío y los pasos para imprimirla.',
  parameters: {
    type: 'object',
    properties: {
      numero: { type: 'string', description: 'Número de pedido o número de guía, tal como lo dio el usuario.' },
    },
    required: ['numero'],
    additionalProperties: false,
  },
  risk: 'low',
  permissions: ['pos.view', 'logistica.view'],
  minLevel: 'read',
  requiredModule: 'pos',
  availableInVoice: true,

  parseArgs(raw: unknown): ConsultarPedidoArgs | null {
    if (!raw || typeof raw !== 'object') return null;
    const n = (raw as Record<string, unknown>).numero;
    if (typeof n !== 'string') return null;
    const numero = n.trim().replace(/^#/, '');
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{2,63}$/.test(numero)) return null;
    return { numero };
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext, args: ConsultarPedidoArgs): Promise<ToolResult> {
    let pedidos: PedidoWeb[];
    try {
      pedidos = await buscarPedidoPorNumero(ctx.supabase, ctx.organizationId, args.numero);
      if (pedidos.length === 0) pedidos = await buscarPedidoPorGuia(ctx.supabase, ctx.organizationId, args.numero);
    } catch {
      return falla('No pude consultar el pedido ahora.');
    }
    if (pedidos.length === 0) {
      return { ok: true, message: `No encuentro un pedido ni una guía con «${args.numero}».`, data: { encontrado: false } };
    }
    const [pedido] = await adjuntarAvisos(ctx.supabase, ctx.organizationId, await adjuntarEnvios(ctx.supabase, ctx.organizationId, pedidos));
    const [zona, info, pagos, tiempos, ubicacion] = await Promise.all([
      zonaDeLaOrganizacion(ctx),
      cargarInfoOrganizacion(ctx.supabase, ctx.organizationId),
      cargarMetodosPagoChat(ctx.supabase, ctx.organizationId),
      cargarTiemposChat(ctx.supabase, ctx.organizationId).catch(() => null),
      cargarUbicacionTienda(ctx.supabase, ctx.organizationId).catch(() => null),
    ]);
    const r = resolverEstadoPedido(pedido, pedido.envio, {
      zona,
      ahora: new Date(),
      dominio: info.domain,
      nombresMetodos: pagos?.nombresMetodos,
      tiempos: tiempos ? tiemposOrientativos(tiempos, pedido.branch_id ?? pagos?.sedeId ?? null) : null,
      audiencia: 'interno',
      sedes: ubicacion?.sedes ?? null,
    });
    const envio = pedido.envio ?? null;
    const avisos = lineaAvisosPedido(pedido, { audiencia: 'interno' }).replace(/^\s*AVISOS DE ESTE PEDIDO:\s*/, '').replace(/\s+$/, '') || null;
    return {
      ok: true,
      message: `Pedido ${pedido.order_number}: ${r.estado}. Pago: ${r.pago}.`,
      entity: pedido.id ? { type: 'web_order', id: pedido.id, url: rutaPedidoWeb(pedido.id) } : undefined,
      data: {
        encontrado: true,
        pedido: pedido.order_number,
        estado: r.estado,
        revisarConAsesor: r.revisar,
        pago: r.pago,
        envio: r.envio,
        entregaEstimada: r.fechaEstimada,
        enlacePedido: pedido.id ? rutaPedidoWeb(pedido.id) : null,
        guia: envio?.shipment_number ?? null,
        enlaceEnvio: envio?.id ? rutaEnvio(envio.id) : null,
        imprimirGuia: envio?.id ? { enlace: rutaEnvio(envio.id), pasos: PASOS_IMPRIMIR_GUIA } : null,
        saleDe: r.sede ?? sedeDelPedido(ubicacion, pedido.branch_id ?? envio?.branch_id ?? null),
        ciudadTienda: ubicacion?.ciudadTienda ?? null,
        avisos,
      },
    };
  },
};

// ─── consultar_tiempos_despacho ───────────────────────────────────────────────────────────────

export const consultarTiemposDespacho: ToolDefinition<Record<string, never>> = {
  name: 'consultar_tiempos_despacho',
  description:
    'Tiempos de despacho configurados para los pedidos online (alistamiento y entrega por domicilio, transportadora y recoger; por sede si los hay), y dónde se cambian.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  permissions: [],
  minLevel: 'read',
  requiredModule: 'pos',
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    let tiempos;
    try {
      tiempos = await cargarTiemposChat(ctx.supabase, ctx.organizationId);
    } catch {
      return falla('No pude leer los tiempos de despacho ahora.');
    }
    return {
      ok: true,
      message: textoTiempos(tiempos).trim(),
      data: { tiempos, ruta: RUTA_TIEMPOS_PEDIDOS },
    };
  },
};

// ─── consultar_avisos_cliente ─────────────────────────────────────────────────────────────────

export const consultarAvisosCliente: ToolDefinition<Record<string, never>> = {
  name: 'consultar_avisos_cliente',
  description:
    'Avisos automáticos al cliente de los pedidos web por correo y WhatsApp: en qué momentos se envían (recibido, confirmado, listo, en camino, entregado, rechazado), si hay un canal de WhatsApp conectado y lo que salió de verdad en los últimos 30 días (enviados, fallidos, sin datos y el motivo, p. ej. NO_CHANNEL). Úsala ante «¿le llegan avisos al cliente?», «¿por qué no llegó el WhatsApp?».',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  // GET /api/pos/avisos-cliente lo lee cualquier miembro de la org; cambiarlos exige administración.
  permissions: [],
  minLevel: 'read',
  requiredModule: 'pos',
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    const avisos = await cargarAvisosChat(ctx.supabase, ctx.organizationId, { maxFilas: 10000 });
    if (!avisos) return falla('No pude leer los avisos al cliente ahora. Revísalos en Configuración › POS › Avisos al cliente.');
    const c = avisos.conteos;
    const sinCanal = (c?.whatsapp.motivos.NO_CHANNEL ?? 0) > 0 || (!avisos.whatsappActivo && Object.values(avisos.momentos).some((m) => m.whatsapp !== 'no'));
    const partes: string[] = [];
    if (c) partes.push(`Últimos ${c.dias} días: ${c.email.enviados} correos enviados${c.email.fallidos ? ` (${c.email.fallidos} fallidos)` : ''}; WhatsApp ${c.whatsapp.enviados} enviados, ${c.whatsapp.fallidos} fallidos.`);
    if (sinCanal) partes.push(`El WhatsApp no sale porque la organización no tiene un canal de WhatsApp conectado: conéctalo en Chat › Canales (${RUTA_CANALES_WHATSAPP}).`);
    const motivos = (m: Record<string, number>) => Object.entries(m).map(([codigo, n]) => ({ codigo, n, motivo: motivoAviso(codigo) }));
    return {
      ok: true,
      message: partes.join(' ') || 'Avisos al cliente leídos.',
      data: {
        configuracionGuardada: avisos.guardados,
        whatsappConectado: avisos.whatsappActivo,
        momentos: resumenAvisosInterno(avisos),
        ultimos30Dias: c
          ? {
              correo: { enviados: c.email.enviados, fallidos: c.email.fallidos, sinDatos: c.email.sinDatos, motivos: motivos(c.email.motivos) },
              whatsapp: { enviados: c.whatsapp.enviados, fallidos: c.whatsapp.fallidos, sinDatos: c.whatsapp.sinDatos, motivos: motivos(c.whatsapp.motivos) },
              parcial: c.truncado,
            }
          : null,
        condiciones: 'El correo solo sale si el pedido tiene correo; el WhatsApp, si tiene teléfono y la organización tiene un canal de WhatsApp activo.',
        ruta: RUTA_AVISOS_CLIENTE,
        rutaCanalWhatsapp: sinCanal ? RUTA_CANALES_WHATSAPP : null,
      },
    };
  },
};

// ─── consultar_ubicacion_tienda ───────────────────────────────────────────────────────────────

export const consultarUbicacionTienda: ToolDefinition<Record<string, never>> = {
  name: 'consultar_ubicacion_tienda',
  description:
    'Ciudad y departamento de la organización y de la sede que despacha los pedidos web (y la lista de sedes activas con su ciudad). Úsala ante «¿desde dónde despachamos?», «¿qué ciudad ve el cliente?».',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  permissions: [],
  minLevel: 'read',
  requiredModule: null,
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    const u = await cargarUbicacionTienda(ctx.supabase, ctx.organizationId);
    if (!u) return falla('No pude leer la ubicación de la organización ahora.');
    const sinCiudad = !u.ciudadTienda || (u.despacho && !u.despacho.lugar);
    return {
      ok: true,
      message:
        textoUbicacion(u).trim() +
        (sinCiudad ? `\nFalta la ciudad: cárgala en Organización › Información (${RUTA_INFO_ORGANIZACION}) o en Organización › Sucursales (${RUTA_SUCURSALES}).` : ''),
      data: {
        ciudadTienda: u.ciudadTienda,
        pais: u.pais,
        sedeDespacho: u.despacho,
        sedes: u.sedes,
        ruta: RUTA_SUCURSALES,
        rutaOrganizacion: RUTA_INFO_ORGANIZACION,
      },
    };
  },
};

// ─── consultar_carritos ───────────────────────────────────────────────────────────────────────

export const consultarCarritos: ToolDefinition<Record<string, never>> = {
  name: 'consultar_carritos',
  description:
    'Carritos de la tienda web: cuántos están activos ahora (movimiento en la última hora; a la hora sin movimiento pasan a «Abandonado») y el enlace a Ventas › Carritos para verlos. Úsala ante «¿cuántos carritos activos hay?», «¿hay alguien comprando?». Solo lectura: no escribe a nadie.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  risk: 'low',
  permissions: [],
  minLevel: 'read',
  requiredModule: 'pos',
  availableInVoice: true,

  parseArgs(): Record<string, never> {
    return {};
  },

  async preview(): Promise<ToolPreview> {
    return READ_PREVIEW;
  },

  async execute(ctx: ToolContext): Promise<ToolResult> {
    const { data, error } = await ctx.supabase.rpc('fn_carritos_listar', { p_org: ctx.organizationId, p_limite: 1 });
    if (error) return falla(`No pude leer los carritos ahora. Revísalos en Ventas › Carritos (${RUTA_CARRITOS}).`);
    const activos = Number((data as { activos?: unknown } | null)?.activos ?? 0) || 0;
    return {
      ok: true,
      message:
        activos === 0
          ? `Ahora no hay carritos activos en la tienda. Los ves en Ventas › Carritos (${RUTA_CARRITOS}).`
          : `${activos === 1 ? 'Hay 1 carrito activo' : `Hay ${activos} carritos activos`} ahora en la tienda. Míralos en Ventas › Carritos (${RUTA_CARRITOS}).`,
      data: { activos, ruta: RUTA_CARRITOS },
    };
  },
};

export const ATENCION_PEDIDOS_TOOLS = [
  consultarMetodosPago,
  consultarPromociones,
  consultarPedido,
  consultarTiemposDespacho,
  consultarAvisosCliente,
  consultarUbicacionTienda,
  consultarCarritos,
];
