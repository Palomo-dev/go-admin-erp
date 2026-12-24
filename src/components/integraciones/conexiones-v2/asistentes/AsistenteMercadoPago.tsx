'use client';

/**
 * Mercado Pago se conecta de dos formas que se complementan (Figma 3371:352724, 01–03):
 *  - con credenciales: el cobro sale con el valor puesto y se confirma solo (`AsistenteLlaves`);
 *  - con el link de pago de la tienda: el comprador escribe el valor.
 * Con las dos, el link sale en la tienda cuando el pago con credenciales es rechazado.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AvisoTonal, FormField, TarjetaSeleccionable } from '@/components/kit';
import type { ItemCatalogo } from '@/lib/services/integrations/conexiones/clienteConexiones';
import { AsistenteLlaves } from './AsistenteLlaves';
import { AsistenteMercadoPagoLink, CLASE_CAMPO } from './AsistenteMercadoPagoLink';
import { MarcoAsistente } from './MarcoAsistente';

export type FormaMercadoPago = 'credenciales' | 'link';

export interface AsistenteMercadoPagoProps {
  item: ItemCatalogo;
  abierto: boolean;
  onCerrar: () => void;
  onConectado: (conexionId: string | null) => void;
  /** Conexión existente: reemplazar las llaves o editar el link, según `forma`. */
  conexionId?: string;
  sucursalId?: number;
  /** Forma ya elegida (desde el detalle); sin ella se pregunta primero. */
  forma?: FormaMercadoPago;
}

export function AsistenteMercadoPago({ item, abierto, onCerrar, onConectado, conexionId, sucursalId, forma }: AsistenteMercadoPagoProps) {
  const t = useTranslations('mercadoPagoLink');
  const tc = useTranslations('integracionesConexiones');
  const inicial = forma ?? (conexionId ? 'credenciales' : null);
  const [elegida, setElegida] = useState<FormaMercadoPago>('credenciales');
  const [confirmada, setConfirmada] = useState<FormaMercadoPago | null>(inicial);
  const [nombre, setNombre] = useState(t('forma.nombrePorDefecto'));

  useEffect(() => {
    if (abierto) return;
    setElegida('credenciales');
    setConfirmada(inicial);
    setNombre(t('forma.nombrePorDefecto'));
  }, [abierto, inicial, t]);

  if (confirmada === 'credenciales') {
    return <AsistenteLlaves item={item} abierto={abierto} onCerrar={onCerrar} onConectado={onConectado} conexionId={conexionId} sucursalId={sucursalId} />;
  }
  if (confirmada === 'link') {
    return (
      <AsistenteMercadoPagoLink
        abierto={abierto}
        onCerrar={onCerrar}
        onConectado={onConectado}
        conexionId={conexionId}
        nombre={nombre}
        onAtras={inicial ? undefined : () => setConfirmada(null)}
      />
    );
  }

  return (
    <MarcoAsistente
      abierto={abierto}
      onCerrar={onCerrar}
      servicioId="mercadopago"
      titulo={t('forma.titulo')}
      subtitulo={t('forma.subtitulo')}
      botones={[
        { etiqueta: tc('comun.cancelar'), onClick: onCerrar },
        { etiqueta: tc('comun.siguiente'), onClick: () => setConfirmada(elegida) },
      ]}
    >
      <div className="flex flex-col gap-3" role="radiogroup" aria-label={t('forma.subtitulo')}>
        {(['credenciales', 'link'] as const).map((f) => (
          <TarjetaSeleccionable
            key={f}
            rol="radio"
            orientacion="horizontal"
            titulo={t(`forma.${f}.titulo`)}
            descripcion={t(`forma.${f}.descripcion`)}
            seleccionada={elegida === f}
            onSeleccionar={() => setElegida(f)}
          />
        ))}
      </div>
      <p className="text-sm text-fg-secondary">{t('forma.lasDos')}</p>
      {elegida === 'link' && (
        <FormField etiqueta={t('forma.nombre')} ayuda={t('forma.nombreAyuda')}>
          <input type="text" autoComplete="off" maxLength={80} value={nombre} onChange={(e) => setNombre(e.target.value)} className={CLASE_CAMPO} />
        </FormField>
      )}
      <AvisoTonal tono="advertencia" titulo={t('forma.riesgo.titulo')} descripcion={t('forma.riesgo.descripcion')} />
    </MarcoAsistente>
  );
}
