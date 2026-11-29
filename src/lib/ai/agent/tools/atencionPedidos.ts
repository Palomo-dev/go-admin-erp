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
    const [pedido] = await adjuntarEnvios(ctx.supabase, ctx.organizationId, pedidos);
    const [zona, info, pagos, tiempos] = await Promise.all([
      zonaDeLaOrganizacion(ctx),
      cargarInfoOrganizacion(ctx.supabase, ctx.organizationId),
      cargarMetodosPagoChat(ctx.supabase, ctx.organizationId),
      cargarTiemposChat(ctx.supabase, ctx.organizationId).catch(() => null),
    ]);
    const r = resolverEstadoPedido(pedido, pedido.envio, {
      zona,
      ahora: new Date(),
      dominio: info.domain,
      nombresMetodos: pagos?.nombresMetodos,
      tiempos: tiempos ? tiemposOrientativos(tiempos, pedido.branch_id ?? pagos?.sedeId ?? null) : null,
      audiencia: 'interno',
    });
    const envio = pedido.envio ?? null;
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

export const ATENCION_PEDIDOS_TOOLS = [consultarMetodosPago, consultarPromociones, consultarPedido, consultarTiemposDespacho];
