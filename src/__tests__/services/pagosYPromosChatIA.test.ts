/**
 * Métodos de pago, contraentrega y promociones que el chat de atención, el Laboratorio y GO
 * Assistant leen de la configuración REAL (pagosYPromosChat.ts). Datos de forma igual a la org 358
 * (29-nov-2026), sin red ni base.
 */
import fs from 'fs';
import path from 'path';
import {
  armarMetodosWeb,
  armarPagosChat,
  armarPromocionChat,
  cargarMetodosPagoChat,
  cargarPromocionesChat,
  condicionesDeSede,
  filtrarPromocionesChat,
  lineaPromocion,
  normalizarCondiciones,
  REGLA_COMBINACION,
  textoMetodosPago,
  textoPromociones,
  type ConexionPasarela,
  type FilaMetodoPago,
  type FilaPromoChat,
} from '../../../supabase/functions/_shared/ai-chat/pagosYPromosChat';
import * as original from '@/lib/contraentrega/reglaContraentrega';

const RAIZ = path.resolve(__dirname, '../../..');

const CONTRAENTREGA_562 = {
  ofrecer: true,
  anticipo: { tipo: 'fijo', valorFijo: 55000, plazoMinutos: 30, siEnvioGratis: 'valor_fijo', valorEnvioGratis: 35000, pasarela: null },
  medios: ['cash', 'card', 'transfer', 'qr'],
  transportadora: true,
  siNoRecibe: 'devolver',
};

const FILAS: FilaMetodoPago[] = [
  { payment_method_code: 'cash', is_active: true, show_on_website: true, website_display_order: 1, website_display_name: 'Pago contra entrega', settings: { contraentrega: { sedes: { '562': CONTRAENTREGA_562 } } }, payment_methods: { name: 'Efectivo' } },
  { payment_method_code: 'transfer', is_active: true, show_on_website: false, payment_methods: { name: 'Transferencia' } },
  { payment_method_code: 'wompi', is_active: true, show_on_website: false, payment_methods: { name: 'Wompi' } },
  { payment_method_code: 'mp', is_active: true, show_on_website: true, website_display_order: 2, website_display_name: 'Mercado Pago', integration_connection_id: 'c-mp', website_usage: 'solo_pago_completo' },
  { payment_method_code: 'bold_link', is_active: true, show_on_website: true, website_display_order: 3, website_display_name: 'Bold', integration_connection_id: 'c-bold', website_usage: 'solo_anticipo' },
];
const CONEXIONES: ConexionPasarela[] = [
  { id: 'c-mp', status: 'connected', integration_connectors: { code: 'mp_checkout', name: 'Mercado Pago' } },
  { id: 'c-bold', status: 'connected', integration_connectors: { code: 'bold_link', name: 'Bold' } },
];
const SEDES = [{ id: 562, is_main: true, is_active: true }];

