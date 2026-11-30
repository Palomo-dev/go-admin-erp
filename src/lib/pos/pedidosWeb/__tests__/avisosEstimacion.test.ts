/// <reference types="jest" />
/**
 * Avisos de estado con la FECHA de la promesa, no solo la hora.
 *
 * Bug que impide reincidir (org 333, 2026-11-08): un pedido confirmado a las
 * 14:26 con promesa de listo el 11-nov y entrega el 26-nov avisaba
 * «Hora estimada 14:26» y «alrededor de las 14:26»; la clienta preguntó
 * «¿y entonces hasta cuándo?». Todo en America/Bogota.
 */
jest.mock('@/lib/services/crm/email/resendClient', () => ({
  getMasterResend: jest.fn(),
  getMasterResendKey: jest.fn(() => null),
}));
jest.mock('@/lib/services/organizationTimezoneService', () => ({
  getOrganizationTimezone: jest.fn(async () => 'America/Bogota'),
}));

import { estimacionEnZona, formatEstimateInTz } from '@/lib/utils/dateDisplay';
import { rubroDeTipoOrg, textoAviso, type DatosAviso } from '@/lib/pos/pedidosWeb/avisosCliente';
import { armarCorreoEstado } from '@/lib/services/orderStatusEmailService';

const TZ = 'America/Bogota';
/** 8-nov-2026 14:26 en Bogotá: el momento en que se confirmó el pedido real. */
const AHORA = new Date('2026-11-08T19:26:56Z');

const CASOS = [
  { nombre: 'mismo día', instante: '2026-11-08T23:30:00Z', corto: 'hoy, 18:30', frase: 'hoy alrededor de las 18:30' },
  // 22:00 en Bogotá ya es 9-nov en UTC: sigue siendo «hoy» en la zona de la org.
  { nombre: 'mismo día, ya mañana en UTC', instante: '2026-11-09T03:00:00Z', corto: 'hoy, 22:00', frase: 'hoy alrededor de las 22:00' },
  { nombre: 'mañana', instante: '2026-11-09T19:26:56Z', corto: 'mañana, 14:26', frase: 'mañana alrededor de las 14:26' },
  // Otro día (2026-11-28): el día y el mes completos, sin la hora del despacho.
  { nombre: '+3 días', instante: '2026-11-11T19:26:56Z', corto: 'mié 11 nov, 14:26', frase: 'el miércoles 11 de noviembre' },
  { nombre: '+18 días', instante: '2026-11-26T19:26:56Z', corto: 'jue 26 nov, 14:26', frase: 'el jueves 26 de noviembre' },
];

describe('formatEstimateInTz', () => {
  it.each(CASOS)('$nombre → $corto', ({ instante, corto }) => {
    expect(formatEstimateInTz(instante, TZ, AHORA)).toBe(corto);
  });

  it('sin valor o inválido devuelve vacío', () => {
    expect(formatEstimateInTz(null, TZ, AHORA)).toBe('');
    expect(formatEstimateInTz('no-es-fecha', TZ, AHORA)).toBe('');
    expect(estimacionEnZona(undefined, TZ, AHORA)).toBeNull();
  });
});

