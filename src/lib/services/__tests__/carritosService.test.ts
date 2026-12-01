import { estadoCarrito, listarCarritos, MINUTOS_ACTIVO } from '../carritosService';

const AHORA = new Date('2026-11-30T20:00:00Z');
const hace = (min: number) => new Date(AHORA.getTime() - min * 60_000).toISOString();

function clienteFalso(filas: Record<string, unknown>[]) {
  const llamadas: [string, ...unknown[]][] = [];
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'order', 'range', 'not', 'is', 'gte', 'lt', 'lte']) {
    q[m] = (...args: unknown[]) => {
      llamadas.push([m, ...args]);
      return q;
    };
  }
  (q as { then: unknown }).then = (ok: (v: unknown) => unknown) => ok({ data: filas, error: null, count: 42 });
  return { db: { from: (t: string) => (llamadas.push(['from', t]), q) } as never, llamadas };
}

describe('carritos de la tienda (lectura para «Ventas › Carritos»)', () => {
  it('estado: recuperado con pedido, activo en los últimos 30 min, si no abandonado', () => {
    expect(estadoCarrito({ recovered_order_id: 'x', updated_at: hace(5) }, AHORA)).toBe('recuperado');
    expect(estadoCarrito({ updated_at: hace(MINUTOS_ACTIVO - 1) }, AHORA)).toBe('activo');
    expect(estadoCarrito({ updated_at: hace(MINUTOS_ACTIVO + 1) }, AHORA)).toBe('abandonado');
  });

  it('pagina por organización y último movimiento; el contacto solo con consentimiento', async () => {
    const { db, llamadas } = clienteFalso([
      { id: 'a', updated_at: hace(2), created_at: hace(9), step: 'pago', item_count: 3, total: 50000, cart_data: { items: [{ productId: 7, name: 'Tenis', quantity: 1, price: 50000 }] }, contact_email: null, reminder_consent_at: null },
      { id: 'b', updated_at: hace(90), created_at: hace(99), step: 'datos', item_count: 1, total: 1000, cart_data: {}, contact_email: 'l@e.co', reminder_consent_at: hace(95) },
    ]);
    const r = await listarCarritos(db, 120, { estado: 'abandonado', pagina: 2, porPagina: 10, ahora: AHORA });
    expect(llamadas).toContainEqual(['eq', 'organization_id', 120]);
    expect(llamadas).toContainEqual(['range', 10, 19]);
    expect(llamadas).toContainEqual(['order', 'updated_at', { ascending: false }]);
    expect(llamadas).toContainEqual(['lt', 'updated_at', hace(MINUTOS_ACTIVO)]);
    expect(r.total).toBe(42);
    expect(r.filas[0]).toMatchObject({ id: 'a', estado: 'activo', paso: 'pago', contacto: null, lineas: [{ productId: 7, nombre: 'Tenis', cantidad: 1, precio: 50000 }] });
    expect(r.filas[1].contacto).toEqual({ correo: 'l@e.co', celular: null, nombre: null });
  });
});
