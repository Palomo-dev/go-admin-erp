/**
 * Consulta de pedidos desde el chat de atencion al cliente.
 *
 * Casos tomados de la auditoria del 2026-09-14: 88 de 88 preguntas por un
 * pedido con correo escrito en el chat se respondieron sin datos porque el
 * correo escrito se ignoraba frente al `visitor_*@widget.local` de la
 * conversacion.
 */
import {
  correoParaBuscar,
  correosDelChat,
  adjuntarEnvios,
  buscarPedidoPorGuia,
  buscarPedidoPorNumero,
  decidirCorreoDelChat,
  esCorreoDelWidget,
  escaparLike,
  extraerCorreoDelChat,
  extraerNumeroDeGuia,
  extraerNumeroDePedido,
  fechaEnZona,
  formatearFacturas,
  formatearPedidosWeb,
} from '../../../supabase/functions/_shared/ai-chat/pedidosCliente';

const cliente = (content: string) => ({ role: 'customer', content });
const bot = (content: string) => ({ role: 'ai', content });

describe('extraerNumeroDePedido', () => {
  it('encuentra el numero de pedido web y lo normaliza a mayusculas', () => {
    const msgs = [cliente('hola'), cliente('mi pedido es wo-135-mtnhmtqp-ynia y no llega')];
    expect(extraerNumeroDePedido(msgs)).toBe('WO-135-MTNHMTQP-YNIA');
  });

  it('toma el mas reciente que dijo el cliente, no el que repitio el bot', () => {
    const msgs = [
      cliente('WO-135-AAAA-BBBB'),
      bot('Tu pedido WO-135-AAAA-BBBB esta en camino'),
      cliente('y el WO-135-CCCC-DDDD?'),
    ];
    expect(extraerNumeroDePedido(msgs)).toBe('WO-135-CCCC-DDDD');
  });

  it('tolera puntuacion pegada al numero', () => {
    expect(extraerNumeroDePedido([cliente('es el WO-135-ABCD-EFGH.')])).toBe('WO-135-ABCD-EFGH');
    expect(extraerNumeroDePedido([cliente('(WO-135-ABCD-EFGH)')])).toBe('WO-135-ABCD-EFGH');
  });

  it('no inventa numeros con textos parecidos', () => {
    expect(extraerNumeroDePedido([cliente('quiero saber de mi pedido'), cliente('WO-12')])).toBeNull();
  });

  it('reconoce cualquier prefijo real de la tienda, no solo WO-', () => {
    expect(extraerNumeroDePedido([cliente('mi pedido es el HP-0001')])).toBe('HP-0001');
    expect(extraerNumeroDePedido([cliente('pedido ego-0100 por favor')])).toBe('EGO-0100');
    expect(extraerNumeroDePedido([cliente('el EG-HP-0012 no ha llegado')])).toBe('EG-HP-0012');
    expect(extraerNumeroDePedido([cliente('CB-0003')])).toBe('CB-0003');
    expect(extraerNumeroDePedido([cliente('es WO-358-MWYUZ6P4-GWJ3, gracias')])).toBe('WO-358-MWYUZ6P4-GWJ3');
    expect(extraerNumeroDePedido([cliente('mi pedido WO-358-XXXX-YYYY')])).toBe('WO-358-XXXX-YYYY');
  });

  it('no toma telefonos, precios ni cantidades como numero de pedido', () => {
    expect(extraerNumeroDePedido([cliente('mi celular es 300-123-4567')])).toBeNull();
    expect(extraerNumeroDePedido([cliente('llamame al 3001234567')])).toBeNull();
    expect(extraerNumeroDePedido([cliente('pague $55.000 y luego $100.000')])).toBeNull();
    expect(extraerNumeroDePedido([cliente('quiero 3 x 2 en camisetas')])).toBeNull();
  });

  it('una guia DEL-... no es el numero de pedido', () => {
    expect(extraerNumeroDePedido([cliente('mi guia es DEL-HP-0001')])).toBeNull();
    expect(extraerNumeroDePedido([cliente('DEL-EGO-0009')])).toBeNull();
  });
});

describe('extraerNumeroDeGuia', () => {
  it('reconoce la guia propia DEL-<pedido>', () => {
    expect(extraerNumeroDeGuia([cliente('mi guia es del-hp-0001')])).toBe('DEL-HP-0001');
    expect(extraerNumeroDeGuia([cliente('DEL-EGO-0009.')])).toBe('DEL-EGO-0009');
  });

  it('toma el numero de la transportadora solo junto a «guia», «rastreo» o «tracking»', () => {
    expect(extraerNumeroDeGuia([cliente('el numero de guia es 240012345678')])).toBe('240012345678');
    expect(extraerNumeroDeGuia([cliente('rastreo: SV-998877')])).toBe('SV-998877');
    expect(extraerNumeroDeGuia([cliente('mi celular es 3001234567')])).toBeNull();
    expect(extraerNumeroDeGuia([cliente('quiero ver la guia de tallas')])).toBeNull();
  });

  it('el bot no cuenta, y gana la mas reciente del cliente', () => {
    expect(extraerNumeroDeGuia([cliente('DEL-HP-0001'), bot('Tu guia DEL-HP-0002'), cliente('y la DEL-HP-0003?')])).toBe('DEL-HP-0003');
  });
});

