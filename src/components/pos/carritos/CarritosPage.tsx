'use client';

/**
 * Ventas › Carritos (Figma «Ventas › Carritos — para aprobar (2026-11-30)», página «05 POS y
 * ventas», sección 3353:212911; aprobado por el dueño). Lista hermana de Pedidos online: misma
 * cabecera, buscador, «Filtros» con chips y fila; el detalle en una hoja (en celular, hoja de
 * abajo). Lo único en vivo es «● N en vivo ahora» (movimiento en los últimos 5 minutos, el mismo
 * criterio de «visitantes en vivo» de Inicio): las cifras van en Reportes, no aquí.
 *
 * - Se relee cada 30 s (y el «Hace N min» se recalcula) mientras la pestaña está a la vista.
 * - El periodo se calcula en la zona de la organización (`rangosDelPeriodo`, el de Pedidos online).
 * - Sucursal: la del encabezado. El campo «Sucursal o tienda» del panel solo aparece con más de
 *   una sede publicada en la web; con una sola, todos los carritos son de esa tienda.
 * - El celular llega enmascarado; el número completo solo se pide al abrir WhatsApp.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ArrowRight, Globe, ShoppingCart } from 'lucide-react';
import {
  BranchBadgeActiva,
  CampoFecha,
  EmptyState,
  FilterChips,
  FilterPanel,
  FormField,
  ListToolbar,
  PageHeader,
  Pagination,
  SearchInput,
  SegmentedControl,
  type ChipFiltro,
  type EstadoTabla,
} from '@/components/kit';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { cn } from '@/utils/Utils';
import { useOrganization } from '@/lib/hooks/useOrganization';
import { useBranch } from '@/lib/context/BranchContext';
import { useOrgTimezone } from '@/lib/context/OrganizationTimezoneContext';
import { todayInTz } from '@/lib/utils/dateCore';
import { PERIODOS_LISTADO, rangosDelPeriodo, type PeriodoListado } from '@/lib/pos/pedidosWeb/listadoPedidos';
import { useMigaVentas } from '@/components/pos/useMigaVentas';
import {
  ESTADOS_CARRITO,
  PASOS_LISTA,
  POR_PAGINA_CARRITOS,
  type EstadoCarrito,
  type FilaCarritoVista,
  type PasoLista,
} from '@/lib/services/carritosService';
import type { TiendaCarritos } from '@/lib/pos/carritos/carritosServidor';
import { TablaCarritos } from './TablaCarritos';
import { HojaCarrito } from './HojaCarrito';
import { leerCarritos, useWhatsappCarrito, type RespuestaCarritos } from './usoCarritos';

/** Cada cuánto se relee la lista («se actualiza en vivo»). */
const REFRESCO_MS = 30_000;
const TAMANOS = [25, 50, 100] as const;
const RUTA_SITIO_WEB = '/app/sitio-web';

type Contacto = 'todos' | 'si' | 'no';
/** `encabezado`: la sucursal del selector del header. */
type Sucursal = 'encabezado' | 'todas' | number;

