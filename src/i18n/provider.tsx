'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useEffect, useState, useCallback, useRef } from 'react';
import { defaultLocale, Locale, isValidLocale, detectBrowserLocale } from './config';
import { getMobileStorage, setMobileStorage } from '@/lib/utils/mobileStorage';
import { isMobile } from '@/lib/utils/mobile';
import { marcarArranque } from '@/lib/perf/marcasArranque';

interface I18nProviderProps {
  children: React.ReactNode;
}

type Mensajes = Record<string, unknown>;

/**
 * Idioma inicial SIN esperar ninguna promesa (arranque rápido, SG-48 punto 1):
 * en web/escritorio la preferencia vive en localStorage (lectura síncrona); si
 * no hay, el idioma del navegador. En la app móvil la preferencia está en
 * Capacitor Preferences (asíncrono): se arranca con la del navegador y el
 * efecto de abajo corrige si la guardada es otra (igual que antes).
 */
export function idiomaInicialSincrono(): Locale {
  if (typeof window === 'undefined') return defaultLocale;
  try {
    if (!isMobile()) {
      const guardado = window.localStorage.getItem('preferredLanguage');
      if (guardado && isValidLocale(guardado)) return guardado;
    }
  } catch {
    // Almacenamiento bloqueado: se usa el idioma del navegador.
  }
  return detectBrowserLocale();
}

/** Importa el archivo de mensajes del idioma (respaldo: español), una sola vez por idioma. */
const cargas = new Map<Locale, Promise<Mensajes>>();
export function cargarMensajes(loc: Locale): Promise<Mensajes> {
  let p = cargas.get(loc);
  if (!p) {
    p = import(`../../messages/${loc}.json`)
      .then((mod) => mod.default as Mensajes)
      .catch(async () => {
        cargas.delete(loc);
        // Fallback a español si no encuentra el archivo
        const fallback = await import('../../messages/es.json');
        return fallback.default as Mensajes;
      });
    cargas.set(loc, p);
  }
  return p;
}

// La descarga de los mensajes arranca al evaluar este módulo (con el resto del
// JS), en paralelo con la restauración de la sesión: ya no espera a un efecto
// de React ni a una lectura asíncrona del almacenamiento.
const localeArranque: Locale = idiomaInicialSincrono();
if (typeof window !== 'undefined') {
  marcarArranque('ga:bundle');
  void cargarMensajes(localeArranque).then(() => marcarArranque('ga:mensajes-listos'));
}

export function I18nProvider({ children }: I18nProviderProps) {
  const [locale, setLocale] = useState<Locale>(localeArranque);
  const [messages, setMessages] = useState<Mensajes | null>(null);
  const localeRef = useRef<Locale>(localeArranque);

  // Cargar mensajes según el locale. Solo se aplica la última petición: un
  // cambio rápido de idioma no queda pisado por una respuesta vieja.
  const loadMessages = useCallback(async (loc: Locale) => {
    localeRef.current = loc;
    const m = await cargarMensajes(loc);
    if (localeRef.current === loc) setMessages(m);
  }, []);

  useEffect(() => {
    void loadMessages(localeArranque);
    // Móvil: la preferencia guardada (Capacitor) puede diferir de la inicial.
    if (isMobile()) {
      void (async () => {
        const cached = await getMobileStorage('preferredLanguage');
        if (cached && isValidLocale(cached) && cached !== localeRef.current) {
          setLocale(cached);
          void loadMessages(cached);
        }
      })();
    }
  }, [loadMessages]);

  // Escuchar cambios de idioma desde otros componentes
  useEffect(() => {
    const handleLanguageChange = (event: CustomEvent<{ locale: Locale }>) => {
      const newLocale = event.detail.locale;
      if (isValidLocale(newLocale) && newLocale !== locale) {
        setLocale(newLocale);
        void setMobileStorage('preferredLanguage', newLocale);
        void loadMessages(newLocale);
      }
    };

    window.addEventListener('languageChange', handleLanguageChange as EventListener);
    return () => {
      window.removeEventListener('languageChange', handleLanguageChange as EventListener);
    };
  }, [locale, loadMessages]);

  if (!messages) return null;

  return (
    <NextIntlClientProvider locale={locale} messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}

/**
 * Dispara un cambio de idioma global.
 * Usar desde cualquier componente para cambiar el idioma en runtime.
 *
 * Ejemplo:
 *   import { changeLanguage } from '@/i18n/provider';
 *   changeLanguage('en');
 */
export function changeLanguage(locale: Locale) {
  void setMobileStorage('preferredLanguage', locale);
  window.dispatchEvent(
    new CustomEvent('languageChange', { detail: { locale } })
  );
}
