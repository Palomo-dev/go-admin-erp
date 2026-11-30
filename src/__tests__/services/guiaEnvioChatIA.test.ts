/**
 * Chat de atención al cliente final (`ai-auto-response`), 2026-11-26: el agente conoce la logística
 * del pedido SOLO del contacto de la conversación y puede adjuntar la guía del envío.
 *
 * Cubre: identificación del cliente (WhatsApp verificado, correo/teléfono del chat), otro cliente →
 * no responde, número escrito ajeno → no responde, número dictado por la IA no prueba nada, enlace
 * firmado (aislado por organización y con vencimiento), marca [ENVIAR_GUIA], estados de logística
 * en palabras (novedad con motivo y nuevo intento) y cupones escritos por el cliente.
 */
import {
  armarIdentidad,
  cargarTelefonoWhatsApp,
  coincidenciaPedido,
  elegirPedidoParaGuia,
  firmarEnlaceGuia,
  identidadVacia,
  leerMarcaGuia,
  lineaGuiaPdf,
  nombreArchivoGuia,
  normalizarTelefono,
  numeroEscritoPrimeroPorCliente,
  puedeEnviarGuia,
  rutaGuiaPublica,
  telefonosDelChat,
  textoGuiaEnviada,
  verificarEnlaceGuia,
} from '../../../supabase/functions/_shared/ai-chat/guiaEnvioChat';
import { lineaEnvioPedido, motivoNovedadEnPalabras } from '../../../supabase/functions/_shared/ai-chat/estadoPedidoChat';
import { adjuntarEnvios } from '../../../supabase/functions/_shared/ai-chat/pedidosCliente';
import { cuponesMencionados, hablaDeCupones, lineaCupon, REGLA_CUPONES, textoCuponesDelChat } from '../../../supabase/functions/_shared/ai-chat/cuponesChat';

const cliente = (content: string) => ({ role: 'customer', content });
const ia = (content: string) => ({ role: 'ai', content });

const SECRETO = 'secreto-de-prueba-de-32-caracteres!!';
const ENVIO = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const AHORA = 1_800_000_000;

describe('teléfonos', () => {
  test('normaliza formatos colombianos al mismo número', () => {
    expect(normalizarTelefono('+57 300 123 4567')).toBe('3001234567');
    expect(normalizarTelefono('573001234567')).toBe('3001234567');
    expect(normalizarTelefono('3001234567')).toBe('3001234567');
    expect(normalizarTelefono('12')).toBeNull();
    expect(normalizarTelefono(null)).toBeNull();
  });

  test('toma los celulares que escribió el cliente y corta el sondeo', () => {
    expect(telefonosDelChat([cliente('mi cel es 300 123 4567'), ia('gracias 3119998888')])).toEqual({ telefonos: ['3001234567'], sondeo: false });
    const muchos = [cliente('3001111111'), cliente('3002222222'), cliente('3003333333')];
    expect(telefonosDelChat(muchos)).toEqual({ telefonos: [], sondeo: true });
  });
});

describe('de quién es el pedido (identificación y aislamiento)', () => {
  const pedido = { customer_email: 'Ana@Correo.com', customer_phone: '+57 3001234567', customer_id: 'c-ana' };

  test('WhatsApp verificado por Meta que coincide → prueba fuerte', () => {
    const id = armarIdentidad({ telefonoWhatsApp: '573001234567' });
    expect(coincidenciaPedido(pedido, id)).toBe('verificada');
  });

  test('correo, teléfono escrito o cliente enlazado → dato', () => {
    expect(coincidenciaPedido(pedido, armarIdentidad({ correos: ['ana@correo.com'] }))).toBe('dato');
    expect(coincidenciaPedido(pedido, armarIdentidad({ telefonos: ['300 123 4567'] }))).toBe('dato');
    expect(coincidenciaPedido(pedido, armarIdentidad({ clienteIds: ['c-ana'] }))).toBe('dato');
  });

  test('otro cliente (otro correo, otro teléfono, otro WhatsApp) → no responde', () => {
    const otro = armarIdentidad({ correos: ['beto@correo.com'], telefonos: ['3119998888'], clienteIds: ['c-beto'], telefonoWhatsApp: '573119998888' });
    expect(coincidenciaPedido(pedido, otro)).toBeNull();
  });

  test('el correo ficticio del widget nunca identifica a nadie', () => {
    const id = armarIdentidad({ correos: ['visitor_abc@widget.local'] });
    expect(identidadVacia(id)).toBe(true);
    expect(coincidenciaPedido({ customer_email: 'visitor_abc@widget.local' }, id)).toBeNull();
  });

  test('número escrito ajeno: aunque el número exista, sin coincidencia no hay datos ni guía', () => {
    const soloNumero = armarIdentidad({});
    expect(coincidenciaPedido(pedido, soloNumero)).toBeNull();
    expect(puedeEnviarGuia(null, true)).toBe(false);
  });
});

