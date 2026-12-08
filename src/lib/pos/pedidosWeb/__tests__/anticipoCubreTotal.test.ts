/**
 * SG-40 · Contraentrega pagada al 100 % con el anticipo (Contador DIAN 2026-12-07).
 * Ejemplo real: EGO-1827, $31.900, anticipo fijo de $55.000 limitado al total.
 */
import {
  anticipoCubreTotal,
  confirmacionPorAnticipo,
  estadoPagoParaConfirmar,
  pagadoPorAnticipo,
  porCobrarAlEntregar,
  porCobrarEnPuerta,
  type PedidoContraentrega,
} from '../contraentregaPedido';
import { estadosPagoDelPedido } from '../estadoPagoPedido';

const base: PedidoContraentrega = {
  status: 'confirmed',
  total: 31900,
  delivery_type: 'delivery_own',
  payment_status: 'partial',
  payment_method: 'cash',
  payment_reference: null,
  advance_amount: 31900,
  advance_status: 'paid',
};

describe('anticipoCubreTotal', () => {
  it('anticipo pagado = total: cubre el 100 %', () => {
    expect(anticipoCubreTotal(base)).toBe(true);
  });
  it('tolera medio peso de redondeo (la misma regla de la base)', () => {
    expect(anticipoCubreTotal({ ...base, advance_amount: 31899.5 })).toBe(true);
    expect(anticipoCubreTotal({ ...base, advance_amount: 31899.4 })).toBe(false);
  });
  it('anticipo menor que el total: no (sigue la contraentrega de siempre)', () => {
    expect(anticipoCubreTotal({ ...base, total: 117320, advance_amount: 55000 })).toBe(false);
  });
  it('anticipo sin pagar, pedido de pasarela o recoger en tienda: no', () => {
    expect(anticipoCubreTotal({ ...base, advance_status: 'pending' })).toBe(false);
    expect(anticipoCubreTotal({ ...base, payment_method: 'mp' })).toBe(false);
    expect(anticipoCubreTotal({ ...base, delivery_type: 'pickup' })).toBe(false);
  });
  it('total en cero no se da por pagado', () => {
    expect(anticipoCubreTotal({ ...base, total: 0, advance_amount: 0 })).toBe(false);
  });
});

describe('pagadoPorAnticipo (celda «Pagado»)', () => {
  it('abierto o entregado: «Pagado»', () => {
    for (const status of ['pending', 'confirmed', 'preparing', 'ready', 'in_delivery', 'delivered']) {
      expect(pagadoPorAnticipo({ ...base, status })).toBe(true);
    }
  });
  it('cancelado, vencido o devuelto: conserva su celda', () => {
    for (const status of ['cancelled', 'rejected', 'refunded', 'expired']) {
      expect(pagadoPorAnticipo({ ...base, status })).toBe(false);
    }
    expect(pagadoPorAnticipo({ ...base, payment_status: 'refunded' })).toBe(false);
  });
});

describe('Por cobrar en la puerta', () => {
  it('pagado al 100 %: nada por cobrar (no suma a «Por cobrar al entregar»)', () => {
    expect(porCobrarEnPuerta(base)).toBe(0);
    const parcial = { ...base, total: 117320, advance_amount: 55000 };
    expect(porCobrarAlEntregar([base, parcial])).toEqual({ monto: 62320, pedidos: 1 });
  });
});

describe('Confirmación', () => {
  it('se confirma como contraentrega con anticipo aunque la base ya lo tenga `paid`', () => {
    expect(estadoPagoParaConfirmar({ ...base, payment_status: 'paid' })).toBe('partial');
    expect(confirmacionPorAnticipo({ ...base, status: 'pending', payment_status: 'paid' })).toBe('confirmar');
    expect(confirmacionPorAnticipo({ ...base, status: 'pending' })).toBe('confirmar');
    expect(confirmacionPorAnticipo({ ...base, status: 'in_delivery', payment_status: 'paid' })).toBe('ya_confirmado');
  });
  it('pedido pagado por pasarela: sin cambios (no es contraentrega)', () => {
    const pasarela = { ...base, payment_method: 'mp', payment_status: 'paid', advance_amount: 0, advance_status: null };
    expect(estadoPagoParaConfirmar(pasarela)).toBe('paid');
    expect(confirmacionPorAnticipo(pasarela)).toBe('no_aplica');
  });
  it('anticipo menor que el total: igual que hoy (parcial)', () => {
    const parcial = { ...base, status: 'pending', total: 117320, advance_amount: 55000 };
    expect(estadoPagoParaConfirmar(parcial)).toBe('partial');
    expect(confirmacionPorAnticipo(parcial)).toBe('confirmar');
    expect(confirmacionPorAnticipo({ ...parcial, payment_status: 'paid' })).toBe('no_aplica');
  });
});

describe('Estado del pago (filtro de Pedidos online)', () => {
  it('pagado al 100 % con el anticipo: «Pagado completo», no «Cobrado en puerta» ni «Por cobrar»', () => {
    expect(estadosPagoDelPedido(base)).toEqual(['pagadoCompleto', 'anticipoPagado']);
    expect(estadosPagoDelPedido({ ...base, payment_status: 'paid' })).toEqual(['pagadoCompleto', 'anticipoPagado']);
  });
  it('contraentrega con saldo cobrado en la puerta: sigue «Cobrado en puerta»', () => {
    const cobrada = { ...base, total: 117320, advance_amount: 55000, payment_status: 'paid', status: 'delivered' };
    expect(estadosPagoDelPedido(cobrada)).toEqual(['anticipoPagado', 'cobradoPuerta']);
  });
});