describe('textoAviso (WhatsApp y texto del correo)', () => {
  const base = (listo: string, entrega: string): DatosAviso => ({
    cliente: 'Ana Gómez',
    numero: 'WO-333-1',
    negocio: 'Una tienda de hogar',
    listoAprox: estimacionEnZona(listo, TZ, AHORA),
    entregaAprox: estimacionEnZona(entrega, TZ, AHORA),
    zonaHoraria: 'hora de Bogota',
    rubro: 'tienda',
  });

  it.each(CASOS)('confirmado, $nombre: la promesa lleva el día', ({ instante, frase }) => {
    const t = textoAviso('confirmado', base(instante, instante));
    // La zona solo acompaña a una hora (hoy / mañana).
    const zona = frase.startsWith('el ') ? '' : ' (hora de Bogota)';
    expect(t).toContain(`Estará listo ${frase} y llegará a tu dirección ${frase}${zona}.`);
  });

  it('el caso real: listo el 11-nov y entrega el 26-nov, nunca solo «14:26»', () => {
    const t = textoAviso('confirmado', base('2026-11-11T19:26:56Z', '2026-11-26T19:26:56Z'));
    expect(t).toContain(
      'Estará listo el miércoles 11 de noviembre y llegará a tu dirección el jueves 26 de noviembre.',
    );
    expect(t).not.toMatch(/alrededor de las 14:26/);
    expect(t).toContain('Ya estamos alistando tu pedido WO-333-1.');
  });

  it('en camino también lleva el día', () => {
    const t = textoAviso('en_camino', base('2026-11-11T19:26:56Z', '2026-11-26T19:26:56Z'));
    expect(t).toContain('Llega el jueves 26 de noviembre.');
  });

  it('un restaurante sigue «preparando»', () => {
    const t = textoAviso('confirmado', { ...base(CASOS[0].instante, CASOS[0].instante), rubro: 'restaurante' });
    expect(t).toContain('Ya estamos preparando tu pedido WO-333-1.');
  });

  it('rubro según organization_types', () => {
    expect(rubroDeTipoOrg('restaurant')).toBe('restaurante');
    expect(rubroDeTipoOrg('retail')).toBe('tienda');
    expect(rubroDeTipoOrg(null)).toBeNull();
  });
});

describe('correo de estado (HTML y texto)', () => {
  const correo = (
    estado: 'confirmed' | 'in_delivery',
    listo: string | null,
    entrega: string | null,
    extra: { rubro?: 'restaurante' | 'tienda'; conEnvio?: boolean } = {},
  ) =>
    armarCorreoEstado({
      estado,
      numeroPedido: 'WO-333-1',
      nombreCliente: 'Ana',
      nombreNegocio: 'Una tienda de hogar',
      urlSeguimiento: null,
      listoAprox: listo ? formatEstimateInTz(listo, TZ, AHORA) : null,
      entregaAprox: entrega ? formatEstimateInTz(entrega, TZ, AHORA) : null,
      ...extra,
    });

  // Plantilla única (Figma C2/C4, 2026-11-25): a domicilio la tarjeta del pedido promete la entrega;
  // para recoger, cuándo estará listo. Nunca las dos a la vez.
  it.each(CASOS)('$nombre: a domicilio, fila «Entrega aprox.» con el día', ({ instante, corto }) => {
    const c = correo('confirmed', instante, instante, { conEnvio: true });
    expect(c.html).toContain('Entrega aprox.');
    expect(c.html).not.toContain('Listo aprox.');
    expect(c.html).toContain(corto);
    expect(c.html).not.toContain('Hora estimada');
    expect(c.text).toContain(`Entrega aprox.: ${corto}`);
  });

  it.each(CASOS)('$nombre: para recoger, fila «Listo aprox.» con el día', ({ instante, corto }) => {
    const c = correo('confirmed', instante, instante, { conEnvio: false });
    expect(c.html).toContain('Listo aprox.');
    expect(c.html).not.toContain('Entrega aprox.');
    expect(c.text).toContain(`Listo aprox.: ${corto}`);
  });

  it('sin estimated_delivery_at no hay fila de entrega', () => {
    const c = correo('confirmed', CASOS[3].instante, null, { conEnvio: true });
    expect(c.html).not.toContain('Entrega aprox.');
  });

  it('en camino: solo la llegada', () => {
    const c = correo('in_delivery', null, CASOS[4].instante);
    expect(c.html).not.toContain('Listo aprox.');
    expect(c.html).toContain('Llega aprox.');
    expect(c.html).toContain('jue 26 nov, 14:26');
  });

  it('«preparando» solo en comida; una tienda «alista» (decisión 6)', () => {
    expect(correo('confirmed', null, null, { rubro: 'tienda', conEnvio: true }).html).toContain('Ya estamos alistando tu pedido.');
    expect(correo('confirmed', null, null, { rubro: 'tienda', conEnvio: false }).html).toContain('Ya estamos alistando tu pedido.');
    expect(correo('confirmed', null, null, { rubro: 'restaurante', conEnvio: true }).html).toContain('Ya lo estamos preparando.');
    expect(correo('confirmed', null, null).html).not.toContain('preparando');
  });
});
