'use client';

/**
 * Cuerpo de la tarjeta «Pagos» cuando el pedido se paga con el link de Mercado Pago (Figma
 * 3371:352724, 08): el comprador avisó que pagó y falta verificarlo (H), o llegó menos del total (H2).
 */
import { useLocale, useTranslations } from 'next-intl';
import { MessageSquare, Search } from 'lucide-react';
import { FilaDato, ListaDatos, clasesBoton } from '@/components/kit';
import { cn } from '@/utils/Utils';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import { formatTimeInTz } from '@/lib/utils/dateDisplay';
import { metodoDePago } from '@/lib/pos/pedidosWeb/metodoDePago';
import { historialIntentos, primerNombre, ultimoIntento } from '@/lib/pos/pedidosWeb/intentosPago';
import { ChipPasarela } from './ChipPasarela';
import { HistorialIntentos } from './HistorialIntentos';
import type { PedidoConStock } from './TarjetaPagosIntentos';
import type { DatosIntentosPago } from './useIntentosPago';
import { useAccionesPago } from './useAccionesPago';
import { useTextosPago } from './useTextosPago';

/** «Verificar pago»: el mismo botón en la tarjeta y en la barra fija del celular. */
export function BotonVerificarPago({ onClick, tamano = 'md', deshabilitado, className }: { onClick: () => void; tamano?: 'md' | 'lg'; deshabilitado?: boolean; className?: string }) {
  const t = useTranslations('mercadoPagoLink.verificar');
  return (
    <button type="button" className={clasesBoton({ variante: 'primario', tamano, anchoCompleto: true, className })} onClick={onClick} disabled={deshabilitado}>
      <Search aria-hidden="true" className={tamano === 'lg' ? 'size-5' : 'size-4'} strokeWidth={1.5} />
      {t('boton')}
    </button>
  );
}

export function CuerpoPagoLink({
  order,
  estado,
  datos,
  timezone,
  recibido,
  movil = false,
  onVerificar,
}: {
  order: PedidoConStock;
  estado: 'H' | 'H2';
  datos: DatosIntentosPago;
  timezone: string;
  /** Lo que ya entró por este pedido (abonos). */
  recibido: number;
  /** Copia de arriba en el celular: «Verificar pago» va en la barra fija. */
  movil?: boolean;
  /** Sin permiso de marcar pagado no se muestra el botón. */
  onVerificar?: () => void;
}) {
  const { t } = useTextosPago();
  const locale = useLocale();
  const { formatear } = useMonedaOrganizacion();
  const acciones = useAccionesPago(order, estado, datos, timezone);
  const aviso = ultimoIntento(datos.intentos, 'order');
  const total = Number(order.total) || 0;
  const nombre = primerNombre(order.customer_name || order.customer?.full_name);
  const fechaHora = (iso: string) =>
    t('valores.fechaHora', {
      fecha: new Intl.DateTimeFormat(locale, { timeZone: timezone, day: 'numeric', month: 'short' }).format(new Date(iso)),
      hora: formatTimeInTz(iso, timezone),
    });

  return (
    <div className="space-y-3">
      <ListaDatos>
        <FilaDato etiqueta={t('filas.estado')} valor={t(estado === 'H' ? 'valores.porVerificar' : 'valores.incompleto')} tono="advertencia" />
        <FilaDato
          etiqueta={t('filas.metodo')}
          valor={
            <span className="inline-flex min-w-0 items-center justify-end gap-1.5">
              <ChipPasarela pasarela="mercadopago" />
              <span className="truncate">{metodoDePago({ payment_method: order.payment_method })}</span>
            </span>
          }
        />
        {estado === 'H' && aviso && (
          <>
            <FilaDato etiqueta={t('filas.compradorAviso')} valor={fechaHora(aviso.created_at)} />
            <FilaDato etiqueta={t('filas.operacion')} valor={aviso.reference ?? t('valores.sinVerificar')} />
          </>
        )}
        {estado === 'H' && order.status === 'pending' && datos.venceAt && (
          <FilaDato etiqueta={t('filas.apartadosHasta')} valor={fechaHora(datos.venceAt)} />
        )}
        <FilaDato etiqueta={t('filas.importe')} valor={formatear(total)} tono="fuerte" />
        {estado === 'H2' && (
          <>
            <FilaDato etiqueta={t('filas.recibido')} valor={formatear(recibido)} />
            <FilaDato etiqueta={t('filas.falta')} valor={formatear(Math.max(total - recibido, 0))} tono="advertencia" />
          </>
        )}
      </ListaDatos>
      <HistorialIntentos
        intentos={historialIntentos(estado, order, datos.intentos, datos.venceAt)}
        concepto="order"
        plazoMinutos={datos.plazoMinutos}
        timezone={timezone}
        formatear={formatear}
      />
      <div className="flex flex-col gap-2">
        {onVerificar && <BotonVerificarPago onClick={onVerificar} className={cn(movil && 'hidden sm:inline-flex')} />}
        <button type="button" className={clasesBoton({ variante: 'secundario', tamano: 'md', anchoCompleto: true })} onClick={acciones.enviar} disabled={acciones.ocupado}>
          <MessageSquare aria-hidden="true" className="size-4" strokeWidth={1.5} />
          {nombre ? t('acciones.escribirA', { nombre }) : t('acciones.escribir')}
        </button>
      </div>
    </div>
  );
}
