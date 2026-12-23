'use client';

/**
 * Elige el asistente de conexión por `item.asistente` (Frente INT). Contrato fijo que usa la página
 * de Conexiones y el detalle («Reemplazar» con `conexionId`).
 * 'logistica', 'enlace' y 'avanzado' no tienen asistente aquí: la página navega a su ruta.
 */
import type { ItemCatalogo } from '@/lib/services/integrations/conexiones/clienteConexiones';
import { AsistenteDomicilios } from './AsistenteDomicilios';
import { AsistenteIcal } from './AsistenteIcal';
import { AsistenteLlaves } from './AsistenteLlaves';
import { AsistenteOauth } from './AsistenteOauth';
import { AsistenteOta } from './AsistenteOta';
import { AsistenteMercadoPago, type FormaMercadoPago } from './AsistenteMercadoPago';

export interface AsistenteConexionProps {
  item: ItemCatalogo;
  abierto: boolean;
  onCerrar: () => void;
  onConectado: (conexionId: string | null) => void;
  /** Conexión existente: reemplazar llaves («llaves») o seguir tras el OAuth (Meta, 85-42/43). */
  conexionId?: string;
  /** Sucursal elegida desde donde se pidió conectar (Métodos de pago): solo asistente «llaves». */
  sucursalId?: number;
  /** Mercado Pago: abre directo esa forma; sin ella pregunta «¿Cómo quieres cobrar?». */
  formaMercadoPago?: FormaMercadoPago;
}

/** Tipos de asistente que se abren en diálogo. */
export const ASISTENTES_EN_DIALOGO = ['llaves', 'ota', 'ical', 'domicilios', 'oauth'] as const;

export function tieneAsistente(item: Pick<ItemCatalogo, 'asistente'>): boolean {
  return (ASISTENTES_EN_DIALOGO as readonly string[]).includes(item.asistente);
}

export function AsistenteConexion({ item, abierto, onCerrar, onConectado, conexionId, sucursalId, formaMercadoPago }: AsistenteConexionProps) {
  if (item.id === 'mercadopago') {
    return <AsistenteMercadoPago item={item} abierto={abierto} onCerrar={onCerrar} onConectado={onConectado} conexionId={conexionId} sucursalId={sucursalId} forma={formaMercadoPago} />;
  }
  switch (item.asistente) {
    case 'llaves':
      return <AsistenteLlaves item={item} abierto={abierto} onCerrar={onCerrar} onConectado={onConectado} conexionId={conexionId} sucursalId={sucursalId} />;
    case 'ota':
      return <AsistenteOta item={item} abierto={abierto} onCerrar={onCerrar} onConectado={onConectado} />;
    case 'ical':
      return <AsistenteIcal item={item} abierto={abierto} onCerrar={onCerrar} onConectado={onConectado} />;
    case 'domicilios':
      return <AsistenteDomicilios item={item} abierto={abierto} onCerrar={onCerrar} />;
    case 'oauth':
      return <AsistenteOauth item={item} abierto={abierto} onCerrar={onCerrar} conexionId={conexionId} onConectado={onConectado} />;
    default:
      return null;
  }
}
