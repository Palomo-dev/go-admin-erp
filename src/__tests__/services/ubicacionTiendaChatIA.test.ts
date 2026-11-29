/**
 * Ubicación de la tienda para el chat de atención (ai-auto-response, Laboratorio, GO Assistant):
 * ciudad de la organización y sede que despacha (`ubicacionTiendaChat.ts`) y «SALE DE» en un pedido
 * (`estadoPedidoChat.ts`). Sin red ni base: Supabase falso.
 */
import {
  armarUbicacionTienda,
  cargarUbicacionTienda,
  lugarEnPalabras,
  sedeDelPedido,
  sedePorDefectoPedido,
  textoUbicacion,
} from '../../../supabase/functions/_shared/ai-chat/ubicacionTiendaChat';
import { formatearPedidoChat, resolverEstadoPedido } from '../../../supabase/functions/_shared/ai-chat/estadoPedidoChat';

type Op = [string, unknown[]];
function falso(datos: Record<string, unknown[]>, errores: Record<string, unknown> = {}) {
  const llamadas: Array<{ tabla: string; ops: Op[] }> = [];
  return {
    llamadas,
    from(tabla: string) {
      const reg = { tabla, ops: [] as Op[] };
      llamadas.push(reg);
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'in', 'order', 'limit', 'gte', 'range']) {
        q[op] = (...a: unknown[]) => {
          reg.ops.push([op, a]);
          return q;
        };
      }
      const filas = () => {
        let f = (datos[tabla] ?? []) as Array<Record<string, unknown>>;
        for (const [op, a] of reg.ops) if (op === 'eq') f = f.filter((x) => !(String(a[0]) in x) || x[String(a[0])] === a[1]);
        return f;
      };
      q.maybeSingle = async () => ({ data: filas()[0] ?? null, error: errores[tabla] ?? null });
      q.then = (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
        Promise.resolve({ data: errores[tabla] ? null : filas(), error: errores[tabla] ?? null }).then(ok, ko);
      return q;
    },
  };
}

const SEDE_MEDELLIN = { id: 538, name: 'Sucursal 538', city: 'Medellín', state: 'Antioquia', country: 'Colombia', address: null, is_main: true, is_active: true };

describe('armarUbicacionTienda + textoUbicacion', () => {
  test('org con ciudad → «Ciudad de la tienda» y «Despachamos desde» con la sede', () => {
    const u = armarUbicacionTienda({ city: 'Medellín', state: 'Antioquia', country: 'Colombia' }, [SEDE_MEDELLIN]);
    expect(u.ciudadTienda).toBe('Medellín, Antioquia');
    expect(u.despacho?.id).toBe(538);
    const t = textoUbicacion(u);
    expect(t).toContain('- Ciudad de la tienda: Medellín, Antioquia (Colombia)');
    expect(t).toContain('- Despachamos desde: Medellín, Antioquia (sede Sucursal 538)');
    expect(t).not.toContain('Sedes:');
  });

  test('org vacía + sede con ciudad → usa la de la sede', () => {
    const u = armarUbicacionTienda({ city: null, state: '', country: 'Colombia' }, [{ ...SEDE_MEDELLIN, city: 'Cali', state: 'Valle del Cauca' }]);
    expect(u.ciudadTienda).toBe('Cali, Valle del Cauca');
    expect(textoUbicacion(u)).toContain('- Ciudad de la tienda: Cali, Valle del Cauca (Colombia)');
  });

  test('org y sede sin ciudad (caso Click Boom) → «no configurada», sin inventar', () => {
    const u = armarUbicacionTienda({ city: null, state: null, country: 'Colombia' }, [{ id: 543, name: 'Sucursal 543', city: null, state: null, is_main: true, is_active: true }]);
    const t = textoUbicacion(u);
    expect(t).toContain('- Ciudad de la tienda: no configurada');
    expect(t).toContain('- Despachamos desde: sede Sucursal 543 (ciudad de la sede no configurada)');
    expect(t).not.toMatch(/Medell|Bogot/);
  });

  test('sin sedes ni ciudad → las dos líneas «no configurada»', () => {
    const t = textoUbicacion(armarUbicacionTienda(null, []));
    expect(t).toBe('- Ciudad de la tienda: no configurada\n- Despachamos desde: no configurada\n');
  });

  test('varias sedes → lista, y la de despacho con la regla de sedeDePedidoWeb (fuente web > principal > primera)', () => {
    const sedes = [
      { id: 10, name: 'Centro', city: 'Bogotá', state: 'Cundinamarca', is_main: true, is_active: true },
      { id: 12, name: 'Bodega', city: 'Medellín', state: 'Antioquia', is_web_stock_source: true, is_active: true },
      { id: 14, name: 'Cerrada', city: 'Cali', is_active: false },
    ];
    const u = armarUbicacionTienda({ city: 'Bogotá', state: 'Cundinamarca' }, sedes);
    expect(u.despacho?.nombre).toBe('Bodega');
    expect(sedePorDefectoPedido(sedes)?.id).toBe(12);
    const t = textoUbicacion(u);
    expect(t).toContain('- Despachamos desde: Medellín, Antioquia (sede Bodega)');
    expect(t).toContain('- Sedes: Bogotá, Cundinamarca (Centro, principal); Medellín, Antioquia (Bodega)');
    expect(t).not.toContain('Cerrada');
    // Sin fuente web: la principal.
    expect(armarUbicacionTienda(null, sedes.map((s) => ({ ...s, is_web_stock_source: false }))).despacho?.id).toBe(10);
  });

  test('nunca sale la dirección, salvo punto de retiro (pickup) con dirección cargada', () => {
    const conDireccion = [{ ...SEDE_MEDELLIN, address: 'Calle 10 # 43-12' }];
    expect(textoUbicacion(armarUbicacionTienda({ city: 'Medellín' }, conDireccion, { deliveryTypes: ['delivery_own'] }))).not.toContain('Calle 10');
    expect(textoUbicacion(armarUbicacionTienda({ city: 'Medellín' }, conDireccion))).not.toContain('Calle 10');
    const retiro = textoUbicacion(armarUbicacionTienda({ city: 'Medellín' }, conDireccion, { deliveryTypes: ['pickup', 'delivery_own'] }));
    expect(retiro).toContain('- Punto de retiro: Sucursal 538, Calle 10 # 43-12, Medellín, Antioquia');
    // pickup sin dirección cargada: tampoco.
    expect(textoUbicacion(armarUbicacionTienda({ city: 'Medellín' }, [SEDE_MEDELLIN], { deliveryTypes: ['pickup'] }))).not.toContain('Punto de retiro');
  });

  test('lugarEnPalabras no repite ciudad = departamento', () => {
    expect(lugarEnPalabras({ city: 'Bogotá', state: 'Bogotá' })).toBe('Bogotá');
    expect(lugarEnPalabras({ city: '  ', state: 'Antioquia' })).toBeNull();
  });
});

