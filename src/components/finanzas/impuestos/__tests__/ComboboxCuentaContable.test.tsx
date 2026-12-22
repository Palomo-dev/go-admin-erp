/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComboboxCuentaContable } from '../ComboboxCuentaContable';
import {
  PREFIJOS_CUENTA,
  filtrarCuentas,
  ordenarCuentasPorPrefijos,
  sugerirCuentaDetalle,
  type CuentaOpcion,
} from '../comboboxCuentaLogica';

const CUENTAS_PASIVO: CuentaOpcion[] = [
  { codigo: '22050501', nombre: 'Proveedores nacionales' },
  { codigo: '24080501', nombre: 'IVA generado 19 %' },
  { codigo: '24081001', nombre: 'IVA descontable compras 19 %' },
  { codigo: '24950501', nombre: 'Impoconsumo restaurantes 8 %' },
  { codigo: '23652510', nombre: 'Retefuente servicios declarantes 4 %' },
  { codigo: '23657501', nombre: 'Autorretención renta general' },
  { codigo: '23663501', nombre: 'Autorretención renta 0.55 %' },
  { codigo: '23670505', nombre: 'ReteIVA compras 15 %' },
  { codigo: '23680505', nombre: 'ReteICA servicios municipales' },
];

const CUENTAS_ACTIVO: CuentaOpcion[] = [
  { codigo: '11050501', nombre: 'Caja general' },
  { codigo: '13050501', nombre: 'Clientes nacionales' },
  { codigo: '13551501', nombre: 'Anticipo retención en la fuente' },
  { codigo: '13551901', nombre: 'Autorretención especial renta 13551901' },
  { codigo: '13553501', nombre: 'Autorretención especial renta 13553501' },
  { codigo: '13559501', nombre: 'Autorretención especial renta a favor (Art. 114-1 E.T.)' },
];

describe('comboboxCuentaLogica: priorización de prefijos y búsqueda', () => {
  test('retenciones en compras prioriza 2365/2366/2367/2368 sin excluir otras cuentas de pasivo', () => {
    const ordenadas = ordenarCuentasPorPrefijos(CUENTAS_PASIVO, PREFIJOS_CUENTA.retencionCompras);
    expect(ordenadas.slice(0, 5).map((c) => c.codigo)).toEqual([
      '23652510',
      '23657501',
      '23663501',
      '23670505',
      '23680505',
    ]);
    // No excluye otras cuentas activas de detalle de pasivo
    expect(ordenadas.map((c) => c.codigo)).toContain('22050501');
    expect(ordenadas).toHaveLength(CUENTAS_PASIVO.length);
  });

  test('IVA ventas prioriza 240805 y IVA compras prioriza 240810', () => {
    const ventas = ordenarCuentasPorPrefijos(CUENTAS_PASIVO, PREFIJOS_CUENTA.ivaVentas);
    const compras = ordenarCuentasPorPrefijos(CUENTAS_PASIVO, PREFIJOS_CUENTA.ivaCompras);
    expect(ventas[0].codigo).toBe('24080501');
    expect(compras[0].codigo).toBe('24081001');
  });

  test('INC prioriza 2495 antes que 2408 y resto de pasivo', () => {
    const inc = ordenarCuentasPorPrefijos(CUENTAS_PASIVO, PREFIJOS_CUENTA.inc);
    expect(inc[0].codigo).toBe('24950501');
  });

  test('retenciones en ventas y contrapartida de autorretención priorizan 1355 sin excluir otros activos', () => {
    const ventas = ordenarCuentasPorPrefijos(CUENTAS_ACTIVO, PREFIJOS_CUENTA.autorretencionDebito);
    expect(ventas.slice(0, 4).map((c) => c.codigo)).toEqual([
      '13551501',
      '13551901',
      '13553501',
      '13559501',
    ]);
    expect(ventas.map((c) => c.codigo)).toContain('11050501');
  });

  test('filtrarCuentas busca por código y por nombre sin distinguir tildes ni mayúsculas', () => {
    expect(filtrarCuentas(CUENTAS_PASIVO, '23663501').map((c) => c.codigo)).toEqual(['23663501']);
    expect(filtrarCuentas(CUENTAS_PASIVO, 'autorretencion').map((c) => c.codigo)).toEqual(['23657501', '23663501']);
    expect(filtrarCuentas(CUENTAS_ACTIVO, '135535').map((c) => c.codigo)).toEqual(['13553501']);
  });

  test('sugerirCuentaDetalle devuelve una cuenta real de detalle', () => {
    expect(sugerirCuentaDetalle(CUENTAS_PASIVO, PREFIJOS_CUENTA.inc)).toBe('24950501');
    expect(sugerirCuentaDetalle([], PREFIJOS_CUENTA.inc)).toBeNull();
  });
});

describe('ComboboxCuentaContable (componente)', () => {
  test('muestra cuenta inválida/título explícitamente sin borrarla en silencio', () => {
    render(
      <ComboboxCuentaContable
        valor=""
        cuentaInvalida="2365"
        cuentas={CUENTAS_PASIVO}
        prefijosPrioritarios={PREFIJOS_CUENTA.retencionCompras}
        onCambiar={jest.fn()}
      />,
    );
    const trigger = screen.getByRole('combobox');
    expect(trigger.textContent).toContain('2365');
    expect(trigger.textContent).toContain('Requiere cuenta de detalle');
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
  });

  test('permite buscar por código o nombre y seleccionar cualquier auxiliar 1355xx para autorretención débito', () => {
    const onCambiar = jest.fn();
    render(
      <ComboboxCuentaContable
        valor=""
        cuentas={CUENTAS_ACTIVO}
        prefijosPrioritarios={PREFIJOS_CUENTA.autorretencionDebito}
        onCambiar={onCambiar}
      />,
    );

    fireEvent.click(screen.getByRole('combobox'));
    const input = screen.getByRole('searchbox');

    for (const codigo of ['13553501', '13559501', '13551901']) {
      fireEvent.change(input, { target: { value: codigo } });
      const opcion = screen.getByRole('option', { name: new RegExp(codigo) });
      fireEvent.click(opcion);
      expect(onCambiar).toHaveBeenLastCalledWith(codigo);
      // Reabrir para la siguiente verificación
      fireEvent.click(screen.getByRole('combobox'));
    }
  });

  test('permite seleccionar auxiliares pasivos 23663501 o 23657501 para autorretención crédito', () => {
    const onCambiar = jest.fn();
    render(
      <ComboboxCuentaContable
        valor=""
        cuentas={CUENTAS_PASIVO}
        prefijosPrioritarios={PREFIJOS_CUENTA.autorretencionCredito}
        onCambiar={onCambiar}
      />,
    );

    for (const codigo of ['23663501', '23657501']) {
      fireEvent.click(screen.getByRole('combobox'));
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: codigo } });
      fireEvent.click(screen.getByRole('option', { name: new RegExp(codigo) }));
      expect(onCambiar).toHaveBeenLastCalledWith(codigo);
    }
  });
});
