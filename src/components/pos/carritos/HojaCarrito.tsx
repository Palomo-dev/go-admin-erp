'use client';

/**
 * Hoja de un carrito (Figma 3353:212911, láminas 03, 03b, 09 y 09b): lateral en escritorio y
 * hoja de abajo en celular, SIN página propia. Productos, recorrido, visita (de la analítica de
 * la tienda), recordatorio «Tu carrito te espera» y, al pie, «Escribir por WhatsApp» (solo con
 * contacto) y «Ver pedido» (solo recuperado).
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ExternalLink, MessageSquare } from 'lucide-react';
import { HojaDetalle } from '@/components/kit/HojaDetalle';
import { clasesBoton, useEsEscritorio } from '@/components/kit';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/utils/Utils';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import type { DetalleCarrito, EventoRecorrido, FilaCarritoVista } from '@/lib/services/carritosService';
import { EnlacePedidoCarrito, InsigniaCarrito, MiniaturaLinea, rutaPedidoCarrito } from './piezasCarrito';
import { leerDetalleCarrito, useTiempoCarrito } from './usoCarritos';

export interface HojaCarritoProps {
  /** La fila que se abrió: pinta la cabecera mientras llega el detalle. */
  fila: FilaCarritoVista | null;
  abierto: boolean;
  onAbiertoChange: (abierto: boolean) => void;
  ahora: Date;
  onWhatsapp: (c: { id: string; nombre: string | null; productos: number }) => void;
  whatsappOcupado: boolean;
}

function Seccion({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-line py-4 first:pt-0 last:border-b-0">
      <h3 className="text-sm font-semibold text-fg-secondary">{titulo}</h3>
      {children}
    </section>
  );
}

export function HojaCarrito({ fila, abierto, onAbiertoChange, ahora, onWhatsapp, whatsappOcupado }: HojaCarritoProps) {
  const t = useTranslations('carritosVentas');
  const { formatear } = useMonedaOrganizacion();
  const tiempo = useTiempoCarrito();
  const escritorio = useEsEscritorio();
  const [detalle, setDetalle] = useState<DetalleCarrito | null>(null);
  const [error, setError] = useState(false);
  const [intento, setIntento] = useState(0);
  const id = fila?.id ?? null;

  useEffect(() => {
    if (!abierto || !id) return;
    const control = new AbortController();
    setError(false);
    setDetalle((d) => (d?.id === id ? d : null));
    leerDetalleCarrito(id, control.signal)
      .then(setDetalle)
      .catch((e: unknown) => {
        if ((e as { name?: string })?.name !== 'AbortError') setError(true);
      });
    return () => control.abort();
  }, [abierto, id, intento]);

  if (!fila) return null;
  const d = detalle?.id === fila.id ? detalle : null;
  const estado = d?.estado ?? fila.estado;
  const paso = d?.paso ?? fila.paso;
  const nombre = d?.contacto?.nombre ?? fila.contacto?.nombre ?? null;
  const conContacto = !!(d?.contacto ?? fila.contacto);
  const celularOculto = d?.contacto?.celularOculto ?? fila.contacto?.celularOculto ?? null;
  const tieneCelular = d?.contacto?.tieneCelular ?? fila.contacto?.tieneCelular ?? false;
  const pedidoId = d?.pedido?.id ?? fila.pedidoId;
  const pedidoNumero = d?.pedido?.numero ?? fila.pedidoNumero;
  const titulo = conContacto ? t('hoja.tituloContacto', { nombre: nombre ?? t('sinNombre') }) : t('hoja.tituloAnonimo');
  const ultimo = d?.ultimoMovimiento ?? fila.actualizado;

  const bajada = escritorio
    ? [
        estado === 'recuperado' && (d?.recuperadoEn ?? fila.recuperadoEn)
          ? t('hoja.subtituloRecuperado', { inicio: tiempo.dia(d?.creado ?? fila.creado), hora: tiempo.hora(d?.recuperadoEn ?? fila.recuperadoEn) })
          : t('hoja.subtitulo', { inicio: tiempo.dia(d?.creado ?? fila.creado), hora: tiempo.hora(ultimo) }),
        celularOculto ? t('hoja.celular', { numero: celularOculto }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  const subtitulo = escritorio
    ? `· ${t('hoja.paso', { paso: t(`pasos.${paso}`) })}`
    : `${t('hoja.paso', { paso: t(`pasos.${paso}`) })} · ${tiempo.hace(ultimo, ahora)}`;

  const insignia = (
    <span className="flex items-center gap-2">
      <InsigniaCarrito estado={estado} enVivo={fila.enVivo} />
      {estado === 'recuperado' && pedidoId && <EnlacePedidoCarrito id={pedidoId} numero={pedidoNumero} />}
    </span>
  );

  const verPedido = estado === 'recuperado' && pedidoId;
  const whatsapp = conContacto && tieneCelular;
  const pie =
    whatsapp || verPedido ? (
      <div className="flex w-full flex-col gap-2 sm:!w-full">
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {whatsapp && (
            <button
              type="button"
              disabled={whatsappOcupado}
              onClick={() => onWhatsapp({ id: fila.id, nombre, productos: d?.productos ?? fila.productos })}
              className={clasesBoton({ variante: verPedido ? 'secundario' : 'primario', tamano: 'md', className: 'w-full sm:w-auto' })}
            >
              <MessageSquare aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {t('hoja.escribirWhatsapp')}
            </button>
          )}
          {verPedido && (
            <Link href={rutaPedidoCarrito(pedidoId)} className={clasesBoton({ variante: 'primario', tamano: 'md', className: 'w-full sm:w-auto' })}>
              <ExternalLink aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {t('hoja.verPedido')}
            </Link>
          )}
        </div>
        <p className="text-xs text-fg-muted">
          {verPedido ? t('hoja.notaVerPedido', { numero: pedidoNumero ?? '—' }) : t('hoja.notaWhatsapp')}
        </p>
      </div>
    ) : undefined;

  return (
    <HojaDetalle
      abierto={abierto}
      onAbiertoChange={onAbiertoChange}
      titulo={titulo}
      bajada={bajada}
      insignia={insignia}
      subtitulo={subtitulo}
      pie={pie}
      ancho={480}
    >
      {error && !d ? (
        <div className="flex flex-col items-start gap-3 py-6">
          <p className="text-sm text-fg-secondary">{t('hoja.error')}</p>
          <button type="button" onClick={() => setIntento((n) => n + 1)} className={clasesBoton({ variante: 'secundario', tamano: 'sm' })}>
            {t('hoja.reintentar')}
          </button>
        </div>
      ) : !d ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full rounded-lg" />
          ))}
        </div>
      ) : (
        <CuerpoCarrito d={d} formatear={formatear} />
      )}
    </HojaDetalle>
  );
}