export function CarritosPage() {
  const t = useTranslations('carritosVentas');
  const tPedidos = useTranslations('pedidosOnlineListado');
  const router = useRouter();
  const { toast } = useToast();
  const migaVentas = useMigaVentas();
  const { organization } = useOrganization();
  const { branchFilter, branches } = useBranch();
  const { timezone } = useOrgTimezone();

  const [busqueda, setBusqueda] = useState('');
  const [estados, setEstados] = useState<EstadoCarrito[]>([]);
  const [pasos, setPasos] = useState<PasoLista[]>([]);
  const [periodo, setPeriodo] = useState<PeriodoListado>('today');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [contacto, setContacto] = useState<Contacto>('todos');
  const [sucursal, setSucursal] = useState<Sucursal>('encabezado');
  const [pagina, setPagina] = useState(1);
  const [tamano, setTamano] = useState<number>(POR_PAGINA_CARRITOS);

  const [datos, setDatos] = useState<RespuestaCarritos | null>(null);
  const [tienda, setTienda] = useState<TiendaCarritos | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(false);
  const [ahora, setAhora] = useState(() => new Date());
  const [abierta, setAbierta] = useState<FilaCarritoVista | null>(null);
  const [hojaAbierta, setHojaAbierta] = useState(false);
  const [whatsappOcupado, setWhatsappOcupado] = useState<string | null>(null);
  const tiendaRef = useRef<TiendaCarritos | null>(null);

  const variasSedes = (tienda?.sedes.length ?? 0) > 1;
  /** Sucursal que se manda: con una sola sede publicada no se filtra. */
  const sucursalEfectiva: number | null = !variasSedes
    ? null
    : sucursal === 'encabezado'
      ? branchFilter
      : sucursal === 'todas'
        ? null
        : sucursal;

  const query = useCallback(() => {
    const q = new URLSearchParams();
    q.set('pagina', String(pagina));
    q.set('porPagina', String(tamano));
    if (estados.length > 0) q.set('estado', estados.join(','));
    if (pasos.length > 0) q.set('paso', pasos.join(','));
    if (contacto !== 'todos') q.set('contacto', contacto);
    if (busqueda.trim()) q.set('q', busqueda.trim());
    if (sucursalEfectiva) q.set('sucursal', String(sucursalEfectiva));
    const { actual } = rangosDelPeriodo(periodo, timezone, todayInTz(timezone), new Date(), { desde, hasta });
    if (actual.from) q.set('desde', actual.from);
    if (actual.to) q.set('hasta', actual.to);
    if (!tiendaRef.current) q.set('tienda', '1');
    return q;
  }, [pagina, tamano, estados, pasos, contacto, busqueda, sucursalEfectiva, periodo, timezone, desde, hasta]);

  const cargar = useCallback(
    async (senal?: AbortSignal) => {
      setCargando(true);
      try {
        const r = await leerCarritos(query(), senal);
        if (r.tienda) {
          tiendaRef.current = r.tienda;
          setTienda(r.tienda);
        }
        setDatos(r);
        setError(false);
        setAhora(new Date());
      } catch (e) {
        if ((e as { name?: string })?.name !== 'AbortError') setError(true);
      } finally {
        if (!senal?.aborted) setCargando(false);
      }
    },
    [query],
  );

  useEffect(() => {
    const control = new AbortController();
    void cargar(control.signal);
    return () => control.abort();
  }, [cargar]);

  // «Se actualiza en vivo»: relee cada 30 s con la pestaña a la vista.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void cargar();
    }, REFRESCO_MS);
    return () => clearInterval(id);
  }, [cargar]);

  // Cambia un filtro: vuelve a la primera página.
  useEffect(() => {
    setPagina(1);
  }, [estados, pasos, contacto, busqueda, sucursalEfectiva, periodo, desde, hasta, tamano]);

  const abrirWhatsapp = useWhatsappCarrito(organization?.name ?? '');
  const escribir = async (c: { id: string; nombre: string | null; productos: number }) => {
    setWhatsappOcupado(c.id);
    const ok = await abrirWhatsapp(c);
    setWhatsappOcupado(null);
    if (!ok) toast({ title: t('errorWhatsapp'), variant: 'destructive' });
  };

  const alternar = <T,>(lista: T[], valor: T, marcado: boolean): T[] =>
    marcado ? [...new Set([...lista, valor])] : lista.filter((v) => v !== valor);

  const nombreSede = (id: number) =>
    tienda?.sedes.find((s) => s.id === id)?.nombre ?? branches.find((b) => b.id === id)?.name ?? `#${id}`;

  const chips: ChipFiltro[] = [
    periodo !== 'all' ? { clave: 'periodo', etiqueta: t('chips.periodo', { valor: tPedidos(`periodos.${periodo}`) }) } : null,
    estados.length > 0 ? { clave: 'estado', etiqueta: t('chips.estado', { valor: estados.map((e) => t(`estados.${e}`)).join(', ') }) } : null,
    pasos.length > 0 ? { clave: 'paso', etiqueta: t('chips.paso', { valor: pasos.map((p) => t(`pasos.${p}`)).join(', ') }) } : null,
    contacto !== 'todos' ? { clave: 'contacto', etiqueta: t('chips.contacto', { valor: t(`filtros.${contacto}`) }) } : null,
    variasSedes && sucursal !== 'encabezado'
      ? { clave: 'sucursal', etiqueta: t('chips.sucursal', { valor: sucursal === 'todas' ? t('filtros.todasSedes') : nombreSede(sucursal) }) }
      : null,
  ].filter((c): c is ChipFiltro => c !== null);

  const quitarChip = (clave: string) => {
    if (clave === 'periodo') setPeriodo('all');
    if (clave === 'estado') setEstados([]);
    if (clave === 'paso') setPasos([]);
    if (clave === 'contacto') setContacto('todos');
    if (clave === 'sucursal') setSucursal('encabezado');
  };
  const limpiar = () => {
    setEstados([]);
    setPasos([]);
    setContacto('todos');
    setSucursal('encabezado');
    setPeriodo('all');
    setBusqueda('');
  };

  const filas = datos?.filas ?? [];
  const total = datos?.total ?? 0;
  const activos = datos?.activos ?? 0;
  const sinTienda = tienda !== null && !tienda.activa;
  const hayCarritos = tienda?.hayCarritos ?? true;

  const estadoTabla: EstadoTabla =
    cargando && !datos ? 'cargando' : error && !datos ? 'error' : total === 0 ? (hayCarritos ? 'sinResultados' : 'vacio') : 'listo';

  const textoActivos = t('activosAhora', { n: activos });
  const pildora = datos ? (
    <span
      className={cn(
        'inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium tabular-nums',
        activos > 0 ? 'border-line-success bg-success-subtle text-success-text' : 'border-line bg-subtle text-fg-secondary',
      )}
    >
      <span aria-hidden="true" className={cn('size-2 rounded-full', activos > 0 ? 'bg-success' : 'bg-fg-muted')} />
      {textoActivos}
    </span>
  ) : (
    <span aria-hidden="true" className="h-2.5 w-36 animate-pulse rounded-full bg-subtle" />
  );

  const campoCasillas = <V extends string>(etiqueta: string, valores: readonly V[], elegidos: V[], textoDe: (v: V) => string, onCambio: (v: V[]) => void) => (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-medium text-fg">{etiqueta}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {valores.map((v) => (
          <label key={v} className="flex cursor-pointer items-center gap-2 text-sm text-fg">
            <Checkbox checked={elegidos.includes(v)} onCheckedChange={(c) => onCambio(alternar(elegidos, v, c === true))} />
            {textoDe(v)}
          </label>
        ))}
      </div>
    </fieldset>
  );

  const nombreEncabezado =
    branchFilter === null ? t('filtros.todasSedes') : branches.find((b) => b.id === branchFilter)?.name ?? `#${branchFilter}`;

  return (
    <div className="flex min-h-screen flex-col gap-4 bg-canvas px-4 pb-24 pt-4 sm:px-6 lg:gap-5 lg:pt-6">
      <PageHeader
        titulo={t('titulo')}
        subtitulo={sinTienda ? t('subtituloSinTienda') : t('subtitulo')}
        icono={ShoppingCart}
        cargando={cargando && !!datos}
        migas={[migaVentas, { etiqueta: t('titulo') }]}
        acciones={sinTienda ? undefined : pildora}
        movil={{ subtitulo: sinTienda ? undefined : datos ? textoActivos : undefined }}
        debajo={<BranchBadgeActiva tamano="sm" />}
      />

      {sinTienda ? (
        <EmptyState
          icono={Globe}
          titulo={t('sinTienda.titulo')}
          descripcion={t('sinTienda.descripcion')}
          accion={{ etiqueta: t('sinTienda.ir'), icono: ArrowRight, onClick: () => router.push(RUTA_SITIO_WEB) }}
          className="mt-10"
        />
      ) : (
        <>
          <ListToolbar
            busqueda={
              <SearchInput
                value={busqueda}
                onChange={setBusqueda}
                cargando={cargando && !!datos}
                placeholder={t('buscar.placeholder')}
                etiqueta={t('buscar.etiqueta')}
              />
            }
            filtros={
              <FilterPanel
                conteo={chips.length}
                onLimpiar={limpiar}
                titulo={t('filtros.titulo')}
                textoVerResultados={t('filtros.verN', { count: total })}
              >
                {campoCasillas(t('filtros.estado'), ESTADOS_CARRITO, estados, (v) => t(`estados.${v}`), setEstados)}
                {campoCasillas(t('filtros.paso'), PASOS_LISTA, pasos, (v) => t(`pasos.${v}`), setPasos)}
                <FormField etiqueta={t('filtros.periodo')}>
                  {(c) => (
                    <Select value={periodo} onValueChange={(v) => setPeriodo(v as PeriodoListado)}>
                      <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className="h-10 border-line-strong bg-surface">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PERIODOS_LISTADO.map((p) => (
                          <SelectItem key={p} value={p}>
                            {tPedidos(`periodos.${p}`)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </FormField>
                {periodo === 'custom' && (
                  <div className="grid grid-cols-2 gap-2">
                    <CampoFecha aria-label={t('filtros.desde')} tamano="sm" valor={desde} onValorChange={setDesde} />
                    <CampoFecha aria-label={t('filtros.hasta')} tamano="sm" valor={hasta} onValorChange={setHasta} />
                  </div>
                )}
                {variasSedes && tienda && (
                  <FormField etiqueta={t('filtros.sucursal')}>
                    {(c) => (
                      <Select value={String(sucursal)} onValueChange={(v) => setSucursal(v === 'encabezado' || v === 'todas' ? v : Number(v))}>
                        <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className="h-10 border-line-strong bg-surface">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="encabezado">{t('filtros.sucursalEncabezado', { nombre: nombreEncabezado })}</SelectItem>
                          <SelectItem value="todas">{t('filtros.todasSedes')}</SelectItem>
                          {tienda.sedes.map((s) => (
                            <SelectItem key={s.id} value={String(s.id)}>
                              {s.nombre}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </FormField>
                )}
                <FormField etiqueta={t('filtros.contacto')} ayuda={t('filtros.contactoAyuda')}>
                  {(c) => (
                    <SegmentedControl
                      aria-labelledby={c.idEtiqueta}
                      tamano="sm"
                      valor={contacto}
                      onValorChange={setContacto}
                      opciones={[
                        { valor: 'todos', etiqueta: t('filtros.todos') },
                        { valor: 'si', etiqueta: t('filtros.si') },
                        { valor: 'no', etiqueta: t('filtros.no') },
                      ]}
                    />
                  )}
                </FormField>
              </FilterPanel>
            }
            chips={chips.length > 0 && hayCarritos ? <FilterChips chips={chips} onQuitar={quitarChip} onLimpiarTodo={limpiar} /> : undefined}
          />

          <TablaCarritos
            filas={filas}
            estado={estadoTabla}
            ahora={ahora}
            onAbrir={(f) => {
              setAbierta(f);
              setHojaAbierta(true);
            }}
            onWhatsapp={(f) => void escribir({ id: f.id, nombre: f.contacto?.nombre ?? null, productos: f.productos })}
            whatsappOcupado={whatsappOcupado}
            onReintentar={() => void cargar()}
            onLimpiarFiltros={limpiar}
            urlTienda={tienda?.url ?? null}
            termino={busqueda.trim() || undefined}
            pie={
              total > 0 ? (
                <Pagination
                  pagina={pagina}
                  tamano={tamano}
                  total={total}
                  opcionesTamano={TAMANOS}
                  onPaginaChange={setPagina}
                  onTamanoChange={setTamano}
                  sustantivo={{ singular: t('sustantivo.singular'), plural: t('sustantivo.plural') }}
                  cargando={cargando}
                />
              ) : undefined
            }
          />
        </>
      )}

      <HojaCarrito
        fila={abierta}
        abierto={hojaAbierta}
        onAbiertoChange={setHojaAbierta}
        ahora={ahora}
        onWhatsapp={(c) => void escribir(c)}
        whatsappOcupado={!!abierta && whatsappOcupado === abierta.id}
      />
    </div>
  );
}

