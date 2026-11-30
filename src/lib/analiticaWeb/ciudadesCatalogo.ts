// ============================================================
// Catálogo FIJO de ciudades para los puntos de los mapas de la analítica web
// (Figma 16 Sitio web › 3336:98648).
//
// Cada punto va en el CENTRO de la ciudad, nunca donde está el visitante: de la
// visita solo se guardan país, región y ciudad (cabeceras de Vercel). Ninguna
// latitud ni longitud del visitante se guarda ni se calcula. Una ciudad que no
// está aquí no lleva punto (sigue en las tablas).
//
// Coordenadas aproximadas del centro urbano (grados decimales, dos o tres
// decimales bastan a la escala de los mapas). Colombia con su departamento
// (código ISO 3166-2 sin país, como `website_visits.region`) para separar
// homónimos («Villanueva» de Casanare y de La Guajira).
// ============================================================

/** [país ISO alfa-2, región (o null), nombre, latitud, longitud, alias…] */
type Fila = readonly [string, string | null, string, number, number, ...string[]];

const FILAS: readonly Fila[] = [
  // ── Colombia ────────────────────────────────────────────────────────────
  ['CO', 'DC', 'Bogotá', 4.711, -74.072, 'Bogota D.C.', 'Bogotá D.C.', 'Bogotá, D.C.'],
  ['CO', 'ANT', 'Medellín', 6.244, -75.581],
  ['CO', 'ANT', 'Bello', 6.337, -75.558],
  ['CO', 'ANT', 'Itagüí', 6.184, -75.599],
  ['CO', 'ANT', 'Envigado', 6.171, -75.587],
  ['CO', 'ANT', 'Sabaneta', 6.151, -75.616],
  ['CO', 'ANT', 'La Estrella', 6.158, -75.643],
  ['CO', 'ANT', 'Rionegro', 6.155, -75.374],
  ['CO', 'ANT', 'Girardota', 6.377, -75.444],
  ['CO', 'ANT', 'Copacabana', 6.349, -75.508],
  ['CO', 'ANT', 'La Ceja', 6.031, -75.431],
  ['CO', 'ANT', 'Marinilla', 6.174, -75.336],
  ['CO', 'ANT', 'Guarne', 6.28, -75.443],
  ['CO', 'ANT', 'El Carmen de Viboral', 6.083, -75.335, 'Carmen de Viboral'],
  ['CO', 'ANT', 'Apartadó', 7.883, -76.625],
  ['CO', 'ANT', 'Carepa', 7.758, -76.655],
  ['CO', 'ANT', 'Chigorodó', 7.669, -76.681],
  ['CO', 'ANT', 'Turbo', 8.093, -76.728],
  ['CO', 'ANT', 'Caucasia', 7.986, -75.193],
  ['CO', 'ANT', 'Segovia', 7.08, -74.702],
  ['CO', 'ANT', 'El Bagre', 7.597, -74.807],
  ['CO', 'ANT', 'Puerto Berrío', 6.491, -74.404],
  ['CO', 'ANT', 'Amagá', 6.039, -75.703],
  ['CO', 'ANT', 'Yarumal', 6.963, -75.418],
  ['CO', 'ANT', 'Santa Fe de Antioquia', 6.556, -75.828],
  ['CO', 'ANT', 'Barbosa', 6.438, -75.333],
  ['CO', 'ATL', 'Barranquilla', 10.964, -74.796],
  ['CO', 'ATL', 'Soledad', 10.917, -74.765],
  ['CO', 'ATL', 'Malambo', 10.859, -74.774],
  ['CO', 'ATL', 'Galapa', 10.898, -74.886],
  ['CO', 'ATL', 'Puerto Colombia', 10.988, -74.955],
  ['CO', 'ATL', 'Sabanalarga', 10.632, -74.922],
  ['CO', 'ATL', 'Baranoa', 10.794, -74.916],
  ['CO', 'VAC', 'Cali', 3.452, -76.532, 'Santiago de Cali'],
  ['CO', 'VAC', 'Yumbo', 3.585, -76.495],
  ['CO', 'VAC', 'Palmira', 3.539, -76.303],
  ['CO', 'VAC', 'Jamundí', 3.261, -76.54],
  ['CO', 'VAC', 'Tuluá', 4.084, -76.195],
  ['CO', 'VAC', 'Buga', 3.901, -76.297, 'Guadalajara de Buga'],
  ['CO', 'VAC', 'Cartago', 4.746, -75.912],
  ['CO', 'VAC', 'Buenaventura', 3.882, -77.031],
  ['CO', 'VAC', 'Candelaria', 3.408, -76.349],
  ['CO', 'VAC', 'Ginebra', 3.724, -76.267],
  ['CO', 'VAC', 'Restrepo', 3.822, -76.524],
  ['CO', 'VAC', 'Sevilla', 4.268, -75.931],
  ['CO', 'VAC', 'El Cerrito', 3.685, -76.313],
  ['CO', 'VAC', 'Roldanillo', 4.413, -76.153],
  ['CO', 'VAC', 'Zarzal', 4.395, -76.071],
  ['CO', 'BOL', 'Cartagena', 10.391, -75.479, 'Cartagena de Indias'],
  ['CO', 'BOL', 'Magangué', 9.241, -74.754],
  ['CO', 'BOL', 'Turbaco', 10.33, -75.414],
  ['CO', 'BOL', 'Arjona', 10.255, -75.344],
  ['CO', 'SAN', 'Bucaramanga', 7.119, -73.123],
  ['CO', 'SAN', 'Floridablanca', 7.063, -73.086],
  ['CO', 'SAN', 'Piedecuesta', 6.987, -73.05],
  ['CO', 'SAN', 'Girón', 7.069, -73.169, 'San Juan de Girón'],
  ['CO', 'SAN', 'Barrancabermeja', 7.065, -73.854],
  ['CO', 'SAN', 'San Gil', 6.555, -73.134],
  ['CO', 'SAN', 'Socorro', 6.468, -73.26],
  ['CO', 'SAN', 'Barbosa', 5.932, -73.615],
  ['CO', 'SAN', 'Puerto Wilches', 7.348, -73.898],
  ['CO', 'SAN', 'Sabana de Torres', 7.392, -73.499],
  ['CO', 'MAG', 'Santa Marta', 11.241, -74.199],
  ['CO', 'MAG', 'Ciénaga', 11.007, -74.247],
  ['CO', 'MAG', 'Fundación', 10.521, -74.185],
  ['CO', 'MAG', 'El Banco', 9.001, -73.976],
  ['CO', 'CUN', 'Soacha', 4.579, -74.217],
  ['CO', 'CUN', 'Chía', 4.861, -74.058],
  ['CO', 'CUN', 'Cajicá', 4.918, -74.028],
  ['CO', 'CUN', 'Zipaquirá', 5.025, -74.004],
  ['CO', 'CUN', 'Cota', 4.81, -74.098],
  ['CO', 'CUN', 'Funza', 4.716, -74.211],
  ['CO', 'CUN', 'Mosquera', 4.706, -74.23],
  ['CO', 'CUN', 'Madrid', 4.733, -74.264],
  ['CO', 'CUN', 'Facatativá', 4.814, -74.354],
  ['CO', 'CUN', 'Tocancipá', 4.965, -73.912],
  ['CO', 'CUN', 'Sopó', 4.908, -73.938],
  ['CO', 'CUN', 'La Calera', 4.721, -73.968],
  ['CO', 'CUN', 'Fusagasugá', 4.337, -74.364],
  ['CO', 'CUN', 'Girardot', 4.303, -74.803, 'Girardot City'],
  ['CO', 'CUN', 'El Colegio', 4.58, -74.443],
  ['CO', 'CUN', 'Cáqueza', 4.405, -73.947],
  ['CO', 'CUN', 'Villeta', 5.012, -74.473],
  ['CO', 'CUN', 'Ubaté', 5.307, -73.816, 'Villa de San Diego de Ubaté'],
  ['CO', 'COR', 'Montería', 8.748, -75.881],
  ['CO', 'COR', 'Cereté', 8.885, -75.791],
  ['CO', 'COR', 'Lorica', 9.236, -75.814, 'Santa Cruz de Lorica'],
  ['CO', 'COR', 'Sahagún', 8.946, -75.445],
  ['CO', 'COR', 'Planeta Rica', 8.409, -75.584],
  ['CO', 'COR', 'Valencia', 8.256, -76.147],
  ['CO', 'MET', 'Villavicencio', 4.142, -73.627],
  ['CO', 'MET', 'Acacías', 3.987, -73.765],
  ['CO', 'MET', 'Granada', 3.546, -73.707],
  ['CO', 'MET', 'Puerto López', 4.085, -72.956],
  ['CO', 'TOL', 'Ibagué', 4.438, -75.232],
  ['CO', 'TOL', 'Espinal', 4.149, -74.884, 'El Espinal'],
  ['CO', 'TOL', 'Melgar', 4.204, -74.641],
  ['CO', 'TOL', 'Honda', 5.205, -74.738],
  ['CO', 'TOL', 'Líbano', 4.921, -75.062, 'El Líbano'],
  ['CO', 'TOL', 'Chaparral', 3.723, -75.484],
  ['CO', 'HUI', 'Neiva', 2.927, -75.282],
  ['CO', 'HUI', 'Pitalito', 1.853, -76.051],
  ['CO', 'HUI', 'Garzón', 2.196, -75.628],
  ['CO', 'HUI', 'La Plata', 2.39, -75.892],
  ['CO', 'HUI', 'Tello', 3.068, -75.139],
  ['CO', 'NAR', 'Pasto', 1.214, -77.281, 'San Juan de Pasto'],
  ['CO', 'NAR', 'Ipiales', 0.83, -77.644],
  ['CO', 'NAR', 'Tumaco', 1.807, -78.765, 'San Andrés de Tumaco'],
  ['CO', 'NAR', 'Cumbal', 0.906, -77.791],
  ['CO', 'NAR', 'La Unión', 1.604, -77.131],
  ['CO', 'NSA', 'Cúcuta', 7.894, -72.508, 'San José de Cúcuta'],
  ['CO', 'NSA', 'Villa del Rosario', 7.834, -72.474],
  ['CO', 'NSA', 'Los Patios', 7.838, -72.504],
  ['CO', 'NSA', 'Ocaña', 8.237, -73.356],
  ['CO', 'NSA', 'Pamplona', 7.378, -72.648],
  ['CO', 'CAL', 'Manizales', 5.07, -75.514],
  ['CO', 'CAL', 'Villamaría', 5.045, -75.515],
  ['CO', 'CAL', 'Chinchiná', 4.983, -75.604],
  ['CO', 'CAL', 'La Dorada', 5.454, -74.664],
  ['CO', 'CES', 'Valledupar', 10.463, -73.253],
  ['CO', 'CES', 'Aguachica', 8.31, -73.616],
  ['CO', 'CES', 'Agustín Codazzi', 10.036, -73.236, 'Codazzi'],
  ['CO', 'CES', 'Bosconia', 9.976, -73.89],
  ['CO', 'CES', 'Curumaní', 9.199, -73.543],
  ['CO', 'CES', 'San Martín', 7.999, -73.512],
  ['CO', 'RIS', 'Pereira', 4.813, -75.696],
  ['CO', 'RIS', 'Dosquebradas', 4.839, -75.668],
  ['CO', 'RIS', 'Santa Rosa de Cabal', 4.868, -75.621],
  ['CO', 'RIS', 'La Virginia', 4.899, -75.882],
  ['CO', 'QUI', 'Armenia', 4.533, -75.681],
  ['CO', 'QUI', 'Calarcá', 4.519, -75.643],
  ['CO', 'QUI', 'Montenegro', 4.566, -75.751],
  ['CO', 'QUI', 'Quimbaya', 4.623, -75.763],
  ['CO', 'CAU', 'Popayán', 2.444, -76.614],
  ['CO', 'CAU', 'Santander de Quilichao', 3.009, -76.484],
  ['CO', 'CAU', 'Puerto Tejada', 3.231, -76.417],
  ['CO', 'SUC', 'Sincelejo', 9.304, -75.398],
  ['CO', 'SUC', 'Corozal', 9.318, -75.293],
  ['CO', 'BOY', 'Tunja', 5.535, -73.367],
  ['CO', 'BOY', 'Duitama', 5.827, -73.033],
  ['CO', 'BOY', 'Sogamoso', 5.714, -72.934],
  ['CO', 'BOY', 'Paipa', 5.78, -73.117],
  ['CO', 'BOY', 'Chiquinquirá', 5.617, -73.819],
  ['CO', 'BOY', 'Puerto Boyacá', 5.976, -74.589],
  ['CO', 'BOY', 'Soatá', 6.333, -72.683],
  ['CO', 'CAQ', 'Florencia', 1.614, -75.606],
  ['CO', 'LAG', 'Riohacha', 11.544, -72.907],
  ['CO', 'LAG', 'Maicao', 11.378, -72.239],
  ['CO', 'LAG', 'Uribia', 11.714, -72.266],
  ['CO', 'LAG', 'Manaure', 11.775, -72.444],
  ['CO', 'LAG', 'Fonseca', 10.887, -72.848],
  ['CO', 'LAG', 'San Juan del Cesar', 10.771, -73.003],
  ['CO', 'LAG', 'Villanueva', 10.605, -72.98],
  ['CO', 'CHO', 'Quibdó', 5.694, -76.661],
  ['CO', 'CAS', 'Yopal', 5.339, -72.395],
  ['CO', 'CAS', 'Aguazul', 5.173, -72.555],
  ['CO', 'CAS', 'Villanueva', 4.609, -72.928],
  ['CO', 'CAS', 'Pore', 5.729, -71.993],
  ['CO', 'ARA', 'Arauca', 7.084, -70.759],
  ['CO', 'ARA', 'Arauquita', 7.027, -71.428],
  ['CO', 'ARA', 'Saravena', 6.954, -71.876],
  ['CO', 'ARA', 'Tame', 6.461, -71.73],
  ['CO', 'PUT', 'Mocoa', 1.149, -76.647],
  ['CO', 'PUT', 'Puerto Asís', 0.505, -76.495],
  ['CO', 'PUT', 'Orito', 0.666, -76.873],
  ['CO', 'GUV', 'San José del Guaviare', 2.572, -72.645],
  ['CO', 'SAP', 'San Andrés', 12.584, -81.701],
  ['CO', 'AMA', 'Leticia', -4.215, -69.94],
  ['CO', 'VID', 'Puerto Carreño', 6.189, -67.486],
  ['CO', 'GUA', 'Inírida', 3.865, -67.924, 'Puerto Inírida'],
  ['CO', 'VAU', 'Mitú', 1.198, -70.173],

  // ── América ─────────────────────────────────────────────────────────────
  ['US', 'NY', 'New York', 40.713, -74.006, 'New York City'],
  ['US', 'CA', 'Los Angeles', 34.052, -118.244],
  ['US', 'CA', 'San Francisco', 37.775, -122.419],
  ['US', 'CA', 'San Jose', 37.338, -121.886],
  ['US', 'CA', 'San Diego', 32.716, -117.161],
  ['US', 'IL', 'Chicago', 41.878, -87.63],
  ['US', 'TX', 'Houston', 29.76, -95.37],
  ['US', 'TX', 'Dallas', 32.777, -96.797],
  ['US', 'TX', 'Fort Worth', 32.755, -97.331],
  ['US', 'TX', 'San Antonio', 29.424, -98.494],
  ['US', 'TX', 'Austin', 30.267, -97.743],
  ['US', 'FL', 'Miami', 25.762, -80.192],
  ['US', 'FL', 'Orlando', 28.538, -81.379],
  ['US', 'FL', 'Tampa', 27.951, -82.457],
  ['US', 'FL', 'Jacksonville', 30.332, -81.656],
  ['US', 'FL', 'Fort Lauderdale', 26.122, -80.137],
  ['US', 'GA', 'Atlanta', 33.749, -84.388],
  ['US', 'DC', 'Washington', 38.907, -77.037],
  ['US', 'VA', 'Ashburn', 39.044, -77.487],
  ['US', 'MA', 'Boston', 42.36, -71.059],
  ['US', 'PA', 'Philadelphia', 39.953, -75.165],
  ['US', 'NJ', 'Newark', 40.736, -74.172],
  ['US', 'NC', 'Charlotte', 35.227, -80.843],
  ['US', 'NC', 'Raleigh', 35.78, -78.639],
  ['US', 'NC', 'Forest City', 35.334, -81.865],
  ['US', 'SC', 'Moncks Corner', 33.196, -80.013],
  ['US', 'WA', 'Seattle', 47.606, -122.332],
  ['US', 'OR', 'Portland', 45.515, -122.679],
  ['US', 'OR', 'Boardman', 45.84, -119.701],
  ['US', 'OR', 'Prineville', 44.3, -120.834],
  ['US', 'AZ', 'Phoenix', 33.448, -112.074],
  ['US', 'NV', 'Las Vegas', 36.17, -115.14],
  ['US', 'CO', 'Denver', 39.739, -104.99],
  ['US', 'UT', 'Salt Lake City', 40.761, -111.891],
  ['US', 'IA', 'Council Bluffs', 41.262, -95.861],
  ['US', 'IA', 'Altoona', 41.644, -93.464],
  ['US', 'MO', 'Kansas City', 39.1, -94.579],
  ['US', 'MN', 'Minneapolis', 44.978, -93.265],
  ['US', 'MI', 'Detroit', 42.331, -83.046],
  ['US', 'OH', 'Columbus', 39.961, -82.999],
  ['US', 'TN', 'Nashville', 36.163, -86.781],
  ['CA', null, 'Toronto', 43.653, -79.383],
  ['CA', null, 'Montreal', 45.502, -73.567, 'Montréal'],
  ['CA', null, 'Vancouver', 49.283, -123.121],
  ['MX', null, 'Ciudad de México', 19.433, -99.133, 'Mexico City', 'Mexico'],
  ['MX', null, 'Guadalajara', 20.66, -103.35],
  ['MX', null, 'Monterrey', 25.686, -100.316],
  ['MX', null, 'Puebla', 19.041, -98.206],
  ['MX', null, 'Tijuana', 32.515, -117.038],
  ['MX', null, 'Cancún', 21.161, -86.851],
  ['MX', null, 'Querétaro', 20.588, -100.39, 'Santiago de Querétaro'],
  ['MX', null, 'Mérida', 20.967, -89.592],
  ['MX', null, 'León', 21.122, -101.682],
  ['GT', null, 'Ciudad de Guatemala', 14.634, -90.507, 'Guatemala City', 'Guatemala'],
  ['SV', null, 'San Salvador', 13.692, -89.218],
  ['HN', null, 'Tegucigalpa', 14.072, -87.192],
  ['NI', null, 'Managua', 12.115, -86.236],
  ['CR', null, 'San José', 9.928, -84.091],
  ['PA', null, 'Panamá', 8.983, -79.517, 'Panama City', 'Panama', 'Ciudad de Panamá'],
  ['CU', null, 'La Habana', 23.113, -82.366, 'Havana'],
  ['DO', null, 'Santo Domingo', 18.486, -69.931],
  ['PR', null, 'San Juan', 18.466, -66.106],
  ['VE', null, 'Caracas', 10.481, -66.904],
  ['VE', null, 'Maracaibo', 10.642, -71.612],
  ['VE', null, 'Valencia', 10.162, -68.008],
  ['VE', null, 'Barquisimeto', 10.067, -69.347],
  ['VE', null, 'San Cristóbal', 7.767, -72.225],
  ['EC', null, 'Quito', -0.18, -78.468],
  ['EC', null, 'Guayaquil', -2.17, -79.922],
  ['EC', null, 'Cuenca', -2.9, -79.005],
  ['PE', null, 'Lima', -12.046, -77.043],
  ['PE', null, 'Arequipa', -16.409, -71.537],
  ['BO', null, 'La Paz', -16.49, -68.119],
  ['BO', null, 'Santa Cruz de la Sierra', -17.784, -63.182, 'Santa Cruz'],
  ['CL', null, 'Santiago', -33.449, -70.669],
  ['AR', null, 'Buenos Aires', -34.604, -58.382],
  ['AR', null, 'Córdoba', -31.42, -64.188],
  ['UY', null, 'Montevideo', -34.901, -56.165],
  ['PY', null, 'Asunción', -25.264, -57.576],
  ['BR', null, 'São Paulo', -23.551, -46.633, 'Sao Paulo'],
  ['BR', null, 'Rio de Janeiro', -22.907, -43.173],
  ['BR', null, 'Brasília', -15.794, -47.882],
  ['BR', null, 'Fortaleza', -3.732, -38.527],

  // ── Europa ──────────────────────────────────────────────────────────────
  ['ES', null, 'Madrid', 40.417, -3.704],
  ['ES', null, 'Barcelona', 41.385, 2.173],
  ['ES', null, 'Valencia', 39.47, -0.376],
  ['ES', null, 'Sevilla', 37.389, -5.984, 'Seville'],
  ['ES', null, 'Málaga', 36.721, -4.421],
  ['ES', null, 'Bilbao', 43.263, -2.935],
  ['ES', null, 'Zaragoza', 41.649, -0.889],
  ['PT', null, 'Lisboa', 38.722, -9.139, 'Lisbon'],
  ['PT', null, 'Porto', 41.158, -8.629, 'Oporto'],
  ['GB', null, 'Londres', 51.507, -0.128, 'London'],
  ['GB', null, 'Manchester', 53.481, -2.243],
  ['IE', null, 'Dublín', 53.35, -6.26, 'Dublin'],
  ['IE', null, 'Clonee', 53.411, -6.444],
  ['FR', null, 'París', 48.857, 2.352, 'Paris'],
  ['FR', null, 'Lyon', 45.764, 4.836],
  ['FR', null, 'Marsella', 43.296, 5.37, 'Marseille'],
  ['FR', null, 'Lauterbourg', 48.975, 8.178],
  ['DE', null, 'Berlín', 52.52, 13.405, 'Berlin'],
  ['DE', null, 'Fráncfort', 50.11, 8.682, 'Frankfurt', 'Frankfurt am Main'],
  ['DE', null, 'Múnich', 48.135, 11.582, 'Munich', 'München'],
  ['DE', null, 'Hamburgo', 53.551, 9.994, 'Hamburg'],
  ['NL', null, 'Ámsterdam', 52.368, 4.904, 'Amsterdam'],
  ['BE', null, 'Bruselas', 50.85, 4.352, 'Brussels', 'Bruxelles'],
  ['IT', null, 'Roma', 41.903, 12.496, 'Rome'],
  ['IT', null, 'Milán', 45.464, 9.19, 'Milan', 'Milano'],
  ['CH', null, 'Zúrich', 47.377, 8.542, 'Zurich'],
  ['AT', null, 'Viena', 48.208, 16.374, 'Vienna', 'Wien'],
  ['PL', null, 'Varsovia', 52.23, 21.012, 'Warsaw'],
  ['SE', null, 'Estocolmo', 59.329, 18.069, 'Stockholm'],
  ['SE', null, 'Luleå', 65.584, 22.155],
  ['NO', null, 'Oslo', 59.914, 10.752],
  ['DK', null, 'Copenhague', 55.676, 12.568, 'Copenhagen'],
  ['FI', null, 'Helsinki', 60.17, 24.938],
  ['RU', null, 'Moscú', 55.756, 37.617, 'Moscow'],
  ['TR', null, 'Estambul', 41.008, 28.978, 'Istanbul'],

  // ── Asia, África y Oceanía ──────────────────────────────────────────────
  ['IL', null, 'Tel Aviv', 32.085, 34.782],
  ['AE', null, 'Dubái', 25.205, 55.271, 'Dubai'],
  ['IN', null, 'Bombay', 19.076, 72.878, 'Mumbai'],
  ['IN', null, 'Bangalore', 12.972, 77.595, 'Bengaluru'],
  ['IN', null, 'Nueva Delhi', 28.614, 77.209, 'New Delhi', 'Delhi'],
  ['SG', null, 'Singapur', 1.352, 103.82, 'Singapore'],
  ['HK', null, 'Hong Kong', 22.32, 114.169],
  ['CN', null, 'Pekín', 39.904, 116.407, 'Beijing'],
  ['CN', null, 'Shanghái', 31.23, 121.474, 'Shanghai'],
  ['KR', null, 'Seúl', 37.567, 126.978, 'Seoul'],
  ['JP', null, 'Tokio', 35.676, 139.65, 'Tokyo'],
  ['AU', null, 'Sídney', -33.869, 151.209, 'Sydney'],
  ['AU', null, 'Melbourne', -37.814, 144.963],
  ['ZA', null, 'Johannesburgo', -26.204, 28.047, 'Johannesburg'],
];

