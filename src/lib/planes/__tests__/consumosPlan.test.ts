import { listaNumeros, medidorFacturas, planSinFacturas, usosDeCapacidades, type CupoFacturasVista } from '../consumosPlan';

const cupo = (over: Partial<CupoFacturasVista> = {}): CupoFacturasVista => ({
  aplica: true,
  ilimitado: false,
  planMensual: 0,
  usadasMesPlan: 0,
  planRestante: 0,
  paquetesRestante: 0,
  totalRestante: 0,
  firmaVigente: false,
  paquetesVencen: null,
  firmaVence: null,
  ...over,
});

describe('SG-38 · consumos del plan', () => {
  it('Mis números: Activo, Inactivo y «Comprado · pendiente de asignar»', () => {
    const lista = listaNumeros({
      filas: [
        { id: 'a', e164: '+573001112233', label: 'Ventas', capabilities: { voice: true, sms: true }, assigned_user_id: 'u1', is_active: true },
        { id: 'b', e164: '+573004445566', capabilities: null, assigned_user_id: null, is_active: false },
      ],
      nombres: { u1: 'Ana Gómez' },
      telefonoComm: null,
      whatsappComm: null,
      comprados: 2,
    });
    expect(lista.map((n) => n.estado)).toEqual(['activo', 'inactivo', 'pendienteAsignar']);
    expect(lista[0]).toMatchObject({ numero: '+573001112233', asignadoA: 'Ana Gómez', usos: ['llamadas', 'sms'] });
    expect(lista[2].numero).toBeNull();
  });

  it('suma el número de comm_settings sin duplicarlo y marca WhatsApp', () => {
    const lista = listaNumeros({
      filas: [{ id: 'a', e164: '+573001112233', capabilities: { voice: true }, is_active: true }],
      nombres: {},
      telefonoComm: '+57 300 111 2233',
      whatsappComm: '+573009998877',
      comprados: 0,
    });
    expect(lista).toHaveLength(2);
    expect(lista[1]).toMatchObject({ id: 'comm:whatsapp_number', usos: ['whatsapp'], estado: 'activo' });
  });

  it('sin capacidades conocidas el número sirve para llamadas', () => {
    expect(usosDeCapacidades(undefined)).toEqual(['llamadas']);
    expect(usosDeCapacidades({ whatsapp: true })).toEqual(['whatsapp']);
  });

  it('facturas: Esencial (tope 0) dice que el plan no incluye facturas; Ultimate sin tope', () => {
    expect(planSinFacturas(cupo())).toBe(true);
    expect(planSinFacturas(cupo({ paquetesRestante: 100 }))).toBe(true);
    expect(medidorFacturas(cupo({ paquetesRestante: 100, usadasMesPlan: 0 }))).toEqual({ actual: 0, maximo: 100 });
    expect(planSinFacturas(cupo({ aplica: false, ilimitado: true, planMensual: null }))).toBe(false);
    expect(medidorFacturas(cupo({ ilimitado: true, planMensual: null, usadasMesPlan: 7 }))).toEqual({ actual: 7, maximo: null });
  });
});
