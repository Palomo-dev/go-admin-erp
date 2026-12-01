'use client';

/**
 * Tabla de «Ventas › Carritos» (Figma 3353:212911, láminas 01 a 06 y 08): Cuándo · Productos ·
 * Paso · Estado · Contacto, la fila entera abre la hoja. En celular, una tarjeta por carrito.
 */
import { useTranslations } from 'next-intl';
import { ChevronRight, ExternalLink, Search, ShoppingCart } from 'lucide-react';
import { DataTable, type ColumnaTabla, type EstadoTabla } from '@/components/kit';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import { numeroPaso, type FilaCarritoVista } from '@/lib/services/carritosService';
import { BotonWhatsappCarrito, EnlacePedidoCarrito, InsigniaCarrito, MiniaturasCarrito } from './piezasCarrito';
import { useTiempoCarrito } from './usoCarritos';

export interface TablaCarritosProps {
  filas: readonly FilaCarritoVista[];
  estado: EstadoTabla;
  ahora: Date;
  onAbrir: (fila: FilaCarritoVista) => void;
  onWhatsapp: (fila: FilaCarritoVista) => void;
  whatsappOcupado: string | null;
  onReintentar: () => void;
  onLimpiarFiltros: () => void;
  /** «Abrir mi tienda» del estado vacío (null: sin enlace). */
  urlTienda: string | null;
  termino?: string;
  pie?: React.ReactNode;
}

export function TablaCarritos(props: TablaCarritosProps) {
  const { filas, estado, ahora, onAbrir, onWhatsapp, whatsappOcupado } = props;
  const t = useTranslations('carritosVentas');
  const { formatear } = useMonedaOrganizacion();
  const tiempo = useTiempoCarrito();

  const nombreDe = (f: FilaCarritoVista) => f.contacto?.nombre ?? (f.contacto ? t('sinNombre') : t('anonimo'));
  const nombresProductos = (f: FilaCarritoVista) => f.miniaturas.map((m) => m.nombre).filter(Boolean).join(', ');
  const resumen = (f: FilaCarritoVista) => t('productos', { n: f.productos, total: formatear(f.total) });

  const contacto = (f: FilaCarritoVista) =>
    f.contacto ? (
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-fg">{nombreDe(f)}</p>
          {f.contacto.celularOculto && <p className="truncate text-xs tabular-nums text-fg-muted">{f.contacto.celularOculto}</p>}
        </div>
        {f.contacto.tieneCelular && (
          <BotonWhatsappCarrito nombre={nombreDe(f)} ocupado={whatsappOcupado === f.id} onClick={() => onWhatsapp(f)} />
        )}
      </div>
    ) : (
      <span className="text-sm text-fg-muted">{t('anonimo')}</span>
    );

  const columnas: ColumnaTabla<FilaCarritoVista>[] = [
    {
      id: 'cuando',
      encabezado: t('columnas.cuando'),
      ancho: 120,
      celda: (f) => {
        const c = tiempo.cuando(f.actualizado, ahora);
        return (
          <div>
            <p className="text-sm text-fg">{c.arriba}</p>
            <p className="text-xs tabular-nums text-fg-muted">{c.abajo}</p>
          </div>
        );
      },
    },
    {
      id: 'productos',
      encabezado: t('columnas.productos'),
      celda: (f) => (
        <div className="flex min-w-0 items-center gap-3">
          <MiniaturasCarrito miniaturas={f.miniaturas} lineas={f.lineas} />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium tabular-nums text-fg">{resumen(f)}</p>
            <p className="truncate text-xs text-fg-muted">{nombresProductos(f)}</p>
          </div>
        </div>
      ),
    },
    {
      id: 'paso',
      encabezado: t('columnas.paso'),
      ancho: 150,
      ocultarDebajo: 'xl',
      celda: (f) => (
        <div>
          <p className="text-sm text-fg">{t(`pasos.${f.paso}`)}</p>
          <p className="text-xs text-fg-muted">{t('pasoN', { n: numeroPaso(f.paso) })}</p>
        </div>
      ),
    },
    {
      id: 'estado',
      encabezado: t('columnas.estado'),
      ancho: 210,
      celda: (f) => (
        <div className="flex flex-wrap items-center gap-2">
          <InsigniaCarrito estado={f.estado} enVivo={f.enVivo} />
          {f.estado === 'recuperado' && f.pedidoId && <EnlacePedidoCarrito id={f.pedidoId} numero={f.pedidoNumero} />}
        </div>
      ),
    },
    {
      id: 'contacto',
      encabezado: t('columnas.contacto'),
      ancho: 260,
      celda: contacto,
    },
    {
      id: 'abrir',
      encabezado: '',
      ancho: 40,
      alinear: 'derecha',
      celda: () => <ChevronRight aria-hidden="true" className="ml-auto size-4 text-fg-muted" strokeWidth={1.5} />,
    },
  ];

  const tarjeta = (f: FilaCarritoVista) => {
    const c = tiempo.cuando(f.actualizado, ahora);
    return (
      <div
        role="button"
        tabIndex={0}
        aria-label={t('abrir', { nombre: nombreDe(f) })}
        onClick={() => onAbrir(f)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onAbrir(f);
          }
        }}
        className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs tabular-nums text-fg-muted">
            {c.arriba} · {c.abajo}
          </span>
          <span className="flex items-center gap-2">
            <InsigniaCarrito estado={f.estado} enVivo={f.enVivo} />
            {f.estado === 'recuperado' && f.pedidoId && <EnlacePedidoCarrito id={f.pedidoId} numero={f.pedidoNumero} />}
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-3">
          <MiniaturasCarrito miniaturas={f.miniaturas} lineas={f.lineas} />
          <p className="truncate text-base font-semibold tabular-nums text-fg">{resumen(f)}</p>
        </div>
        <p className="text-sm text-fg-secondary">
          {t(`pasos.${f.paso}`)} · {t('pasoN', { n: numeroPaso(f.paso) })}
        </p>
        <div className="border-t border-line pt-3">{contacto(f)}</div>
      </div>
    );
  };

  return (
    <DataTable
      etiqueta={t('columnas.etiqueta')}
      columnas={columnas}
      filas={filas}
      obtenerId={(f) => f.id}
      estado={estado}
      densidad="comoda"
      onFilaClick={onAbrir}
      etiquetaFila={(f) => nombreDe(f)}
      tarjetaMovil={tarjeta}
      filasEsqueleto={6}
      vacio={{
        icono: ShoppingCart,
        titulo: t('vacio.titulo'),
        descripcion: t('vacio.descripcion'),
        accion: props.urlTienda
          ? { etiqueta: t('vacio.abrirTienda'), icono: ExternalLink, onClick: () => window.open(props.urlTienda ?? '', '_blank', 'noopener,noreferrer') }
          : undefined,
      }}
      sinResultados={{
        icono: Search,
        titulo: t('sinResultados.titulo'),
        descripcion: t('sinResultados.descripcion'),
      }}
      error={{ titulo: t('error.titulo') }}
      onReintentar={props.onReintentar}
      onLimpiarFiltros={props.onLimpiarFiltros}
      termino={props.termino}
      pie={props.pie}
    />
  );
}
