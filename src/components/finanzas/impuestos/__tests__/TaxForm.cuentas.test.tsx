/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderConIdioma, simularAncho } from '@/test-utils/renderConIdioma';
import TaxForm from '../TaxForm';
import type { RetencionConfigurada } from '@/lib/services/compras/retenciones';

const mockToast = jest.fn();
const mockConfigurarRetencion = jest.fn();
const mockVincularCuentaImpuesto = jest.fn();
const mockRpc = jest.fn();
let mockMappingRows: Array<Record<string, unknown>> = [];

const PASIVO = [
  { codigo: '2365', nombre: 'Retención en la fuente', parent_code: '23' },
  { codigo: '236525', nombre: 'Servicios', parent_code: '2365' },
  { codigo: '23652510', nombre: 'Retefuente servicios declarantes 4 %', parent_code: '236525' },
  { codigo: '23657501', nombre: 'Autorretención renta 2365', parent_code: '2365' },
  { codigo: '2366', nombre: 'Autorretención en renta', parent_code: '23' },
  { codigo: '236635', nombre: 'Autorretención ventas mercancías', parent_code: '2366' },
  { codigo: '23663501', nombre: 'Autorretención Renta 0.55 %', parent_code: '236635' },
  { codigo: '23670505', nombre: 'ReteIVA compras 15 %', parent_code: '2367' },
  { codigo: '23680505', nombre: 'ReteICA servicios', parent_code: '2368' },
  { codigo: '2408', nombre: 'IVA por pagar', parent_code: '24' },
  { codigo: '240805', nombre: 'IVA generado', parent_code: '2408' },
  { codigo: '24080501', nombre: 'IVA generado 19 %', parent_code: '240805' },
  { codigo: '240810', nombre: 'IVA descontable', parent_code: '2408' },
  { codigo: '24081001', nombre: 'IVA descontable compras 19 %', parent_code: '240810' },
  { codigo: '2495', nombre: 'Impoconsumo', parent_code: '24' },
  { codigo: '24950501', nombre: 'INC restaurantes 8 %', parent_code: '2495' },
];

const ACTIVO = [
  { codigo: '1355', nombre: 'Anticipo de impuestos', parent_code: '13' },
  { codigo: '13551501', nombre: 'Retención en la fuente a favor', parent_code: '1355' },
  { codigo: '13551901', nombre: 'Autorretención especial renta 13551901', parent_code: '1355' },
  { codigo: '13553501', nombre: 'Autorretención especial renta 13553501', parent_code: '1355' },
  { codigo: '13559501', nombre: 'Autorretención especial renta a favor (Art. 114-1 E.T.)', parent_code: '1355' },
];

jest.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: (...args: unknown[]) => mockToast(...args) }),
}));

jest.mock('@/lib/services/compras/retenciones', () => {
  const real = jest.requireActual('@/lib/services/compras/retenciones');
  return {
    ...real,
    cuentasDePasivo: jest.fn(() => Promise.resolve(PASIVO)),
    cuentasDeActivo: jest.fn(() => Promise.resolve(ACTIVO)),
    configurarRetencion: (...args: unknown[]) => mockConfigurarRetencion(...args),
    vincularCuentaImpuesto: (...args: unknown[]) => mockVincularCuentaImpuesto(...args),
  };
});

