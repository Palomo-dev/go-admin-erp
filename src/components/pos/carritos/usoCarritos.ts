'use client';

/**
 * Piezas compartidas de «Ventas › Carritos» (lista, tarjeta móvil y hoja): lectura de la API,
 * WhatsApp y las fechas en la zona de la organización (nunca la del navegador).
 */
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { addPlainDays } from '@/lib/utils/dateCore';
import { enlaceWhatsApp } from '@/lib/logistica/misEnvios';
import type { DetalleCarrito, FilaCarritoVista, PaginaCarritos } from '@/lib/services/carritosService';
import type { TiendaCarritos } from '@/lib/pos/carritos/carritosServidor';

export type RespuestaCarritos = PaginaCarritos<FilaCarritoVista> & { tienda?: TiendaCarritos };

export async function leerCarritos(query: URLSearchParams, senal?: AbortSignal): Promise<RespuestaCarritos> {
  const r = await fetch(`/api/pos/carritos?${query.toString()}`, { cache: 'no-store', signal: senal });
  if (!r.ok) throw new Error(`carritos ${r.status}`);
  return (await r.json()) as RespuestaCarritos;
}

export async function leerDetalleCarrito(id: string, senal?: AbortSignal): Promise<DetalleCarrito> {
  const r = await fetch(`/api/pos/carritos/${encodeURIComponent(id)}`, { cache: 'no-store', signal: senal });
  if (!r.ok) throw new Error(`carrito ${r.status}`);
  return (await r.json()) as DetalleCarrito;
}

/**
 * Abre WhatsApp con un mensaje listo. El número completo se pide al servidor SOLO en este momento;
 * la ventana se abre antes de esperar la respuesta para que el navegador no la bloquee. Nada sale
 * solo: la persona del equipo envía el mensaje desde su WhatsApp.
 */
export function useWhatsappCarrito(tienda: string) {
  const t = useTranslations('carritosVentas');
  return useCallback(
    async (carrito: { id: string; nombre: string | null; productos: number }): Promise<boolean> => {
      const ventana = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
      try {
        const r = await fetch(`/api/pos/carritos/${encodeURIComponent(carrito.id)}/whatsapp`, { cache: 'no-store' });
        const j = r.ok ? ((await r.json()) as { numero?: unknown }) : null;
        const numero = typeof j?.numero === 'string' ? j.numero : null;
        const texto = carrito.nombre
          ? t('mensajeWhatsapp', { nombre: carrito.nombre.split(' ')[0], tienda, n: carrito.productos })
          : t('mensajeWhatsappSinNombre', { tienda, n: carrito.productos });
        const url = enlaceWhatsApp(numero, texto);
        if (!url) throw new Error('sin numero');
        if (ventana) {
          ventana.opener = null;
          ventana.location.href = url;
        } else {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
        return true;
      } catch {
        ventana?.close();
        return false;
      }
    },
    [t, tienda],
  );
}

/** Fechas y horas de los carritos, en la zona de la organización. */
export function useTiempoCarrito() {
  const t = useTranslations('carritosVentas');
  const { formatTime, formatDate, toDate, getToday } = useFormatDate();

  const tipoDia = useCallback(
    (iso: string): 'hoy' | 'ayer' | 'fecha' => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return 'fecha';
      const dia = toDate(d);
      const hoy = getToday();
      if (dia === hoy) return 'hoy';
      return dia === addPlainDays(hoy, -1) ? 'ayer' : 'fecha';
    },
    [toDate, getToday],
  );

  /** Columna «Cuándo»: «Hace 2 min» / «14:28»; «Ayer» / «19:40»; fecha / hora. */
  const cuando = useCallback(
    (iso: string, ahora: Date): { arriba: string; abajo: string } => {
      const hora = formatTime(iso);
      const min = Math.floor((ahora.getTime() - Date.parse(iso)) / 60_000);
      const dia = tipoDia(iso);
      if (dia === 'hoy' || (min >= 0 && min < 60)) {
        if (min < 1) return { arriba: t('cuando.ahora'), abajo: hora };
        if (min < 60) return { arriba: t('cuando.min', { n: min }), abajo: hora };
        return { arriba: t('cuando.horas', { n: Math.floor(min / 60) }), abajo: hora };
      }
      if (dia === 'ayer') return { arriba: t('cuando.ayer'), abajo: hora };
      return { arriba: formatDate(iso), abajo: hora };
    },
    [formatTime, formatDate, tipoDia, t],
  );

  /** «hace 2 min» (hoja en el celular). */
  const hace = useCallback(
    (iso: string, ahora: Date): string => {
      const min = Math.max(Math.floor((ahora.getTime() - Date.parse(iso)) / 60_000), 0);
      if (min < 1) return t('hace.ahora');
      if (min < 60) return t('hace.min', { n: min });
      if (min < 1440) return t('hace.horas', { n: Math.floor(min / 60) });
      return t('hace.dias', { n: Math.floor(min / 1440) });
    },
    [t],
  );

  /** «Hoy 13:02», «Ayer 19:40», «28/11/2026 10:15». */
  const dia = useCallback(
    (iso: string): string => {
      const hora = formatTime(iso);
      const tipo = tipoDia(iso);
      return tipo === 'fecha' ? t('dia.fecha', { fecha: formatDate(iso), hora }) : t(`dia.${tipo}`, { hora });
    },
    [formatTime, formatDate, tipoDia, t],
  );

  /** «hoy a las 14:24», «ayer a las 19:40», «el 28/11/2026 a las 10:15». */
  const diaA = useCallback(
    (iso: string): string => {
      const hora = formatTime(iso);
      const tipo = tipoDia(iso);
      return tipo === 'fecha' ? t('dia.fechaA', { fecha: formatDate(iso), hora }) : t(`dia.${tipo}A`, { hora });
    },
    [formatTime, formatDate, tipoDia, t],
  );

  return { cuando, hace, dia, diaA, hora: formatTime };
}
