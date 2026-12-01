/**
 * Plantilla única de los correos al comprador (Figma 3316:304603, piezas «Correo/…»). La tienda
 * (goadmin-websites) usa una copia idéntica de este archivo: lo que aquí se fija vale para los dos.
 */
import {
  buzonNeutroTienda,
  compactarMonto,
  filasTotales,
  formatoPesos,
  fraseGiro,
  giroDeTipoOrganizacion,
  impuestoIncluido,
  pasosPedido,
  renderizarCorreoComprador,
  type CorreoComprador,
} from '../plantillaComprador';

const MARCA = { nombre: 'Tienda Ejemplo', color: '#0F766E', sede: 'Sede Chapinero', direccion: 'Cra. 13 # 63-20, Bogotá', whatsapp: '+57 300 000 0000', correo: 'hola@tiendaejemplo.co', sitio: 'tiendaejemplo.co' };

const base: CorreoComprador = {
  marca: MARCA,
  asunto: 'Recibimos tu pedido WO-000123',
  preencabezado: 'Pagas $ 248.700 al recibir.',
  icono: 'pedido',
  titulo: 'Recibimos tu pedido',
  nombreCliente: 'Laura Gómez',
  mensaje: 'Lo estamos revisando y te avisamos apenas lo confirmemos.',
  pedido: { numero: 'WO-000123', etiqueta: 'Domicilio', pasos: pasosPedido('domicilio', 'recibido'), filas: [{ clave: 'Entrega en', valor: 'Cra. 7 # 45-10' }] },
  bloques: [
    { tipo: 'pago', tono: 'pendiente', titulo: 'Pagas al recibir', detalle: 'Efectivo, datáfono o transferencia.', monto: '$ 248.700' },
    {
      tipo: 'productos',
      titulo: 'Tu pedido',
      lineas: [
        { nombre: 'Tenis Urbano Blanco', detalle: 'Talla 40', cantidad: 1, unitario: '$ 189.900', total: '$ 189.900' },
        { nombre: 'Medias deportivas x3', cantidad: 2, unitario: '$ 24.900', total: '$ 49.800' },
      ],
      totales: [{ etiqueta: 'Envío', valor: '$ 9.000' }],
      total: { etiqueta: 'Total', valor: '$ 248.700' },
    },
  ],
  boton: { texto: 'Seguir mi pedido', url: 'https://tiendaejemplo.co/pedido/WO-000123?t=x' },
};