describe('pedido concreto: «SALE DE» la sede del pedido', () => {
  const u = armarUbicacionTienda({ city: 'Medellín', state: 'Antioquia' }, [SEDE_MEDELLIN, { id: 600, name: 'Norte', city: 'Bello', state: 'Antioquia', is_active: true }]);
  const pedido = { order_number: 'HP-0001', status: 'confirmed', payment_status: 'paid', total: 50000, created_at: '2026-11-20T15:00:00Z' };
  const ctx = { ahora: new Date('2026-11-29T12:00:00Z'), zona: 'America/Bogota', sedes: u.sedes };

  test('con branch_id del pedido', () => {
    const t = formatearPedidoChat({ ...pedido, branch_id: 600 }, ctx);
    expect(t).toContain('  SALE DE: sede Norte (Bello, Antioquia)');
    expect(sedeDelPedido(u, 600)).toBe('sede Norte (Bello, Antioquia)');
  });

  test('sin branch_id en el pedido: el del envío', () => {
    const r = resolverEstadoPedido(pedido, { shipment_number: 'DEL-HP-0001', status: 'pending', branch_id: 538 }, ctx);
    expect(r.sede).toBe('sede Sucursal 538 (Medellín, Antioquia)');
  });

  test('sede ajena a la org o sin sedes en el contexto → sin línea (el formato queda como antes)', () => {
    expect(formatearPedidoChat({ ...pedido, branch_id: 9999 }, ctx)).not.toContain('SALE DE');
    expect(formatearPedidoChat({ ...pedido, branch_id: 538 }, { ...ctx, sedes: undefined })).not.toContain('SALE DE');
  });
});

describe('cargarUbicacionTienda', () => {
  test('lee org y sedes activas SIEMPRE por organization_id, sin la dirección en el texto', async () => {
    const sb = falso({
      organizations: [{ id: 333, city: 'Medellín', state: 'Antioquia', country: 'Colombia' }],
      branches: [{ ...SEDE_MEDELLIN, organization_id: 333 }],
    });
    const u = await cargarUbicacionTienda(sb, 333);
    expect(u?.ciudadTienda).toBe('Medellín, Antioquia');
    const org = sb.llamadas.find((l) => l.tabla === 'organizations');
    expect(org?.ops).toContainEqual(['eq', ['id', 333]]);
    const sedes = sb.llamadas.find((l) => l.tabla === 'branches');
    expect(sedes?.ops).toContainEqual(['eq', ['organization_id', 333]]);
    expect(sedes?.ops).toContainEqual(['eq', ['is_active', true]]);
  });

  test('si falla la lectura → null (el prompt sale sin esas líneas)', async () => {
    const espia = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const sb = falso({ organizations: [] }, { branches: { message: 'boom' } });
    expect(await cargarUbicacionTienda(sb, 1)).toBeNull();
    espia.mockRestore();
  });
});