export interface CiudadCatalogo {
  pais: string;
  region: string | null;
  nombre: string;
  lat: number;
  lon: number;
}

/** «Medellín » → «medellin»: minúsculas, sin tildes ni signos, espacios simples. */
export function normalizarCiudad(nombre: string): string {
  return nombre
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const conRegion = new Map<string, CiudadCatalogo>();
const sinRegion = new Map<string, CiudadCatalogo[]>();

for (const [pais, region, nombre, lat, lon, ...alias] of FILAS) {
  const c: CiudadCatalogo = { pais, region, nombre, lat, lon };
  for (const n of [nombre, ...alias]) {
    const k = normalizarCiudad(n);
    if (region) conRegion.set(`${pais}|${region}|${k}`, c);
    const previos = sinRegion.get(`${pais}|${k}`) ?? [];
    if (!previos.includes(c)) previos.push(c);
    sinRegion.set(`${pais}|${k}`, previos);
  }
}

/** Cantidad de ciudades del catálogo (para pruebas). */
export const TOTAL_CIUDADES_CATALOGO = FILAS.length;

/**
 * Centro de una ciudad del catálogo, o `null` si no está (sin punto).
 * Con región, se busca primero la exacta. Sin coincidencia exacta, por nombre
 * en el país solo si no hay dos ciudades con ese nombre (los homónimos de
 * Colombia sin región no llevan punto: mejor sin punto que en otro sitio).
 */
export function coordenadaCiudad(pais: string | null | undefined, region: string | null | undefined, ciudad: string | null | undefined): CiudadCatalogo | null {
  if (!pais || !ciudad) return null;
  const p = pais.trim().toUpperCase();
  const k = normalizarCiudad(ciudad);
  if (!k) return null;
  const r = (region ?? '').trim().toUpperCase();
  if (r) {
    const exacta = conRegion.get(`${p}|${r}|${k}`);
    if (exacta) return exacta;
  }
  const candidatas = sinRegion.get(`${p}|${k}`) ?? [];
  if (candidatas.length !== 1) return null;
  const unica = candidatas[0];
  // Con región conocida que no coincide (otra ciudad homónima fuera del catálogo): sin punto.
  if (r && unica.region && unica.region !== r) return null;
  return unica;
}
