// ============================================================================
// Asiento de compra con retenciones (D4 fase 2 del plan de compras).
//
// El devengo de la factura acredita al proveedor el NETO (total − retenciones)
// y cada retención a su pasivo (2365 fuente, 2367 IVA, 2368 ICA), para que el
// pago del neto salde la cuenta del proveedor. Se lee la ÚLTIMA migración que
// define cada función: si otra la reemplaza sin la llamada, este test falla.
// ============================================================================

import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const RAIZ = join(__dirname, '..', '..', '..', '..');
const DIR_MIGRACIONES = join(RAIZ, 'supabase', 'migrations');
const DIR_ROLLBACKS = join(RAIZ, 'supabase', 'rollbacks');

const migraciones = readdirSync(DIR_MIGRACIONES)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((nombre) => ({ nombre, sql: readFileSync(join(DIR_MIGRACIONES, nombre), 'utf8') }));

/** Cuerpo de la última definición de `public.<fn>` en las migraciones. */
function ultimaDefinicion(fn: string): { nombre: string; cuerpo: string } {
  const inicio = new RegExp(String.raw`create\s+or\s+replace\s+function\s+public\.${fn}\s*\(`, 'i');
  const m = [...migraciones].reverse().find((x) => inicio.test(x.sql));
  if (!m) throw new Error(`Ninguna migración define ${fn}`);
  const desde = m.sql.search(inicio);
  const resto = m.sql.slice(desde);
  // 134030 cierra con '$function$\n;': se acepta espacio/salto antes del ';' y, sin cierre, hasta el final.
  const cierre = resto.search(/\n\$(function)?\$\s*;/);
  return { nombre: m.nombre, cuerpo: cierre === -1 ? resto : resto.slice(0, cierre) };
}

