/// <reference types="jest" />
/**
 * Selección de productos del feed de Meta: modo «todos menos los excluidos» (por
 * defecto, idéntico al feed de siempre), «solo los seleccionados», padres que
 * arrastran a sus variantes de todos los niveles y aviso de variantes sueltas.
 */
import { construirFeedMeta, csvMeta, type ProductoMeta } from '../formatoMeta';
import { conDescendientes, decisionEfectiva, gruposParciales, modoDesdeAjustes, SELECCION_POR_DEFECTO, type SeleccionFeed } from '../seleccionFeed';

const p = (parcial: Partial<ProductoMeta> & { id: number }): ProductoMeta => ({
  uuid: `u-${parcial.id}`,
  sku: `S-${parcial.id}`,
  name: `Producto ${parcial.id}`,
  description: null,
  brand: null,
  barcode: null,
  status: 'active',
  product_type: 'product',
  track_stock: true,
  is_parent: false,
  parent_product_id: null,
  variant_data: {},
  categoria: 'General',
  precio: 10000,
  precioComparacion: 0,
  precioDesde: '2026-09-01T00:00:00.000Z',
  precioHasta: null,
  stock: 5,
  imagenes: ['https://img/1.jpg'],
  etiquetas: [],
  ...parcial,
});

const ctx = { moneda: 'COP', decimales: 0, dominio: 'tienda.example', nombreOrganizacion: 'Org', ahora: new Date('2026-09-24T00:00:00Z') };

/** Catálogo de prueba: 2 simples, 2 padres con variantes, 1 inactivo y un abuelo con una variante-padre (nietas). */
function catalogo(): ProductoMeta[] {
  return [
    p({ id: 1 }), // simple
    p({ id: 2, etiquetas: ['oferta'] }), // simple
    p({ id: 3, status: 'inactive' }), // simple inactivo
    p({ id: 10, is_parent: true }), // padre A
    p({ id: 11, parent_product_id: 10, variant_data: { Color: 'Rojo' } }),
    p({ id: 12, parent_product_id: 10, variant_data: { Color: 'Azul' } }),
    p({ id: 13, parent_product_id: 10, variant_data: { Color: 'Verde' }, imagenes: [], precio: 0 }), // hereda del padre
    p({ id: 20, is_parent: true, categoria: 'Ropa' }), // padre B
    p({ id: 21, parent_product_id: 20, variant_data: { Talla: 'S' } }),
    p({ id: 22, parent_product_id: 20, variant_data: { Talla: 'M' } }),
    p({ id: 30, is_parent: true }), // abuelo
    p({ id: 31, parent_product_id: 30, is_parent: true }), // variante-padre
    p({ id: 32, parent_product_id: 31, variant_data: { Color: 'Negro' } }), // nieta
    p({ id: 33, parent_product_id: 31, variant_data: { Color: 'Blanco' } }), // nieta
  ];
}

const sel = (modo: SeleccionFeed['modo'], marcas: Record<number, boolean> = {}): SeleccionFeed => ({
  modo,
  decisiones: new Map(Object.entries(marcas).map(([k, v]) => [Number(k), v])),
});

