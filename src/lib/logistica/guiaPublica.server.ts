/**
 * Guía pública del envío que el chat de atención le manda al comprador (`ai-auto-response` →
 * `[ENVIAR_GUIA]`), servida en `/g/<token>` SIN sesión. Solo servidor.
 *
 * - El token es el de `guiaEnvioChat.ts` (HMAC con una clave derivada del secreto interno del chat,
 *   `AI_INTERNAL_SECRET` o `get_ai_internal_secret`), con organización, envío y vencimiento
 *   (7 días). Inválido, vencido, de otra organización o envío cancelado → null, sin decir por qué.
 * - Los textos salen de LA MISMA plantilla de Logística: `enviosParaGuias` → `datosRotuloDeEnvio`
 *   → `rotulosParaImprimir` → `textosRotulo`, con `datosServidorDeRotulos` para el QR firmado de
 *   la tienda. Es exactamente lo que imprime la tienda: sin productos, precios, SKU ni el TRK
 *   interno; marca de la tienda, nunca la de GO Admin.
 * - Service role SOLO tras validar la firma, y todo filtrado por la organización del token.
 */
import { createTranslator, type AbstractIntlMessages } from 'next-intl';
import type { ShipmentLabelPayload } from '@printing';
import { getServiceClient } from '@/lib/supabase/server-service';
import { enviosParaGuias } from '@/lib/services/logistica/despachoService';
import { getOrganizationTimezone } from '@/lib/services/organizationTimezoneService';
import { resolverContextoMoneda } from '@/lib/services/monedaOrganizacion';
import { contextoMoneda, formatMoneda } from '@/lib/utils/moneda';
import { formatDateTimeInTz } from '@/lib/utils/dateDisplay';
import { datosRotuloDeEnvio, formatearDiaCorto, rotulosParaImprimir, textosRotulo, type TraducirRotulo } from './rotuloEnvio';
import { datosServidorDeRotulos } from './datosServidorRotulos.server';
import { verificarEnlaceGuia } from '../../../supabase/functions/_shared/ai-chat/guiaEnvioChat';

let secretoCache: string | null = null;

/** Secreto interno del chat (el mismo con que firma `ai-auto-response`). null = falla cerrado. */
async function secretoInterno(): Promise<string | null> {
  if (secretoCache) return secretoCache;
  const desdeEntorno = process.env.AI_INTERNAL_SECRET;
  if (desdeEntorno) return (secretoCache = desdeEntorno);
  const { data, error } = await getServiceClient().rpc('get_ai_internal_secret');
  if (error || !data) {
    console.error('[guiaPublica] no se pudo leer el secreto interno', { message: error?.message });
    return null;
  }
  secretoCache = String(data);
  return secretoCache;
}

export interface GuiaPublica {
  /** Un rótulo por paquete (10 × 15), ya con todos sus textos. */
  rotulos: ShipmentLabelPayload[];
  guia: string;
  tienda: string | null;
  /** Vencimiento del enlace (ISO). */
  vence: string;
}

/** Valida el token y arma la guía. Cualquier fallo → null (la página dice «enlace no disponible»). */
export async function cargarGuiaPublica(token: string): Promise<GuiaPublica | null> {
  try {
    const secreto = await secretoInterno();
    if (!secreto) return null;
    const v = await verificarEnlaceGuia(secreto, token, Math.floor(Date.now() / 1000));
    if (!v) return null;
    const db = getServiceClient();
    const { data: estado, error } = await db
      .from('shipments')
      .select('status')
      .eq('organization_id', v.organizationId)
      .eq('id', v.envioId)
      .maybeSingle();
    if (error || !estado || (estado as { status?: string }).status === 'cancelled') return null;
    const [envio] = await enviosParaGuias(db, v.organizationId, [v.envioId]);
    if (!envio) return null;
    const [servidor, zona, moneda, mensajes] = await Promise.all([
      datosServidorDeRotulos(db, v.organizationId, [{ id: envio.id, source_type: envio.source_type ?? null, source_id: envio.source_id ?? null }]),
      getOrganizationTimezone(v.organizationId, db),
      resolverContextoMoneda(db, v.organizationId),
      import('../../../messages/es.json').then((m) => ((m as unknown as { default?: AbstractIntlMessages }).default ?? m) as unknown as AbstractIntlMessages),
    ]);
    const locale = moneda.locale;
    const datos = datosRotuloDeEnvio(envio, {
      formatearMonto: (monto, codigo) => formatMoneda(monto, codigo && codigo.toUpperCase() !== moneda.code ? contextoMoneda(codigo, { locale }) : moneda),
      formatearFecha: (iso) => formatDateTimeInTz(iso, zona, { locale, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }),
      formatearDia: (dia) => formatearDiaCorto(dia, locale),
      servidor,
    });
    const t = createTranslator({ locale: 'es', messages: mensajes, namespace: 'logistica.rotulo' }) as unknown as TraducirRotulo;
    const peso = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    const rotulos = rotulosParaImprimir([datos], 1).map((d) => textosRotulo(d, t, (kg) => peso.format(kg)));
    return { rotulos, guia: datos.numero, tienda: datos.remitente.tienda, vence: new Date(v.expira * 1000).toISOString() };
  } catch (err) {
    console.error('[guiaPublica] no se pudo armar la guía', { message: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