describe('devengo de compra con retenciones', () => {
  test.each(['fn_auto_journal_purchase', 'fn_retro_journal_purchases'])(
    '%s completa el asiento con las retenciones justo después de crearlo',
    (fn) => {
      const { cuerpo } = ultimaDefinicion(fn);
      const crear = cuerpo.search(/fn_create_journal_entry\s*\(/);
      const retener = cuerpo.search(
        // 134030: el crédito ya resuelto llega en v_credito (antes v_rule.credit_account_code).
        /PERFORM\s+(?:public\.)?fn_asiento_compra_aplicar_retenciones\s*\(\s*v_entry_id\s*,\s*\w+\.id\s*,\s*(?:v_rule\.credit_account_code|v_credito)\s*\)/i,
      );
      expect(crear).toBeGreaterThan(-1);
      expect(retener).toBeGreaterThan(crear);
      // El importe del asiento sigue siendo el total: el neto lo deja la función de retenciones.
      expect(cuerpo).toMatch(/p_amount\s*:=\s*\w+\.total/);
    },
  );

  test('solo ajusta un asiento recién creado, con la bandera de mantenimiento restaurada y el cuadre verificado', () => {
    const { cuerpo } = ultimaDefinicion('fn_asiento_compra_aplicar_retenciones');
    // Creado en esta transacción y con el crédito al proveedor todavía por el total.
    expect(cuerpo).toMatch(/e\.created_at\s*=\s*now\(\)/);
    expect(cuerpo).toMatch(/jl\.credit\s*=\s*v_inv\.total/);
    expect(cuerpo).toMatch(/jl\.account_code\s*=\s*(?:p_credit_account|v_cuenta)\b/);
    // QA 25-oct: si no encuentra la línea del proveedor con retenciones, FALLA con aviso (no return silencioso).
    expect(cuerpo).toMatch(/jl\.account_code\s*=\s*p_credit_account\b/);
    expect(cuerpo).toMatch(/if v_linea is null then\s+raise exception 'RETENCIONES_SIN_LINEA_PROVEEDOR/);
    expect(cuerpo).not.toMatch(/if v_linea is null then\s+return;/);
    // La bandera se enciende solo para ese UPDATE y vuelve al valor que tenía.
    const encender = cuerpo.search(/set_config\('app\.contabilidad_mantenimiento',\s*'on',\s*true\)/);
    const update = cuerpo.search(/update\s+(?:public\.)?journal_lines/i);
    const restaurar = cuerpo.search(/set_config\('app\.contabilidad_mantenimiento',\s*coalesce\(v_prev,\s*''\),\s*true\)/);
    expect(encender).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(encender);
    expect(restaurar).toBeGreaterThan(update);
    expect(cuerpo.match(/update\s+(?:public\.)?journal_lines/gi)).toHaveLength(1);
    expect(cuerpo).toMatch(/credit\s*=\s*v_inv\.total\s*-\s*v_ret/);
    expect(cuerpo).toMatch(/ASIENTO_DESCUADRADO/);
    // Retenciones que igualan el total: se registra el fallo, no se deja un proveedor en cero.
    expect(cuerpo).toMatch(/v_ret\s*>=\s*v_inv\.total[\s\S]*withholding_exceeds_total/);
  });

  test('las funciones nuevas no quedan expuestas a anon ni a authenticated', () => {
    const sql = migraciones.filter((m) => /retencion/.test(m.nombre)).map((m) => m.sql).join('\n');
    for (const firma of [
      'fn_asegurar_cuentas_retencion(integer)',
      'fn_cuenta_retencion_compra(integer, text, text)',
      'fn_asiento_compra_aplicar_retenciones(integer, uuid, text)',
    ]) {
      expect(sql).toContain(`revoke all on function public.${firma} from public, anon, authenticated;`);
    }
  });

  test('las funciones de configuración y reporte exigen permiso y no se exponen a anon', () => {
    const sql = migraciones.filter((m) => /retencion|asiento_previo/.test(m.nombre)).map((m) => m.sql).join('\n');
    for (const firma of [
      'fn_retenciones_configuracion(integer)',
      'fn_retencion_configurar(integer, uuid, text, numeric)',
      'fn_retenciones_cargar_plantilla(integer)',
      'fn_certificado_retenciones_proveedor(integer, integer, date, date)',
    ]) {
      expect(sql).toMatch(new RegExp(String.raw`revoke all on function public\.${firma.replace(/[()]/g, '\\$&')} from public, anon;`));
    }
    for (const firma of ['fn_clase_retencion(text, text)', 'fn_retenciones_practicadas_filas(']) {
      expect(sql).toContain(`revoke all on function public.${firma}`);
    }
    expect(ultimaDefinicion('fn_retencion_configurar').cuerpo).toMatch(/fn_impuestos_exigir_gestion\(p_organization_id\)/);
    expect(ultimaDefinicion('fn_retenciones_cargar_plantilla').cuerpo).toMatch(/fn_impuestos_exigir_gestion\(p_organization_id\)/);
    expect(ultimaDefinicion('fn_certificado_retenciones_proveedor').cuerpo).toMatch(/fn_finanzas_exigir_permiso/);
    // Nadie escribe el mapeo desde el cliente: solo fn_retencion_configurar.
    expect(sql).toMatch(/revoke insert, update, delete, truncate, references, trigger on table public\.tax_account_mapping from anon, authenticated;/);
  });

  test('el asiento previo usa el disparador real y deshace todo', () => {
    const { cuerpo } = ultimaDefinicion('fn_factura_compra_asiento_previo');
    expect(cuerpo).toMatch(/fn_finanzas_exigir_permiso/);
    expect(cuerpo).toMatch(/fn_fc_acceso_sucursal/);
    const actualizar = cuerpo.search(/update\s+invoice_purchase\s+set\s+status\s*=\s*'received'/i);
    const deshacer = cuerpo.search(/raise exception using errcode = 'P0001', message = c_marca/);
    expect(cuerpo).toMatch(/c_marca constant text := 'PREVIA_ASIENTO_DESHACER'/);
    expect(actualizar).toBeGreaterThan(-1);
    expect(deshacer).toBeGreaterThan(actualizar);
    expect(cuerpo).toMatch(/exception\s+when others/i);
  });

  test('cada migración de retenciones tiene su rollback', () => {
    const propias = migraciones.filter((m) =>
      /_compras_(asiento_con_retenciones|cuenta_retencion_por_clase|retenciones_configuracion|asiento_previo|retenciones_reporte_certificado)\.sql$/.test(m.nombre),
    );
    expect(propias).toHaveLength(5);
    for (const m of propias) {
      expect(existsSync(join(DIR_ROLLBACKS, m.nombre.replace(/\.sql$/, '_rollback.sql')))).toBe(true);
    }
  });
});

describe('cuenta de cada retención (fn_clase_retencion + fn_cuenta_retencion_compra)', () => {
  const { cuerpo } = ultimaDefinicion('fn_cuenta_retencion_compra');
  const { cuerpo: cuerpoClase } = ultimaDefinicion('fn_clase_retencion');
  const reglas = [...cuerpoClase.matchAll(/if v_texto ~ '([^']+)' then return '(\w+)';/g)].map(([, patron, clase]) => ({
    re: new RegExp(patron),
    clase,
  }));
  const clasesSugeridas: Record<string, string> = Object.fromEntries(
    [...cuerpo.matchAll(/when '(\w+)' then '(\d{8})'/g)].map(([, clase, auxiliar]) => [clase, auxiliar]),
  );
  const auxiliaresPorConcepto = [...cuerpo.matchAll(/^\s*when (v_c[^\n]*?) then '(\d{8})'/gm)].map(([, cond, cta]) => {
    const concepto = /v_concepto ~ '([^']+)'/.exec(cond)?.[1];
    const codigoRe = /v_codigo ~ '([^']+)'/.exec(cond)?.[1];
    const codigoEq = /v_codigo = '([^']+)'/.exec(cond)?.[1];
    return {
      cta,
      prueba: (texto: string, cod: string) =>
        (concepto != null && new RegExp(concepto).test(texto)) ||
        (codigoRe != null && new RegExp(codigoRe).test(cod)) ||
        (codigoEq != null && cod === codigoEq),
    };
  });
  const auxiliarPorDefecto = /else '(\d{8})'/.exec(cuerpo)?.[1];

  function clase(codigo: string | null, concepto: string | null): string {
    for (const texto of [(codigo ?? '').trim().toUpperCase(), (concepto ?? '').trim().toUpperCase()]) {
      if (!texto) continue;
      const regla = reglas.find((r) => r.re.test(texto));
      if (regla) return regla.clase;
    }
    return 'retefuente';
  }

  function cuenta(codigo: string | null, concepto: string | null): string {
    const k = clase(codigo, concepto);
    if (clasesSugeridas[k]) return clasesSugeridas[k];
    const texto = (concepto ?? '').trim().toUpperCase();
    const cod = (codigo ?? '').trim().toUpperCase();
    return auxiliaresPorConcepto.find((a) => a.prueba(texto, cod))?.cta ?? auxiliarPorDefecto ?? '';
  }

  test('las reglas salen del SQL, en orden, y NUNCA cae a cuentas de título (2365/2367/2368)', () => {
    expect(reglas.map((r) => r.clase)).toEqual(['reteica', 'reteiva', 'retefuente', 'reteica', 'reteiva']);
    expect(cuerpoClase).toMatch(/return 'retefuente';\s*end;?\s*$/);
    expect(clasesSugeridas).toEqual({ reteica: '23680501', reteiva: '23670501' });
    expect(auxiliarPorDefecto).toBe('23654001');
    expect(auxiliaresPorConcepto.map((a) => a.cta)).toEqual(['23652001', '23651501', '23652501', '23653001', '23652501', '23650501']);
    expect(cuerpo).toMatch(/cuenta_retencion_sin_detalle/);
    expect(cuerpo).toMatch(/not public\.fn_es_cuenta_de_titulo/);
  });

  test.each([
    ['RETE_4', 'Retención en la Fuente 4%', '23652501'],
    ['RETE_11', null, '23651501'],
    ['RETE_11_COMISION', 'Retención comisiones 11%', '23652001'],
    ['ICA_0.966', 'ICA Bogotá', '23680501'],
    ['RETEIVA_15', null, '23670501'],
    [null, 'ReteICA sobre base sin IVA', '23680501'],
    [null, 'ReteIVA 15%', '23670501'],
    [null, 'Retención en la fuente sobre base con IVA', '23654001'],
    [null, 'Servicios de música', '23652501'],
    [null, 'Impuesto de industria y comercio', '23680501'],
    [null, 'IVA retenido', '23670501'],
    [null, 'Honorarios', '23651501'],
    ['X1', 'ReteICA Medellín', '23680501'],
  ])('código %p · concepto %p → %s', (codigo, concepto, esperada) => {
    expect(cuenta(codigo, concepto)).toBe(esperada);
  });

  test('el mapeo contable de la organización manda sobre la clase', () => {
    const mapeo = cuerpo.search(/from (?:public\.)?tax_account_mapping/);
    const clases = cuerpo.search(/fn_clase_retencion\(p_tax_code, p_concept\)/);
    expect(mapeo).toBeGreaterThan(-1);
    expect(clases).toBeGreaterThan(mapeo);
    expect(cuerpo).toMatch(/c\.account_code = m\.account_code/);
    expect(cuerpo).toMatch(/upper\(btrim\(ot\.name\)\) = v_concepto/);
  });

  test('autorretención, respeto de cuenta propia, tercero/base gravable y protección en PUC', () => {
    const cfg = ultimaDefinicion('fn_retencion_configurar').cuerpo;
    expect(cfg).toMatch(/cuenta_de_titulo/);
    expect(cfg).toMatch(/cuenta_ventas_no_es_activo/);
    expect(cfg).toMatch(/es_autorretencion/);

    const resolver = ultimaDefinicion('fn_resolver_cuenta_configurada').cuerpo;
    expect(resolver).toMatch(/p_tiene_cuenta_propia/);

    const asiento = ultimaDefinicion('fn_asiento_compra_aplicar_retenciones').cuerpo;
    expect(asiento).toMatch(/tercero_nit/);
    expect(asiento).toMatch(/tercero_nombre/);
    expect(asiento).toMatch(/base_gravable/);

    const autoVenta = ultimaDefinicion('fn_asiento_venta_aplicar_autorretencion').cuerpo;
    expect(autoVenta).toMatch(/es_autorretencion is true/);
    expect(autoVenta).toMatch(/base_gravable/);

    const autoNc = ultimaDefinicion('fn_asiento_nota_credito_aplicar_autorretencion').cuerpo;
    expect(autoNc).toMatch(/Reversión/);
    expect(autoNc).toMatch(/base_gravable/);

    const pucGuard = ultimaDefinicion('fn_puc_proteger_cuentas_en_uso').cuerpo;
    expect(pucGuard).toMatch(/cuenta_en_uso_impuestos/);
    expect(pucGuard).toMatch(/cuenta_en_uso_reglas/);
  });
});