function CuerpoCarrito({ d, formatear }: { d: DetalleCarrito; formatear: (v: number) => string }) {
  const t = useTranslations('carritosVentas');
  const tiempo = useTiempoCarrito();
  const r = d.recordatorio;

  const textoEvento = (e: EventoRecorrido): string => {
    switch (e.tipo) {
      case 'entro':
        return t('hoja.eventos.entro', { fuente: t(`hoja.fuentes.${e.fuente ?? 'otros'}`) });
      case 'agrego':
        if (!e.producto) return t('hoja.eventos.agregoSinNombre');
        return e.mas ? t('hoja.eventos.agregoMas', { producto: e.producto, n: e.mas }) : t('hoja.eventos.agrego', { producto: e.producto });
      case 'compro':
        return e.pedido ? t('hoja.eventos.compro', { numero: e.pedido }) : t('hoja.eventos.comproSinNumero');
      default:
        return t(`hoja.eventos.${e.tipo}`);
    }
  };

  const recordatorio = (): { titulo: string; detalle: string | null } => {
    const correo = r.correoOculto ?? '—';
    switch (r.estado) {
      case 'enviado': {
        const partes = [r.clicEn ? t('hoja.rec.enviado.volvio', { correo, hora: tiempo.hora(r.clicEn) }) : t('hoja.rec.enviado.sinVolver', { correo })];
        if (r.segundoEn) partes.push(t('hoja.rec.enviado.segundo', { cuando: tiempo.diaA(r.segundoEn) }));
        return { titulo: t('hoja.rec.enviado.titulo', { cuando: tiempo.diaA(r.enviadoEn ?? '') }), detalle: partes.join(' ') };
      }
      case 'pendiente':
        return {
          titulo: t('hoja.rec.pendiente.titulo', { hora: r.saleEn ? tiempo.hora(r.saleEn) : '—' }),
          detalle: t('hoja.rec.pendiente.detalle', { correo, desde: r.desde, hasta: r.hasta }),
        };
      case 'cerrado': {
        const motivo = ['compro', 'baja', 'duplicado', 'vacio', 'agotado'].includes(r.motivo ?? '') ? t(`hoja.rec.cerrado.${r.motivo}`) : null;
        return { titulo: t('hoja.rec.cerrado.titulo'), detalle: motivo };
      }
      default:
        return { titulo: t(`hoja.rec.${r.estado}.titulo`), detalle: t(`hoja.rec.${r.estado}.detalle`) };
    }
  };
  const rec = recordatorio();

  const dispositivo = d.visita
    ? [d.visita.dispositivo ? t(`hoja.tiposDispositivo.${d.visita.dispositivo}`) : null, d.visita.sistema ? t(`hoja.sistemas.${d.visita.sistema}`) : null]
        .filter(Boolean)
        .join(' · ') || t('hoja.sinDato')
    : null;

  const nota =
    d.estado === 'recuperado' && d.pedido
      ? t('hoja.notaRecuperado', { numero: d.pedido.numero ?? '—' })
      : [t('hoja.notaPrecios'), d.paso !== 'pago' ? t('hoja.notaSinEnvio') : null].filter(Boolean).join(' ');

  return (
    <div className="flex flex-col">
      <Seccion titulo={t('hoja.productos', { n: d.lineas.length })}>
        <ul className="flex flex-col gap-3">
          {d.lineas.map((l, i) => (
            <li key={`${l.productId}-${i}`} className="flex items-center gap-3">
              <MiniaturaLinea m={{ nombre: l.nombre, imagen: l.imagen }} indice={i} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-fg">{l.nombre || '—'}</p>
                <p className="text-xs tabular-nums text-fg-muted">{t('hoja.linea', { cantidad: l.cantidad, precio: formatear(l.precio) })}</p>
              </div>
              <p className="shrink-0 text-sm font-semibold tabular-nums text-fg">{formatear(l.cantidad * l.precio)}</p>
            </li>
          ))}
        </ul>
        <div className="flex items-center justify-between border-t border-line pt-3">
          <p className="text-sm font-semibold text-fg">{t('hoja.total')}</p>
          <p className="text-sm font-semibold tabular-nums text-fg">{formatear(d.total)}</p>
        </div>
        <p className="text-xs text-fg-muted">{nota}</p>
      </Seccion>

      <Seccion titulo={t('hoja.recorrido')}>
        <ol className="flex flex-col gap-2.5">
          {d.recorrido.map((e, i) => (
            <li key={`${e.tipo}-${i}`} className="grid grid-cols-[3rem_0.75rem_1fr] items-start gap-2">
              <span className="text-xs tabular-nums leading-5 text-fg-muted">{tiempo.hora(e.en)}</span>
              <span aria-hidden="true" className={cn('mt-[7px] size-1.5 rounded-full', e.destacado ? 'bg-brand' : 'bg-line-strong')} />
              <span className={cn('text-sm leading-5', e.destacado ? 'text-fg' : 'text-fg-secondary')}>{textoEvento(e)}</span>
            </li>
          ))}
        </ol>
      </Seccion>

      <Seccion titulo={t('hoja.visita')}>
        {d.visita ? (
          <dl className="grid grid-cols-3 gap-3">
            <div className="min-w-0">
              <dt className="text-xs text-fg-muted">{t('hoja.dispositivo')}</dt>
              <dd className="truncate text-sm text-fg">{dispositivo}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-fg-muted">{t('hoja.ciudad')}</dt>
              <dd className="truncate text-sm text-fg">{d.visita.ciudad ?? t('hoja.sinDato')}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-fg-muted">{t('hoja.llegoDesde')}</dt>
              <dd className="truncate text-sm text-fg">{d.visita.fuente ? t(`hoja.fuentes.${d.visita.fuente}`) : t('hoja.sinDato')}</dd>
            </div>
          </dl>
        ) : (
          <p className="text-sm text-fg-muted">{t('hoja.sinVisita')}</p>
        )}
      </Seccion>

      <Seccion titulo={t('hoja.recordatorio')}>
        <div className="rounded-lg bg-subtle px-3 py-2.5">
          <p className="text-sm font-medium text-fg">{rec.titulo}</p>
          {rec.detalle && <p className="mt-0.5 text-xs text-fg-muted">{rec.detalle}</p>}
        </div>
      </Seccion>
    </div>
  );
}
