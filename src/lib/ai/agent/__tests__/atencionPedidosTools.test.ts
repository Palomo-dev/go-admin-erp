/**
 * GO Assistant — consultar_metodos_pago, consultar_promociones, consultar_pedido y
 * consultar_tiempos_despacho (tools/atencionPedidos.ts). Cliente de Supabase falso: sin red ni base.
 */

import fs from 'fs';
import path from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AssistantCapabilities } from '@/lib/ai/assistant/capabilities';
import { rutaSeccion } from '@/components/configuracion/config/configSectionsRegistry';
import {
  ATENCION_PEDIDOS_TOOLS,
  PASOS_IMPRIMIR_GUIA,
  RUTA_METODOS_PAGO,
  RUTA_PROMOCIONES,
  RUTA_TIEMPOS_PEDIDOS,
  consultarMetodosPago,
  consultarPedido,
  consultarPromociones,
  consultarTiemposDespacho,
} from '../tools/atencionPedidos';
import { evaluateTool, getTool, resetRegistry } from '../toolRegistry';
import type { ToolContext, ToolDefinition } from '../types';

const RAIZ = path.resolve(__dirname, '../../../../..');
function existePagina(ruta: string): boolean {
  const sinQuery = ruta.split('?')[0].replace(/^\/+|\/+$/g, '');
  return fs.existsSync(path.join(RAIZ, 'src/app', sinQuery, 'page.tsx'));
}

function caps(p: Partial<AssistantCapabilities> = {}): AssistantCapabilities {
  return {
    level: 'read',
    enabledTools: null,
    permissions: new Set(),
    isAdmin: false,
    activeModules: new Set(['pos', 'finance', 'logistica']),
    undoWindowMinutes: 15,
    bulkMaxRows: 500,
    ...p,
  };
}

type Datos = Record<string, unknown[]>;
/** Cliente falso: registra filtros por tabla y responde con `datos[tabla]`, filtrando por `eq`. */
function sesion(datos: Datos) {
  const llamadas: Array<{ tabla: string; ops: Array<[string, unknown[]]> }> = [];
  const sb = {
    llamadas,
    rpc: async () => ({ data: 'https://tienda.example.com', error: null }),
    from(tabla: string) {
      const reg = { tabla, ops: [] as Array<[string, unknown[]]> };
      llamadas.push(reg);
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'ilike', 'in', 'or', 'order', 'limit', 'lte']) {
        q[op] = (...a: unknown[]) => {
          reg.ops.push([op, a]);
          return q;
        };
      }
      const filas = () => {
        let f = (datos[tabla] ?? []) as Array<Record<string, unknown>>;
        for (const [op, a] of reg.ops) {
          if (op === 'eq' && a[0] === 'id') f = f.filter((x) => x.id === a[1]);
          if (op === 'ilike' && a[0] === 'order_number') f = f.filter((x) => String(x.order_number).toLowerCase() === String(a[1]).replace(/\\/g, '').toLowerCase());
          if (op === 'or') f = f.filter((x) => String(a[0]).toLowerCase().includes(`.ilike.${String(x.shipment_number).toLowerCase()}`));
        }
        return f;
      };
      q.maybeSingle = async () => ({ data: filas()[0] ?? null, error: null });
      q.single = async () => ({ data: filas()[0] ?? null, error: null });
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: filas(), error: null }).then(ok);
      return q;
    },
  };
  return sb;
}

function ctx(sb: unknown, c: AssistantCapabilities = caps()): ToolContext {
  return { organizationId: 358, branchId: null, userId: 'u1', supabase: sb as SupabaseClient, capabilities: c, locale: 'es', currency: 'COP', channel: 'text', conversationId: null };
}

