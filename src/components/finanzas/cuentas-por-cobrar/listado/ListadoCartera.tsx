'use client';

/**
 * Cuentas por cobrar — listado (Figma `448:201605` y estados; móvil `449:214437`).
 * Un solo componente para Finanzas y para el POS (D3): en el POS la ruta pide
 * `origen=pos` (ventas del POS, permiso `pos.view`) y el detalle queda dentro
 * del POS. Paginado en el servidor (`GET /api/cartera` → `fn_cxc_listado`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Bell, CircleDollarSign, Clock, Download, Eye, RefreshCw, User, WalletCards } from 'lucide-react';
import {
  AccionRapida,
  BulkActionBar,
  CampoFecha,
  ChipDocumento,
  CustomerPicker,
  DataTable,
  FilterChips,
  FilterPanel,
  FormField,
  KpiStrip,
  ListCard,
  ListToolbar,
  PageHeader,
  Pagination,
  RowActionsMenu,
  SearchInput,
  StatCard,
  StatusBadge,
  clasesBoton,
  useListadoServidor,
  type AccionFila,
  type ChipFiltro,
  type ClientePicker,
  type TonoBadge,
  type ColumnaTabla,
} from '@/components/kit';
import { useFormatoEntero } from '@/components/kit/useIdiomaKit';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toastError, toastSuccess } from '@/components/ui/use-toast';
import { useBranch } from '@/lib/context/BranchContext';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { getOrganizationId, useOrganization } from '@/lib/hooks/useOrganization';
import { useMonedaOrganizacion } from '@/lib/hooks/useOrgCurrency';
import { crearFormateadorMoneda, formatNumeroMoneda } from '@/lib/utils/moneda';
import { usePermisosFinanzas } from '@/lib/finanzas/usePermisosFinanzas';
import { TRAMOS_ANTIGUEDAD, tramoAntiguedad, type TramoAntiguedad } from '@/lib/finanzas/cartera/antiguedad';
import {
  CAMPOS_ORDEN_CARTERA,
  ESTADOS_CARTERA,
  FILTROS_CARTERA,
  TAMANOS_PAGINA_CARTERA,
  esDiaCorte,
  ordenCarteraRpc,
  type FilaCartera,
  type RespuestaListadoCartera,
} from '@/lib/finanzas/cartera/listadoCartera';
import { enviarRecordatorio, pedirListadoCartera } from '@/lib/finanzas/cartera/clienteCartera';
import { listarClientes } from '@/lib/services/clientesListadoService';
import { aCsv, descargarCsv } from '@/lib/finanzas/csv';
import { RegistrarPagoConectado } from '@/components/finanzas/pagos/RegistrarPagoConectado';
import { BandaAntiguedad } from '@/components/kit';
import { useMigaVentas } from '@/components/pos/useMigaVentas';

/** Tono de la insignia de antigüedad por tramo (mismos colores que `BandaAntiguedad`). */
const TONO_TRAMO: Record<TramoAntiguedad, TonoBadge> = {
  al_dia: 'exito',
  d1_30: 'advertencia',
  d31_60: 'advertencia',
  d61_90: 'peligro',
  d90_mas: 'peligro',
};

export interface ListadoCarteraProps {
  origen: 'finanzas' | 'pos';
}

export function rutasCartera(origen: 'finanzas' | 'pos') {
  const base = origen === 'pos' ? '/app/pos/cuentas-por-cobrar' : '/app/finanzas/cuentas-por-cobrar';
  return {
    base,
    detalle: (id: string) => `${base}/${id}`,
    cliente: (customerId: string) => `${base}/cliente/${customerId}`,
  };
}