/** Cliente falso de Supabase: registra cada consulta y responde por tabla. */
function falso(respuestas: Record<string, unknown[]>) {
  const llamadas: Array<{ tabla: string; ops: Array<[string, unknown[]]> }> = [];
  return {
    llamadas,
    from(tabla: string) {
      const registro = { tabla, ops: [] as Array<[string, unknown[]]> };
      llamadas.push(registro);
      const q: Record<string, unknown> = {};
      for (const op of ['select', 'eq', 'ilike', 'in', 'or', 'order', 'limit']) {
        q[op] = (...args: unknown[]) => {
          registro.ops.push([op, args]);
          return q;
        };
      }
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: respuestas[tabla] ?? [], error: null }).then(ok);
      return q;
    },
  };
}

describe('busqueda por numero o guia (siempre en la organizacion)', () => {
  it('por numero: ilike exacto con comodines escapados y filtro de organizacion', async () => {
    const sb = falso({ web_orders: [{ id: 'p1', order_number: 'HP-0001' }] });
    const r = await buscarPedidoPorNumero(sb, 358, 'HP_0001');
    expect(r).toHaveLength(1);
    const ops = sb.llamadas[0].ops;
    expect(ops).toContainEqual(['eq', ['organization_id', 358]]);
    expect(ops).toContainEqual(['ilike', ['order_number', 'HP\\_0001']]);
  });

  it('por guia: busca el envio web de la organizacion y luego el pedido', async () => {
    const sb = falso({ shipments: [{ source_id: 'p9' }], web_orders: [{ id: 'p9', order_number: 'EGO-0009' }] });
    const r = await buscarPedidoPorGuia(sb, 358, 'DEL-EGO-0009');
    expect(r[0].order_number).toBe('EGO-0009');
    expect(sb.llamadas[0].tabla).toBe('shipments');
    expect(sb.llamadas[0].ops).toContainEqual(['eq', ['organization_id', 358]]);
    expect(sb.llamadas[0].ops).toContainEqual(['eq', ['source_type', 'web_order']]);
    expect(sb.llamadas[1].ops).toContainEqual(['eq', ['id', 'p9']]);
    expect(sb.llamadas[1].ops).toContainEqual(['eq', ['organization_id', 358]]);
  });

  it('adjuntarEnvios: una consulta de envios y pega transportadora y domiciliario', async () => {
    const sb = falso({
      shipments: [{ source_id: 'p1', shipment_number: 'DEL-HP-0001', status: 'out_for_delivery', driver_id: 'd1', carrier_id: null }],
      driver_credentials: [{ id: 'd1', full_name: 'Carlos Pérez' }],
    });
    const [p] = await adjuntarEnvios(sb, 358, [{ id: 'p1', order_number: 'HP-0001', status: 'in_delivery', payment_status: 'paid', total: 1, created_at: '2026-11-01T00:00:00Z' }]);
    expect(p.envio?.shipment_number).toBe('DEL-HP-0001');
    expect(p.envio?.driver_name).toBe('Carlos Pérez');
    expect(sb.llamadas.filter((l) => l.tabla === 'shipments')).toHaveLength(1);
  });

  it('adjuntarEnvios: si falla la lectura, los pedidos salen igual (sin envio)', async () => {
    const roto = { from: () => { throw new Error('caido'); } };
    const espia = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const pedidos = [{ id: 'p1', order_number: 'HP-0001', status: 'confirmed', payment_status: 'paid', total: 1, created_at: '2026-11-01T00:00:00Z' }];
    await expect(adjuntarEnvios(roto, 358, pedidos)).resolves.toEqual(pedidos);
    espia.mockRestore();
  });
});

describe('extraerCorreoDelChat', () => {
  it('devuelve el ultimo correo real escrito por el cliente, en minusculas', () => {
    const msgs = [cliente('Mi correo es Ana.Perez@Gmail.com'), bot('gracias'), cliente('sigo esperando')];
    expect(extraerCorreoDelChat(msgs)).toBe('ana.perez@gmail.com');
  });

  it('ignora el correo ficticio del widget', () => {
    expect(extraerCorreoDelChat([cliente('soy visitor_abc@widget.local')])).toBeNull();
  });

  it('lista los correos distintos del mas reciente al mas antiguo', () => {
    const msgs = [cliente('a@x.com'), cliente('A@x.com y b@x.com'), cliente('c@x.com')];
    expect(correosDelChat(msgs)).toEqual(['c@x.com', 'a@x.com', 'b@x.com']);
  });
});

