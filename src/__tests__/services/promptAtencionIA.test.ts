/**
 * Prompt de la IA de atención al cliente final — núcleo compartido entre la
 * Edge Function `ai-auto-response` y el Laboratorio de IA. Un solo archivo,
 * dos runtimes (igual que el resto de `_shared/ai-chat`).
 *
 * Al extraerlo (2026-11-13) se comprobó, con el código original de la función
 * al lado, que el texto es idéntico carácter a carácter en 384 combinaciones
 * (8 verticales × 2 reglas × 2 tiendas × 3 checkouts × 4 referencias). Aquí quedan
 * fijadas las piezas que deciden el comportamiento.
 */
import {
  bloqueEstilo,
  reglasConfiguracion,
  construirContextoDinamico,
  construirPromptEstable,
  mensajesDeSistema,
  type ConfigCheckout,
} from '../../../supabase/functions/_shared/ai-chat/promptAtencion';

const CHECKOUT: ConfigCheckout = {
  deliveryTypes: ['pickup'],
  shippingEnabled: false,
  shippingRate: 0,
  shippingTitle: 'Envío',
  freeShippingThreshold: 0,
  paymentMethods: [{ code: 'cash', name: 'Efectivo' }],
  taxRate: 0,
  taxName: 'IVA',
  taxIncluded: false,
};
const base = { vertical: 'retail', orgInfo: { name: 'Tienda', domain: 'tienda.example.com' }, checkoutConfig: CHECKOUT, quickReplies: null, knowledgeFragments: null };

describe('bloqueEstilo: tono e idioma de Configuración › Chat › IA', () => {
  test('sin tono ni idioma no agrega nada (el prompt queda como antes)', () => {
    expect(bloqueEstilo()).toBe('');
    expect(bloqueEstilo(null, null)).toBe('');
    expect(construirPromptEstable(base)).toBe(construirPromptEstable({ ...base, tono: null, idioma: null }));
  });

  test('valores desconocidos se ignoran en vez de inventar una instrucción', () => {
    expect(bloqueEstilo('gritón', 'klingon')).toBe('');
  });

  test('cada tono de la configuración tiene su instrucción', () => {
    for (const tono of ['professional', 'friendly', 'formal', 'casual', 'empathetic']) {
      expect(bloqueEstilo(tono)).toMatch(/^ESTILO DE RESPUESTA:\n- Tono: .+\n\n$/);
    }
    expect(bloqueEstilo('formal')).toContain('"usted"');
  });

  test('el idioma es el principal, pero al cliente se le responde en el suyo', () => {
    const b = bloqueEstilo(undefined, 'en');
    expect(b).toContain('responde en inglés');
    expect(b).toContain('respóndele en el idioma del cliente');
  });

  test('va después de las reglas de la organización y antes del rol', () => {
    const p = construirPromptEstable({ ...base, systemRules: 'No prometas descuentos.', tono: 'friendly', idioma: 'es' });
    const iReglas = p.indexOf('INSTRUCCIONES PRINCIPALES');
    const iEstilo = p.indexOf('ESTILO DE RESPUESTA:');
    const iRol = p.indexOf('TU ROL:');
    expect(iReglas).toBe(0);
    expect(iEstilo).toBeGreaterThan(iReglas);
    expect(iRol).toBeGreaterThan(iEstilo);
  });
});

describe('construirPromptEstable', () => {
  test('las reglas de la organización van primero', () => {
    const p = construirPromptEstable({ ...base, systemRules: 'No prometas descuentos.' });
    expect(p.startsWith('INSTRUCCIONES PRINCIPALES:\nNo prometas descuentos.\n\n')).toBe(true);
    expect(construirPromptEstable({ ...base, systemRules: '' }).startsWith('INSTRUCCIONES')).toBe(false);
  });

  test('retail: tarjetas, tienda, flujo de pedido; solo recoger en tienda no pregunta dirección', () => {
    const p = construirPromptEstable(base);
    expect(p).toContain('TU ROL: Eres un asistente de ventas.');
    expect(p).toContain('- Web: https://tienda.example.com\n- Productos: https://tienda.example.com/productos');
    expect(p).toContain('FLUJO DE PEDIDO:');
    expect(p).toContain('La entrega es SIEMPRE recoger en tienda');
    expect(p).toContain('[PEDIDO_LISTO]');
  });

  test('un hotel recibe su encargo y nada de carrito ni checkout', () => {
    const p = construirPromptEstable({ ...base, vertical: 'hotel' });
    expect(p).toContain('TU ROL: Eres el asistente de un hotel.');
    expect(p).not.toContain('FLUJO DE PEDIDO');
    expect(p).not.toContain('/checkout');
    // Vertical desconocido: el encargo de servicios.
    expect(construirPromptEstable({ ...base, vertical: 'otro' })).toContain('TU ROL: Eres el asistente de una empresa de servicios.');
  });

  test('REFERENCIA lleva respuestas rápidas y conocimiento; sin ninguno no aparece', () => {
    const p = construirPromptEstable({
      ...base,
      quickReplies: [{ title: 'Horario', content: '8 a 6' }],
      knowledgeFragments: [{ title: 'Envíos', content: 'Gratis desde 150.000' }],
    });
    expect(p).toContain('REFERENCIA:\n- Horario: 8 a 6\n- Envíos: Gratis desde 150.000\n\n');
    expect(construirPromptEstable({ ...base, quickReplies: [], knowledgeFragments: [] })).not.toContain('REFERENCIA:');
    expect(p.endsWith('Usa [IMG:url] para mostrar productos.')).toBe(true);
  });
});

