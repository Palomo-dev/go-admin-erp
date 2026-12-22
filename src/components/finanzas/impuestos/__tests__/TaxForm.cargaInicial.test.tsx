/**
 * @jest-environment jsdom
 *
 * Carga inicial de los modales Editar impuesto (IVA) y Editar retención:
 * 1) mientras cargan las cuentas del PUC no aparece el error rojo falso ni «Selecciona la cuenta»
 *    si ya hay un código guardado;
 * 2) al terminar la carga, y al abrir/cerrar el selector sin cambiar nada, «Guardar cambios»
 *    sigue deshabilitado;
 * 3) al cambiar realmente una cuenta o un campo, «Guardar cambios» se habilita y guarda.
 */
import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderConIdioma, simularAncho } from '@/test-utils/renderConIdioma';
import TaxForm from '../TaxForm';
import { cuentasDeActivo, cuentasDePasivo, type RetencionConfigurada } from '@/lib/services/compras/retenciones';

const mockToast = jest.fn();
const mockConfigurarRetencion = jest.fn();
const mockVincularCuentaImpuesto = jest.fn();
let mockMappingRows: Array<Record<string, unknown>> = [];

const PASIVO = [
  { codigo: '2365', nombre: 'Retención en la fuente', parent_code: '23' },
  { codigo: '236525', nombre: 'Servicios', parent_code: '2365' },
  { codigo: '23652510', nombre: 'Retefuente servicios declarantes 4 %', parent_code: '236525' },
  { codigo: '23652520', nombre: 'Retefuente servicios no declarantes 6 %', parent_code: '236525' },
  { codigo: '2408', nombre: 'IVA por pagar', parent_code: '24' },
  { codigo: '240805', nombre: 'IVA generado', parent_code: '2408' },
  { codigo: '24080501', nombre: 'IVA generado 19 %', parent_code: '240805' },
  { codigo: '240810', nombre: 'IVA descontable', parent_code: '2408' },
  { codigo: '24081001', nombre: 'IVA descontable compras 19 %', parent_code: '240810' },
];

const ACTIVO = [
  { codigo: '1355', nombre: 'Anticipo de impuestos', parent_code: '13' },
  { codigo: '13551501', nombre: 'Retención en la fuente a favor', parent_code: '1355' },
];

jest.mock('@/components/ui/use-toast', () => ({
  useToast: () => ({ toast: (...args: unknown[]) => mockToast(...args) }),
}));

jest.mock('@/lib/services/compras/retenciones', () => {
  const real = jest.requireActual('@/lib/services/compras/retenciones');
  return {
    ...real,
    cuentasDePasivo: jest.fn(),
    cuentasDeActivo: jest.fn(),
    configurarRetencion: (...args: unknown[]) => mockConfigurarRetencion(...args),
    vincularCuentaImpuesto: (...args: unknown[]) => mockVincularCuentaImpuesto(...args),
  };
});