describe('decidirCorreoDelChat (tope de sondeo)', () => {
  it('con uno o dos correos busca por el mas reciente', () => {
    expect(decidirCorreoDelChat([cliente('a@x.com'), cliente('b@x.com')])).toEqual({ correo: 'b@x.com', sondeo: false });
  });

  it('al tercer correo distinto deja de buscar y marca sondeo', () => {
    const msgs = [cliente('a@x.com'), cliente('b@x.com'), cliente('c@x.com')];
    expect(decidirCorreoDelChat(msgs)).toEqual({ correo: null, sondeo: true });
  });

  it('repetir el mismo correo no cuenta como sondeo', () => {
    const msgs = [cliente('a@x.com'), cliente('A@X.com'), cliente('a@x.com otra vez')];
    expect(decidirCorreoDelChat(msgs)).toEqual({ correo: 'a@x.com', sondeo: false });
  });
});

describe('escaparLike', () => {
  it('escapa guion bajo, porcentaje y barra invertida', () => {
    expect(escaparLike('ana_perez@x.com')).toBe('ana\\_perez@x.com');
    expect(escaparLike('%@gmail.com')).toBe('\\%@gmail.com');
    expect(escaparLike('a\\b')).toBe('a\\\\b');
  });

  it('deja intacto un correo normal', () => {
    expect(escaparLike('ana.perez@gmail.com')).toBe('ana.perez@gmail.com');
  });
});

describe('correoParaBuscar', () => {
  it('el correo escrito en el chat manda sobre el de la conversacion', () => {
    expect(correoParaBuscar('ana@gmail.com', 'visitor_1@widget.local')).toBe('ana@gmail.com');
    expect(correoParaBuscar('ana@gmail.com', 'otro@gmail.com')).toBe('ana@gmail.com');
  });

  it('usa el de la conversacion si es real y el cliente no escribio ninguno', () => {
    expect(correoParaBuscar(null, 'otro@gmail.com')).toBe('otro@gmail.com');
  });

  it('nunca busca por el correo del widget', () => {
    expect(correoParaBuscar(null, 'visitor_1@widget.local')).toBeNull();
    expect(esCorreoDelWidget('visitor_1@WIDGET.local')).toBe(true);
  });
});

describe('fechaEnZona', () => {
  it('un pedido de las 23:30 en Bogota es del mismo dia, no del siguiente (UTC)', () => {
    // 2026-09-04 23:30 Bogota == 2026-09-05 04:30 UTC
    expect(fechaEnZona('2026-09-05T04:30:00Z', 'America/Bogota')).toBe('4 de septiembre de 2026');
    expect(fechaEnZona('2026-09-05T04:30:00Z', 'UTC')).toBe('5 de septiembre de 2026');
  });

  it('sin zona usa Bogota; con zona invalida no revienta', () => {
    expect(fechaEnZona('2026-09-05T04:30:00Z', null)).toBe('4 de septiembre de 2026');
    expect(fechaEnZona('2026-09-05T04:30:00Z', 'Marte/Olympus')).toBe('4 de septiembre de 2026');
    expect(fechaEnZona(null, 'America/Bogota')).toBe('');
  });
});

describe('formatearPedidosWeb / formatearFacturas', () => {
  const linea = (p: { order_number: string }) => `- Pedido ${p.order_number}`;

  it('pone el titulo y cada pedido con el formateador que recibe', () => {
    const texto = formatearPedidosWeb([{ order_number: 'WO-1-A', status: 'confirmed', payment_status: 'paid', total: 1000, created_at: '2026-09-01T12:00:00Z' }], 'Pedidos web asociados al correo ana@gmail.com', linea);
    expect(texto).toBe('Pedidos web asociados al correo ana@gmail.com:\n- Pedido WO-1-A\n\n');
  });

  it('avisa cuando hay mas pedidos de los que muestra, y pide numero de pedido o de guia', () => {
    const pedido = (n: number) => ({ order_number: `WO-1-${n}`, status: 'confirmed', payment_status: 'paid', total: 1000, created_at: '2026-09-01T12:00:00Z' });
    const texto = formatearPedidosWeb([1, 2, 3, 4].map(pedido), 'T', linea);
    expect(texto).toContain('WO-1-3');
    expect(texto).not.toContain('WO-1-4');
    expect(texto).toContain('Hay más pedidos con este correo');
    expect(texto).toContain('número de pedido o el número de guía');
    expect(formatearPedidosWeb([1, 2, 3].map(pedido), 'T', linea)).not.toContain('Hay más pedidos');
  });

  it('las facturas conservan su formato', () => {
    const texto = formatearFacturas([{ number: 'F-12', total: 25000, status: 'paid', created_at: '2026-09-01T12:00:00Z' }], 'America/Bogota');
    expect(texto).toBe('FACTURAS DEL CLIENTE:\n- Factura #F-12 | $25.000 | Estado: paid | Fecha: 1 de septiembre de 2026\n');
  });
});