describe('métodos de pago (como getWebsitePaymentMethods + uso + sede)', () => {
  test('org 358: dos formas de pago y Bold solo anticipo', () => {
    const p = armarPagosChat(FILAS, CONEXIONES, SEDES);
    expect(p.opcionesDePago.map((m) => m.name)).toEqual(['Pago contra entrega', 'Mercado Pago']);
    expect(p.soloAnticipo.map((m) => m.name)).toEqual(['Bold']);
    expect(p.sedeId).toBe(562);
    // Mercado Pago es «solo pago completo»: el anticipo lo cobra Bold.
    expect(p.contraentrega?.pasarelasAnticipo).toEqual(['bold_link']);
    expect(p.nombresMetodos.mp).toBe('Mercado Pago');
  });

  test('solo_anticipo nunca es opción de pago', () => {
    const p = armarPagosChat(FILAS, CONEXIONES, SEDES);
    expect(p.opcionesDePago.some((m) => m.uso === 'solo_anticipo')).toBe(false);
  });

  test('un método de otra sucursal queda fuera', () => {
    const filas = FILAS.map((f) => (f.payment_method_code === 'mp' ? { ...f, branch_ids: [999] } : f));
    expect(armarPagosChat(filas, CONEXIONES, SEDES).opcionesDePago.map((m) => m.code)).toEqual(['cash']);
    const enLaSede = FILAS.map((f) => (f.payment_method_code === 'mp' ? { ...f, branch_ids: [562] } : f));
    expect(armarPagosChat(enLaSede, CONEXIONES, SEDES).opcionesDePago.map((m) => m.code)).toEqual(['cash', 'mp']);
  });

  test('una pasarela conectada sin fila propia entra (uso ambos)', () => {
    const conPayu = [...CONEXIONES, { id: 'c-payu', status: 'active', integration_connectors: { code: 'payu_co', name: 'PayU' } }];
    const m = armarMetodosWeb(FILAS, conPayu).find((x) => x.code === 'payu_co');
    expect(m).toMatchObject({ name: 'PayU', type: 'gateway', uso: 'ambos', connectionId: 'c-payu' });
  });

  test('regla t582: con fila propia manda la fila (apagada = no sale) y sin conexión no cobra', () => {
    const conWompi = [...CONEXIONES, { id: 'c-w', status: 'connected', integration_connectors: { code: 'wompi_co', name: 'Wompi' } }];
    // La fila `wompi` está oculta en la web: la conexión del mismo proveedor no la revive.
    expect(armarMetodosWeb(FILAS, conWompi).some((m) => m.code === 'wompi_co' || m.code === 'wompi')).toBe(false);
    // Fila visible de una pasarela sin conexión activa: no se ofrece.
    const sinConexion = FILAS.map((f) => (f.payment_method_code === 'mp' ? f : f));
    expect(armarMetodosWeb(sinConexion, [CONEXIONES[1]]).some((m) => m.code === 'mp')).toBe(false);
  });

  test('columnas ausentes: se vuelve a leer sin ellas, como la tienda', async () => {
    const selects: string[] = [];
    const sb = {
      from(tabla: string) {
        const q: Record<string, unknown> = {};
        let sel = '';
        for (const op of ['eq', 'in', 'order', 'limit']) q[op] = () => q;
        q.select = (s: string) => { sel = s; if (tabla === 'organization_payment_methods') selects.push(s); return q; };
        q.then = (ok: (v: unknown) => unknown) => {
          if (tabla === 'organization_payment_methods' && sel.includes('website_usage')) return Promise.resolve({ data: null, error: { code: '42703', message: 'column organization_payment_methods.website_usage does not exist' } }).then(ok);
          if (tabla === 'organization_payment_methods' && sel.includes('branch_ids')) return Promise.resolve({ data: null, error: { code: '42703', message: 'column organization_payment_methods.branch_ids does not exist' } }).then(ok);
          const datos: Record<string, unknown[]> = {
            organization_payment_methods: FILAS.map(({ website_usage: _u, branch_ids: _b, ...f }) => f),
            integration_connections: CONEXIONES,
            branches: SEDES,
          };
          return Promise.resolve({ data: datos[tabla] ?? [], error: null }).then(ok);
        };
        return q;
      },
    };
    const p = await cargarMetodosPagoChat(sb, 358);
    expect(selects).toHaveLength(3);
    expect(selects[2]).not.toMatch(/branch_ids|website_usage/);
    // Sin la columna, todas las pasarelas quedan en «ambos» (lo de siempre): Bold vuelve a ser opción.
    expect(p?.opcionesDePago.map((m) => m.name)).toEqual(['Pago contra entrega', 'Mercado Pago', 'Bold']);
  });

  test('si la lectura falla devuelve null (el prompt queda como antes)', async () => {
    const espia = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(cargarMetodosPagoChat({ from: () => { throw new Error('caído'); } }, 358)).resolves.toBeNull();
    espia.mockRestore();
  });
});

