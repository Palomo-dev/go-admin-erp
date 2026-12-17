/**
 * SG-48 punto 1 (paso 1): la sesión no espera a las traducciones.
 * - En el layout raíz, SessionProvider envuelve a I18nProvider (y no al revés).
 * - El proveedor de idioma resuelve el idioma sin promesas y arranca la carga
 *   de mensajes al evaluar el módulo.
 */
import fs from 'fs';
import path from 'path';

const leer = (r: string) => fs.readFileSync(path.join(process.cwd(), r), 'utf8');

test('layout raíz: SessionProvider por fuera de I18nProvider', () => {
  const s = leer('src/app/layout.tsx');
  const sesion = s.indexOf('<SessionProvider>');
  const idioma = s.indexOf('<I18nProvider>');
  expect(sesion).toBeGreaterThan(-1);
  expect(idioma).toBeGreaterThan(sesion);
  expect(s.indexOf('</I18nProvider>')).toBeLessThan(s.indexOf('</SessionProvider>'));
  // Lo que usa traducciones sigue dentro del proveedor de idioma.
  const dentro = s.slice(idioma, s.indexOf('</I18nProvider>'));
  for (const c of ['<LanguageSync />', '{children}', '<Toaster />', '<SonnerToaster />']) expect(dentro).toContain(c);
});

test('SessionContext no usa traducciones (puede montarse sin mensajes)', () => {
  expect(leer('src/lib/context/SessionContext.tsx')).not.toMatch(/next-intl|useTranslations/);
});

test('proveedor: idioma síncrono y carga de mensajes al evaluar el módulo', () => {
  const s = leer('src/i18n/provider.tsx');
  expect(s).toMatch(/export function idiomaInicialSincrono\(\): Locale/);
  expect(s).toMatch(/void cargarMensajes\(localeArranque\)/);
  // Se conservan el respaldo a español y el cambio de idioma en caliente.
  expect(s).toContain("import('../../messages/es.json')");
  expect(s).toContain("addEventListener('languageChange'");
});