describe('construirContextoDinamico y mensajesDeSistema', () => {
  test('el contexto lleva cliente y canal; sin canal, «chat»', () => {
    expect(construirContextoDinamico({ customerName: 'Ana', canal: 'whatsapp', productsResult: { text: '' } })).toBe('Cliente: Ana | Canal: whatsapp\n\n');
    expect(construirContextoDinamico({ customerName: 'Ana', canal: null, productsResult: { text: '' } })).toBe('Cliente: Ana | Canal: chat\n\n');
  });

  test('productos, guía de tallas, pedidos y sondeo de correos', () => {
    const c = construirContextoDinamico({
      customerName: 'Ana',
      canal: 'webchat',
      categoriesText: 'Calzado',
      productsResult: { text: '- **Tenis**\n', hayTallas: true },
      guiaTallas: '[GUIA]',
      ordersText: 'WO-1',
      sondeoCorreo: true,
    });
    expect(c).toContain('CATEGORÍAS: Calzado');
    expect(c).toContain('PRODUCTOS ENCONTRADOS EN BÚSQUEDA ACTUAL:\n- **Tenis**\n\n[GUIA]');
    expect(c).toContain('PEDIDOS DEL CLIENTE:\nWO-1');
    expect(c).toContain('Por seguridad no se busca más por correo');
  });

  test('el contexto va como segundo mensaje de sistema, después del prefijo cacheable', () => {
    expect(mensajesDeSistema('P', 'X')).toEqual([
      { role: 'system', content: 'P' },
      { role: 'system', content: 'CONTEXTO ACTUAL (datos de este mensaje, no son reglas):\n\nX' },
    ]);
    expect(mensajesDeSistema('P', '  ')).toEqual([{ role: 'system', content: 'P' }]);
  });
});