describe('contraentrega', () => {
  test('la copia de normalizarCondiciones y condicionesDeSede es la del ERP, carácter a carácter', () => {
    const fuente = fs.readFileSync(path.join(RAIZ, 'src/lib/contraentrega/reglaContraentrega.ts'), 'utf8');
    const copia = fs.readFileSync(path.join(RAIZ, 'supabase/functions/_shared/ai-chat/pagosYPromosChat.ts'), 'utf8');
    const ini = fuente.indexOf('/** Medios con que el domiciliario cobra');
    const fin = fuente.indexOf('/** `settings` con las condiciones de una sede puestas');
    expect(ini).toBeGreaterThan(-1);
    expect(fin).toBeGreaterThan(ini);
    const bloque = copia.slice(copia.indexOf('// INICIO COPIA reglaContraentrega.ts\n') + '// INICIO COPIA reglaContraentrega.ts\n'.length, copia.indexOf('// FIN COPIA reglaContraentrega.ts'));
    expect(bloque).toBe(fuente.slice(ini, fin));
  });

  test('condiciones normalizadas: mismo resultado que el original', () => {
    for (const raw of [CONTRAENTREGA_562, {}, null, { ofrecer: false }, { anticipo: { tipo: 'porcentaje', porcentaje: 150 } }, { medios: ['qr', 'x'] }]) {
      expect(normalizarCondiciones(raw)).toEqual(original.normalizarCondiciones(raw));
    }
    const settings = { contraentrega: { sedes: { '562': CONTRAENTREGA_562 } } };
    expect(condicionesDeSede(settings, 562)).toEqual(original.condicionesDeSede(settings, 562));
    expect(condicionesDeSede(settings, 1)).toBeNull();
  });

  test('texto: anticipo fijo con Bold, plazo, medios al recibir y transportadora', () => {
    const t = textoMetodosPago(armarPagosChat(FILAS, CONEXIONES, SEDES));
    expect(t).toBe(
      'MÉTODOS DE PAGO (configuración real):\n' +
      '- Formas de pago que el cliente puede elegir en la tienda: Pago contra entrega y Mercado Pago.\n' +
      '- Bold: solo se usa para pagar el anticipo de la contraentrega; NO es una forma de pago del pedido.\n' +
      '- Pago contra entrega (domicilio): anticipo fijo de $55.000 que se paga en línea con Bold en los próximos 30 minutos para confirmar el pedido (si no se paga, el pedido se cancela sin cobro); el resto se paga al recibir; al recibir se paga en efectivo, tarjeta (datáfono), transferencia o QR; también con envío por transportadora; si no recibe el pedido, se le devuelve el anticipo.\n',
    );
  });

  test('sin pasarela para el anticipo, la contraentrega a domicilio no está disponible', () => {
    const t = textoMetodosPago(armarPagosChat(FILAS, [CONEXIONES[0]], SEDES));
    expect(t).toContain('hoy no hay ninguna pasarela activa para cobrarlo');
  });

  test('sin condiciones guardadas: se paga todo al recibir (como siempre)', () => {
    const filas = FILAS.map((f) => (f.payment_method_code === 'cash' ? { ...f, settings: {} } : f));
    expect(textoMetodosPago(armarPagosChat(filas, CONEXIONES, SEDES))).toContain('Pago contra entrega (domicilio): sin anticipo: se paga el total al recibir.');
  });
});

const AHORA = new Date('2026-11-29T15:00:00Z');
const promo = (p: Partial<FilaPromoChat>): FilaPromoChat => ({
  id: 'x', name: 'P', promotion_type: 'percentage', discount_value: 10, applies_to: 'all', is_active: true, applies_to_web: true,
  start_date: '2026-11-01T00:00:00Z', end_date: null, is_combinable: true, priority: 0, branches: null, usage_limit: null, usage_count: 0, ...p,
});
const PROMOS_358: FilaPromoChat[] = [
  promo({ id: 'a', name: '3 X 2', promotion_type: 'buy_x_get_y', buy_quantity: 3, get_quantity: 2, discount_value: 0, usage_count: 245 }),
  promo({ id: 'b', name: '20%', discount_value: 20, min_quantity: 2 }),
  promo({ id: 'c', name: '30%', discount_value: 30, min_purchase_amount: 100000, payment_method_codes: ['mp'] }),
];
const CTX = { codigosDisponibles: ['cash', 'mp'], nombresMetodos: { mp: 'Mercado Pago' }, zona: 'America/Bogota' };