const DATOS: Datos = {
  organizations: [{ id: 358, name: 'Tienda', subdomain: 't', timezone: 'America/Bogota', type_id: 1 }],
  organization_payment_methods: [
    { payment_method_code: 'cash', is_active: true, show_on_website: true, website_display_order: 1, website_display_name: 'Pago contra entrega', settings: {} },
    { payment_method_code: 'mp', is_active: true, show_on_website: true, website_display_order: 2, website_display_name: 'Mercado Pago', integration_connection_id: 'c-mp', website_usage: 'solo_pago_completo' },
    { payment_method_code: 'bold_link', is_active: true, show_on_website: true, website_display_order: 3, website_display_name: 'Bold', integration_connection_id: 'c-bold', website_usage: 'solo_anticipo' },
  ],
  integration_connections: [
    { id: 'c-mp', status: 'connected', integration_connectors: { code: 'mp_checkout', name: 'Mercado Pago' } },
    { id: 'c-bold', status: 'connected', integration_connectors: { code: 'bold_link', name: 'Bold' } },
  ],
  branches: [{ id: 562, name: 'Sucursal 562', is_main: true, is_active: true }],
  promotions: [
    { id: 'a', name: '3 X 2', promotion_type: 'buy_x_get_y', buy_quantity: 3, get_quantity: 2, applies_to: 'all', is_active: true, applies_to_web: true, start_date: '2026-01-01T00:00:00Z', is_combinable: true },
    { id: 'c', name: '30%', promotion_type: 'percentage', discount_value: 30, min_purchase_amount: 100000, payment_method_codes: ['mp'], applies_to: 'all', is_active: true, applies_to_web: true, start_date: '2026-01-01T00:00:00Z', is_combinable: true },
  ],
  organization_settings: [{ settings: { por_tipo: { domicilio: { alistar: { valor: 2, unidad: 'dias' }, entrega: { valor: 10, unidad: 'dias' } } } } }],
  web_orders: [
    { id: 'wo-1', order_number: 'WO-358-MWYUZ6P4-GWJ3', status: 'in_delivery', payment_status: 'paid', payment_method: 'mp', total: 55000, discount_total: 30000, delivery_type: 'delivery_own', created_at: '2026-11-25T15:00:00Z', estimated_delivery_at: '2099-12-09T03:40:00Z' },
  ],
  shipments: [
    { id: 'sh-1', source_id: 'wo-1', shipment_number: 'DEL-WO-358-MWYUZ6P4-GWJ3', status: 'out_for_delivery', driver_id: 'd1', tracking_number: 'TRKABCDEF123' },
  ],
  driver_credentials: [{ id: 'd1', full_name: 'Carlos Andrés Pérez' }],
};

describe('registro y permisos', () => {
  beforeEach(() => resetRegistry());

  it('las cuatro están registradas, son de lectura y bajo riesgo', () => {
    for (const t of ATENCION_PEDIDOS_TOOLS) {
      expect(getTool(t.name)).toBe(t);
      expect(t.risk).toBe('low');
      expect(t.minLevel).toBe('read');
    }
  });

  it('módulos y permisos reales', () => {
    expect(consultarMetodosPago).toMatchObject({ requiredModule: 'finance', permissions: ['finance.view'] });
    expect(consultarPromociones).toMatchObject({ requiredModule: 'pos', permissions: [] });
    expect(consultarPedido).toMatchObject({ requiredModule: 'pos', permissions: ['pos.view', 'logistica.view'] });
    expect(consultarTiemposDespacho).toMatchObject({ requiredModule: 'pos', permissions: [] });
  });

  it('sin el permiso o sin el módulo no se le ofrecen al modelo', () => {
    const t = consultarMetodosPago as unknown as ToolDefinition<never>;
    expect(evaluateTool(caps(), t, 'text')).toEqual({ allowed: false, reason: 'no_permission' });
    expect(evaluateTool(caps({ permissions: new Set(['finance.view']) }), t, 'text').allowed).toBe(true);
    expect(evaluateTool(caps({ permissions: new Set(['finance.view']), activeModules: new Set(['pos']) }), t, 'text')).toEqual({ allowed: false, reason: 'module_inactive' });
    expect(evaluateTool(caps({ permissions: new Set(['logistica.view']) }), consultarPedido as unknown as ToolDefinition<never>, 'text').allowed).toBe(true);
  });

  it('rutas reales del ERP', () => {
    for (const r of [RUTA_METODOS_PAGO, RUTA_PROMOCIONES, '/app/logistica/envios/[id]', '/app/pos/pedidos-online/[id]']) expect(existePagina(r)).toBe(true);
    expect(RUTA_TIEMPOS_PEDIDOS).toBe(rutaSeccion('pos.pedidos-online'));
  });
});

