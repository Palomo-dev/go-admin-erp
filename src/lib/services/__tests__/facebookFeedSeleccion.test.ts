/// <reference types="jest" />
/**
 * Selección del feed de Meta en el servidor: aislamiento por organización y caída
 * segura al modo por defecto si la tabla no existe (migración sin aplicar).
 */

interface Llamada {
  tabla: string;
  op: string;
  filtros: [string, string, unknown][];
  datos?: unknown;
}

const llamadas: Llamada[] = [];
let tablaExiste = true;
let marcasGuardadas: { product_id: number; included: boolean; organization_id: number; mode: string }[] = [];
let ajustes: Record<string, unknown> = {};

/** Productos: org 1 tiene 100 (padre) → 101, 102; org 2 tiene 200. */
const PRODUCTOS = [
  { id: 100, organization_id: 1, parent_product_id: null, sku: 'P', name: 'Padre', status: 'active' },
  { id: 101, organization_id: 1, parent_product_id: 100, sku: 'P-1', name: 'V1', status: 'active' },
  { id: 102, organization_id: 1, parent_product_id: 100, sku: 'P-2', name: 'V2', status: 'active' },
  { id: 200, organization_id: 2, parent_product_id: null, sku: 'OTRA', name: 'De otra org', status: 'active' },
];

function consulta(tabla: string) {
  const l: Llamada = { tabla, op: 'select', filtros: [] };
  llamadas.push(l);
  const resolver = () => {
    const orgFiltro = l.filtros.find((f) => f[0] === 'eq' && f[1] === 'organization_id')?.[2];
    if (tabla === 'product_feed_selections') {
      if (!tablaExiste) return { data: null, error: { message: 'relation "product_feed_selections" does not exist', code: '42P01' } };
      if (l.op === 'select') {
        const modo = l.filtros.find((f) => f[1] === 'mode')?.[2];
        return { data: marcasGuardadas.filter((m) => (orgFiltro === undefined || m.organization_id === orgFiltro) && (modo === undefined || m.mode === modo)), error: null };
      }
      if (l.op === 'upsert') {
        for (const f of l.datos as typeof marcasGuardadas) {
          marcasGuardadas = marcasGuardadas.filter((m) => !(m.organization_id === f.organization_id && m.product_id === f.product_id && m.mode === f.mode));
          marcasGuardadas.push(f);
        }
      }
      return { data: null, error: null, count: 0 };
    }
    if (tabla === 'products') return { data: PRODUCTOS.filter((p) => p.organization_id === orgFiltro), error: null };
    if (tabla === 'organization_preferences') return { data: { organization_id: orgFiltro, settings: ajustes }, error: null };
    return { data: null, error: null };
  };
  const b: Record<string, unknown> = {};
  const cadena = (nombre: string) => (...args: unknown[]) => {
    l.filtros.push([nombre, String(args[0]), args[1]]);
    return b;
  };
  for (const m of ['eq', 'neq', 'in', 'order', 'range', 'limit']) b[m] = cadena(m);
  b.select = () => b;
  b.delete = () => {
    l.op = 'delete';
    return b;
  };
  b.upsert = (datos: unknown) => {
    l.op = 'upsert';
    l.datos = datos;
    return b;
  };
  b.update = () => {
    l.op = 'update';
    return b;
  };
  b.insert = () => {
    l.op = 'insert';
    return b;
  };
  b.maybeSingle = () => Promise.resolve(resolver());
  b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(ok, ko);
  return b;
}

jest.mock('@/lib/supabase/server-service', () => ({ getServiceClient: () => ({ from: (t: string) => consulta(t) }) }));
jest.mock('@/lib/website/urlPublicaOrg.server', () => ({ hostPublicoOrg: async () => null }));
jest.mock('@/lib/ai/assistant/orgCurrency', () => ({ resolveOrgCurrency: async () => ({ code: 'COP', decimals: 0 }) }));

import { cargarSeleccionFeed, guardarModoSeleccionFeed, guardarSeleccionFeed, ProductosAjenosError, SeleccionNoDisponibleError } from '@/lib/services/facebookFeedService';

beforeEach(() => {
  llamadas.length = 0;
  tablaExiste = true;
  marcasGuardadas = [];
  ajustes = {};
});

describe('selección del feed en el servidor', () => {
  it('sin la tabla (migración sin aplicar) el feed cae al modo por defecto sin marcas', async () => {
    tablaExiste = false;
    ajustes = { facebook_feed_seleccion_modo: 'solo_seleccionados' };
    const r = await cargarSeleccionFeed(1);
    expect(r.disponible).toBe(false);
    expect(r.seleccion.modo).toBe('todos_menos_excluidos');
    expect(r.seleccion.decisiones.size).toBe(0);
    await expect(guardarModoSeleccionFeed(1, 'solo_seleccionados')).rejects.toBeInstanceOf(SeleccionNoDisponibleError);
    await expect(guardarSeleccionFeed(1, 'excluir', [100])).rejects.toBeInstanceOf(SeleccionNoDisponibleError);
  });

  it('marcar un padre escribe el padre y todas sus variantes, solo con la organización de la sesión', async () => {
    const r = await guardarSeleccionFeed(1, 'excluir', [100], { userId: 'u-1' });
    expect(r).toMatchObject({ modo: 'todos_menos_excluidos', pedidos: 1, afectados: 3, arrastrados: 2, gruposParciales: [] });
    const upsert = llamadas.find((l) => l.op === 'upsert');
    expect((upsert?.datos as { organization_id: number; product_id: number; included: boolean }[]).map((d) => [d.organization_id, d.product_id, d.included])).toEqual(
      expect.arrayContaining([
        [1, 100, false],
        [1, 101, false],
        [1, 102, false],
      ]),
    );
  });

  it('un producto de otra organización se rechaza sin escribir nada', async () => {
    await expect(guardarSeleccionFeed(1, 'incluir', [101, 200])).rejects.toBeInstanceOf(ProductosAjenosError);
    expect(llamadas.some((l) => l.op === 'upsert' || l.op === 'delete')).toBe(false);
  });

  it('toda lectura y escritura de la selección filtra por organization_id', async () => {
    await guardarSeleccionFeed(1, 'incluir', [101]);
    await cargarSeleccionFeed(1);
    const deSeleccion = llamadas.filter((l) => l.tabla === 'product_feed_selections' && !(l.op === 'select' && l.filtros.some((f) => f[0] === 'limit')));
    expect(deSeleccion.length).toBeGreaterThan(0);
    for (const l of deSeleccion) {
      if (l.op === 'upsert') expect((l.datos as { organization_id: number }[]).every((d) => d.organization_id === 1)).toBe(true);
      else expect(l.filtros).toContainEqual(['eq', 'organization_id', 1]);
    }
    for (const l of llamadas.filter((x) => x.tabla === 'products')) expect(l.filtros).toContainEqual(['eq', 'organization_id', 1]);
  });

  it('la otra organización no ve las marcas de la primera', async () => {
    await guardarSeleccionFeed(1, 'excluir', [100]);
    const otra = await cargarSeleccionFeed(2);
    expect(otra.seleccion.decisiones.size).toBe(0);
    const primera = await cargarSeleccionFeed(1);
    expect(primera.seleccion.decisiones.get(101)).toBe(false);
  });

  it('marcar una variante suelta avisa del grupo parcial', async () => {
    const r = await guardarSeleccionFeed(1, 'excluir', [101]);
    expect(r.gruposParciales).toEqual([{ id: 100, sku: 'P', nombre: 'Padre', incluidas: 1, excluidas: 1 }]);
  });
});