describe('plantilla única del correo al comprador', () => {
  it('cabecera, saludo, tarjeta, bloques, botón y pie con la marca de la tienda (nunca la de la plataforma)', () => {
    const r = renderizarCorreoComprador(base);
    expect(r.asunto).toBe('Recibimos tu pedido WO-000123');
    expect(r.html).toContain('background:#0F766E;padding:24px 16px;');
    expect(r.html).toContain('Hola Laura,');
    expect(r.html).toContain('Pedido WO-000123');
    expect(r.html).toContain('Domicilio');
    expect(r.html).toContain('Pagas al recibir');
    expect(r.html).toContain('$248.700');
    expect(r.html).toContain('Seguir mi pedido');
    expect(r.html).toContain('WhatsApp +57 300 000 0000 · hola@tiendaejemplo.co');
    expect(r.html).toContain('Te escribimos porque hiciste un pedido en Tienda Ejemplo');
    expect(r.html).not.toMatch(/go ?admin/i);
  });

  it('productos: en celular «2 × $24.900» bajo el nombre; la tabla con columnas solo en computador (media query)', () => {
    const r = renderizarCorreoComprador(base);
    expect(r.html).toContain('class="gc-cel"');
    expect(r.html).toContain('2 × $24.900');
    expect(r.html).toMatch(/class="gc-pc"[^>]*style="display:none;/);
    expect(r.html).toContain('@media (min-width:560px){.gc-cel{display:none!important;}.gc-pc{display:table!important;');
  });

  it('la versión de texto sale de los mismos bloques, en el mismo orden', () => {
    const { text } = renderizarCorreoComprador(base);
    const orden = ['Recibimos tu pedido', 'Hola Laura,', 'Pedido WO-000123 · Domicilio', 'Estado: Recibido', 'Entrega en: Cra. 7 # 45-10', 'Pagas al recibir: $248.700', '2 × Medias deportivas x3: $49.800', 'Total: $248.700', 'Seguir mi pedido: https://tiendaejemplo.co/pedido/WO-000123?t=x', 'Tienda Ejemplo'];
    let desde = -1;
    for (const trozo of orden) {
      const i = text.indexOf(trozo, desde + 1);
      expect({ trozo, encontrado: i > desde }).toEqual({ trozo, encontrado: true });
      desde = i;
    }
  });

  it('escapa lo que escribe el cliente o la tienda y no deja pasar enlaces que no son https', () => {
    const r = renderizarCorreoComprador({
      ...base,
      nombreCliente: '<script>x</script>',
      marca: { ...MARCA, logoUrl: 'javascript:alert(1)', color: 'red;background:url(x)' },
      boton: { texto: 'Ver', url: 'http://inseguro.co' },
    });
    expect(r.html).not.toContain('<script>');
    expect(r.html).not.toContain('javascript:');
    expect(r.html).not.toContain('url(x)');
    expect(r.html).not.toContain('http://inseguro.co');
  });

  it('línea de tiempo por tipo de entrega (Figma B «Correo/Paso»)', () => {
    expect(pasosPedido('domicilio', 'en_camino')).toEqual([
      { etiqueta: 'Recibido', estado: 'hecho' },
      { etiqueta: 'Listo', estado: 'hecho' },
      { etiqueta: 'En camino', estado: 'actual' },
      { etiqueta: 'Entregado', estado: 'pendiente' },
    ]);
    expect(pasosPedido('domicilio', 'preparando')[1]).toEqual({ etiqueta: 'Preparando', estado: 'actual' });
    expect(pasosPedido('domicilio', 'no_entregado')[2]).toEqual({ etiqueta: 'No se entregó', estado: 'alerta' });
    expect(pasosPedido('domicilio', 'entregado').every((p) => p.estado === 'hecho')).toBe(true);
    expect(pasosPedido('recoger', 'listo').map((p) => `${p.etiqueta}:${p.estado}`)).toEqual([
      'Recibido:hecho', 'Preparando:hecho', 'Listo para recoger:actual', 'Recogido:pendiente',
    ]);
  });

  it('frase por giro: «preparando» solo en comida', () => {
    expect(fraseGiro(giroDeTipoOrganizacion('restaurant'))).toBe('Ya lo estamos preparando.');
    expect(fraseGiro(giroDeTipoOrganizacion('retail'))).toBe('Ya estamos alistando tu pedido.');
    expect(fraseGiro(giroDeTipoOrganizacion('gym'))).toBe('Tu compra quedó confirmada.');
    expect(fraseGiro(giroDeTipoOrganizacion(null))).toBe('Ya estamos alistando tu pedido.');
  });

  it('totales con IVA incluido y montos compactos', () => {
    const t = { subtotal: 239700, impuesto: 38272, envio: 9000, total: 248700 };
    expect(impuestoIncluido(t)).toBe(true);
    const f = filasTotales(t, formatoPesos);
    expect(f.totales.map((x) => `${x.etiqueta}=${x.valor}`)).toEqual(['Subtotal (IVA incluido)=$239.700', 'de los cuales IVA=$38.272', 'Envío=$9.000']);
    expect(f.total.valor).toBe('$248.700');
    expect(compactarMonto('$ 248.700')).toBe('$248.700');
  });

  it('buzón neutro de la tienda: sin tildes ni símbolos, y nada si el dominio no es válido', () => {
    expect(buzonNeutroTienda('Tienda Ejemplo', 'avisos-ejemplo.co')).toBe('tienda-ejemplo@avisos-ejemplo.co');
    expect(buzonNeutroTienda('Café & Panadería Ñandú', 'avisos-ejemplo.co')).toBe('cafe-panaderia-nandu@avisos-ejemplo.co');
    expect(buzonNeutroTienda('', 'avisos-ejemplo.co')).toBe('pedidos@avisos-ejemplo.co');
    expect(buzonNeutroTienda('Tienda', 'no es dominio')).toBeNull();
    expect(buzonNeutroTienda('Tienda', undefined)).toBeNull();
  });
});
