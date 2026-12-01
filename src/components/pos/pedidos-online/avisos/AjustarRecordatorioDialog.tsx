'use client';

import * as React from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Dialogo, FormField } from '@/components/kit';
import { Switch } from '@/components/ui/switch';
import { DEFAULT_TIMEZONE } from '@/lib/utils/dateCore';
import { renderizarCorreoComprador } from '@/lib/correo/plantillaComprador';
import {
  ESPERAS_RECORDATORIO,
  HORARIOS_RECORDATORIO,
  correoCarritoSinTerminar,
  correoCompraPendiente,
  whatsappCarrito,
  whatsappCompraPendiente,
  type AjusteRecordatorio,
  type LineaRecordatorio,
  type TipoRecordatorio,
} from '@/lib/correo/recordatoriosComprador';

/** «8:00 a. m.» / «8:00 AM» según el idioma (la hora es de la tienda, no del navegador). */
export function horaLocal(hora: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(2000, 0, 1, hora % 24, 0));
  } catch {
    return `${hora}:00`;
  }
}

const CLASE_SELECT =
  'h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/20 disabled:opacity-60';

/**
 * «Ajustar» de un recordatorio (Figma 3336:98648, D2): cuándo sale, en qué horario de la tienda y
 * el segundo recordatorio a las 24 h (apagado por defecto, nunca más de dos). Los interruptores de
 * correo y WhatsApp siguen en la tabla. El texto no se edita aquí: es la plantilla única con la
 * marca de la tienda, la misma función que arma el envío real (`recordatoriosComprador`).
 * «Listo» deja el cambio en la pantalla; «Guardar» de Avisos al cliente lo guarda.
 */
