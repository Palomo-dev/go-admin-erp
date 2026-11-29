/** @jest-environment jsdom */
/**
 * Hoja «Asignar domiciliario»: campo opcional «Fecha estimada de entrega» (t574u, 2026-11-28).
 * - Arranca con la cuenta desde hoy (vista previa del servidor con los tiempos de Configuración).
 * - Sin tocarlo, cada envío va a la RPC con su propia fecha calculada (`p_fecha_estimada`), no manual.
 * - Cambiado a mano, esa fecha va a todos los envíos de la ruta y queda marcada como manual.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import es from '../../../../../messages/es.json';

jest.mock('@/lib/supabase/config', () => ({ supabase: {} }));
jest.mock('@/lib/hooks/useOrgCurrency', () => ({ useMonedaOrganizacion: () => ({ code: 'COP', formatear: (v: number) => `$ ${v}` }) }));
jest.mock('@/lib/context/OrganizationTimezoneContext', () => ({
  useFormatDate: () => ({ formatTime: () => '1:00 p. m.', getToday: () => '2026-12-10', timezone: 'America/Bogota' }),
}));
// El selector de fecha del kit abre un calendario; aquí basta un input con el mismo contrato.
jest.mock('@/components/kit', () => {
  const real = jest.requireActual('@/components/kit');
  return {
    ...real,
    CampoFecha: ({ id, valor, onValorChange }: { id?: string; valor: string; onValorChange: (v: string) => void }) => (
      <input id={id} data-testid="campo-fecha" value={valor} onChange={(e) => onValorChange(e.target.value)} />
    ),
  };
});
const previa = jest.fn(async (ids: readonly string[]): Promise<Record<string, string | null>> => (ids.length ? { a: '2026-12-25', b: '2026-12-24' } : {}));
jest.mock('@/lib/logistica/fechaEstimadaApi', () => ({
  ...jest.requireActual('@/lib/logistica/fechaEstimadaApi'),
  previaFechasEstimadas: (ids: readonly string[]) => previa(ids),
}));

const asignar = jest.fn(async () => ({}));
jest.mock('@/lib/services/deliveryIntegrationService', () => {
  class EnvioError extends Error {}
  return {
    EnvioError,
    AsignacionNoPasoError: class extends EnvioError {},
    deliveryIntegrationService: {
      revisarAsignacion: jest.fn(async () => ({
        fecha: '2026-12-10', tipoPersona: 'motorcycle', requiereVehiculo: false, vehiculo: null, sinVehiculo: null, peso: null, volumen: null,
        bloqueos: [], avisos: [], bloqueoActivo: false, hayAutorizadorConPin: false, bloquea: false, admiteExcepcion: false, origen: 'ninguno', vehiculoOcupado: false,
      })),
      getAutorizadoresAsignacion: jest.fn(async () => []),
      getAvailableDrivers: jest.fn(async () => [{ id: 'd1', full_name: 'Luisa Martínez', phone: '300', is_active: true, vehicle_type: 'motorcycle', metadata: {} }]),
      getAvailableVehicles: jest.fn(async () => []),
      assignVehicleAndDriver: (...a: unknown[]) => asignar(...(a as [])),
    },
  };
});
jest.mock('@/lib/services/logistica/despachoService', () => ({ enviosDeDomiciliarios: jest.fn(async () => []) }));

import { HojaAsignarDomiciliario } from '../HojaAsignarDomiciliario';
import type { FilaDespacho } from '@/lib/logistica/despacho';

beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true, media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
beforeEach(() => asignar.mockClear());

const envio = (p: Partial<FilaDespacho>): FilaDespacho => ({
  id: 'e1', numero: 'DEL-WO-1', status: 'pending', modo: 'own', branchId: 1, canal: 'web', pedido: 'WO-1', pedidoWebId: 'w1',
  creado: '2026-11-30T15:00:00Z', cliente: 'Ana', telefono: null, direccion: 'Cra 45 #12-30', ciudad: 'Bogotá', barrio: 'Chapinero',
  instrucciones: null, promesa: '2026-12-04T18:00:00Z', fechaEsperada: null, valor: 128900, moneda: null, contraentrega: 0, codStatus: null,
  pagado: true, domiciliarioId: null, domiciliario: null, vehiculoId: null, asignado: null, intentosFallidos: 0, motivoNovedad: null,
  codigoRequerido: false, ...p,
});

async function abrir() {
  const errores: string[] = [];
  render(
    <NextIntlClientProvider locale="es" messages={es as unknown as Record<string, never>} onError={(e) => errores.push(e.message)}>
      <HojaAsignarDomiciliario abierto onAbiertoChange={() => undefined} organizationId={7} envios={[envio({ id: 'a', numero: 'A' }), envio({ id: 'b', numero: 'B' })]} onAsignado={() => undefined} />
    </NextIntlClientProvider>,
  );
  await screen.findByText('Luisa Martínez');
  fireEvent.click(screen.getByRole('radio', { name: /Luisa Martínez/ }));
  const campo = (await screen.findByTestId('campo-fecha')) as HTMLInputElement;
  await waitFor(() => expect(campo.value).toBe('2026-12-25'));
  const boton = screen.getByRole('button', { name: 'Asignar 2 envíos' }) as HTMLButtonElement;
  await waitFor(() => expect(boton.disabled).toBe(false));
  return { campo, boton, errores };
}

describe('«Fecha estimada de entrega» en la hoja Asignar', () => {
  test('precargada con la cuenta (la más lejana); sin tocarla, cada envío lleva la suya y no es manual', async () => {
    const { boton, errores } = await abrir();
    expect(screen.getByText('Fecha estimada de entrega')).toBeTruthy();
    fireEvent.click(boton);
    await waitFor(() => expect(asignar).toHaveBeenCalledTimes(2));
    const porEnvio = Object.fromEntries(asignar.mock.calls.map((c) => [(c as unknown[])[0], c as unknown[]]));
    expect(porEnvio.a[3]).toBe('2026-12-25');
    expect(porEnvio.b[3]).toBe('2026-12-24');
    expect((porEnvio.a[4] as { fechaManual: boolean }).fechaManual).toBe(false);
    expect(errores).toEqual([]);
  });

  test('editada a mano: esa fecha para toda la ruta, marcada como manual', async () => {
    const { campo, boton } = await abrir();
    fireEvent.change(campo, { target: { value: '2026-12-15' } });
    expect(await screen.findByText(/Esta fecha queda en los envíos de la ruta/)).toBeTruthy();
    fireEvent.click(boton);
    await waitFor(() => expect(asignar).toHaveBeenCalledTimes(2));
    for (const c of asignar.mock.calls as unknown[][]) {
      expect(c[3]).toBe('2026-12-15');
      expect((c[4] as { fechaManual: boolean }).fechaManual).toBe(true);
    }
  });
});