describe('guía: prueba fuerte', () => {
  test('número escrito por el cliente ANTES que la IA → sí; dictado por la IA → no', () => {
    const escrito = [cliente('mi pedido es HP-0001 y mi correo ana@correo.com'), ia('Tu pedido HP-0001 va en camino')];
    expect(numeroEscritoPrimeroPorCliente(escrito, 'HP-0001')).toBe(true);
    const dictado = [cliente('ana@correo.com'), ia('Tu pedido HP-0001 va en camino'), cliente('HP-0001, mándame la guía')];
    expect(numeroEscritoPrimeroPorCliente(dictado, 'HP-0001')).toBe(false);
    expect(numeroEscritoPrimeroPorCliente(escrito, null)).toBe(false);
  });

  test('matriz de permiso', () => {
    expect(puedeEnviarGuia('verificada', false)).toBe(true);
    expect(puedeEnviarGuia('dato', true)).toBe(true);
    expect(puedeEnviarGuia('dato', false)).toBe(false);
    expect(puedeEnviarGuia(null, true)).toBe(false);
  });

  test('marca [ENVIAR_GUIA] se quita del texto y trae el número', () => {
    expect(leerMarcaGuia('Te la adjunto.\n[ENVIAR_GUIA:hp-0001]')).toEqual({ texto: 'Te la adjunto.', pedida: true, numero: 'HP-0001' });
    expect(leerMarcaGuia('Listo [ENVIAR_GUIA]')).toEqual({ texto: 'Listo', pedida: true, numero: null });
    expect(leerMarcaGuia('Hola')).toEqual({ texto: 'Hola', pedida: false, numero: null });
  });

  test('el número de la IA solo escoge entre los pedidos permitidos', () => {
    const propio = { order_number: 'HP-0001', envio: { id: ENVIO, shipment_number: 'DEL-HP-0001', status: 'out_for_delivery' } };
    const otro = { order_number: 'HP-0002', envio: { id: ENVIO, shipment_number: 'DEL-HP-0002', status: 'out_for_delivery' } };
    expect(elegirPedidoParaGuia([propio], 'HP-0002')).toBeNull();
    expect(elegirPedidoParaGuia([propio], 'DEL-HP-0001')).toBe(propio);
    expect(elegirPedidoParaGuia([propio], null)).toBe(propio);
    expect(elegirPedidoParaGuia([propio, otro], null)).toBeNull();
    expect(elegirPedidoParaGuia([{ order_number: 'HP-3', envio: { id: ENVIO, shipment_number: 'DEL-3', status: 'cancelled' } }], null)).toBeNull();
    expect(elegirPedidoParaGuia([{ order_number: 'HP-4', envio: null }], null)).toBeNull();
  });

  test('línea GUÍA PDF según el permiso y si la página pública ya existe', () => {
    const p = { order_number: 'HP-0001', envio: { id: ENVIO, shipment_number: 'DEL-HP-0001', status: 'out_for_delivery' } };
    expect(lineaGuiaPdf(p, { habilitada: true, permitida: true })).toContain('[ENVIAR_GUIA:HP-0001]');
    expect(lineaGuiaPdf(p, { habilitada: true, permitida: false })).toContain('no le dictes el número');
    expect(lineaGuiaPdf(p, { habilitada: false, permitida: true })).toContain('no se puede adjuntar por el chat todavía');
    expect(lineaGuiaPdf({ order_number: 'X', envio: null }, { habilitada: true, permitida: true })).toBe('');
  });
});

