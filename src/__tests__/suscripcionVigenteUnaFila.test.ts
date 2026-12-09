/**
 * QA Soporte 8-dic: `GET rest/v1/subscriptions` daba 406 PGRST116 en cada carga
 * de /app porque TrialBanner hacía `.single()` sin orden ni límite y la org 358
 * tiene dos filas (prueba + pagada). Las lecturas de la suscripción de UNA
 * organización desde el navegador toman la más reciente: order + limit(1) +
 * maybeSingle (sin `.single()`, que falla con 0 o con varias filas).
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const ARCHIVOS = [
  'src/components/app-layout/Header/TrialBanner.tsx',
  'src/lib/hooks/useSubscriptionGuard.ts',
  'src/components/app-layout/AppLayout.tsx',
  'src/components/subscription/BillingTab.tsx',
  'src/lib/services/moduleManagementService.ts',
];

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

describe('suscripción de una organización desde el navegador', () => {
  it.each(ARCHIVOS)('%s toma la más reciente y no usa .single()', (archivo) => {
    // Sin comentarios de línea: los comentarios pueden nombrar `.single()` para explicar el cambio.
    const src = readFileSync(join(process.cwd(), archivo), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const cadenas = cadenasDeLectura(src);
    expect(cadenas.length).toBeGreaterThan(0);
    for (const c of cadenas) {
      expect(c).toMatch(/\.order\(\s*'created_at'\s*,\s*\{\s*ascending:\s*false\s*\}\s*\)/);
      expect(c).toMatch(/\.limit\(1\)/);
      expect(c).toMatch(/\.maybeSingle\(\)/);
      expect(c).not.toMatch(/\.single\(\)/);
    }
  });
});
