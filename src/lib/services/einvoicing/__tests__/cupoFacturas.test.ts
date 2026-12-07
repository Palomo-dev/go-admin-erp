import { cupoDisponible, debeRetenerPorCupo, liberarRetenidosSinCupo, type CupoFacturas } from '../cupoFacturas.server';

const cupo = (over: Partial<CupoFacturas> = {}): CupoFacturas => ({
  aplica: true,
  ilimitado: false,
  plan_mensual: 10,
  usadas_mes_plan: 10,
  plan_restante: 0,
  paquetes_restante: 0,
  total_restante: 0,
  firma_vigente: false,
  ...over,
});

function db(fila: CupoFacturas | null, enVuelo = 0, error: unknown = null) {
  const updates: unknown[] = [];
  const cadena: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'in', 'is', 'order', 'limit']) cadena[m] = () => cadena;
  (cadena as { then: unknown }).then = (res: (v: unknown) => void) => res({ count: enVuelo, data: [{ id: 'j1' }, { id: 'j2' }], error: null });
  return {
    updates,
    rpc: async () => ({ data: fila ? [fila] : null, error }),
    from: () => ({
      select: () => cadena,
      update: (c: unknown) => {
        updates.push(c);
        const u: Record<string, unknown> = {};
        for (const m of ['in', 'eq']) u[m] = () => u;
        (u as { then: unknown }).then = (res: (v: unknown) => void) => res({ error: null });
        return u;
      },
    }),
  };
}

describe('SG-38 §2.3 cupo de facturas', () => {
  it('cupoDisponible descuenta lo que va en vuelo; sin tope = null', () => {
    expect(cupoDisponible(cupo({ total_restante: 5 }), 2)).toBe(3);
    expect(cupoDisponible(cupo({ total_restante: 1 }), 4)).toBe(0);
    expect(cupoDisponible(cupo({ aplica: false }), 0)).toBeNull();
    expect(cupoDisponible(cupo({ ilimitado: true }), 0)).toBeNull();
    expect(cupoDisponible(null, 0)).toBeNull();
  });

  it('retiene solo si el plan hace cumplir el tope y no queda cupo', async () => {
    expect(await debeRetenerPorCupo(db(cupo()) as never, 1)).toBe(true);
    expect(await debeRetenerPorCupo(db(cupo({ total_restante: 3 })) as never, 1)).toBe(false);
    expect(await debeRetenerPorCupo(db(cupo({ aplica: false })) as never, 1)).toBe(false);
  });

  it('sin el SQL aplicado (la función no existe) no retiene nada', async () => {
    expect(await debeRetenerPorCupo(db(null, 0, { message: 'function does not exist' }) as never, 1)).toBe(false);
  });

  it('al haber cupo libera los retenidos por cupo', async () => {
    const d = db(cupo({ total_restante: 100 }));
    expect(await liberarRetenidosSinCupo(d as never, 1)).toBe(2);
    expect(d.updates).toEqual([{ hold_reason: null }]);
    const sin = db(cupo({ total_restante: 0 }));
    expect(await liberarRetenidosSinCupo(sin as never, 1)).toBe(0);
  });
});