describe('modo por defecto («todos menos los excluidos» sin marcas)', () => {
  it('da exactamente el mismo CSV que sin selección (el feed de siempre)', () => {
    const sinSeleccion = construirFeedMeta(catalogo(), ctx);
    const porDefecto = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos'));
    expect(csvMeta(porDefecto.filas)).toBe(csvMeta(sinSeleccion.filas));
    expect(porDefecto.resumen.incluidos).toBe(sinSeleccion.resumen.incluidos);
    expect(porDefecto.excluidos).toEqual(sinSeleccion.excluidos);
    expect(SELECCION_POR_DEFECTO.modo).toBe('todos_menos_excluidos');
    expect(modoDesdeAjustes({})).toBe('todos_menos_excluidos');
    expect(modoDesdeAjustes({ facebook_feed_seleccion_modo: 'raro' })).toBe('todos_menos_excluidos');
    expect(modoDesdeAjustes({ facebook_feed_seleccion_modo: 'solo_seleccionados' })).toBe('solo_seleccionados');
  });

  it('cuenta productos de primer nivel y filas («Entran X productos / Y filas»)', () => {
    const r = construirFeedMeta(catalogo(), ctx);
    // filas: 1, 2, 11, 12, 13, 21, 22 y las nietas 32, 33 (la variante-padre 31 sale por ellas)
    expect(r.filas.map((f) => f.id)).toEqual(['S-1', 'S-2', 'S-11', 'S-12', 'S-13', 'S-21', 'S-22', 'S-32', 'S-33']);
    expect(r.resumen.productos).toBe(5); // 1, 2, padre A, padre B, abuelo
    expect(r.origen.map((o) => o.raizId)).toEqual([1, 2, 10, 10, 10, 20, 20, 30, 30]);
    const a = r.familias.find((f) => f.id === 10);
    expect(a).toMatchObject({ esPadre: true, filas: 3, variantes: 3, precioTexto: '10000 COP' });
    expect(r.familias.find((f) => f.id === 3)).toMatchObject({ filas: 0, motivo: 'inactivo' });
  });
});

describe('«Todos menos los excluidos» con marcas', () => {
  it('un simple excluido sale con motivo «excluido por la organización»', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 2: false }));
    expect(r.filas.map((f) => f.id)).not.toContain('S-2');
    expect(r.excluidos).toContainEqual({ id: 2, sku: 'S-2', nombre: 'Producto 2', motivo: 'excluidoOrganizacion' });
    expect(r.resumen.porMotivo.excluidoOrganizacion).toBe(1);
    expect(r.familias.find((f) => f.id === 2)).toMatchObject({ filas: 0, marca: false, motivo: 'excluidoOrganizacion' });
  });

  it('un padre excluido arrastra a todas sus variantes, aunque no tengan marca propia', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 10: false }));
    expect(r.filas.map((f) => f.id)).toEqual(['S-1', 'S-2', 'S-21', 'S-22', 'S-32', 'S-33']);
    expect(r.gruposParciales).toEqual([]);
  });

  it('un abuelo excluido arrastra también a la variante-padre y a sus nietas', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 30: false }));
    expect(r.filas.map((f) => f.id)).not.toContain('S-32');
    expect(r.filas.map((f) => f.id)).not.toContain('S-33');
  });

  it('excluir todas las variantes deja fuera al padre (viceversa)', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 21: false, 22: false }));
    expect(r.filas.map((f) => f.id)).not.toContain('S-21');
    expect(r.familias.find((f) => f.id === 20)).toMatchObject({ filas: 0 });
    expect(r.gruposParciales).toEqual([]);
  });

  it('una variante suelta excluida avisa del grupo parcial', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 21: false }));
    expect(r.filas.map((f) => f.id)).toContain('S-22');
    expect(r.gruposParciales).toEqual([{ id: 20, sku: 'S-20', nombre: 'Producto 20', incluidas: 1, excluidas: 1 }]);
  });

  it('las reglas de Meta van primero: un inactivo marcado como incluido sigue fuera por inactivo', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', { 3: true }));
    expect(r.excluidos.find((e) => e.id === 3)?.motivo).toBe('inactivo');
  });
});