export function AjustarRecordatorioDialog({
  tipo,
  ajuste,
  bloqueado,
  nombreTienda,
  onListo,
  onCerrar,
}: {
  tipo: TipoRecordatorio | null;
  ajuste: AjusteRecordatorio | null;
  bloqueado: boolean;
  nombreTienda: string;
  onListo: (tipo: TipoRecordatorio, ajuste: AjusteRecordatorio) => void;
  onCerrar: () => void;
}) {
  const t = useTranslations('posAvisosCliente.recordatorios');
  const locale = useLocale();
  const [borrador, setBorrador] = React.useState<AjusteRecordatorio | null>(ajuste);
  const [vista, setVista] = React.useState<'email' | 'whatsapp' | null>(null);

  React.useEffect(() => {
    setBorrador(ajuste);
    setVista(null);
  }, [ajuste, tipo]);

  const vistaPrevia = React.useMemo(() => {
    if (!tipo || !vista) return null;
    const marca = { nombre: nombreTienda || t('ejemplo.tienda') };
    const lineas: LineaRecordatorio[] = [
      { nombre: t('ejemplo.producto1'), variante: t('ejemplo.variante1'), cantidad: 1, unitario: 189900, existencias: 2 },
      { nombre: t('ejemplo.producto2'), variante: t('ejemplo.variante2'), cantidad: 2, unitario: 24900, existencias: null },
    ];
    const ahora = new Date();
    if (tipo === 'compra_pendiente') {
      const datos = {
        marca,
        nombreCliente: t('ejemplo.cliente'),
        numero: 'WO-000123',
        lineas,
        promocion: null,
        zona: DEFAULT_TIMEZONE,
        ahora,
        urlRetomar: 'https://tienda.ejemplo/retomar',
        urlBaja: 'https://tienda.ejemplo/baja',
        segundo: false,
        conSegundo: !!borrador?.segundo24h,
      };
      if (vista === 'whatsapp') {
        const w = whatsappCompraPendiente(datos);
        return [w.texto, w.pie, w.botones.join(' · ')].join('\n\n');
      }
      const c = renderizarCorreoComprador(correoCompraPendiente(datos));
      return `${c.asunto}\n\n${c.text}`;
    }
    const datos = {
      marca,
      nombreCliente: t('ejemplo.cliente'),
      lineas,
      urlTerminar: 'https://tienda.ejemplo/carrito',
      urlBaja: 'https://tienda.ejemplo/baja',
      segundo: false,
      conSegundo: !!borrador?.segundo24h,
    };
    if (vista === 'whatsapp') {
      const w = whatsappCarrito(datos);
      return [w.texto, w.pie, w.botones.join(' · ')].join('\n\n');
    }
    const c = renderizarCorreoComprador(correoCarritoSinTerminar(datos));
    return `${c.asunto}\n\n${c.text}`;
  }, [tipo, vista, nombreTienda, borrador?.segundo24h, t]);

  if (!tipo || !borrador) return null;

  const esperaTexto = (min: number) =>
    min < 60 ? t(`espera.${tipo}.minutos`, { n: min }) : t(`espera.${tipo}.horas`, { n: min / 60 });

  return (
    <Dialogo
      abierto={!!tipo}
      onAbiertoChange={(v) => !v && onCerrar()}
      titulo={t(`${tipo}.nombre`)}
      descripcion={t(`${tipo}.descripcion`)}
      ancho={440}
      primario={{
        etiqueta: t('listo'),
        deshabilitada: bloqueado,
        onClick: () => {
          onListo(tipo, borrador);
          onCerrar();
        },
      }}
    >
      <FormField etiqueta={t('enviar')} ayuda={t(`${tipo}.enviarAyuda`)}>
        <select
          className={CLASE_SELECT}
          value={borrador.esperaMin}
          disabled={bloqueado}
          onChange={(e) => setBorrador({ ...borrador, esperaMin: Number(e.target.value) })}
        >
          {ESPERAS_RECORDATORIO[tipo].map((m) => (
            <option key={m} value={m}>
              {esperaTexto(m)}
            </option>
          ))}
        </select>
      </FormField>
      <FormField etiqueta={t('horario')} ayuda={t('horarioAyuda')}>
        <select
          className={CLASE_SELECT}
          value={`${borrador.desde}-${borrador.hasta}`}
          disabled={bloqueado}
          onChange={(e) => {
            const [desde, hasta] = e.target.value.split('-').map(Number);
            setBorrador({ ...borrador, desde, hasta });
          }}
        >
          {HORARIOS_RECORDATORIO.map((h) => (
            <option key={`${h.desde}-${h.hasta}`} value={`${h.desde}-${h.hasta}`}>
              {t('horarioOpcion', { desde: horaLocal(h.desde, locale), hasta: horaLocal(h.hasta, locale) })}
            </option>
          ))}
        </select>
      </FormField>
      <label className="flex items-start gap-3">
        <Switch
          checked={borrador.segundo24h}
          disabled={bloqueado}
          onCheckedChange={(v) => setBorrador({ ...borrador, segundo24h: v === true })}
          aria-describedby={`segundo-${tipo}-ayuda`}
        />
        <span className="flex flex-col">
          <span className="text-sm font-medium text-fg">{t('segundo')}</span>
          <span id={`segundo-${tipo}-ayuda`} className="text-xs text-fg-secondary">
            {t('segundoAyuda')}
          </span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-1 text-[13px]">
        <span className="text-fg-secondary">{t('vistaPrevia')}</span>
        {(['email', 'whatsapp'] as const).map((c, i) => (
          <React.Fragment key={c}>
            {i > 0 && <span aria-hidden="true" className="text-fg-muted">·</span>}
            <button
              type="button"
              aria-pressed={vista === c}
              onClick={() => setVista(vista === c ? null : c)}
              className="rounded px-1 font-medium text-brand hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {t(`canal.${c}`)}
            </button>
          </React.Fragment>
        ))}
      </div>
      {vistaPrevia && (
        <div className="rounded-lg bg-subtle p-3">
          <p className="mb-2 text-xs text-fg-muted">{t('vistaPreviaNota')}</p>
          <p className="whitespace-pre-line text-[13px] leading-5 text-fg">{vistaPrevia}</p>
        </div>
      )}
    </Dialogo>
  );
}