describe('enlace firmado de la guía (7 días, por organización)', () => {
  test('ida y vuelta', async () => {
    const token = await firmarEnlaceGuia(SECRETO, { organizationId: 358, envioId: ENVIO, expira: AHORA + 7 * 86400 });
    expect(rutaGuiaPublica(token)).toBe(`/g/${token}`);
    await expect(verificarEnlaceGuia(SECRETO, token, AHORA)).resolves.toEqual({ organizationId: 358, envioId: ENVIO, expira: AHORA + 7 * 86400 });
  });

  test('vencido, secreto distinto, firma tocada u otra organización → null', async () => {
    const token = await firmarEnlaceGuia(SECRETO, { organizationId: 358, envioId: ENVIO, expira: AHORA + 60 });
    await expect(verificarEnlaceGuia(SECRETO, token, AHORA + 61)).resolves.toBeNull();
    await expect(verificarEnlaceGuia('otro-secreto-de-prueba-0000000000', token, AHORA)).resolves.toBeNull();
    const firmaMala = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    await expect(verificarEnlaceGuia(SECRETO, firmaMala, AHORA)).resolves.toBeNull();
    const otraOrg = token.replace(/^358\./, '359.');
    await expect(verificarEnlaceGuia(SECRETO, otraOrg, AHORA)).resolves.toBeNull();
    await expect(verificarEnlaceGuia(SECRETO, 'basura', AHORA)).resolves.toBeNull();
    await expect(verificarEnlaceGuia(SECRETO, 42, AHORA)).resolves.toBeNull();
  });

  test('no firma con datos inválidos', async () => {
    await expect(firmarEnlaceGuia('corto', { organizationId: 1, envioId: ENVIO, expira: AHORA })).rejects.toThrow('SECRETO_INVALIDO');
    await expect(firmarEnlaceGuia(SECRETO, { organizationId: 1, envioId: 'no-uuid', expira: AHORA })).rejects.toThrow('ENVIO_INVALIDO');
  });

  test('textos para el cliente', () => {
    expect(textoGuiaEnviada({ numeroGuia: 'DEL-HP-0001', url: 'https://x/g/t' })).toBe('Guía de tu envío DEL-HP-0001 (vence en 7 días): https://x/g/t');
    expect(nombreArchivoGuia('DEL-HP-0001')).toBe('Guia-DEL-HP-0001');
  });
});

describe('WhatsApp verificado (lectura por organización)', () => {
  test('lee customer_channel_identities del canal y el cliente, filtrando por organización', async () => {
    const ops: Array<[string, unknown[]]> = [];
    const q: Record<string, unknown> = {};
    for (const op of ['select', 'eq', 'order', 'limit']) q[op] = (...a: unknown[]) => { ops.push([op, a]); return q; };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [{ identity_value: '573001234567' }], error: null }).then(ok);
    const sb = { from: () => q };
    await expect(cargarTelefonoWhatsApp(sb, { organizationId: 358, channelId: 'ch', customerId: 'c1', tipoCanal: 'whatsapp' })).resolves.toBe('3001234567');
    expect(ops).toContainEqual(['eq', ['organization_id', 358]]);
    expect(ops).toContainEqual(['eq', ['identity_type', 'whatsapp_phone']]);
    await expect(cargarTelefonoWhatsApp(sb, { organizationId: 358, channelId: 'ch', customerId: 'c1', tipoCanal: 'website' })).resolves.toBeNull();
  });
});

describe('logística en palabras', () => {
  const ctx = { zona: 'America/Bogota', ahora: new Date('2026-11-26T15:00:00Z'), audiencia: 'comprador' as const };

  test('novedad con motivo en palabras y nuevo intento', () => {
    const l = lineaEnvioPedido({ shipment_number: 'DEL-1', status: 'failed_attempt', exception_reason: 'not_home', failed_attempts: 1, reschedule_date: '2026-11-28' }, ctx);
    expect(l).toContain('No se pudo entregar');
    expect(l).toContain('novedad: no había nadie para recibirlo (1 intento fallido)');
    expect(l).toContain('nuevo intento: 28 de noviembre de 2026');
  });

  test('novedad sin fecha nueva, y entregado sin «nuevo intento»', () => {
    expect(lineaEnvioPedido({ shipment_number: 'DEL-1', status: 'failed_attempt', exception_reason: 'wrong_address', failed_attempts: 1 }, ctx)).toContain('nuevo intento: sin fecha todavía');
    const entregado = lineaEnvioPedido({ shipment_number: 'DEL-1', status: 'delivered', failed_attempts: 1, delivered_at: '2026-11-25T20:00:00Z' }, ctx);
    expect(entregado).toContain('entregado el 25 de noviembre de 2026');
    expect(entregado).not.toContain('nuevo intento');
  });

  test('asignado: ya tiene quién lo lleve (solo el nombre de pila)', () => {
    const l = lineaEnvioPedido({ shipment_number: 'DEL-1', status: 'assigned', driver_name: 'Carlos Andrés Pérez' }, ctx);
    expect(l).toContain('Preparando');
    expect(l).toContain('lo lleva Carlos');
    expect(l).not.toContain('Pérez');
    expect(l).toContain('ya tiene quién lo lleve');
  });

  test('motivos: código conocido, código desconocido y texto libre', () => {
    expect(motivoNovedadEnPalabras('rejected')).toBe('el pedido fue rechazado al entregarlo');
    expect(motivoNovedadEnPalabras('codigo_nuevo')).toBe('hubo un inconveniente en la entrega');
    expect(motivoNovedadEnPalabras('No había nadie')).toBe('No había nadie');
    expect(motivoNovedadEnPalabras(null)).toBeNull();
  });

  test('adjuntarEnvios trae el nuevo intento del último intento fallido', async () => {
    const tablas: Record<string, unknown[]> = {
      shipments: [{ id: 's1', source_id: 'p1', shipment_number: 'DEL-1', status: 'failed_attempt', driver_id: null, carrier_id: null }],
      delivery_attempts: [{ shipment_id: 's1', reschedule_date: '2026-11-29', attempt_number: 2 }, { shipment_id: 's1', reschedule_date: '2026-11-27', attempt_number: 1 }],
    };
    const sb = {
      from(tabla: string) {
        const q: Record<string, unknown> = {};
        for (const op of ['select', 'eq', 'in', 'order', 'limit']) q[op] = () => q;
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: tablas[tabla] ?? [], error: null }).then(ok);
        return q;
      },
    };
    const [p] = await adjuntarEnvios(sb, 358, [{ id: 'p1', order_number: 'HP-1', status: 'in_delivery', payment_status: 'paid', total: 1, created_at: '2026-11-20T00:00:00Z' }]);
    expect(p.envio?.reschedule_date).toBe('2026-11-29');
  });
});

