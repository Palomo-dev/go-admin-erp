import fs from 'fs';
import path from 'path';
import {
  calcularImporteDesdeBase,
  lineaVacia,
  lineasParaGuardar,
  lineasSinBaseParaContabilizar,
  prefijoRequiereBasePorDefecto,
  validarAlta,
  type CuentaAlta,
} from '@/lib/finanzas/contabilidad/asientosLogica';
import {
  PREFIJOS_CUENTA,
  ordenarCuentasPorPrefijos,
} from '@/components/finanzas/impuestos/comboboxCuentaLogica';

describe('Base gravable por cuenta y por línea en asientos manuales', () => {
  test('prefijoRequiereBasePorDefecto activa los 7 prefijos en auxiliares (>4 dígitos)', () => {
    expect(prefijoRequiereBasePorDefecto('24080501')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('23654001')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('23660501')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('23670501')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('23680501')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('13551501')).toBe(true);
    expect(prefijoRequiereBasePorDefecto('24950501')).toBe(true);
    // Cuentas de título (<= 4 dígitos) u otras cuentas no lo activan por defecto
    expect(prefijoRequiereBasePorDefecto('2408')).toBe(false);
    expect(prefijoRequiereBasePorDefecto('110505')).toBe(false);
  });

  test('calcularImporteDesdeBase calcula y redondea a 2 decimales', () => {
    expect(calcularImporteDesdeBase(1000000, 19)).toBe(190000);
    expect(calcularImporteDesdeBase(1000000, 0.55)).toBe(5500);
    expect(calcularImporteDesdeBase(0, 19)).toBeNull();
    expect(calcularImporteDesdeBase(1000000, null)).toBeNull();
  });

  test('validarAlta detecta faltaBase cuando la cuenta tiene requiere_base = true', () => {
    const cuentas: CuentaAlta[] = [
      { account_code: '513595', name: 'Servicios', requiere_base: false },
      { account_code: '24085001', name: 'IVA descontable 19%', requiere_base: true, tarifa_impuesto: 19 },
      { account_code: '220505', name: 'Proveedores', requiere_base: false },
    ];
    const l1 = { ...lineaVacia(), account_code: '513595', debit: 1000000 };
    const l2SinBase = { ...lineaVacia(), account_code: '24085001', debit: 190000, base_gravable: null };
    const l3 = { ...lineaVacia(), account_code: '220505', credit: 1190000 };

    const resSin = validarAlta({
      sucursalId: 1,
      fecha: '2026-12-21',
      descripcion: 'Compra con IVA descontable',
      esTitulo: () => false,
      hayCentros: false,
      periodoAbierto: true,
      lineas: [l1, l2SinBase, l3],
      cuentas,
      sinTercero: () => [],
    });
    expect(resSin.error).toBeNull();
    expect(resSin.faltaBase).toEqual(['24085001']);

    const l2ConBase = { ...l2SinBase, base_gravable: 1000000 };
    const resCon = validarAlta({
      sucursalId: 1,
      fecha: '2026-12-21',
      descripcion: 'Compra con IVA descontable',
      esTitulo: () => false,
      hayCentros: false,
      periodoAbierto: true,
      lineas: [l1, l2ConBase, l3],
      cuentas,
      sinTercero: () => [],
    });
    expect(resCon.faltaBase).toEqual([]);
    expect(lineasSinBaseParaContabilizar([l2ConBase], () => true)).toEqual([]);

    const payload = lineasParaGuardar([l1, l2ConBase, l3]);
    expect(payload[1].base_gravable).toBe(1000000);
    expect(payload[0].base_gravable).toBeNull();
  });
});

describe('5 cuentas de IVA por transacción y priorización ReteIVA 2367/240870', () => {
  test('PREFIJOS_SUGERIDOS incluye los 5 roles de IVA y ReteIVA con 240870', () => {
    expect(PREFIJOS_CUENTA.ivaVentas).toContain('240805');
    expect(PREFIJOS_CUENTA.ivaDevolucionVentas).toContain('240855');
    expect(PREFIJOS_CUENTA.ivaCompras).toContain('240850');
    expect(PREFIJOS_CUENTA.ivaGastosServicios).toContain('240860');
    expect(PREFIJOS_CUENTA.ivaDevolucionCompras).toContain('240810');
    expect(PREFIJOS_CUENTA.retencionCompras).toEqual(expect.arrayContaining(['2367', '240870']));
  });

  test('filtrarYOrdenarCuentas prioriza 240870 en retencionCompras sin excluir otras cuentas de pasivo', () => {
    const cuentas = [
      { codigo: '220505', nombre: 'Proveedores' },
      { codigo: '24087001', nombre: 'ReteIVA 15%' },
      { codigo: '23670501', nombre: 'IVA retenido 15%' },
    ];
    const ordenadas = ordenarCuentasPorPrefijos(cuentas, PREFIJOS_CUENTA.retencionCompras);
    expect(ordenadas.map((c) => c.codigo)).toEqual(['23670501', '24087001', '220505']);
  });
});

describe('Contrato SQL migración 20261221221500 (5 IVA + base gravable + UVT 2026)', () => {
  const sqlPath = path.join(
    process.cwd(),
    'supabase/migrations/20261221221500_iva_por_transaccion_y_base_gravable_cuenta.sql',
  );
  const sql = fs.readFileSync(sqlPath, 'utf8');

  test('declara las 3 columnas nuevas de IVA y fn_cuenta_iva_transaccion con respaldo', () => {
    expect(sql).toContain('sales_return_account_code');
    expect(sql).toContain('expense_account_code');
    expect(sql).toContain('purchase_return_account_code');
    expect(sql).toContain('create or replace function public.fn_cuenta_iva_transaccion');
    expect(sql).toContain('create or replace function public.fn_impuesto_vincular_cuenta');
  });

  test('declara requiere_base en chart_of_accounts y BASE_GRAVABLE_REQUERIDA al publicar', () => {
    expect(sql).toContain('add column if not exists requiere_base boolean not null default false');
    expect(sql).toContain('BASE_GRAVABLE_REQUERIDA');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_asiento_manual_crear');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_asiento_manual_publicar');
  });

  test('fn_asiento_manual_crear queda completa (cierre del cuerpo antes de fn_asiento_manual_publicar)', () => {
    const ini = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_asiento_manual_crear');
    const fin = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_asiento_manual_publicar');
    expect(ini).toBeGreaterThan(-1);
    expect(fin).toBeGreaterThan(ini);
    const crear = sql.slice(ini, fin);
    expect(crear).toContain('insert into public.journal_entries');
    expect(crear).toContain('insert into public.journal_lines');
    expect(crear).toContain('tercero_nit, tercero_nombre, base_gravable');
    expect(crear).toContain('return v_entry_id;');
    expect(crear.trimEnd().endsWith('$function$;')).toBe(true);
    // Cada cuerpo $function$ abierto se cierra (par balanceado en todo el archivo).
    expect((sql.match(/\$function\$/g) ?? []).length % 2).toBe(0);
    expect((sql.match(/\$\$/g) ?? []).length % 2).toBe(0);
  });

  test('incluye UVT 2026 = 52374 y backfill de min_base_uvt 2026 solo cuando IS NULL', () => {
    expect(sql).toContain("values ('COL', 2026, 52374");
    expect(sql).toContain('and ot.min_base_uvt is null');
    expect(sql).toContain('then 70');
    expect(sql).toContain('then 10');
    expect(sql).toContain('then 2');
    expect(sql).toContain('then 0');
  });
});
