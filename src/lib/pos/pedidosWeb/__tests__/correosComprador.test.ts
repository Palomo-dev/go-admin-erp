/**
 * Correos de estado al comprador (Figma «Correos al comprador — arreglo», C3–C8): cada aviso pinta
 * los bloques de su estado, y las reglas aprobadas el 2026-11-25 (contraentrega entregada sin
 * «Pagas al recibir», saldo con anticipo, «Listo» en dos variantes, novedad con nuevo intento).
 */
import { renderizarCorreoComprador } from '@/lib/correo/plantillaComprador';
import {
  correoEstadoPedido,
  direccionEnLinea,
  horarioEnLinea,
  hoyHastaEn,
  nombreZonaHoraria,
  type DatosCorreoPedido,
  type EstadoCorreoPedido,
} from '../correosComprador';

const base: DatosCorreoPedido = {
  numero: 'WO-000123',
  cliente: 'Laura Gómez',
  marca: { nombre: 'Tienda Ejemplo', color: '#0F766E', whatsapp: '+57 300 000 0000' },
  giro: 'tienda',
  entrega: 'domicilio',
  direccionEntrega: 'Cra. 7 # 45-10, apto 302, Bogotá',
  url: 'https://tiendaejemplo.co/pedido/WO-000123?t=x',
  entregaAprox: 'hoy, 6:15 p. m.',
  zonaHoraria: 'hora de Bogotá',
  pago: { pagado: false, contraentrega: true, total: '$248.700', alRecibir: '$248.700' },
  productos: [{ nombre: 'Tenis Urbano Blanco', cantidad: 1, unitario: '$189.900', total: '$189.900' }],
  totales: { totales: [{ etiqueta: 'Envío', valor: '$9.000' }], total: { etiqueta: 'Total', valor: '$248.700' } },
  cantidadProductos: 1,
};

const correo = (estado: EstadoCorreoPedido, d: Partial<DatosCorreoPedido> = {}) => renderizarCorreoComprador(correoEstadoPedido(estado, { ...base, ...d }));

