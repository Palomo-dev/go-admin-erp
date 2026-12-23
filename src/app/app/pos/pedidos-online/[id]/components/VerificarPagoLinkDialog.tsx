'use client';

/**
 * «Verificar pago de WO-…» (Figma 3371:352724, 09 y 10): pagos que llegaron a la cuenta de Mercado
 * Pago de la tienda y pueden ser los de este pedido. GO Admin propone el que calza exacto; confirma
 * la persona. Si no aparece (o no hay Access Token), se busca por número de operación o se escriben
 * el número y el valor.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Search } from 'lucide-react';
import { AvisoTonal, CampoNumero, Dialogo, FilaDato, FormField, ListaDatos, Skeleton, TarjetaSeleccionable, clasesBoton } from '@/components/kit';
import { Checkbox } from '@/components/ui/checkbox';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { getOrganizationId } from '@/lib/hooks/useOrganization';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import {
  numeroOperacion,
  ordenarParaVerificar,
  pagoPropuesto,
  resultadoDelPago,
  sePuedeElegir,
  type PagoParaVerificar,
  type RespuestaPagosLink,
} from '@/lib/pagos/pagoLinkMercadoPago';
import type { PagoLinkElegido } from '@/lib/services/webOrderConfirmationService';
import type { WebOrder } from '@/lib/services/webOrdersService';
import type { ResultadoVerificarPago } from '../hooks/useWebOrderDetail';

const CLASE_CAMPO =
  'h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-tertiary focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30 aria-[invalid=true]:border-danger';

async function buscar(orderId: string, operacion?: string): Promise<RespuestaPagosLink> {
  const org = getOrganizationId();
  const r = await fetch(`/api/web-orders/${encodeURIComponent(orderId)}/pago-link${operacion ? `?operacion=${operacion}` : ''}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: org > 0 ? { 'x-organization-id': String(org) } : {},
  });
  if (!r.ok) throw new Error(`pago-link ${r.status}`);
  return (await r.json()) as RespuestaPagosLink;
}

export interface VerificarPagoLinkDialogProps {
  order: WebOrder;
  abierto: boolean;
  onAbiertoChange: (abierto: boolean) => void;
  /** Operación que escribió el comprador al avisar, si la dio. */
  operacionAvisada?: string | null;
  cargando: boolean;
  onVerificar: (pago: PagoLinkElegido, avisar: boolean) => Promise<ResultadoVerificarPago>;
}