jest.mock('@/lib/supabase/config', () => ({
  supabase: {
    rpc: (nombre: string) => {
      if (nombre === 'get_tax_templates_by_organization_country') {
        return Promise.resolve({
          data: [
            { id: 1, country: 'COL', code: 'IVA_19', name: 'IVA 19 %', rate: 19, description: null, kind: 'tax' },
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

/** Promesas de cuentas que la prueba resuelve cuando quiere, para observar el estado de carga. */
let resolverPasivo: (v: typeof PASIVO) => void = () => {};
let resolverActivo: (v: typeof ACTIVO) => void = () => {};

async function terminarCargaCuentas() {
  await act(async () => {
    resolverPasivo(PASIVO);
    resolverActivo(ACTIVO);
  });
}

const taxIva = {
  id: 'iva-19',
  organization_id: 10,
  template_id: 1,
  name: 'IVA 19 %',
  rate: 19,
  description: null,
  is_default: false,
  is_active: true,
};

const taxRetencion = {
  id: 'ret-serv',
  organization_id: 10,
  template_id: null,
  name: 'Retención servicios 4 %',
  rate: 4,
  description: null,
  is_default: false,
  is_active: true,
};

const retencionServicios: RetencionConfigurada = {
  id: 'ret-serv',
  nombre: 'Retención servicios 4 %',
  tarifa: 4,
  activo: true,
  descripcion: null,
  plantillaId: null,
  codigo: null,
  clase: 'retefuente',
  baseMinimaUvt: 4,
  cuenta: '23652510',
  cuentaGuardada: '23652510',
  cuentaNombre: 'Retefuente servicios declarantes 4 %',
  cuentaPropia: true,
  cuentaExiste: true,
  cuentaEsMovimiento: true,
  cuentaVentas: '13551501',
  cuentaVentasNombre: 'Retención en la fuente a favor',
  cuentaVentasEsMovimiento: true,
  baseCalculo: 'subtotal',
  esAutorretencion: false,
};

function abrirEditarIva() {
  return renderConIdioma(
    <TaxForm open onClose={jest.fn()} tax={taxIva} editMode organizationId={10} clase="tax" />,
  );
}

function abrirEditarRetencion() {
  return renderConIdioma(
    <TaxForm
      open
      onClose={jest.fn()}
      tax={taxRetencion}
      editMode
      organizationId={10}
      clase="withholding"
      retencion={retencionServicios}
    />,
  );
}

const botonGuardar = () => screen.getByRole('button', { name: 'Guardar cambios' }) as HTMLButtonElement;
const textarea = () => document.querySelector('textarea') as HTMLTextAreaElement;

beforeEach(() => {
  simularAncho(1440);
  mockToast.mockClear();
  mockConfigurarRetencion.mockReset().mockResolvedValue(undefined);
  mockVincularCuentaImpuesto.mockReset().mockResolvedValue(undefined);
  mockMappingRows = [{ organization_tax_id: 'iva-19', account_code: '24080501', purchase_account_code: '24081001' }];
  (cuentasDePasivo as jest.Mock).mockImplementation(
    () => new Promise<typeof PASIVO>((resolve) => { resolverPasivo = resolve; }),
  );
  (cuentasDeActivo as jest.Mock).mockImplementation(
    () => new Promise<typeof ACTIVO>((resolve) => { resolverActivo = resolve; }),
  );
});

describe('TaxForm — carga inicial sin errores falsos ni cambios fantasma', () => {
  test('Editar impuesto (IVA 19 %): mientras cargan las cuentas no aparece el error rojo falso y se ve la cuenta guardada', async () => {
    abrirEditarIva();
    expect(await screen.findByText(/Cuenta IVA generado en ventas/i)).toBeTruthy();

    // El mapeo guardado llega antes que el PUC: se muestra el código guardado, sin error.
    await waitFor(() => expect(screen.getByText('24080501')).toBeTruthy());
    expect(screen.getByText('24081001')).toBeTruthy();
    expect(screen.queryByText(/El plan no tiene una cuenta de detalle bajo 2408/i)).toBeNull();
    expect(screen.queryByText(/no está en el plan/i)).toBeNull();
    expect(botonGuardar().disabled).toBe(true);

    await terminarCargaCuentas();

    await waitFor(() => expect(screen.getByText(/IVA generado 19 %/)).toBeTruthy());
    expect(screen.queryByText(/El plan no tiene una cuenta de detalle bajo 2408/i)).toBeNull();
    expect(botonGuardar().disabled).toBe(true);
  });

  test('Editar retención: mientras cargan las cuentas muestra la cuenta guardada (23652510), no «Selecciona la cuenta»', async () => {
    abrirEditarRetencion();
    expect(await screen.findByText('23652510')).toBeTruthy();
    expect(screen.queryByText('Selecciona la cuenta')).toBeNull();
    expect(screen.queryByText(/no está en el plan/i)).toBeNull();

    await terminarCargaCuentas();

    await waitFor(() => expect(screen.getByText(/Retefuente servicios declarantes 4 %/)).toBeTruthy());
    expect(screen.getByText('23652510')).toBeTruthy();
    expect(screen.queryByText('Selecciona la cuenta')).toBeNull();
  });

  test('al terminar la carga y al abrir/cerrar el selector sin cambiar nada, «Guardar cambios» sigue deshabilitado', async () => {
    abrirEditarRetencion();
    await terminarCargaCuentas();
    await waitFor(() => expect(screen.getByText(/Retefuente servicios declarantes 4 %/)).toBeTruthy());
    expect(botonGuardar().disabled).toBe(true);

    const combobox = screen.getAllByRole('combobox')[0];
    fireEvent.click(combobox);
    expect(await screen.findByRole('searchbox')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(botonGuardar().disabled).toBe(true);

    // Elegir la misma cuenta guardada tampoco es un cambio.
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByRole('option', { name: /23652510/ }));
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(botonGuardar().disabled).toBe(true);
  });

  test('Editar impuesto (IVA): abrir/cerrar el selector sin cambiar no habilita «Guardar cambios»', async () => {
    abrirEditarIva();
    await terminarCargaCuentas();
    await waitFor(() => expect(screen.getByText(/IVA generado 19 %/)).toBeTruthy());
    expect(botonGuardar().disabled).toBe(true);

    fireEvent.click(screen.getAllByRole('combobox')[0]);
    expect(await screen.findByRole('searchbox')).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('searchbox')).toBeNull());
    expect(botonGuardar().disabled).toBe(true);
  });

  test('al cambiar realmente una cuenta de retención, «Guardar cambios» se habilita y guarda la nueva cuenta', async () => {
    abrirEditarRetencion();
    await terminarCargaCuentas();
    await waitFor(() => expect(screen.getByText(/Retefuente servicios declarantes 4 %/)).toBeTruthy());
    expect(botonGuardar().disabled).toBe(true);

    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: /23652520/ }));
    await waitFor(() => expect(botonGuardar().disabled).toBe(false));

    fireEvent.click(botonGuardar());
    await waitFor(() => {
      expect(mockConfigurarRetencion).toHaveBeenCalledWith(
        10,
        'tax-saved-1',
        expect.objectContaining({ cuenta: '23652520' }),
      );
    });
  });

  test('al cambiar realmente un campo del impuesto (IVA), «Guardar cambios» se habilita y guarda', async () => {
    abrirEditarIva();
    await terminarCargaCuentas();
    await waitFor(() => expect(screen.getByText(/IVA generado 19 %/)).toBeTruthy());
    expect(botonGuardar().disabled).toBe(true);

    fireEvent.change(textarea(), { target: { value: 'IVA general 19 %' } });
    await waitFor(() => expect(botonGuardar().disabled).toBe(false));

    fireEvent.click(botonGuardar());
    await waitFor(() => {
      expect(mockVincularCuentaImpuesto).toHaveBeenCalledWith(10, 'tax-saved-1', '24080501', {
        cuentaCompras: '24081001',
        cuentaDevolucionVentas: null,
        cuentaGastosServicios: null,
        cuentaDevolucionCompras: null,
      });
    });
  });
});
