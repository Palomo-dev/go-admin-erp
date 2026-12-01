'use client';

/**
 * Piezas pequeñas de «Ventas › Carritos» que comparten la fila, la tarjeta móvil y la hoja:
 * insignia de estado, enlace al pedido recuperado, miniaturas (hasta 3 y «+N») y el botón de
 * WhatsApp (solo con contacto).
 */
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, MessageSquare, Package } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { clasesBoton } from '@/components/kit';
import { cn } from '@/utils/Utils';
import { MINIATURAS_CARRITO, type EstadoCarrito, type MiniaturaCarrito } from '@/lib/services/carritosService';

export const rutaPedidoCarrito = (id: string) => `/app/pos/pedidos-online/${encodeURIComponent(id)}`;

/**
 * «● En vivo» (verde con punto: movimiento en los últimos 5 min, como Inicio), «Activo» (contorno,
 * menos de 1 h sin movimiento), «Abandonado» (gris), «Recuperado ✓» (azul).
 */
export function InsigniaCarrito({ estado, enVivo = false, tamano = 'sm' }: { estado: EstadoCarrito; enVivo?: boolean; tamano?: 'sm' | 'md' }) {
  const t = useTranslations('carritosVentas');
  if (estado === 'activo' && enVivo) {
    return (
      <Badge tono="exito" apariencia="contorno" punto tamano={tamano}>
        {t('estados.enVivo')}
      </Badge>
    );
  }
  if (estado === 'activo') {
    return (
      <Badge tono="neutro" apariencia="contorno" tamano={tamano}>
        {t('estados.activo')}
      </Badge>
    );
  }
  if (estado === 'recuperado') {
    return (
      <Badge tono="informacion" apariencia="contorno" tamano={tamano}>
        {t('estados.recuperado')}
        <Check aria-hidden="true" className="size-3" strokeWidth={2} />
      </Badge>
    );
  }
  return (
    <Badge tono="neutro" apariencia="suave" tamano={tamano}>
      {t('estados.abandonado')}
    </Badge>
  );
}

/** «WO-000123» subrayado: abre el pedido en Pedidos online. */
export function EnlacePedidoCarrito({ id, numero }: { id: string; numero: string | null }) {
  const t = useTranslations('carritosVentas');
  const texto = numero ?? '—';
  return (
    <Link
      href={rutaPedidoCarrito(id)}
      onClick={(e) => e.stopPropagation()}
      aria-label={t('verPedido', { numero: texto })}
      className="text-sm font-medium text-link underline underline-offset-2 hover:text-brand-deep focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
    >
      {texto}
    </Link>
  );
}

const FONDOS = ['bg-brand-tint', 'bg-warning-subtle', 'bg-danger-subtle', 'bg-success-subtle'] as const;

function Miniatura({ m, indice, tamano }: { m: MiniaturaCarrito; indice: number; tamano: 'sm' | 'md' }) {
  const [fallo, setFallo] = useState(false);
  const caja = tamano === 'sm' ? 'size-6 rounded-md' : 'size-10 rounded-lg';
  return (
    <span
      title={m.nombre || undefined}
      className={cn('flex shrink-0 items-center justify-center overflow-hidden border border-surface text-fg-secondary', caja, FONDOS[indice % FONDOS.length])}
    >
      {m.imagen && !fallo ? (
        // eslint-disable-next-line @next/next/no-img-element -- miniaturas de Storage de cualquier tienda: sin dominios fijos en next/image
        <img src={m.imagen} alt="" loading="lazy" className="size-full object-cover" onError={() => setFallo(true)} />
      ) : (
        <Package aria-hidden="true" className={tamano === 'sm' ? 'size-3' : 'size-4'} strokeWidth={1.5} />
      )}
    </span>
  );
}

/** Hasta 3 miniaturas encimadas y luego «+N» (decisión del dueño). */
export function MiniaturasCarrito({ miniaturas, lineas }: { miniaturas: readonly MiniaturaCarrito[]; lineas: number }) {
  const t = useTranslations('carritosVentas');
  const visibles = miniaturas.slice(0, MINIATURAS_CARRITO);
  const resto = Math.max(lineas - visibles.length, 0);
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center -space-x-1.5">
      {visibles.map((m, i) => (
        <Miniatura key={i} m={m} indice={i} tamano="sm" />
      ))}
      {resto > 0 && (
        <span className="flex size-6 items-center justify-center rounded-md border border-surface bg-subtle text-[10px] font-semibold text-fg-secondary">
          {t('masMiniaturas', { n: resto })}
        </span>
      )}
    </span>
  );
}

export function MiniaturaLinea({ m, indice }: { m: MiniaturaCarrito; indice: number }) {
  return <Miniatura m={m} indice={indice} tamano="md" />;
}

/** Botón «WhatsApp» de la fila y la tarjeta. Solo se pinta con contacto y celular. */
export function BotonWhatsappCarrito({ nombre, onClick, ocupado }: { nombre: string; onClick: () => void; ocupado?: boolean }) {
  const t = useTranslations('carritosVentas');
  return (
    <button
      type="button"
      disabled={ocupado}
      aria-label={t('whatsappDe', { nombre })}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={clasesBoton({ variante: 'secundario', tamano: 'sm' })}
    >
      <MessageSquare aria-hidden="true" className="size-4" strokeWidth={1.5} />
      {t('whatsapp')}
    </button>
  );
}