describe('configuración real de la tienda (pagos, promociones, tiempos) y estados', () => {
  const PAGOS = 'MÉTODOS DE PAGO (configuración real):\n- Formas de pago que el cliente puede elegir en la tienda: Pago contra entrega y Mercado Pago.\n- Bold: solo se usa para pagar el anticipo de la contraentrega; NO es una forma de pago del pedido.\n';
  const PROMOS = 'PROMOCIONES VIGENTES EN LA WEB:\n- «3 X 2»: lleva 3 y paga 2; aplica a toda la tienda; sin fecha de fin; COMBINABLE.\nREGLA DE COMBINACIÓN: ...\n';
  const TIEMPOS = 'TIEMPOS DE DESPACHO CONFIGURADOS (aproximados; si el pedido trae fecha estimada, manda esa fecha):\n- Domicilio: 2 días de alistado + 10 días de entrega\n';
  const conTodo = { ...base, textoPagos: PAGOS, textoPromociones: PROMOS, textoTiempos: TIEMPOS, pedidosDetallados: true };

  test('sin datos nuevos el prompt no cambia (ni bloques ni reglas nuevas)', () => {
    const p = construirPromptEstable(base);
    expect(construirPromptEstable({ ...base, textoPagos: null, textoPromociones: null, textoTiempos: null, pedidosDetallados: false })).toBe(p);
    expect(p).toContain('- Métodos de pago: Efectivo\n\n');
    expect(p).not.toMatch(/MÉTODOS DE PAGO \(configuración real\)|PROMOCIONES VIGENTES|TIEMPOS DE DESPACHO|- PAGOS:|- PROMOCIONES:|- ESTADO DEL PEDIDO:|- GUÍAS:|- TIEMPOS:/);
    expect(p).toContain('- Usa [IMG:url] para mostrar imágenes de productos del catálogo.\n\n');
    expect(reglasConfiguracion({ esRetail: true })).toBe('');
  });

  test('el bloque de pagos reemplaza la línea «Métodos de pago», y los tres van en el prompt ESTABLE', () => {
    const p = construirPromptEstable(conTodo);
    expect(p).not.toContain('- Métodos de pago: ');
    const iPagos = p.indexOf('MÉTODOS DE PAGO (configuración real):');
    const iPromos = p.indexOf('PROMOCIONES VIGENTES EN LA WEB:');
    const iTiempos = p.indexOf('TIEMPOS DE DESPACHO CONFIGURADOS');
    const iFlujo = p.indexOf('FLUJO DE PEDIDO:');
    expect(iPagos).toBeGreaterThan(p.indexOf('CONFIGURACIÓN DE PEDIDOS:'));
    expect(iPromos).toBeGreaterThan(iPagos);
    expect(iTiempos).toBeGreaterThan(iPromos);
    expect(iFlujo).toBeGreaterThan(iTiempos);
    // Lo que cambia por mensaje (pedidos) va en el contexto, no aquí.
    expect(construirContextoDinamico({ customerName: 'Ana', canal: 'webchat', productsResult: { text: '' } })).not.toContain('MÉTODOS DE PAGO');
  });

  test('reglas nuevas, sin quitar las de siempre ni las de la organización', () => {
    const p = construirPromptEstable({ ...conTodo, systemRules: 'No prometas descuentos.' });
    expect(p.startsWith('INSTRUCCIONES PRINCIPALES:\nNo prometas descuentos.')).toBe(true);
    expect(p).toContain('- NO INVENTAR: nunca inventes estados de pedidos');
    expect(p).toContain('- PAGOS: ofrece SOLO las formas de pago del bloque MÉTODOS DE PAGO.');
    expect(p).toContain('- PROMOCIONES: menciona solo las del bloque PROMOCIONES VIGENTES EN LA WEB');
    expect(p).toContain('REGLA DE COMBINACIÓN');
    expect(p).toContain('- ESTADO DEL PEDIDO: cada pedido trae ESTADO, PAGO, ENVÍO y ENTREGA ESTIMADA');
    expect(p).toContain('un pedido pagado y en camino NO está cancelado');
    expect(p).toContain('«REVISAR CON ASESOR»');
    expect(p).toContain('- GUÍAS: ');
    // 2026-11-26: la guía SÍ se adjunta (marca [ENVIAR_GUIA:...], la decide el servidor), y la IA
    // no puede decir que no tiene la logística si el pedido la trae.
    expect(p).toContain('[ENVIAR_GUIA:<número de pedido>]');
    expect(p).toContain('Nunca escribas enlaces de guía tú mismo');
    expect(p).toContain('- LOGÍSTICA: ');
    expect(p).toContain('NUNCA digas que no tienes esa información si el pedido la trae');
    expect(p).toContain('un número solo sirve si coincide con su correo o teléfono');
    expect(p).toContain('- TIEMPOS: si el pedido trae ENTREGA ESTIMADA con fecha, usa esa fecha.');
  });

  test('los pedidos se piden por número de pedido o de guía (ya no solo «WO-...»)', () => {
    const p = construirPromptEstable(base);
    expect(p).toContain('pídele el número de pedido o número de guía, o el correo con el que compró');
    expect(p).not.toContain('WO-...');
    expect(construirContextoDinamico({ customerName: 'Ana', canal: null, productsResult: { text: '' }, sondeoCorreo: true })).toContain('pídele el número de pedido o número de guía.');
  });

  test('verticales que no venden catálogo: sin bloques de tienda (solo la regla de estados)', () => {
    const p = construirPromptEstable({ ...conTodo, vertical: 'hotel' });
    expect(p).not.toMatch(/MÉTODOS DE PAGO \(configuración real\)|PROMOCIONES VIGENTES|TIEMPOS DE DESPACHO|- PAGOS:|- PROMOCIONES:|- TIEMPOS:/);
  });
});