export function VerificarPagoLinkDialog({ order, abierto, onAbiertoChange, operacionAvisada, cargando, onVerificar }: VerificarPagoLinkDialogProps) {
  const t = useTranslations('mercadoPagoLink.verificar');
  const { formatDateTime } = useFormatDate(order.branch_id);
  const { formatear } = useMonedaOrganizacion();
  const [datos, setDatos] = useState<RespuestaPagosLink | null>(null);
  const [falloCarga, setFalloCarga] = useState(false);
  const [elegida, setElegida] = useState<string | null>(null);
  const [numero, setNumero] = useState('');
  const [valor, setValor] = useState<number | null>(null);
  /** La operación escrita no apareció en Mercado Pago (o no hay con qué buscarla): se pide el valor. */
  const [aMano, setAMano] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [errorNumero, setErrorNumero] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [avisar, setAvisar] = useState(true);
  const vuelta = useRef(0);

  const cargar = useCallback(async () => {
    const esta = ++vuelta.current;
    setDatos(null);
    setFalloCarga(false);
    setElegida(null);
    setNumero(operacionAvisada ?? '');
    setValor(null);
    setAMano(false);
    setErrorNumero(null);
    setError(null);
    setAvisar(true);
    try {
      const r = await buscar(order.id);
      if (esta !== vuelta.current) return;
      setDatos(r);
      const avisada = r.pagos.find((p) => p.operacion === operacionAvisada && sePuedeElegir(p));
      setElegida(avisada?.operacion ?? pagoPropuesto(r.pagos));
      setAMano(!r.conToken || r.sinRespuesta);
    } catch {
      if (esta === vuelta.current) setFalloCarga(true);
    }
  }, [order.id, operacionAvisada]);

  useEffect(() => {
    if (abierto) void cargar();
    else vuelta.current += 1;
  }, [abierto, cargar]);

  const operacion = numeroOperacion(numero);
  const pago = datos?.pagos.find((p) => p.operacion === elegida) ?? null;
  const manual: PagoLinkElegido | null = !pago && aMano && operacion && valor && valor > 0 ? { operacion, monto: valor, origen: 'manual' } : null;
  const listo: PagoLinkElegido | null = pago ? { operacion: pago.operacion, monto: pago.monto, origen: 'busqueda' } : manual;
  const saldo = datos?.saldo ?? 0;
  const resultado = listo ? resultadoDelPago(listo.monto, saldo) : null;

  const buscarNumero = async () => {
    setError(null);
    if (!operacion) {
      setErrorNumero(t('errores.OPERACION_INVALIDA'));
      return;
    }
    setErrorNumero(null);
    const conocido = datos?.pagos.find((p) => p.operacion === operacion);
    if (conocido) {
      if (sePuedeElegir(conocido)) setElegida(operacion);
      else setErrorNumero(calce(conocido));
      return;
    }
    const esta = vuelta.current;
    setBuscando(true);
    try {
      const r = await buscar(order.id, operacion);
      if (esta !== vuelta.current) return;
      const hallado = r.pagos[0];
      if (!hallado) {
        setElegida(null);
        setAMano(true);
        setErrorNumero(t(r.sinRespuesta ? 'sinRespuesta' : 'noAparece'));
        return;
      }
      setDatos((d) => (d ? { ...d, pagos: ordenarParaVerificar([...d.pagos.filter((p) => p.operacion !== hallado.operacion), hallado]) } : r));
      if (sePuedeElegir(hallado)) setElegida(hallado.operacion);
      else setErrorNumero(calce(hallado));
    } catch {
      if (esta === vuelta.current) setErrorNumero(t('errorCarga'));
    } finally {
      setBuscando(false);
    }
  };

  function calce(p: PagoParaVerificar): string {
    if (p.calce === 'usado') return p.usadoEn ? t('calce.usadoEn', { pedido: p.usadoEn }) : t('calce.usado');
    if (p.calce === 'falta') return t('calce.falta', { monto: formatear(Math.max(saldo - p.monto, 0)) });
    if (p.calce === 'sobra') return t('calce.sobra', { monto: formatear(Math.max(p.monto - saldo, 0)) });
    return t(`calce.${p.calce}`);
  }

  const confirmar = async () => {
    if (!listo || !resultado) return;
    setError(null);
    const r = await onVerificar(listo, avisar && resultado.completo);
    if (r.ok) onAbiertoChange(false);
    else setError(r.codigo === 'OPERACION_YA_USADA' && r.pedido ? t('errores.yaUsadaEn', { pedido: r.pedido }) : t(`errores.${r.codigo}`));
  };

  const cargandoPagos = !datos && !falloCarga;

  return (
    <Dialogo
      abierto={abierto}
      onAbiertoChange={onAbiertoChange}
      titulo={t('titulo', { numero: order.order_number })}
      descripcion={t(datos && !datos.conToken ? 'descripcionManual' : 'descripcion')}
      icono={Search}
      ancho={560}
      primario={{
        etiqueta: t(resultado && !resultado.completo ? 'registrarAbono' : 'confirmar'),
        onClick: () => void confirmar(),
        cargando,
        deshabilitada: !listo || buscando,
        motivo: listo ? undefined : t('eligePago'),
      }}
    >
      <div className="space-y-4">
        {cargandoPagos && (
          <div className="space-y-2" role="status" aria-label={t('buscando')}>
            <Skeleton className="h-16 w-full rounded-xl" />
            <Skeleton className="h-16 w-full rounded-xl" />
          </div>
        )}
        {falloCarga && <AvisoTonal tono="peligro" titulo={t('errorCarga')} accion={{ etiqueta: t('reintentar'), onClick: () => void cargar() }} />}
        {datos && datos.conToken && datos.sinRespuesta && <AvisoTonal tono="advertencia" titulo={t('sinRespuesta')} compacto />}
        {datos && datos.conToken && !datos.sinRespuesta && datos.pagos.length === 0 && (
          <AvisoTonal tono="informacion" titulo={t('sinPagos')} descripcion={t('sinPagosDetalle')} compacto />
        )}

        {datos && datos.pagos.length > 0 && (
          <div role="radiogroup" aria-label={t('pagosEncontrados')} className="space-y-2">
            <p className="text-sm font-medium text-fg">{t('pagosEncontrados')}</p>
            {datos.pagos.map((p) => (
              <TarjetaSeleccionable
                key={p.operacion}
                orientacion="horizontal"
                className="w-full"
                seleccionada={p.operacion === elegida}
                deshabilitada={!sePuedeElegir(p)}
                onSeleccionar={() => {
                  setElegida(p.operacion);
                  setErrorNumero(null);
                  setError(null);
                }}
                titulo={`${formatear(p.monto)} · ${calce(p)}`}
                descripcion={[
                  p.fecha ? formatDateTime(p.fecha) : null,
                  t(p.calce === 'no_aprobado' ? 'operacion' : 'operacionAprobada', { numero: p.operacion }),
                ].filter(Boolean).join(' · ')}
              />
            ))}
          </div>
        )}

        {datos && (
          <FormField etiqueta={t(datos.conToken ? 'numeroNoAparece' : 'numero')} ayuda={t('numeroAyuda')} error={errorNumero}>
            {(campo) => (
              <div className="flex gap-2">
                <input
                  id={campo.id}
                  aria-describedby={campo['aria-describedby']}
                  aria-invalid={campo['aria-invalid']}
                  className={CLASE_CAMPO}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={30}
                  value={numero}
                  onChange={(e) => {
                    setNumero(e.target.value);
                    setErrorNumero(null);
                    if (aMano) setElegida(null);
                  }}
                />
                {datos.conToken && (
                  <button type="button" className={clasesBoton({ variante: 'secundario', tamano: 'md' })} onClick={() => void buscarNumero()} disabled={buscando || !numero.trim()}>
                    {buscando ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Search aria-hidden="true" className="size-4" strokeWidth={1.5} />}
                    {t('buscar')}
                  </button>
                )}
              </div>
            )}
          </FormField>
        )}
        {datos && aMano && !pago && (
          <FormField etiqueta={t('valor')} ayuda={t('valorAyuda')}>
            <CampoNumero valor={valor} onValorChange={setValor} prefijo="$" minimo={0} />
          </FormField>
        )}

        {datos && (
          <ListaDatos className="rounded-lg bg-subtle px-3 py-2">
            <FilaDato etiqueta={t('resumen.total')} valor={formatear(datos.total)} />
            {datos.abonado > 0 && <FilaDato etiqueta={t('resumen.abonado')} valor={formatear(datos.abonado)} />}
            {listo && resultado && (
              <>
                <FilaDato etiqueta={t('resumen.elegido')} valor={formatear(listo.monto)} />
                <FilaDato etiqueta={t('resumen.porCobrar')} valor={formatear(resultado.falta)} />
                {resultado.sobra > 0 && <FilaDato etiqueta={t('resumen.sobra')} valor={formatear(resultado.sobra)} tono="advertencia" />}
                <FilaDato etiqueta={t('resumen.queda')} valor={t(resultado.completo ? 'resumen.pagado' : 'resumen.incompleto')} tono={resultado.completo ? 'exito' : 'advertencia'} />
              </>
            )}
          </ListaDatos>
        )}
        {resultado?.completo && (
          <label className="flex items-center gap-2 text-sm text-fg">
            <Checkbox checked={avisar} onCheckedChange={(v) => setAvisar(v === true)} />
            {t('avisar')}
          </label>
        )}
        {datos && <p className="text-[13px] text-fg-secondary">{t(resultado && !resultado.completo ? 'notaAbono' : 'nota')}</p>}
        {error && <AvisoTonal tono="peligro" titulo={error} rol="alert" compacto />}
      </div>
    </Dialogo>
  );
}
