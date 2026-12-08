/** SG-40 · «Pagado» del pedido pagado al 100 % con el anticipo: una RPC idempotente, nunca lanza. */
import { marcarPagadoPorAnticipoTotal, RPC_MARCAR_PAGADO_ANTICIPO } from '../pedidoWebAnticipoTotal';

jest.spyOn(console, 'error').mockImplementation(() => {});

const pedido = {
  id: 'wo-1',
  order_number: 'EGO-1827',
  status: 'confirmed',
  total: 31900,
  delivery_type: 'delivery_own',
  payment_status: 'partial',
  payment_method: 'cash',
  advance_amount: 31900,
  advance_status: 'paid',
};

function cliente(respuesta: { data?: unknown; error?: unknown } | Error) {
  const rpc = jest.fn(async () => {
    if (respuesta instanceof Error) throw respuesta;
    return { data: respuesta.data ?? null, error: respuesta.error ?? null };
  });
  return { rpc } as unknown as { rpc: jest.Mock };
}

describe('marcarPagadoPorAnticipoTotal', () => {
  it('llama la función de la base con el pedido', async () => {
    const c = cliente({ data: { resultado: 'marcado' } });
    await expect(marcarPagadoPorAnticipoTotal(c as never, pedido)).resolves.toBe('marcado');
    expect(c.rpc).toHaveBeenCalledWith(RPC_MARCAR_PAGADO_ANTICIPO, { p_order_id: 'wo-1' });
  });
  it('reintento: ya estaba pagado', async () => {
    await expect(marcarPagadoPorAnticipoTotal(cliente({ data: { resultado: 'ya_pagado' } }) as never, pedido)).resolves.toBe('ya_pagado');
  });
  it('anticipo menor que el total: no llama nada', async () => {
    const c = cliente({ data: { resultado: 'marcado' } });
    await expect(marcarPagadoPorAnticipoTotal(c as never, { ...pedido, total: 117320, advance_amount: 55000 })).resolves.toBe('no_aplica');
    expect(c.rpc).not.toHaveBeenCalled();
  });
  it('sin la migración (función ausente): no rompe la confirmación', async () => {
    await expect(
      marcarPagadoPorAnticipoTotal(cliente({ error: { code: 'PGRST202', message: 'Could not find the function' } }) as never, pedido),
    ).resolves.toBe('funcion_ausente');
  });
  it('error de la base o excepción: devuelve «error», no lanza', async () => {
    await expect(marcarPagadoPorAnticipoTotal(cliente({ error: { code: '42501' } }) as never, pedido)).resolves.toBe('error');
    await expect(marcarPagadoPorAnticipoTotal(cliente(new Error('red')) as never, pedido)).resolves.toBe('error');
  });
});
