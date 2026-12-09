/**
 * SG-40 · Contraentrega pagada al 100 % con el anticipo (decisiones del Contador DIAN, 2026-12-07).
 *
 * Al confirmar ese pedido, el pedido queda PAGADO (`web_orders.payment_status = 'paid'`) y la venta
 * sin saldo por cobrar (`sales.payment_status = 'paid'`, `balance = 0`) SIN reconocer el ingreso:
 * `sales.status` sigue «pending» (el devengo Dr 1305 / Cr 4135 sale al entregar), sin factura, sin
 * cartera y con el anticipo en 2805. Lo hace UNA función de la base, idempotente:
 * `fn_pedido_web_anticipo_total_marcar_pagado` (migración propuesta SG-40, pendiente del OK de Juan).
 *
 * Mientras la función no exista en la base no se hace nada: poner `paid` desde aquí sin la migración
 * haría que `trg_auto_journal_web_order` creara al entregar una factura antedatada sin cruzar el
 * anticipo. Nunca lanza: la confirmación del pedido no depende de esto.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { anticipoCubreTotal, type PedidoContraentrega } from '@/lib/pos/pedidosWeb/contraentregaPedido';
import { esFuncionAusente } from './webOrderConfirmacionCompleta';

export type ResultadoMarcarPagadoAnticipo = 'marcado' | 'ya_pagado' | 'no_aplica' | 'funcion_ausente' | 'error';

export const RPC_MARCAR_PAGADO_ANTICIPO = 'fn_pedido_web_anticipo_total_marcar_pagado';

export async function marcarPagadoPorAnticipoTotal(
  client: Pick<SupabaseClient, 'rpc'>,
  order: PedidoContraentrega & { id: string; order_number?: string | null },
): Promise<ResultadoMarcarPagadoAnticipo> {
  if (!anticipoCubreTotal(order)) return 'no_aplica';
  try {
    const { data, error } = await client.rpc(RPC_MARCAR_PAGADO_ANTICIPO, { p_order_id: order.id });
    if (error) {
      if (esFuncionAusente(error)) return 'funcion_ausente';
      console.error('[SG-40] No se pudo marcar pagado el pedido pagado con el anticipo', {
        pedido: order.order_number ?? order.id,
        code: (error as { code?: string }).code,
      });
      return 'error';
    }
    const r = (data ?? {}) as { resultado?: string };
    if (r.resultado === 'marcado') return 'marcado';
    if (r.resultado === 'ya_pagado') return 'ya_pagado';
    return 'no_aplica';
  } catch (err) {
    console.error('[SG-40] No se pudo marcar pagado el pedido pagado con el anticipo', { pedido: order.order_number ?? order.id, err });
    return 'error';
  }
}