jest.mock('@/lib/supabase/config', () => ({
  supabase: {
    rpc: (nombre: string, args: unknown) => {
      mockRpc(nombre, args);
      if (nombre === 'get_tax_templates_by_organization_country') {
        return Promise.resolve({
          data: [
            { id: 1, country: 'COL', code: 'IVA_19', name: 'IVA 19 %', rate: 19, description: null, kind: 'tax' },
            { id: 3, country: 'COL', code: 'INC_8', name: 'INC 8 %', rate: 8, description: null, kind: 'tax' },
            { id: 10, country: 'COL', code: 'RETEIVA_15', name: 'ReteIVA 15 %', rate: 15, description: null, kind: 'withholding' },
          ],
          error: null,
        });
      }
      if (nombre === 'manage_organization_tax') {
        return Promise.resolve({ data: { success: true, id: 'tax-saved-1', message: 'Guardado' }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
    from: (tabla: string) => {
      const cadena = {
        select: () => cadena,
        eq: () => cadena,
        order: () => cadena,
        or: () => cadena,
        then: (ok: (v: unknown) => unknown) => {
          if (tabla === 'tax_account_mapping') return ok({ data: mockMappingRows, error: null });
          return ok({ data: [], error: null });
        },
      };
      return cadena;
    },
  },
}));

beforeEach(() => {
  simularAncho(1440);
  mockToast.mockClear();
  mockConfigurarRetencion.mockReset().mockResolvedValue(undefined);
  mockVincularCuentaImpuesto.mockReset().mockResolvedValue(undefined);
  mockRpc.mockClear();
  mockMappingRows = [];
});

describe('TaxForm — cuentas contables, doble cuenta IVA, INC y Autorretención', () => {
  test('retención con cuenta de título (2365) la muestra explícitamente sin borrarla a «Automática» y exige cuenta de detalle', async () => {
    const retencionTitulo: RetencionConfigurada = {
      id: 'ret-1',
      nombre: 'Retención servicios 4 %',
      tarifa: 4,
      activo: true,
      descripcion: null,
      plantillaId: null,
      codigo: null,
      clase: 'retefuente',
      baseMinimaUvt: 4,
      cuenta: '2365',
      cuentaGuardada: '2365',
      cuentaNombre: 'Retención en la fuente',
      cuentaPropia: true,
      cuentaExiste: true,
      cuentaEsMovimiento: false,
      baseCalculo: 'subtotal',
      esAutorretencion: false,
    };

    renderConIdioma(
      <TaxForm
        open
        onClose={jest.fn()}
        tax={{
          id: 'ret-1',
          organization_id: 10,
          template_id: null,
          name: 'Retención servicios 4 %',
          rate: 4,
          description: null,
          is_default: false,
          is_active: true,
        }}
        editMode
        organizationId={10}
        clase="withholding"
        retencion={retencionTitulo}
      />,
    );

    // Muestra explícitamente 2365 con error, nunca la opción peligrosa «Automática según el tipo (2365 / 2367 / 2368)»
    expect(await screen.findByText(/La cuenta 2365 no está en el plan o es de título/i)).toBeTruthy();
    expect(screen.queryByText(/Automática según el tipo/i)).toBeNull();

    // El botón Guardar cambios queda deshabilitado mientras no se elija cuenta de detalle
    const guardar = screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
    expect(guardar.disabled).toBe(true);

    // Elegir auxiliar de detalle 23652510 habilita el guardado y guarda con configurarRetencion
    const comboboxes = screen.getAllByRole('combobox');
    fireEvent.click(comboboxes[0]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '23652510' } });
    fireEvent.click(screen.getByRole('option', { name: /23652510/ }));

    await waitFor(() => expect(guardar.disabled).toBe(false));
    fireEvent.click(guardar);

    await waitFor(() => {
      expect(mockConfigurarRetencion).toHaveBeenCalledWith(
        10,
        'tax-saved-1',
        expect.objectContaining({
          cuenta: '23652510',
          baseMinimaUvt: 4,
          baseCalculo: 'subtotal',
          esAutorretencion: false,
        }),
      );
    });
  });

  test('IVA permite configurar doble cuenta de detalle: generado en ventas (24080501) y descontable en compras (24081001)', async () => {
    mockMappingRows = [
      { organization_tax_id: 'iva-19', account_code: '24080501', purchase_account_code: '24081001' },
    ];

    renderConIdioma(
      <TaxForm
        open
        onClose={jest.fn()}
        tax={{
          id: 'iva-19',
          organization_id: 10,
          template_id: 1,
          name: 'IVA 19 %',
          rate: 19,
          description: null,
          is_default: false,
          is_active: true,
        }}
        editMode
        organizationId={10}
        clase="tax"
      />,
    );

    expect(await screen.findByText(/Cuenta IVA generado en ventas/i)).toBeTruthy();
    expect(screen.getByText(/Cuenta IVA descontable en compras/i)).toBeTruthy();

    // Sin cambios del usuario, «Guardar cambios» sigue deshabilitado aunque el formulario sea válido.
    await screen.findByText('24080501');
    const guardar = screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByText('24081001')).toBeTruthy());
    expect(guardar.disabled).toBe(true);

    // Cambiar la descripción es un cambio real y habilita el guardado.
    fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'IVA general' } });
    await waitFor(() => expect(guardar.disabled).toBe(false));

    fireEvent.click(screen.getByRole('button', { name: 'Guardar cambios' }));

    await waitFor(() => {
      expect(mockVincularCuentaImpuesto).toHaveBeenCalledWith(10, 'tax-saved-1', '24080501', {
        cuentaCompras: '24081001',
        cuentaDevolucionVentas: null,
        cuentaGastosServicios: null,
        cuentaDevolucionCompras: null,
      });
    });
  });

  test('INC habilita selector combobox de cuenta contable (24950501) y vincula la cuenta', async () => {
    mockMappingRows = [{ organization_tax_id: 'inc-8', account_code: '24950501' }];

    renderConIdioma(
      <TaxForm
        open
        onClose={jest.fn()}
        tax={{
          id: 'inc-8',
          organization_id: 10,
          template_id: 3,
          name: 'INC 8 %',
          rate: 8,
          description: null,
          is_default: false,
          is_active: true,
        }}
        editMode
        organizationId={10}
        clase="tax"
      />,
    );

    expect(await screen.findByText(/Cuenta contable de INC/i)).toBeTruthy();
    expect(await screen.findByText('24950501')).toBeTruthy();
    const guardar = screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
    expect(guardar.disabled).toBe(true);
    fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: 'INC restaurantes' } });
    await waitFor(() => expect(guardar.disabled).toBe(false));
    fireEvent.click(guardar);

    await waitFor(() => {
      expect(mockVincularCuentaImpuesto).toHaveBeenCalledWith(10, 'tax-saved-1', '24950501', undefined);
    });
  });

  test('Autorretención en Renta (Art. 114-1 E.T.) acepta cualquier auxiliar 1355xx (13553501 / 13559501 / 13551901) contra 23663501 o 23657501', async () => {
    const autorret: RetencionConfigurada = {
      id: 'auto-1',
      nombre: 'Autorretención Renta 0.55 %',
      tarifa: 0.55,
      activo: true,
      descripcion: null,
      plantillaId: null,
      codigo: null,
      clase: 'retefuente',
      baseMinimaUvt: null,
      cuenta: '23663501',
      cuentaGuardada: '23663501',
      cuentaNombre: 'Autorretención Renta 0.55 %',
      cuentaPropia: true,
      cuentaExiste: true,
      cuentaEsMovimiento: true,
      cuentaVentas: '13553501',
      cuentaVentasNombre: 'Autorretención especial renta 13553501',
      cuentaVentasEsMovimiento: true,
      baseCalculo: 'subtotal',
      esAutorretencion: true,
    };

    renderConIdioma(
      <TaxForm
        open
        onClose={jest.fn()}
        tax={{
          id: 'auto-1',
          organization_id: 10,
          template_id: null,
          name: 'Autorretención Renta 0.55 %',
          rate: 0.55,
          description: null,
          is_default: false,
          is_active: true,
        }}
        editMode
        organizationId={10}
        clase="withholding"
        retencion={autorret}
      />,
    );

    expect(await screen.findByText(/Asiento interno en ventas y notas crédito/i)).toBeTruthy();

    // Cambiar contrapartida débito de 13553501 a 13559501 y cuenta crédito de 23663501 a 23657501
    const comboboxes = screen.getAllByRole('combobox');
    fireEvent.click(comboboxes[0]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '23657501' } });
    fireEvent.click(screen.getByRole('option', { name: /23657501/ }));

    fireEvent.click(comboboxes[1]);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '13559501' } });
    fireEvent.click(screen.getByRole('option', { name: /13559501/ }));

    const guardar = screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
    await waitFor(() => expect(guardar.disabled).toBe(false));
    fireEvent.click(guardar);

    await waitFor(() => {
      expect(mockConfigurarRetencion).toHaveBeenCalledWith(
        10,
        'tax-saved-1',
        expect.objectContaining({
          cuenta: '23657501',
          cuentaVentas: '13559501',
          baseCalculo: 'subtotal',
          esAutorretencion: true,
        }),
      );
    });
  });
});