describe('«Solo los seleccionados»', () => {
  it('sin marcas el feed queda vacío', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('solo_seleccionados'));
    expect(r.filas).toHaveLength(0);
    expect(r.resumen.modo).toBe('solo_seleccionados');
  });

  it('1 simple + 2 padres: el simple da 1 fila y cada padre todas sus variantes con item_group_id = SKU del padre', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('solo_seleccionados', { 1: true, 10: true, 20: true }));
    expect(r.filas.map((f) => [f.id, f.item_group_id])).toEqual([
      ['S-1', ''],
      ['S-11', 'S-10'],
      ['S-12', 'S-10'],
      ['S-13', 'S-10'],
      ['S-21', 'S-20'],
      ['S-22', 'S-20'],
    ]);
    expect(r.resumen).toMatchObject({ incluidos: 6, productos: 3, variantes: 5 });
    expect(r.excluidos.filter((e) => e.motivo === 'excluidoOrganizacion').map((e) => e.id)).toEqual([2, 32, 33]);
  });

  it('desmarcar (false) en este modo no afecta a «todos menos los excluidos»: cada modo tiene su lista', () => {
    const original = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos'));
    // Las marcas de solo_seleccionados no se pasan al otro modo (el servidor lee las del modo vigente).
    const deVuelta = construirFeedMeta(catalogo(), ctx, sel('todos_menos_excluidos', {}));
    expect(csvMeta(deVuelta.filas)).toBe(csvMeta(original.filas));
  });

  it('marcar una variante suelta: entra solo esa y avisa del grupo parcial', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('solo_seleccionados', { 11: true }));
    expect(r.filas.map((f) => f.id)).toEqual(['S-11']);
    expect(r.gruposParciales).toEqual([{ id: 10, sku: 'S-10', nombre: 'Producto 10', incluidas: 1, excluidas: 2 }]);
  });

  it('padre seleccionado con una variante excluida explícitamente', () => {
    const r = construirFeedMeta(catalogo(), ctx, sel('solo_seleccionados', { 10: true, 12: false }));
    expect(r.filas.map((f) => f.id)).toEqual(['S-11', 'S-13']);
    expect(r.gruposParciales.map((g) => g.id)).toEqual([10]);
  });
});

describe('utilidades de selección', () => {
  const nodos = catalogo().map(({ id, parent_product_id, sku, name, status }) => ({ id, parent_product_id, sku, name, status }));
  const padreDe = (id: number) => nodos.find((n) => n.id === id)?.parent_product_id ?? null;

  it('conDescendientes incluye todos los niveles (hijas y nietas)', () => {
    expect(conDescendientes([30], nodos).sort((a, b) => a - b)).toEqual([30, 31, 32, 33]);
    expect(conDescendientes([10, 1], nodos).sort((a, b) => a - b)).toEqual([1, 10, 11, 12, 13]);
    expect(conDescendientes([11], nodos)).toEqual([11]);
  });

  it('decisionEfectiva hereda del ancestro más cercano y si no, del modo', () => {
    expect(decisionEfectiva(32, padreDe, sel('solo_seleccionados', { 30: true }))).toBe(true);
    expect(decisionEfectiva(32, padreDe, sel('solo_seleccionados', { 30: true, 31: false }))).toBe(false);
    expect(decisionEfectiva(32, padreDe, sel('todos_menos_excluidos'))).toBe(true);
    expect(decisionEfectiva(32, padreDe, sel('solo_seleccionados'))).toBe(false);
  });

  it('decisionEfectiva no se cuelga con un ciclo en la base', () => {
    const ciclo = (id: number) => (id === 1 ? 2 : 1);
    expect(decisionEfectiva(1, ciclo, sel('solo_seleccionados'))).toBe(false);
  });

  it('gruposParciales (aviso al guardar) mira solo la decisión, en hojas de cualquier nivel', () => {
    expect(gruposParciales(nodos, sel('todos_menos_excluidos', { 32: false }))).toEqual([{ id: 31, sku: 'S-31', nombre: 'Producto 31', incluidas: 1, excluidas: 1 }]);
    expect(gruposParciales(nodos, sel('todos_menos_excluidos', { 31: false }))).toEqual([]);
    expect(gruposParciales(nodos, sel('solo_seleccionados', { 10: true }))).toEqual([]);
  });
});