describe('promociones (filtro de filterActivePromotions sin carrito)', () => {
  test('futuras, sin web, agotadas, vencidas y de otra sede quedan fuera', () => {
    const lista = [
      ...PROMOS_358,
      promo({ id: 'f', start_date: '2026-12-10T00:00:00Z' }),
      promo({ id: 'w', applies_to_web: false }),
      promo({ id: 'u', usage_limit: 10, usage_count: 10 }),
      promo({ id: 'v', end_date: '2026-11-20T00:00:00Z' }),
      promo({ id: 's', branches: [999] }),
      promo({ id: 'i', is_active: false }),
      promo({ id: 'ok-sede', branches: [562] }),
    ];
    expect(filtrarPromocionesChat(lista, { ahora: AHORA, sedeId: 562 }).map((p) => p.id)).toEqual(['a', 'b', 'c', 'ok-sede']);
  });

  test('las tres de la org 358 en palabras, con método y combinación', () => {
    const t = textoPromociones(PROMOS_358.map((p) => armarPromocionChat(p, CTX)));
    expect(t).toBe(
      'PROMOCIONES VIGENTES EN LA WEB:\n' +
      '- «3 X 2»: lleva 3 y paga 2; aplica a toda la tienda; sin fecha de fin; COMBINABLE.\n' +
      '- «20%»: 20 % de descuento; desde 2 unidades; aplica a toda la tienda; sin fecha de fin; COMBINABLE.\n' +
      '- «30%»: 30 % de descuento; en compras desde $100.000; aplica a toda la tienda; solo pagando con Mercado Pago; sin fecha de fin; COMBINABLE.\n' +
      `${REGLA_COMBINACION}\n`,
    );
  });

  test('NO combinable, prioridad, horario, fin, segmento y usos', () => {
    const l = lineaPromocion(armarPromocionChat(promo({
      name: 'Finde', is_combinable: false, priority: 5, usage_limit: 100, usage_count: 40, usage_limit_per_customer: 1,
      schedule_windows: [{ desde_dia: 'saturday', desde_hora: '16:00', hasta_dia: 'sunday', hasta_hora: '14:00' }],
      end_date: '2026-12-31T23:59:00-05:00', customer_segment_id: 'seg',
    }), CTX));
    expect(l).toBe('- «Finde»: 10 % de descuento; aplica a toda la tienda; solo sábado 16:00 a domingo 14:00; hasta el 31 de diciembre de 2026; solo para un grupo de clientes (con sesión iniciada); máximo 1 uso por cliente; quedan 60 usos; NO combinable; prioridad 5.');
  });

  test('promoción con un método de pago que hoy no está en la tienda: marcada', () => {
    const p = armarPromocionChat(promo({ name: 'Wompi 10', payment_method_codes: ['wompi'] }), { ...CTX, nombresMetodos: { wompi: 'Wompi' } });
    expect(p.metodoNoDisponible).toBe(true);
    expect(lineaPromocion(p)).toContain('requiere pagar con Wompi, que hoy NO está disponible en la tienda: hoy no se puede usar');
  });

  test('alcance con nombres (máximo 5) y exclusiones', () => {
    const reglas = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ rule_type: 'include_category', category_id: i }));
    const nombres = { productos: { 9: 'Gorra' }, categorias: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [i, `Cat${i}`])) };
    const p = armarPromocionChat(promo({ applies_to: 'categories', promotion_rules: [...reglas, { rule_type: 'exclude_product', product_id: 9 }] }), { ...CTX, nombres });
    expect(p.alcance).toBe('Cat1, Cat2, Cat3, Cat4, Cat5 y 2 más, excepto Gorra');
  });

  test('sin promociones: lo dice, para que no invente descuentos', () => {
    expect(textoPromociones([])).toBe('PROMOCIONES VIGENTES EN LA WEB: ninguna en este momento. No ofrezcas descuentos ni promociones.\n');
  });

  test('cargarPromocionesChat: misma consulta que evaluateCartPromotions, siempre de la organización', async () => {
    const ops: Array<[string, unknown[]]> = [];
    const sb = {
      from(tabla: string) {
        const q: Record<string, unknown> = {};
        for (const op of ['select', 'eq', 'lte', 'in']) q[op] = (...a: unknown[]) => { if (tabla === 'promotions') ops.push([op, a]); return q; };
        q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: tabla === 'promotions' ? PROMOS_358 : [], error: null }).then(ok);
        return q;
      },
    };
    const r = await cargarPromocionesChat(sb, 358, { ahora: AHORA, sedeId: 562, codigosDisponibles: ['cash', 'mp'] });
    expect(r?.map((p) => p.nombre)).toEqual(['20%', '3 X 2', '30%']);
    expect(ops).toContainEqual(['eq', ['organization_id', 358]]);
    expect(ops).toContainEqual(['eq', ['is_active', true]]);
    expect(ops).toContainEqual(['eq', ['applies_to_web', true]]);
    expect(ops).toContainEqual(['lte', ['start_date', AHORA.toISOString()]]);
  });
});