export function ListadoCartera({ origen }: ListadoCarteraProps) {
  const t = useTranslations('cartera');
  const migaVentas = useMigaVentas();
  const router = useRouter();
  const entero = useFormatoEntero();
  const permisos = usePermisosFinanzas();
  const moneda = useMonedaOrganizacion();
  const { organization } = useOrganization();
  const { branchFilter, branches } = useBranch();
  const { formatDate, formatPlain, getToday } = useFormatDate();
  const rutas = rutasCartera(origen);
  const enPos = origen === 'pos';
  const puedeCobrar = enPos ? permisos.posCrear || permisos.crear : permisos.crear;

  const l = useListadoServidor({
    filtros: [...FILTROS_CARTERA],
    camposOrden: [...CAMPOS_ORDEN_CARTERA],
    ordenPorDefecto: { campo: 'vencimiento', direccion: 'asc' },
    tamanoPorDefecto: 25,
    tamanosPermitidos: TAMANOS_PAGINA_CARTERA,
  });

  const [datos, setDatos] = useState<RespuestaListadoCartera | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const [seleccion, setSeleccion] = useState<Set<string>>(new Set());
  const [cobrarId, setCobrarId] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [clienteElegido, setClienteElegido] = useState<ClientePicker | null>(null);

  const consulta = useMemo(() => {
    const q = new URLSearchParams();
    if (l.busqueda) q.set('q', l.busqueda);
    for (const [k, v] of Object.entries(l.filtros)) if (v) q.set(k, v);
    if (branchFilter) q.set('sucursal', String(branchFilter));
    if (enPos) q.set('origen', 'pos');
    q.set('orden', ordenCarteraRpc(l.orden?.campo, l.orden?.direccion));
    q.set('pagina', String(l.pagina));
    q.set('tamano', String(l.tamano));
    return q.toString();
  }, [l.busqueda, l.filtros, l.orden, l.pagina, l.tamano, branchFilter, enPos]);

  useEffect(() => {
    let cancelado = false;
    setCargando(true);
    setError(null);
    pedirListadoCartera(new URLSearchParams(consulta))
      .then((r) => !cancelado && setDatos(r))
      .catch((e: { codigo?: string }) => !cancelado && setError(e?.codigo ?? 'error_desconocido'))
      .finally(() => !cancelado && setCargando(false));
    return () => {
      cancelado = true;
    };
  }, [consulta, recarga]);

  const claveCriterios = JSON.stringify({ b: l.busqueda, f: l.filtros });
  useEffect(() => setSeleccion(new Set()), [claveCriterios]);

  const recargar = useCallback(() => setRecarga((n) => n + 1), []);
  const filas = datos?.filas ?? [];
  const total = datos?.total ?? 0;
  const resumen = datos?.resumen ?? null;
  const monedaResumen = resumen?.monedas.length === 1 ? resumen.monedas[0] : moneda.code;
  const fmt = useMemo(() => crearFormateadorMoneda(moneda.paraDocumento(monedaResumen)), [moneda, monedaResumen]);
  const fmtFila = useCallback((f: FilaCartera, v: number) => crearFormateadorMoneda(moneda.paraDocumento(f.moneda))(v), [moneda]);
  const sustantivo = { singular: t('listado.sustantivo.singular'), plural: t('listado.sustantivo.plural') };
  const tramoActivo = (TRAMOS_ANTIGUEDAD as readonly string[]).includes(l.filtros.tramo ?? '') ? (l.filtros.tramo as TramoAntiguedad) : null;
  // Fecha de corte: la cartera es un saldo a un día y la etiqueta lo dice. El
  // corte que de verdad aplicó la base viene en `resumen.corte` (hoy o futuro = sin corte).
  const corteFiltro = esDiaCorte(l.filtros.corte) ? l.filtros.corte : null;
  const corteAplicado = resumen?.corte ?? null;

  const badge = (f: FilaCartera) => {
    if (f.estado === 'overdue' || f.dias > 0) return <StatusBadge estado="overdue" etiqueta={t('estados.vencidaDias', { dias: f.dias })} />;
    return <StatusBadge estado={f.estado} />;
  };

  const recordar = async (filasARecordar: readonly FilaCartera[]) => {
    setEnviando(true);
    let enviados = 0;
    let sinCorreo = 0;
    for (const f of filasARecordar) {
      if (!f.cliente_email) {
        sinCorreo += 1;
        continue;
      }
      try {
        const r = await enviarRecordatorio(f.id, { canal: 'correo', origen: enPos ? 'pos' : 'finanzas' });
        if (r.enviado) enviados += 1;
      } catch {
        /* se cuenta abajo */
      }
    }
    setEnviando(false);
    if (enviados > 0) toastSuccess(t('recordatorio.enviados', { count: enviados }), sinCorreo > 0 ? t('recordatorio.sinCorreo', { count: sinCorreo }) : undefined);
    else toastError(t('recordatorio.ninguno'), sinCorreo > 0 ? t('recordatorio.sinCorreo', { count: sinCorreo }) : undefined);
    recargar();
  };

  const accionesDe = (f: FilaCartera): AccionFila[] => [
    { id: 'ver', etiqueta: t('listado.acciones.ver'), icono: Eye, onSelect: () => router.push(rutas.detalle(f.id)) },
    { id: 'cobrar', etiqueta: t('listado.acciones.registrarAbono'), icono: CircleDollarSign, onSelect: () => setCobrarId(f.id), oculta: !puedeCobrar || f.saldo <= 0 },
    {
      id: 'recordar',
      etiqueta: t('listado.acciones.recordatorio'),
      icono: Bell,
      onSelect: () => void recordar([f]),
      deshabilitada: !f.cliente_email,
      motivo: t('recordatorio.clienteSinCorreo'),
      oculta: f.saldo <= 0,
    },
    { id: 'cliente', etiqueta: t('listado.acciones.carteraCliente'), icono: User, onSelect: () => f.cliente_id && router.push(rutas.cliente(f.cliente_id)), oculta: !f.cliente_id },
  ];

  const exportar = async (ids?: ReadonlySet<string>) => {
    setExportando(true);
    try {
      const todas: FilaCartera[] = [];
      const base = new URLSearchParams(consulta);
      base.set('tamano', '200');
      for (let pagina = 1; pagina <= 25; pagina++) {
        base.set('pagina', String(pagina));
        const r = await pedirListadoCartera(base);
        todas.push(...r.filas);
        if (todas.length >= r.total || r.filas.length === 0) break;
      }
      const elegidas = ids ? todas.filter((f) => ids.has(f.id)) : todas;
      descargarCsv(
        `cuentas-por-cobrar_${getToday()}.csv`,
        aCsv([
          [t('listado.columnas.cliente'), t('listado.columnas.documento'), t('listado.columnas.vencimiento'), t('listado.columnas.moneda'), t('listado.columnas.monto'), t('listado.columnas.saldo'), t('listado.columnas.dias'), t('listado.columnas.estado'), t('listado.columnas.sucursal')],
          ...elegidas.map((f) => [
            f.cliente,
            f.numero,
            formatDate(f.vencimiento),
            f.moneda,
            formatNumeroMoneda(f.monto, moneda.paraDocumento(f.moneda)),
            formatNumeroMoneda(f.saldo, moneda.paraDocumento(f.moneda)),
            f.dias,
            t(`estados.${f.estado}` as never),
            f.sucursal,
          ]),
        ]),
      );
    } catch {
      toastError(t('listado.exportarError'));
    } finally {
      setExportando(false);
    }
  };

  // ── Subtítulo: «organización · sucursal · N cuentas con saldo» ────────────
  const nombreSucursal =
    branchFilter === null || branchFilter === undefined
      ? t('listado.todasLasSucursales')
      : branches.find((b) => b.id === branchFilter)?.name ?? null;
  const subtitulo = [
    organization?.name,
    nombreSucursal,
    t('listado.subtitulo', { count: resumen?.cuentas_abiertas ?? 0, n: entero(resumen?.cuentas_abiertas ?? 0) }),
  ]
    .filter(Boolean)
    .join(' · ');

  // ── Filtro «Cliente» (mismo buscador que el listado de facturas de venta) ──
  const buscarClientes = useCallback(async (texto: string, _senal: AbortSignal, _filtros: readonly string[], desde: number) => {
    const r = await listarClientes({
      organizationId: getOrganizationId(),
      branchId: null,
      criterios: { busqueda: texto },
      orden: null,
      desde,
      tamano: 10,
    });
    const items: ClientePicker[] = r.filas.map((c) => ({ id: c.id, nombre: c.full_name ?? c.company_name ?? '', documento: c.identification_number, correo: c.email, telefono: c.phone }));
    return { items, total: r.total };
  }, []);

  const nombreClienteFiltro =
    !l.filtros.cliente
      ? null
      : clienteElegido?.id === l.filtros.cliente
        ? clienteElegido.nombre
        : filas.find((f) => f.cliente_id === l.filtros.cliente)?.cliente ?? null;

  const chips: ChipFiltro[] = [
    l.filtros.estado && l.filtros.estado !== 'abiertas' ? { clave: 'estado', etiqueta: t(`listado.filtros.estados.${l.filtros.estado}` as never) } : null,
    tramoActivo ? { clave: 'tramo', etiqueta: t(`antiguedad.tramos.${tramoActivo}`) } : null,
    l.filtros.sin_recordatorio_dias ? { clave: 'sin_recordatorio_dias', etiqueta: t('listado.filtros.sinRecordatorioChip', { dias: l.filtros.sin_recordatorio_dias }) } : null,
    corteFiltro ? { clave: 'corte', etiqueta: t('listado.filtros.corteChip', { fecha: formatPlain(corteFiltro) }) } : null,
    l.filtros.cliente
      ? { clave: 'cliente', etiqueta: nombreClienteFiltro ? t('listado.filtros.clienteChipNombre', { nombre: nombreClienteFiltro }) : t('listado.filtros.clienteChip') }
      : null,
  ].filter((c): c is ChipFiltro => c !== null);

  const columnas: ColumnaTabla<FilaCartera>[] = [
    {
      id: 'cliente',
      encabezado: t('listado.columnas.cliente'),
      ordenable: true,
      celda: (f) => (
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-medium text-fg">{f.cliente ?? t('listado.sinCliente')}</span>
          {f.cliente_doc && <span className="truncate text-xs text-fg-secondary">{f.cliente_doc}</span>}
        </div>
      ),
    },
    {
      id: 'documento',
      encabezado: t('listado.columnas.documento'),
      ocultarDebajo: 'md',
      celda: (f) => (
        <div className="flex min-w-0 flex-col items-start gap-0.5">
          {f.numero ? (
            <ChipDocumento
              tipo={f.origen === 'factura' ? 'factura' : 'venta'}
              numero={f.numero}
              href={enPos || !f.invoice_id ? undefined : `/app/finanzas/facturas-venta/${f.invoice_id}`}
            />
          ) : (
            <span className="truncate text-fg">{t(`listado.origen.${f.origen}`)}</span>
          )}
          <span className="text-xs text-fg-muted">{t(`listado.origen.${f.origen}`)}</span>
        </div>
      ),
    },
    {
      id: 'vencimiento',
      encabezado: t('listado.columnas.vencimiento'),
      ordenable: true,
      celda: (f) => (
        <div className="flex flex-col">
          <span className="whitespace-nowrap">{formatDate(f.vencimiento)}</span>
          {f.dias > 0 && f.saldo > 0 && <span className="text-xs text-danger-text">{t('listado.vencidaHace', { dias: f.dias })}</span>}
        </div>
      ),
    },
    { id: 'monto', encabezado: t('listado.columnas.monto'), variante: 'importe', ocultarDebajo: 'lg', celda: (f) => fmtFila(f, f.monto) },
    { id: 'saldo', encabezado: t('listado.columnas.saldo'), ordenable: true, variante: 'importe', celda: (f) => <span className="font-medium text-fg">{fmtFila(f, f.saldo)}</span> },
    {
      id: 'cuotas',
      encabezado: t('listado.columnas.cuotas'),
      ocultarDebajo: 'xl',
      alinear: 'centro',
      celda: (f) => (f.cuotas > 0 ? t('listado.cuotasDe', { pendientes: f.cuotas_pendientes, total: f.cuotas }) : <span className="text-fg-muted">—</span>),
    },
    {
      id: 'antiguedad',
      encabezado: t('listado.columnas.antiguedad'),
      ordenable: true,
      ocultarDebajo: 'lg',
      celda: (f) => {
        if (f.saldo <= 0) return <span className="text-fg-muted">—</span>;
        const tramo = tramoAntiguedad(f.dias);
        return (
          <Badge tono={TONO_TRAMO[tramo]} tamano="sm">
            {t(`antiguedad.tramos.${tramo}`)}
          </Badge>
        );
      },
    },
    { id: 'estado', encabezado: t('listado.columnas.estado'), celda: badge },
  ];

  // Las de la cabecera: en escritorio «Actualizar» va como botón y el resto en «⋯»; en el celular, todas en «⋯».
  const accionesCabecera: AccionFila[] = [
    { id: 'actualizar', etiqueta: t('listado.actualizar'), icono: RefreshCw, onSelect: recargar },
    { id: 'exportar', etiqueta: t('listado.exportar'), icono: Download, onSelect: () => void exportar(), deshabilitada: exportando, motivo: t('listado.exportando') },
  ];

  const estadoTabla =
    error === 'sin_permiso' ? 'sinPermiso' : cargando && !datos ? 'cargando' : error ? 'error' : filas.length === 0 ? (l.hayCriterios ? 'sinResultados' : 'vacio') : 'listo';

  const seleccionadas = filas.filter((f) => seleccion.has(f.id));

  return (
    <div className="flex flex-col gap-4 p-4 sm:p-6 lg:gap-5">
      <PageHeader
        titulo={t('titulo')}
        subtitulo={subtitulo}
        icono={WalletCards}
        cargando={cargando}
        migas={
          enPos
            ? [migaVentas, { etiqueta: t('titulo') }]
            : [{ etiqueta: t('migas.finanzas'), href: '/app/finanzas' }, { etiqueta: t('migas.cartera') }, { etiqueta: t('titulo') }]
        }
        // Celular (Figma 449:214437): «N cuentas · total» bajo el título y las
        // acciones en el «⋯» del MobileHeader, no en una fila aparte.
        movil={{
          subtitulo: resumen
            ? [t('listado.subtitulo', { count: resumen.cuentas_abiertas, n: entero(resumen.cuentas_abiertas) }), fmt(resumen.por_cobrar)].join(' · ')
            : undefined,
          menu: accionesCabecera,
        }}
        acciones={
          <>
            <button type="button" onClick={recargar} className={clasesBoton({ variante: 'secundario' })}>
              <RefreshCw aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {t('listado.actualizar')}
            </button>
            <RowActionsMenu
              orientacion="horizontal"
              tamano="md"
              titulo={t('titulo')}
              acciones={accionesCabecera.filter((a) => a.id !== 'actualizar')}
            />
          </>
        }
      />

      {/* En el celular no van tarjetas (Figma 449:214437): el total sale en el subtítulo y la banda de antigüedad filtra. */}
      <KpiStrip etiqueta={t('listado.kpis.etiqueta')} className="hidden sm:grid">
        <StatCard
          etiqueta={corteAplicado ? t('listado.kpis.porCobrarAl', { fecha: formatPlain(corteAplicado) }) : t('listado.kpis.porCobrar')}
          icono={WalletCards}
          cargando={!datos}
          valor={fmt(resumen?.por_cobrar ?? 0)}
          detalle={corteAplicado ? t('listado.kpis.corteDetalle') : undefined}
          onClick={() => l.setFiltro('estado', null)}
        />
        <StatCard etiqueta={t('listado.kpis.alDia')} icono={Clock} cargando={!datos} valor={fmt(resumen?.al_dia ?? 0)} onClick={() => l.setFiltro('tramo', 'al_dia')} />
        <StatCard
          etiqueta={t('listado.kpis.vencida')}
          icono={AlertTriangle}
          cargando={!datos}
          valor={fmt(resumen?.vencida ?? 0)}
          tono={resumen && resumen.vencida > 0 ? 'peligro' : 'neutro'}
          detalle={resumen ? t('listado.kpis.vencidasDetalle', { count: resumen.cuentas_vencidas, n: entero(resumen.cuentas_vencidas) }) : undefined}
          onClick={() => l.setFiltro('estado', 'overdue')}
        />
        <StatCard
          etiqueta={t('listado.kpis.promedioCobro')}
          icono={Clock}
          cargando={!datos}
          valor={resumen?.promedio_cobro_dias != null ? t('listado.kpis.dias', { dias: Math.round(resumen.promedio_cobro_dias) }) : '—'}
          detalle={t('listado.kpis.promedioDetalle')}
        />
      </KpiStrip>

      {/* En escritorio la banda sigue arriba. En el celular se usa la de abajo, después de los chips. */}
      <BandaAntiguedad
        className="hidden md:flex"
        tramos={resumen?.tramos ?? []}
        formatear={fmt}
        seleccionado={tramoActivo}
        onSeleccionar={(tramo) => l.setFiltro('tramo', tramo)}
        cargando={!datos}
      />

      <ListToolbar
        busqueda={<SearchInput value={l.busqueda} onChange={l.setBusqueda} cargando={cargando} placeholder={t('listado.buscar.placeholder')} etiqueta={t('listado.buscar.etiqueta')} />}
        filtros={
          <FilterPanel conteo={l.filtrosActivos} onLimpiar={l.limpiarFiltros} textoVerResultados={t('listado.filtros.verN', { count: total, n: entero(total) })}>
            <FormField etiqueta={t('listado.filtros.estado')}>
              {(c) => (
                <Select value={l.filtros.estado ?? 'abiertas'} onValueChange={(v) => l.setFiltro('estado', v === 'abiertas' ? null : v)}>
                  <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className="h-10 border-line-strong bg-surface">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ESTADOS_CARTERA.map((e) => (
                      <SelectItem key={e} value={e}>
                        {t(`listado.filtros.estados.${e}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <FormField etiqueta={t('listado.filtros.corte')}>
              {(c) => (
                <CampoFecha
                  id={c.id}
                  aria-labelledby={c.idEtiqueta}
                  valor={corteFiltro ?? ''}
                  max={getToday()}
                  hoy={getToday()}
                  limpiable
                  onValorChange={(v) => l.setFiltro('corte', v || null)}
                />
              )}
            </FormField>
            <FormField etiqueta={t('listado.filtros.recordatorio')}>
              {(c) => (
                <Select value={l.filtros.sin_recordatorio_dias ?? 'todos'} onValueChange={(v) => l.setFiltro('sin_recordatorio_dias', v === 'todos' ? null : v)}>
                  <SelectTrigger id={c.id} aria-labelledby={c.idEtiqueta} className="h-10 border-line-strong bg-surface">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="todos">{t('listado.filtros.todos')}</SelectItem>
                    {['3', '7', '15', '30'].map((d) => (
                      <SelectItem key={d} value={d}>
                        {t('listado.filtros.sinRecordatorio', { dias: d })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
            <CustomerPicker
              layout="campo"
              cliente={
                l.filtros.cliente
                  ? clienteElegido?.id === l.filtros.cliente
                    ? clienteElegido
                    : { id: l.filtros.cliente, nombre: nombreClienteFiltro ?? t('listado.filtros.clienteChip') }
                  : null
              }
              etiqueta={t('listado.filtros.cliente')}
              buscar={buscarClientes}
              onCambiar={(c) => {
                setClienteElegido(c);
                l.setFiltro('cliente', c.id);
              }}
              onQuitar={() => {
                setClienteElegido(null);
                l.setFiltro('cliente', null);
              }}
            />
          </FilterPanel>
        }
        chips={<FilterChips chips={chips} onQuitar={(c) => l.setFiltro(c, null)} onLimpiarTodo={l.limpiarFiltros} />}
      />

      <BandaAntiguedad
        className="md:hidden"
        tramos={resumen?.tramos ?? []}
        formatear={fmt}
        seleccionado={tramoActivo}
        onSeleccionar={(tramo) => l.setFiltro('tramo', tramo)}
        cargando={!datos}
      />

      <DataTable
        etiqueta={t('titulo')}
        columnas={columnas}
        filas={filas}
        obtenerId={(f) => f.id}
        estado={estadoTabla}
        orden={l.orden}
        onOrdenar={l.ordenarPor}
        seleccion={seleccion}
        onSeleccionChange={setSeleccion}
        onFilaClick={(f) => router.push(rutas.detalle(f.id))}
        etiquetaFila={(f) => `${f.cliente ?? ''} ${f.numero ?? ''}`.trim()}
        acciones={accionesDe}
        accionesRapidas={(f) =>
          f.saldo > 0 ? (
            <div className="flex items-center">
              {puedeCobrar && (
                <AccionRapida soloIcono icono={CircleDollarSign} etiqueta={t('listado.cobrarA', { cliente: f.cliente ?? '' })} onClick={() => setCobrarId(f.id)} />
              )}
              <AccionRapida
                soloIcono
                icono={Bell}
                etiqueta={t('listado.recordarA', { cliente: f.cliente ?? '' })}
                onClick={() => void recordar([f])}
                deshabilitada={!f.cliente_email || enviando}
                motivo={!f.cliente_email ? t('recordatorio.clienteSinCorreo') : undefined}
              />
            </div>
          ) : null
        }
        // Celular (Figma 449:214437): documento · NIT, antigüedad y estado, saldo y vencimiento
        // a la derecha, y «Registrar abono» + «Recordatorio» en la tarjeta.
        tarjetaMovil={(f, ctx) => (
          <ListCard
            icono={WalletCards}
            titulo={f.cliente ?? t('listado.sinCliente')}
            subtitulo={[f.numero ?? t(`listado.origen.${f.origen}`), f.cliente_doc].filter(Boolean).join(' · ')}
            etiquetas={
              <>
                {f.saldo > 0 && (
                  <Badge tono={TONO_TRAMO[tramoAntiguedad(f.dias)]} tamano="sm">
                    {t(`antiguedad.tramos.${tramoAntiguedad(f.dias)}`)}
                  </Badge>
                )}
                {badge(f)}
              </>
            }
            valor={<span className={f.dias > 0 && f.saldo > 0 ? 'text-danger-text' : undefined}>{fmtFila(f, f.saldo)}</span>}
            estado={<span className="whitespace-nowrap text-xs text-fg-secondary">{t('listado.venceEl', { fecha: formatDate(f.vencimiento) })}</span>}
            acciones={accionesDe(f)}
            onClick={() => router.push(rutas.detalle(f.id))}
            seleccionable={ctx.modoSeleccion}
            seleccionado={ctx.seleccionado}
            onSeleccionChange={ctx.alternar}
            pie={
              !ctx.modoSeleccion && f.saldo > 0 ? (
                <>
                  {puedeCobrar && (
                    <button type="button" onClick={() => setCobrarId(f.id)} className={clasesBoton({ variante: 'primario', tamano: 'sm' })}>
                      <CircleDollarSign aria-hidden="true" className="size-4" strokeWidth={1.5} />
                      {t('listado.acciones.registrarAbono')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void recordar([f])}
                    disabled={!f.cliente_email || enviando}
                    title={!f.cliente_email ? t('recordatorio.clienteSinCorreo') : undefined}
                    className={clasesBoton({ variante: 'secundario', tamano: 'sm' })}
                  >
                    <Bell aria-hidden="true" className="size-4" strokeWidth={1.5} />
                    {t('listado.acciones.recordatorio')}
                  </button>
                </>
              ) : undefined
            }
          />
        )}
        vacio={{ titulo: t('listado.vacio.titulo'), descripcion: t('listado.vacio.descripcion'), icono: WalletCards }}
        sinResultados={{ descripcion: t('listado.sinResultados') }}
        error={{ titulo: t('listado.errorCarga') }}
        sinPermiso={{ titulo: t('listado.sinPermiso'), descripcion: t('listado.sinPermisoDescripcion') }}
        onLimpiarFiltros={l.limpiarTodo}
        onReintentar={recargar}
        termino={l.busqueda}
        pie={<Pagination pagina={l.pagina} tamano={l.tamano} total={total} onPaginaChange={l.setPagina} onTamanoChange={l.setTamano} opcionesTamano={TAMANOS_PAGINA_CARTERA} sustantivo={sustantivo} cargando={cargando} />}
      />

      <BulkActionBar
        seleccionados={seleccion.size}
        total={total}
        sustantivo={sustantivo}
        acciones={[
          { id: 'recordar', etiqueta: t('listado.acciones.recordatorio'), icono: Bell, onClick: () => void recordar(seleccionadas), cargando: enviando },
          { id: 'exportar', etiqueta: t('listado.exportar'), icono: Download, onClick: () => void exportar(seleccion), cargando: exportando },
        ]}
        onLimpiar={() => setSeleccion(new Set())}
      />

      {cobrarId && (
        <RegistrarPagoConectado
          abierto={cobrarId !== null}
          onAbiertoChange={(v) => !v && setCobrarId(null)}
          destino={{ tipo: 'cuenta', id: cobrarId }}
          origen={enPos ? 'pos_cxc' : 'cxc'}
          onRegistrado={recargar}
        />
      )}
    </div>
  );
}
