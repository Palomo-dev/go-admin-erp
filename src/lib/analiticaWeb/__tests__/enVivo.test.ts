/**
 * Analítica web en vivo (Figma 16 Sitio web › 3336:98648): mapeo de
 * `fn_analitica_web_en_vivo`, cruces por ruta y por ciudad, enlace a la tienda,
 * catálogo fijo de ciudades y puntos del mapa. Cifras inventadas.
 */
import { claveCiudad, enVivoPorCiudad, enVivoPorRuta, mapearEnVivo, urlPaginaTienda } from '../enVivo';
import { TOTAL_CIUDADES_CATALOGO, coordenadaCiudad, normalizarCiudad } from '../ciudadesCatalogo';
import { puntosCiudades, radioPunto } from '../puntosCiudad';

const CRUDO = {
  minutos: 5,
  total: 12,
  paginas: [
    { ruta: '/', sesiones: 7 },
    { ruta: '/tienda', sesiones: '4' },
    { ruta: '/vacia', sesiones: 0 },
  ],
  pasos: { carrito: 6, datos: 3, pago: 1 },
  ciudades: [
    { pais: 'co', region: 'DC', ciudad: 'Bogotá', sesiones: 5 },
    { pais: 'CO', region: 'ANT', ciudad: 'Medellín', sesiones: 3 },
    { pais: 'CO', region: null, ciudad: '', sesiones: 2 },
  ],
  ciudades_periodo: [{ pais: 'MX', region: 'CMX', ciudad: 'Mexico City', visitantes: 286 }],
};

test('mapea la respuesta y descarta filas vacías', () => {
  const d = mapearEnVivo(CRUDO);
  expect(d.total).toBe(12);
  expect(d.pasos).toEqual({ carrito: 6, datos: 3, pago: 1 });
  expect(d.paginas).toEqual([
    { ruta: '/', sesiones: 7 },
    { ruta: '/tienda', sesiones: 4 },
  ]);
  expect(d.ciudades).toHaveLength(2);
  expect(d.ciudades[0].pais).toBe('CO');
  expect(d.ciudadesPeriodo).toHaveLength(1);
});

test('tolera una respuesta vacía; sin periodo, ciudadesPeriodo es null', () => {
  const d = mapearEnVivo(null);
  expect(d.total).toBe(0);
  expect(d.minutos).toBe(5);
  expect(d.pasos).toEqual({ carrito: 0, datos: 0, pago: 0 });
  expect(d.ciudadesPeriodo).toBeNull();
});

test('personas ahora por ruta y por ciudad', () => {
  const d = mapearEnVivo(CRUDO);
  expect(enVivoPorRuta(d).get('/tienda')).toBe(4);
  expect(enVivoPorRuta(null).size).toBe(0);
  expect(enVivoPorCiudad(d).get(claveCiudad('CO', 'DC', 'Bogotá'))).toBe(5);
});

test('enlace a la tienda: dominio principal + ruta; nunca a otro sitio', () => {
  expect(urlPaginaTienda('tumarca.com', '/producto/botin-nova')).toBe('https://tumarca.com/producto/botin-nova');
  expect(urlPaginaTienda('https://tumarca.com/', '/')).toBe('https://tumarca.com/');
  expect(urlPaginaTienda(null, '/')).toBeNull();
  expect(urlPaginaTienda('tumarca.com', '//otro.com/x')).toBeNull();
  expect(urlPaginaTienda('tumarca.com', 'javascript:alert(1)')).toBeNull();
  expect(urlPaginaTienda('tu marca.com', '/')).toBeNull();
});

test('catálogo: busca sin tildes, con región para homónimos y con alias', () => {
  expect(TOTAL_CIUDADES_CATALOGO).toBeGreaterThan(200);
  expect(normalizarCiudad(' Medellín ')).toBe('medellin');
  expect(coordenadaCiudad('CO', 'DC', 'Bogotá')?.nombre).toBe('Bogotá');
  expect(coordenadaCiudad('co', 'ANT', 'medellin')?.lat).toBeCloseTo(6.244, 2);
  // Homónimos de Colombia: con región, el correcto; sin región, sin punto.
  expect(coordenadaCiudad('CO', 'CAS', 'Villanueva')?.lat).toBeCloseTo(4.609, 2);
  expect(coordenadaCiudad('CO', 'LAG', 'Villanueva')?.lat).toBeCloseTo(10.605, 2);
  expect(coordenadaCiudad('CO', null, 'Villanueva')).toBeNull();
  // Alias (como los manda Vercel) y otro país.
  expect(coordenadaCiudad('CO', 'CUN', 'Girardot City')?.nombre).toBe('Girardot');
  expect(coordenadaCiudad('MX', 'CMX', 'Mexico City')?.nombre).toBe('Ciudad de México');
  // Misma región que no coincide: sin punto. Ciudad desconocida: sin punto.
  expect(coordenadaCiudad('US', 'ME', 'Portland')).toBeNull();
  expect(coordenadaCiudad('CO', 'DC', 'Barrio San Luis')).toBeNull();
  expect(coordenadaCiudad(null, 'DC', 'Bogotá')).toBeNull();
});

test('puntos: une periodo y ahora en la misma ciudad; sin coordenada, sin punto', () => {
  const p = puntosCiudades(
    [
      { pais: 'CO', region: 'DC', ciudad: 'Bogotá', n: 1042 },
      { pais: 'CO', region: 'DC', ciudad: 'Bogotá D.C.', n: 8 },
      { pais: 'CO', region: 'ANT', ciudad: 'Medellín', n: 618 },
      { pais: 'CO', region: 'DC', ciudad: 'Barrio San Luis', n: 40 },
      { pais: 'MX', region: null, ciudad: 'Guadalajara', n: 20 },
    ],
    [
      { pais: 'CO', region: 'DC', ciudad: 'Bogotá', n: 5 },
      { pais: 'CO', region: 'VAC', ciudad: 'Cali', n: 1 },
    ],
  );
  expect(p.map((x) => x.nombre)).toEqual(['Bogotá', 'Medellín', 'Guadalajara', 'Cali']);
  expect(p[0]).toMatchObject({ visitantes: 1050, ahora: 5 });
  expect(p[3]).toMatchObject({ visitantes: 0, ahora: 1 });
  // Solo un país (mapa de Colombia).
  expect(puntosCiudades([{ pais: 'MX', region: null, ciudad: 'Guadalajara', n: 20 }], [], 'CO')).toEqual([]);
});

test('radio: proporcional a la raíz de los visitantes, con mínimo', () => {
  expect(radioPunto({ visitantes: 0 }, 100)).toBe(2.5);
  expect(radioPunto({ visitantes: 100 }, 100)).toBe(9.5);
  expect(radioPunto({ visitantes: 25 }, 100)).toBe(6);
});
