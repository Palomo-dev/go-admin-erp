/** @jest-environment jsdom */
/** «Verificar pago» (Figma 3371:352724, 09 y 10) con los textos reales. Datos ficticios. */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import es from '../../../../../../../../messages/es.json';
import type { RespuestaPagosLink } from '@/lib/pagos/pagoLinkMercadoPago';
import type { WebOrder } from '@/lib/services/webOrdersService';

jest.mock('@/lib/hooks/useOrganization', () => ({ getOrganizationId: () => 7 }));
jest.mock('@/lib/hooks/useOrgCurrency', () => ({ useMonedaOrganizacion: () => ({ formatear: (n: number) => `$ ${n}` }) }));
jest.mock('@/lib/context/OrganizationTimezoneContext', () => ({ useFormatDate: () => ({ formatDateTime: () => '23 dic, 17:24' }) }));

import { VerificarPagoLinkDialog } from '../VerificarPagoLinkDialog';

const pago = (operacion: string, monto: number, calce: string, usadoEn: string | null = null) => ({ operacion, monto, calce, usadoEn, fecha: '2026-12-23T22:24:00Z', medio: 'pse' });
const datos = (p: Partial<RespuestaPagosLink> = {}): RespuestaPagosLink => ({ total: 50000, abonado: 0, saldo: 50000, conToken: true, sinRespuesta: false, pagos: [], ...p });
const onVerificar = jest.fn();
const onAbierto = jest.fn();

function abrir(respuesta: RespuestaPagosLink, ...siguientes: RespuestaPagosLink[]) {
  const cola = [respuesta, ...siguientes];
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => cola.shift() })) as never;
  const errores: string[] = [];
  render(
    <NextIntlClientProvider locale="es" messages={es as never} timeZone="America/Bogota" onError={(e) => errores.push(e.message)}>
      <VerificarPagoLinkDialog order={{ id: 'o-1', order_number: 'WO-1', branch_id: 1 } as WebOrder} abierto onAbiertoChange={onAbierto} cargando={false} onVerificar={onVerificar} />
    </NextIntlClientProvider>,
  );
  return errores;
}
beforeEach(() => {
  jest.clearAllMocks();
  onVerificar.mockResolvedValue({ ok: true });
});

it('propone el único exacto; el usado no se puede elegir; confirma con aviso', async () => {
  const errores = abrir(datos({ pagos: [pago('100000001', 50000, 'exacto'), pago('100000002', 50000, 'usado', 'WO-9')] as never }));
  expect((await screen.findByRole('radio', { name: /Valor exacto/ })).getAttribute('aria-checked')).toBe('true');
  expect((screen.getByRole('radio', { name: /Ya usado en WO-9/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar pago' }));
  await waitFor(() => expect(onVerificar).toHaveBeenCalledWith({ operacion: '100000001', monto: 50000, origen: 'busqueda' }, true));
  await waitFor(() => expect(onAbierto).toHaveBeenCalledWith(false));
  expect(errores).toEqual([]);
});

it('con dos exactos decide la persona; uno corto se registra como abono y sin aviso', async () => {
  abrir(datos({ pagos: [pago('100000001', 50000, 'exacto'), pago('100000002', 50000, 'exacto'), pago('100000003', 20000, 'falta')] as never }));
  await screen.findAllByRole('radio');
  expect((screen.getByRole('button', { name: 'Confirmar pago' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('radio', { name: /Faltan \$ 30000/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Registrar abono' }));
  await waitFor(() => expect(onVerificar).toHaveBeenCalledWith({ operacion: '100000003', monto: 20000, origen: 'busqueda' }, false));
});

it('sin Access Token: número y valor a mano', async () => {
  abrir(datos({ conToken: false }));
  fireEvent.change(await screen.findByLabelText(/Número de operación/), { target: { value: '100 000 004' } });
  expect((screen.getByRole('button', { name: 'Confirmar pago' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText(/Valor recibido/), { target: { value: '50000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar pago' }));
  await waitFor(() => expect(onVerificar).toHaveBeenCalledWith({ operacion: '100000004', monto: 50000, origen: 'manual' }, true));
});

it('buscar por número lo agrega y lo elige; si ya se usó, muestra el pedido', async () => {
  onVerificar.mockResolvedValue({ ok: false, codigo: 'OPERACION_YA_USADA', pedido: 'WO-9' });
  abrir(datos(), datos({ pagos: [pago('100000005', 50000, 'exacto')] as never }));
  fireEvent.change(await screen.findByLabelText(/Escribe el número de operación/), { target: { value: '100000005' } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  expect((await screen.findByRole('radio', { name: /Valor exacto/ })).getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar pago' }));
  expect(await screen.findByText('Ese pago ya se usó en el pedido WO-9.')).toBeTruthy();
  expect(onAbierto).not.toHaveBeenCalled();
});
