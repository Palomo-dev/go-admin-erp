/**
 * QA Soporte 8-dic: `GET rest/v1/subscriptions` daba 406 PGRST116 en cada carga
 * de /app porque TrialBanner hacía `.single()` sin orden ni límite y la org 358
 * tiene dos filas (prueba + pagada). SG-46 (12-dic): además, tomar «la más reciente»
 * sin mirar el estado dejaba la cuenta congelada cuando una fila cancelada era más
 * nueva que la vigente.
 *
 * Las lecturas de la suscripción que decide el plan o el acceso de UNA organización
 * pasan por `leerSuscripcionVigente` (misma regla que fn_plan_vigente); nunca `.single()`.
 * Las que solo necesitan un dato de cobro (BillingTab: stripe_customer_id) siguen con
 * la más reciente: order + limit(1) + maybeSingle.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const USAN_REGLA_VIGENTE = [
  'src/components/app-layout/Header/TrialBanner.tsx',
  'src/lib/hooks/useSubscriptionGuard.ts',
  'src/components/app-layout/AppLayout.tsx',
  'src/app/app/cuenta-congelada/page.tsx',
  'src/app/api/me/plan/route.ts',
  'src/lib/organizacion/accesoModulo.server.ts',
  'src/lib/services/cuentaCorreo.ts',
  'src/lib/services/organizationLimitsService.ts',
];

/**
 * moduleManagementService: la metadata sale de la vigente; fixInconsistencies solo comprueba si existe
 * alguna fila (no decide plan ni acceso), por eso conserva su lectura de «la más reciente».
 */
it('moduleManagementService lee la metadata con leerSuscripcionVigente', () => {
  expect(leer('src/lib/services/moduleManagementService.ts')).toMatch(/leerSuscripcionVigente</);
});

const MAS_RECIENTE_A_SECAS = ['src/components/subscription/BillingTab.tsx'];

function leer(archivo: string): string {
  // Sin comentarios de línea: pueden nombrar `.single()` para explicar el cambio.
  return readFileSync(join(process.cwd(), archivo), 'utf8').replace(/^\s*\/\/.*$/gm, '');
}

/** Cadenas `.from('subscriptions') … ;` que terminan en single/maybeSingle y NO son inserciones/updates. */
function cadenasDeLectura(src: string): string[] {
  const salida: string[] = [];
  const re = /from\(\s*['"]subscriptions['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const resto = src.slice(m.index);
    const fin = resto.search(/;\s*\n/);
    const cadena = fin === -1 ? resto.slice(0, 700) : resto.slice(0, fin);
    if (/\.(single|maybeSingle)\(\)/.test(cadena) && !/\.(insert|update|upsert|delete)\(/.test(cadena)) salida.push(cadena);
  }
  return salida;
}

describe('suscripción de una organización: lecturas que deciden plan o acceso', () => {
  it.each(USAN_REGLA_VIGENTE)('%s usa leerSuscripcionVigente y no lee «la más reciente» a secas', (archivo) => {
    const src = leer(archivo);
    expect(src).toMatch(/leerSuscripcionVigente/);
    expect(cadenasDeLectura(src)).toEqual([]);
  });

  it.each(MAS_RECIENTE_A_SECAS)('%s toma la más reciente y no usa .single()', (archivo) => {
    const cadenas = cadenasDeLectura(leer(archivo));
    expect(cadenas.length).toBeGreaterThan(0);
    for (const c of cadenas) {
      expect(c).toMatch(/\.order\(\s*'created_at'\s*,\s*\{\s*ascending:\s*false\s*\}\s*\)/);
      expect(c).toMatch(/\.limit\(1\)/);
      expect(c).toMatch(/\.maybeSingle\(\)/);
      expect(c).not.toMatch(/\.single\(\)/);
    }
  });

  it('el middleware (edge) filtra por estado vigente y cae a la más reciente solo si no hay ninguna', () => {
    const src = leer('src/middleware.ts');
    expect(src).toMatch(/FILTRO_VIGENTE_REST/);
    expect(src).toMatch(/ORDEN_SUSCRIPCION_RECIENTE_REST/);
  });
});
