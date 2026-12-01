import { renderizarCorreoComprador } from '../plantillaComprador';
import {
  ajusteRecordatorioValido,
  correoCarritoSinTerminar,
  correoCompraPendiente,
  faltaTexto,
  fechaFinTexto,
  normalizarRecordatorios,
  promocionQueTerminaPrimero,
  recordatoriosParaGuardar,
  textoQuedan,
  whatsappCompraPendiente,
} from '../recordatoriosComprador';
import { ajustesAvisosSchema, AJUSTES_POR_DEFECTO } from '@/lib/pos/pedidosWeb/avisosCliente';

const AHORA = new Date('2026-11-29T22:00:00Z');
const FIN = '2026-12-01T04:59:00Z';
const marca = { nombre: 'Tienda Ejemplo', color: '#0F766E' };
const lineas = [
  { nombre: 'Tenis', variante: 'Talla 40', cantidad: 1, unitario: 151920, existencias: 2, promocion: '−20 %' },
  { nombre: 'Medias', cantidad: 2, unitario: 24900, existencias: 50 },
];
const datos = {
  marca,
  nombreCliente: 'Laura Gómez',
  numero: 'WO-1',
  lineas,
  promocion: null,
  zona: 'America/Bogota',
  ahora: AHORA,
  urlRetomar: 'https://t.co/r',
  urlBaja: 'https://t.co/b',
  segundo: false,
  conSegundo: false,
};

describe('recordatorios al comprador (Figma 3336:98648)', () => {
  it('por defecto: prendidos, 2 h el pedido vencido, 1 h el carrito, 8 a 20, sin segundo', () => {
    const r = normalizarRecordatorios(null);
    expect(r.compra_pendiente).toEqual({ email: true, whatsapp: true, esperaMin: 120, desde: 8, hasta: 20, segundo24h: false });
    expect(r.carrito.esperaMin).toBe(60);
    expect(normalizarRecordatorios(recordatoriosParaGuardar(r))).toEqual(r);
  });

  it('solo admite las esperas y horarios del diálogo', () => {
    expect(ajusteRecordatorioValido('compra_pendiente', { ...AJUSTES_POR_DEFECTO.recordatorios.compra_pendiente, esperaMin: 30 })).toBe(false);
    expect(ajusteRecordatorioValido('carrito', { ...AJUSTES_POR_DEFECTO.recordatorios.carrito, esperaMin: 180 })).toBe(true);
    const base = { momentos: AJUSTES_POR_DEFECTO.momentos, nombreVisible: null, responderA: null, whatsapp: null };
    expect(ajustesAvisosSchema.safeParse(base).success).toBe(true);
    expect(ajustesAvisosSchema.safeParse({ ...base, recordatorios: AJUSTES_POR_DEFECTO.recordatorios }).success).toBe(true);
    const malo = { ...AJUSTES_POR_DEFECTO.recordatorios, carrito: { ...AJUSTES_POR_DEFECTO.recordatorios.carrito, desde: 3 } };
    expect(ajustesAvisosSchema.safeParse({ ...base, recordatorios: malo }).success).toBe(false);
  });

  it('«quedan N» solo con existencias reales bajas', () => {
    expect(textoQuedan(2)).toBe('quedan 2');
    expect(textoQuedan(4)).toBeNull();
    expect(textoQuedan(null)).toBeNull();
  });

  it('fecha y cuánto falta en la zona de la tienda', () => {
    expect(fechaFinTexto(new Date(FIN), 'America/Bogota')).toBe('lunes 30 de noviembre, 11:59 p. m.');
    expect(faltaTexto(new Date(FIN), AHORA)).toBe('Faltan 1 día y 6 horas');
  });

  it('C2 sin promoción: neutro, con baja y sin total', () => {
    const c = renderizarCorreoComprador(correoCompraPendiente(datos));
    expect(c.asunto).toBe('Tu compra quedó pendiente — Tienda Ejemplo');
    expect(c.text).toContain('Tus productos te esperan');
    expect(c.text).not.toMatch(/termina|faltan/i);
    expect(c.text).toContain('No quiero recibir más recordatorios: https://t.co/b');
    expect(c.text).not.toContain('Total:');
    expect(c.html).not.toMatch(/go ?admin/i);
  });

  it('C1 solo con una promoción con fin futuro', () => {
    const promo = promocionQueTerminaPrimero([{ etiqueta: '−20 %', producto: 'Tenis', fin: FIN }], AHORA);
    const c = renderizarCorreoComprador(correoCompraPendiente({ ...datos, promocion: promo }));
    expect(c.text).toContain('La promoción termina el lunes 30 de noviembre, 11:59 p. m.');
    expect(promocionQueTerminaPrimero([{ etiqueta: '−20 %', producto: 'Tenis', fin: '2026-11-01T00:00:00Z' }], AHORA)).toBeNull();
    expect(whatsappCompraPendiente({ ...datos, promocion: promo }).texto).toContain('a las 11:59 p. m.');
  });

  it('carrito: «Terminar mi compra» y la razón de la casilla', () => {
    const c = renderizarCorreoComprador(
      correoCarritoSinTerminar({ marca, nombreCliente: 'Laura', lineas, urlTerminar: 'https://t.co/c', urlBaja: 'https://t.co/b', segundo: false, conSegundo: false }),
    );
    expect(c.asunto).toBe('Laura, tu carrito en Tienda Ejemplo te espera');
    expect(c.text).toContain('Terminar mi compra: https://t.co/c');
    expect(c.text).toContain('Recuérdame mi carrito si no termino');
  });
});
