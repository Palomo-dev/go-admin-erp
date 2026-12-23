'use client';

/**
 * Detalle de una conexión de Mercado Pago: los datos del link de pago y la otra forma de cobrar
 * (con credenciales o con link), que se complementan y ninguna depende de la otra.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ExternalLink } from 'lucide-react';
import { FilaDato, ListaDatos, Tarjeta, clasesBoton } from '@/components/kit';
import type { FormaMercadoPago } from './asistentes/AsistenteMercadoPago';

export function TarjetaLinkMercadoPago({ link, nombreCobro, buscaPagos, onEditar }: { link: string | null; nombreCobro: string | null; buscaPagos: boolean; onEditar?: () => void }) {
  const t = useTranslations('mercadoPagoLink');
  return (
    <Tarjeta
      titulo={t('detalle.titulo')}
      accion={
        onEditar && (
          <button type="button" className={clasesBoton({ variante: 'fantasma', tamano: 'sm' })} onClick={onEditar}>
            {t('detalle.editar')}
          </button>
        )
      }
    >
      <ListaDatos etiqueta={t('detalle.titulo')}>
        <FilaDato
          etiqueta={t('filas.link')}
          valor={
            link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 break-all text-brand hover:underline">
                {link}
                <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
              </a>
            ) : (
              '—'
            )
          }
        />
        <FilaDato etiqueta={t('filas.nombre')} valor={nombreCobro ?? '—'} />
        <FilaDato etiqueta={t('filas.buscar')} valor={t(buscaPagos ? 'valores.buscarSi' : 'valores.buscarNo')} />
        <FilaDato etiqueta={t('filas.confirmacion')} valor={t(buscaPagos ? 'valores.automatica' : 'valores.aMano')} />
      </ListaDatos>
    </Tarjeta>
  );
}

export function TarjetaOtraFormaMercadoPago({ forma, otra, onConectar }: { forma: FormaMercadoPago; otra: string | null; onConectar: (forma: FormaMercadoPago) => void }) {
  const t = useTranslations('mercadoPagoLink');
  const laOtra: FormaMercadoPago = forma === 'link' ? 'credenciales' : 'link';
  return (
    <Tarjeta titulo={t(otra ? 'otra.lasDosTitulo' : `otra.${laOtra}.titulo`)}>
      <p className="text-sm text-fg-secondary">{t(otra ? 'otra.lasDosDescripcion' : `otra.${laOtra}.descripcion`)}</p>
      {otra ? (
        <Link href={`/app/integraciones/conexiones/${otra}`} className={clasesBoton({ variante: 'secundario', tamano: 'sm', className: 'mt-3' })}>
          {t(`otra.${laOtra}.ver`)}
        </Link>
      ) : (
        <button type="button" className={clasesBoton({ variante: 'secundario', tamano: 'sm', className: 'mt-3' })} onClick={() => onConectar(laOtra)}>
          {t(`otra.${laOtra}.conectar`)}
        </button>
      )}
    </Tarjeta>
  );
}
