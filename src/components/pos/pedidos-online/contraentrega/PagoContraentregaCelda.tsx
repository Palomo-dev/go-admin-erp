'use client';

/**
 * Celda «Pago» de un pedido contraentrega en el listado (Figma 3014:194407, pantalla 04):
 * insignia «Contraentrega» con «Cobrar $ X» debajo, o «Anticipo vence HH:MM» mientras el anticipo
 * está pendiente. La hora va en la zona de la organización.
 */
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/kit';
import { formatTimeInTz } from '@/lib/utils/dateDisplay';
import {
  cobrarAlEntregar,
  esPedidoContraentrega,
  estadoAnticipo,
  pagadoPorAnticipo,
  type PedidoContraentrega,
} from '@/lib/pos/pedidosWeb/contraentregaPedido';
import { metodoDePago } from '@/lib/pos/pedidosWeb/metodoDePago';

const CERRADOS = new Set(['cancelled', 'rejected', 'refunded', 'expired']);

/**
 * ¿La celda de pago de este pedido es la de contraentrega? (sin pagar del todo y abierto). Pagado
 * al 100 % con el anticipo (SG-40) no: no hay nada que cobrar en la puerta («Cobrar $0»); va con
 * `PagadoPorAnticipoCelda`.
 */
export function muestraCeldaContraentrega(o: PedidoContraentrega): boolean {
  return esPedidoContraentrega(o) && o.payment_status !== 'paid' && !CERRADOS.has(o.status ?? '') && !pagadoPorAnticipo(o);
}

/** ¿La celda de pago es «Pagado» con la pasarela del anticipo? (contraentrega pagada al 100 %). */
export function muestraCeldaPagadoPorAnticipo(o: PedidoContraentrega): boolean {
  return pagadoPorAnticipo(o);
}

/**
 * «Pagado» de una contraentrega que el cliente pagó al 100 % con el anticipo (SG-40), con la
 * pasarela con la que pagó debajo. Lo mismo que se ve en un pedido pagado en línea.
 */
export function PagadoPorAnticipoCelda({ pedido }: { pedido: PedidoContraentrega & { advance_gateway?: string | null } }) {
  const t = useTranslations('contraentregaPedidos');
  const pasarela = pedido.advance_gateway ? metodoDePago({ payment_method: pedido.advance_gateway }) : null;
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <StatusBadge estado="paid" etiqueta={t('lista.pagado')} tono="exito" tamano="sm" />
      <span className="truncate text-xs text-fg-secondary">{pasarela ? t('lista.pagadoCon', { pasarela }) : t('lista.pagadoAnticipo')}</span>
    </div>
  );
}

export function PagoContraentregaCelda({
  pedido,
  timezone,
  formatear,
}: {
  pedido: PedidoContraentrega;
  timezone: string;
  formatear: (n: number) => string;
}) {
  const t = useTranslations('contraentregaPedidos');
  const estado = estadoAnticipo(pedido);
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <StatusBadge estado="cod" etiqueta={t('lista.insignia')} tono="informacion" tamano="sm" />
      {estado === 'pendiente' && pedido.advance_due_at ? (
        <span className="truncate text-xs text-warning-text">
          {t('lista.anticipoVence', { hora: formatTimeInTz(pedido.advance_due_at, timezone) })}
        </span>
      ) : (
        <span className="truncate text-xs text-fg-secondary">{t('lista.cobrar', { valor: formatear(cobrarAlEntregar(pedido)) })}</span>
      )}
    </div>
  );
}