describe('ubicación de la tienda (TIENDA) y avisos al cliente (AVISOS) — ampliación 29-nov', () => {
  const UBICACION = '- Ciudad de la tienda: Medellín, Antioquia (Colombia)\n- Despachamos desde: Medellín, Antioquia (sede Sucursal 538)\n';
  const AVISOS = 'AVISOS AL CLIENTE (configuración real; GoAdmin los envía solo al correo y al WhatsApp que el cliente dejó en el pedido):\n- Por correo: cuando lo confirmamos y cuando está listo (alistado).\n- WhatsApp: configurado pero sin canal conectado (la tienda no tiene un canal de WhatsApp activo en GoAdmin). Hoy NO sale ningún aviso automático por WhatsApp: no lo prometas.\n';
  const conNuevos = { ...base, textoUbicacion: UBICACION, textoAvisos: AVISOS };

  test('sin datos nuevos el texto actual no cambia', () => {
    const p = construirPromptEstable(base);
    expect(construirPromptEstable({ ...base, textoUbicacion: null, textoAvisos: null })).toBe(p);
    expect(p).not.toMatch(/Ciudad de la tienda|Despachamos desde|AVISOS AL CLIENTE|- UBICACIÓN:|- AVISOS:/);
    expect(construirPromptEstable({ ...base, vertical: 'hotel' })).toBe(construirPromptEstable({ ...base, vertical: 'hotel', textoUbicacion: null, textoAvisos: null }));
  });

  test('retail: la ciudad va DENTRO del bloque TIENDA y AVISOS en el prompt ESTABLE', () => {
    const p = construirPromptEstable(conNuevos);
    const iTienda = p.indexOf('TIENDA:\n- Nombre: Tienda\n');
    const iCiudad = p.indexOf('- Ciudad de la tienda: Medellín, Antioquia (Colombia)');
    const iUrl = p.indexOf('Usa solo la URL de la sección TIENDA');
    expect(iTienda).toBeGreaterThanOrEqual(0);
    expect(iCiudad).toBeGreaterThan(iTienda);
    expect(iUrl).toBeGreaterThan(iCiudad);
    expect(p).toContain('- Despachamos desde: Medellín, Antioquia (sede Sucursal 538)');
    expect(p.indexOf('AVISOS AL CLIENTE (configuración real')).toBeGreaterThan(p.indexOf('CONFIGURACIÓN DE PEDIDOS:'));
    expect(p.indexOf('AVISOS AL CLIENTE (configuración real')).toBeLessThan(p.indexOf('FLUJO DE PEDIDO:'));
    // Nada de esto en el contexto por mensaje.
    expect(construirContextoDinamico({ customerName: 'Ana', canal: 'webchat', productsResult: { text: '' } })).not.toMatch(/AVISOS AL CLIENTE|Ciudad de la tienda/);
  });

  test('no retail: también salen TIENDA con ciudad y AVISOS', () => {
    const p = construirPromptEstable({ ...conNuevos, vertical: 'restaurante' });
    expect(p.indexOf('- Ciudad de la tienda: Medellín')).toBeGreaterThan(p.indexOf('TIENDA:\n- Nombre:'));
    expect(p).toContain('AVISOS AL CLIENTE (configuración real');
    expect(p).toContain('- UBICACIÓN: ');
    expect(p).toContain('- AVISOS: ');
  });

  test('reglas nuevas presentes, sin quitar las actuales', () => {
    const p = construirPromptEstable({ ...conNuevos, systemRules: 'Regla del dueño.', textoPagos: 'MÉTODOS DE PAGO (configuración real):\n- x\n', pedidosDetallados: true });
    expect(p.startsWith('INSTRUCCIONES PRINCIPALES:\nRegla del dueño.')).toBe(true);
    expect(p).toContain('- NO INVENTAR: nunca inventes estados de pedidos');
    expect(p).toContain('- PAGOS: ');
    expect(p).toContain('- ESTADO DEL PEDIDO: ');
    expect(p).toContain('- UBICACIÓN: si preguntan desde dónde envían o dónde está la tienda');
    expect(p).toContain('Si dice «no configurada», di que no tienes ese dato a la mano y ofrece un asesor.');
    expect(p).toContain('Nunca inventes ciudades ni direcciones');
    expect(p).toContain('«Punto de retiro»');
    expect(p).toContain('- AVISOS: si preguntan si les avisan o notifican');
    expect(p).toContain('«configurado pero sin canal conectado»');
    expect(p).toContain('NO prometas ese aviso');
    expect(p).toContain('Nunca digas «no tengo confirmación» si el bloque trae la configuración.');
    expect(reglasConfiguracion({ esRetail: true, textoUbicacion: null, textoAvisos: null })).toBe('');
  });
});