describe('ejecución (siempre la organización de la sesión)', () => {
  it('consultar_metodos_pago: opciones sin el «solo anticipo»', async () => {
    const sb = sesion(DATOS);
    const r = await consultarMetodosPago.execute(ctx(sb), {});
    expect(r.ok).toBe(true);
    const d = r.data as { opcionesDePago: Array<{ nombre: string }>; soloAnticipo: string[]; ruta: string };
    expect(d.opcionesDePago.map((m) => m.nombre)).toEqual(['Pago contra entrega', 'Mercado Pago']);
    expect(d.soloAnticipo).toEqual(['Bold']);
    expect(sb.llamadas.find((l) => l.tabla === 'organization_payment_methods')?.ops).toContainEqual(['eq', ['organization_id', 358]]);
  });

  it('consultar_promociones: vigentes con su regla de combinación', async () => {
    const r = await consultarPromociones.execute(ctx(sesion(DATOS)), {});
    const d = r.data as { promociones: Array<{ nombre: string; resumen: string }>; reglaCombinacion: string };
    expect(d.promociones.map((p) => p.nombre)).toEqual(['3 X 2', '30%']);
    expect(d.promociones[1].resumen).toContain('solo pagando con Mercado Pago');
    expect(d.reglaCombinacion).toContain('REGLA DE COMBINACIÓN');
  });

  it('consultar_pedido por número: en camino + pagado, enlaces y pasos para imprimir la guía', async () => {
    const r = await consultarPedido.execute(ctx(sesion(DATOS)), consultarPedido.parseArgs({ numero: 'wo-358-mwyuz6p4-gwj3' })!);
    expect(r.ok).toBe(true);
    const d = r.data as Record<string, unknown>;
    expect(d.estado).toBe('EN CAMINO');
    expect(d.pago).toBe('pagado · Mercado Pago · descuento aplicado $30.000');
    expect(d.guia).toBe('DEL-WO-358-MWYUZ6P4-GWJ3');
    expect(d.enlaceEnvio).toBe('/app/logistica/envios/sh-1');
    expect(d.enlacePedido).toBe('/app/pos/pedidos-online/wo-1');
    expect(d.imprimirGuia).toEqual({ enlace: '/app/logistica/envios/sh-1', pasos: PASOS_IMPRIMIR_GUIA });
    // Interno: nombre completo del domiciliario; el TRK interno nunca.
    expect(String(d.envio)).toContain('lo lleva Carlos Andrés Pérez');
    expect(String(d.envio)).not.toContain('TRK');
    expect(r.message).not.toMatch(/CANCELADO/);
  });

  it('consultar_pedido por guía DEL-…', async () => {
    const r = await consultarPedido.execute(ctx(sesion(DATOS)), { numero: 'DEL-WO-358-MWYUZ6P4-GWJ3' });
    expect((r.data as { pedido: string }).pedido).toBe('WO-358-MWYUZ6P4-GWJ3');
  });

  it('consultar_pedido: no existe → lo dice, sin inventar', async () => {
    const r = await consultarPedido.execute(ctx(sesion(DATOS)), { numero: 'HP-9999' });
    expect(r.ok).toBe(true);
    expect((r.data as { encontrado: boolean }).encontrado).toBe(false);
  });

  it('consultar_pedido: parseArgs rechaza basura', () => {
    expect(consultarPedido.parseArgs({ numero: '' })).toBeNull();
    expect(consultarPedido.parseArgs({ numero: "x'; drop" })).toBeNull();
    expect(consultarPedido.parseArgs({ numero: '#HP-0001' })).toEqual({ numero: 'HP-0001' });
  });

  it('consultar_tiempos_despacho: lo configurado y dónde se cambia', async () => {
    const r = await consultarTiemposDespacho.execute(ctx(sesion(DATOS)), {});
    expect(r.message).toContain('Domicilio: 2 días de alistado + 10 días de entrega');
    expect((r.data as { ruta: string }).ruta).toBe(RUTA_TIEMPOS_PEDIDOS);
  });
});