describe('correos de estado al comprador', () => {
  it('En camino (C5): quién lo lleva, el código en grande y «Pagas al recibir» con el código', () => {
    const r = correo('in_delivery', { envio: { domiciliario: 'Carlos', codigo: '4821', pagaAlRecibir: '$248.700' } });
    expect(r.asunto).toBe('Tu pedido WO-000123 va en camino');
    expect(r.text).toContain('Carlos lo lleva a tu dirección. Ten a mano el código de entrega.');
    expect(r.text).toContain('Llega aprox.: hoy, 6:15 p. m. (hora de Bogotá)');
    expect(r.text).toContain('Te lo lleva: Carlos');
    expect(r.text).toContain('Código de entrega: 4821');
    expect(r.text).toContain('Dale el código 4821 a Carlos cuando lo recibas.');
    expect(r.html).toContain('letter-spacing:3px');
    expect(r.text).toContain('Estado: En camino');
  });

  it('En camino con transportadora: la guía, sin código', () => {
    const r = correo('in_delivery', { envio: { transportadora: 'Transportadora Ejemplo', guia: '0000123456' } });
    expect(r.text).toContain('Te lo lleva: Transportadora Ejemplo · guía 0000123456');
    expect(r.text).not.toContain('Código de entrega');
  });

  it('Contraentrega CON anticipo: «Pagas al recibir» es el saldo, no el total', () => {
    const r = correo('in_delivery', {
      pago: { pagado: false, contraentrega: true, total: '$248.700', alRecibir: '$239.700', anticipo: '$9.000' },
      envio: { domiciliario: 'Carlos', pagaAlRecibir: '$239.700' },
    });
    expect(r.text).toContain('Pagas al recibir: $239.700');
    expect(r.text).toContain('Ya pagaste $9.000 en línea.');
    expect(r.text).not.toContain('Pagas al recibir: $248.700');
  });

  it('Entregado en contraentrega (C7): «Pagaste en efectivo» y «Lo recibió», nunca «Pagas al recibir» ni «Te lo lleva»', () => {
    const r = correo('delivered', { envio: { domiciliario: 'Carlos', recibio: 'Laura', medioCobro: 'efectivo', pagaAlRecibir: '$248.700', entregadoEl: 'hoy, 6:24 p. m.' } });
    expect(r.asunto).toBe('Gracias por tu compra · pedido WO-000123');
    expect(r.text).toContain('Pagaste en efectivo: $248.700');
    expect(r.text).toContain('Al recibir · hoy, 6:24 p. m.');
    expect(r.text).toContain('Lo recibió: Laura');
    expect(r.text).toContain('Lo entregó: Carlos');
    for (const prohibido of ['Pagas al recibir', 'Te lo lleva']) {
      expect(r.text).not.toContain(prohibido);
      expect(r.html).not.toContain(prohibido);
    }
    expect(r.html).toContain('Tu compra');
    expect(r.text).toContain('¿Algo no llegó bien? Responde este correo y lo resolvemos.');
  });

  it('Entregado sin el cobro registrado: «Pago por confirmar», neutro', () => {
    const r = correo('delivered', { envio: { recibio: 'Laura' } });
    expect(r.text).toContain('Pago por confirmar: $248.700');
    expect(r.text).not.toContain('Pagas al recibir');
  });

  it('Entregado pagado en línea (C8): «Pagado en línea»', () => {
    const r = correo('delivered', { pago: { pagado: true, contraentrega: false, total: '$248.700', medio: 'Tarjeta terminada en 4242' }, envio: { recibio: 'Portería del edificio' } });
    expect(r.text).toContain('Pagado en línea: $248.700');
    expect(r.text).toContain('Lo recibió: Portería del edificio');
    expect(r.text).not.toContain('Pagas al recibir');
  });

  it('Listo para recoger (C3): sede, dirección, horario y «Cómo llegar»; Listo a domicilio (C4): saldrá pronto', () => {
    const recoger = correo('ready', {
      entrega: 'recoger',
      pago: { pagado: true, contraentrega: false, total: '$239.700', medio: 'Pagado en línea · Wompi' },
      recoger: { sede: 'Sede Chapinero', lineas: ['Cra. 13 # 63-20, Bogotá', 'Hoy hasta las 8:00 p. m. (hora de Bogotá)'], comoLlegar: 'https://www.google.com/maps/search/?api=1&query=4.6,-74.06', hoyHasta: 'hoy hasta las 8:00 p. m.' },
    });
    expect(recoger.asunto).toBe('Tu pedido WO-000123 está listo para recoger');
    expect(recoger.text).toContain('Dónde recogerlo');
    expect(recoger.text).toContain('Sede Chapinero');
    expect(recoger.text).toContain('Cómo llegar: https://www.google.com/maps');
    expect(recoger.text).toContain('Ya está pagado: $239.700');
    expect(recoger.text).toContain('Estado: Listo para recoger');

    const domicilio = correo('ready');
    expect(domicilio.asunto).toBe('Tu pedido WO-000123 está listo y saldrá pronto');
    expect(domicilio.text).toContain('Lo estamos entregando al domiciliario.');
    expect(domicilio.text).toContain('Llega aprox.: hoy, 6:15 p. m. (hora de Bogotá)');
    expect(domicilio.text).toContain('Estado: Listo');
  });

  it('No se pudo entregar (C6): motivo, nuevo intento, nada cobrado y botón para cambiar', () => {
    const r = correo('novedad', { novedad: { motivoCodigo: 'not_home', motivo: 'no había nadie para recibirlo', nuevoIntento: 'el mié 26 nov', whatsapp: '+57 300 000 0000' } });
    expect(r.asunto).toBe('No pudimos entregar tu pedido WO-000123');
    expect(r.text).toContain('Pasamos y no había nadie para recibirlo.');
    expect(r.text).toContain('Motivo: No había nadie para recibirlo');
    expect(r.text).toContain('Lo intentamos de nuevo\nMié 26 nov');
    expect(r.text).toContain('WhatsApp +57 300 000 0000');
    expect(r.text).toContain('Todavía no se cobró nada: $248.700');
    expect(r.text).toContain('Cambiar dirección u hora:');
    expect(r.text).toContain('Estado: No se entregó');
  });

  it('Confirmado: frase por giro y la promesa de la tarjeta', () => {
    expect(correo('confirmed', { giro: 'comida' }).text).toContain('Ya lo estamos preparando.');
    const t = correo('confirmed').text;
    expect(t).toContain('Ya estamos alistando tu pedido.');
    expect(t).toContain('Entrega aprox.: hoy, 6:15 p. m. (hora de Bogotá)');
    expect(t).toContain('Pagas al recibir: $248.700');
  });

  it('Rechazado: sin cobro, o devolución si ya pagó', () => {
    expect(correo('rejected', { motivo: 'Sin existencias' }).text).toContain('No se cobró nada');
    expect(correo('rejected', { pago: { pagado: true, contraentrega: false, total: '$248.700' } }).text).toContain('Te devolvemos el dinero: $248.700');
  });

  it('una promesa a otro día no lleva zona horaria (es un día entero)', () => {
    const t = correo('in_delivery', { entregaAprox: 'miércoles 26 de noviembre' }).text;
    expect(t).toContain('Llega aprox.: miércoles 26 de noviembre');
    expect(t).not.toContain('miércoles 26 de noviembre (hora');
  });
});

describe('datos de apoyo', () => {
  const horario = {
    monday: { open: '09:00', close: '20:00' }, tuesday: { open: '09:00', close: '20:00' }, wednesday: { open: '09:00', close: '20:00' },
    thursday: { open: '09:00', close: '20:00' }, friday: { open: '09:00', close: '20:00' }, saturday: { open: '09:00', close: '20:00' },
    sunday: { open: '10:00', close: '16:00' },
  };
  it('horario en una línea, agrupando días seguidos', () => {
    expect(horarioEnLinea(horario)).toBe('Lun a sáb 9:00 a. m. – 8:00 p. m. · Dom 10:00 a. m. – 4:00 p. m.');
    expect(horarioEnLinea({ sunday: { closed: true } })).toBeNull();
  });
  it('«hoy hasta» con el día de la zona de la organización', () => {
    // Lunes 30-nov-2026 03:00 UTC = domingo 29 a las 10 p. m. en Bogotá: horario del domingo.
    expect(hoyHastaEn(horario, 'America/Bogota', new Date('2026-11-30T03:00:00Z'))).toBe('hoy hasta las 4:00 p. m.');
    expect(hoyHastaEn(horario, 'America/Bogota', new Date('2026-11-30T17:00:00Z'))).toBe('hoy hasta las 8:00 p. m.');
  });
  it('zona con tilde y dirección en una línea', () => {
    expect(nombreZonaHoraria('America/Bogota')).toBe('hora de Bogotá');
    expect(direccionEnLinea({ address: 'Cra 7 # 45-10', city: 'Bogotá', country: 'COL' })).toBe('Cra 7 # 45-10, Bogotá');
  });
});