describe('cupones escritos por el cliente', () => {
  const ahora = new Date('2026-11-26T15:00:00Z');
  const base = { is_active: true, archived_at: null, discount_type: 'percentage', discount_value: 10, usage_count: 0 };

  test('solo describe el código que escribió el cliente (nunca lista otros)', () => {
    const filas = [{ ...base, code: 'BLACK10' }, { ...base, code: 'VIP50' }];
    const m = cuponesMencionados(filas, [cliente('tengo el cupón black10, sirve?')]);
    expect(m.map((c) => c.code)).toEqual(['BLACK10']);
    expect(cuponesMencionados(filas, [cliente('BLACK100')])).toEqual([]);
  });

  test('mismas reglas que la tienda: inactivo, no vigente, vencido, agotado', () => {
    expect(lineaCupon({ ...base, code: 'A', is_active: false }, { ahora })).toContain('NO VÁLIDO');
    expect(lineaCupon({ ...base, code: 'A', start_date: '2026-12-01T00:00:00Z' }, { ahora })).toContain('TODAVÍA NO VIGENTE');
    expect(lineaCupon({ ...base, code: 'A', end_date: '2026-11-01T00:00:00Z' }, { ahora })).toContain('VENCIDO');
    expect(lineaCupon({ ...base, code: 'A', usage_limit: 5, usage_count: 5 }, { ahora })).toContain('AGOTADO');
  });

  test('válido con sus condiciones (mínimo, tope, personal, primera compra, usos)', () => {
    const l = lineaCupon({ ...base, code: 'bienvenida', min_purchase_amount: 100000, max_discount_amount: 20000, customer_id: 'c1', applies_to_first_purchase: true, usage_limit_per_customer: 1, usage_limit: 10, usage_count: 3 }, { ahora });
    expect(l).toContain('Cupón BIENVENIDA: VÁLIDO hoy');
    expect(l).toContain('10% de descuento');
    expect(l).toContain('compra mínima $100.000');
    expect(l).toContain('descuento máximo $20.000');
    expect(l).toContain('cupón personal');
    expect(l).toContain('primera compra');
    expect(l).toContain('máximo 1 uso por cliente');
    expect(l).toContain('quedan 7 usos');
  });

  test('regla de combinación: uno por pedido y se suma a las promociones', () => {
    expect(REGLA_CUPONES).toContain('UN cupón por pedido');
    expect(REGLA_CUPONES).toContain('SE SUMA al de las promociones automáticas');
  });

  test('sin hablar de cupones no consulta la tabla; hablando, filtra por organización', async () => {
    const ops: Array<[string, unknown[]]> = [];
    let consultas = 0;
    const sb = {
      from() {
        consultas++;
        const q: Record<string, unknown> = {};
        for (const op of ['select', 'eq', 'is', 'limit']) q[op] = (...a: unknown[]) => { ops.push([op, a]); return q; };
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [{ ...base, code: 'BLACK10' }], error: null }).then(ok);
        return q;
      },
    };
    expect(hablaDeCupones([cliente('hola')])).toBe(false);
    await expect(textoCuponesDelChat(sb, 358, [cliente('hola')], { ahora })).resolves.toBe('');
    expect(consultas).toBe(0);
    const t = await textoCuponesDelChat(sb, 358, [cliente('el cupón BLACK10 sirve?')], { ahora });
    expect(t).toContain('Cupón BLACK10: VÁLIDO hoy');
    expect(ops).toContainEqual(['eq', ['organization_id', 358]]);
    const sinCodigo = await textoCuponesDelChat(sb, 358, [cliente('tienen cupón de descuento?')], { ahora });
    expect(sinCodigo).toContain('no ha escrito un código');
    expect(sinCodigo).not.toContain('BLACK10');
  });
});