describe('variantes «nietas» (abuelo → variante-padre → variantes)', () => {
  it('salen las nietas agrupadas por su padre directo y la variante-padre no sale como artículo', () => {
    const r = construirFeedMeta(catalogo(), ctx);
    expect(r.filas.filter((f) => ['S-32', 'S-33'].includes(f.id)).map((f) => [f.id, f.item_group_id, f.color])).toEqual([
      ['S-32', 'S-31', 'Negro'],
      ['S-33', 'S-31', 'Blanco'],
    ]);
    expect(r.excluidos.filter((e) => e.id === 30 || e.id === 31).map((e) => [e.id, e.motivo])).toEqual([
      [30, 'padreConVariantes'],
      [31, 'padreConVariantes'],
    ]);
    expect(r.familias.find((f) => f.id === 30)).toMatchObject({ filas: 2, variantes: 2 });
  });

  it('la nieta sin precio ni fotos hereda de la variante-padre y, si tampoco tiene, del abuelo', () => {
    const r = construirFeedMeta(
      [
        p({ id: 30, is_parent: true, precio: 50000, imagenes: ['https://img/abuelo.jpg'], description: 'Desc abuelo', brand: 'Marca', categoria: 'Muebles' }),
        p({ id: 31, parent_product_id: 30, precio: 0, imagenes: [], description: null, categoria: null }),
        p({ id: 32, parent_product_id: 31, precio: 0, imagenes: [], categoria: null, variant_data: { Color: 'Negro' } }),
        p({ id: 33, parent_product_id: 31, precio: 42000, imagenes: ['https://img/33.jpg'], categoria: null, variant_data: { Color: 'Blanco' } }),
      ],
      ctx,
    );
    expect(r.filas.map((f) => [f.id, f.item_group_id, f.price, f.image_link, f.description, f.brand, f.google_product_category])).toEqual([
      // sin fotos propias ni del padre: toma las de sus hermanas activas (como un padre de un nivel)
      ['S-32', 'S-31', '50000 COP', 'https://img/33.jpg', 'Desc abuelo', 'Marca', 'Muebles'],
      ['S-33', 'S-31', '42000 COP', 'https://img/33.jpg', 'Desc abuelo', 'Marca', 'Muebles'],
    ]);
  });

  it('un abuelo inactivo deja fuera a toda la rama con «padre inactivo»', () => {
    const r = construirFeedMeta(
      [p({ id: 30, status: 'inactive' }), p({ id: 31, parent_product_id: 30 }), p({ id: 32, parent_product_id: 31 }), p({ id: 33, parent_product_id: 31 })],
      ctx,
    );
    expect(r.filas).toHaveLength(0);
    expect(r.excluidos.map((e) => [e.id, e.motivo])).toEqual([
      [30, 'inactivo'],
      [31, 'padreInactivo'],
      [32, 'padreInactivo'],
      [33, 'padreInactivo'],
    ]);
  });

  it('una variante-padre inactiva deja fuera a sus nietas y las demás variantes siguen', () => {
    const r = construirFeedMeta(
      [p({ id: 30 }), p({ id: 31, parent_product_id: 30, status: 'inactive' }), p({ id: 32, parent_product_id: 31 }), p({ id: 34, parent_product_id: 30 })],
      ctx,
    );
    expect(r.filas.map((f) => [f.id, f.item_group_id])).toEqual([['S-34', 'S-30']]);
    expect(r.excluidos.filter((e) => e.id === 31 || e.id === 32).map((e) => e.motivo)).toEqual(['inactivo', 'padreInactivo']);
  });

  it('sin nietas el feed es idéntico (un solo nivel de variantes no cambia)', () => {
    const unNivel = catalogo().filter((x) => x.id < 30);
    const r = construirFeedMeta(unNivel, ctx);
    expect(r.filas.map((f) => f.id)).toEqual(['S-1', 'S-2', 'S-11', 'S-12', 'S-13', 'S-21', 'S-22']);
  });
});
