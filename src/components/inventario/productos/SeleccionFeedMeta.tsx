'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Download, EyeOff, Info, Loader2, MinusCircle, PlusCircle, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toast } from '@/components/ui/use-toast';
import { KpiStrip, SearchInput, SegmentedControl, StatCard } from '@/components/kit';
import { normalizarNombre } from '@/lib/inventario/importacion/texto';

/**
 * Pestaña «Productos» de «Meta y canales»: qué productos entran al feed de Meta.
 *
 * - Modo por organización: «Todos menos los excluidos» (por defecto, el de siempre) o
 *   «Solo los seleccionados».
 * - Marcar en masa (buscador por nombre o SKU, categoría, etiqueta): «Incluir»,
 *   «Excluir» o «Quitar marca» sobre los marcados o, sin marcados, sobre los filtrados.
 *   Un padre arrastra a todas sus variantes (lo resuelve el servidor).
 * - «Los que sí entran» (exportable a Excel con una hoja por producto y otra con las
 *   filas exactas del CSV) y «Excluidos» con su motivo.
 *
 * Todo sale del mismo generador que el CSV y el feed público
 * (`/api/inventario/productos/facebook?formato=seleccion`). Excluir del feed no toca
 * el producto ni la tienda web.
 */

type Modo = 'todos_menos_excluidos' | 'solo_seleccionados';
type Vista = 'elegir' | 'entran' | 'excluidos';
type Accion = 'incluir' | 'excluir' | 'restablecer';

interface Familia {
  id: number;
  sku: string;
  nombre: string;
  categoria: string | null;
  etiquetas: string[];
  esPadre: boolean;
  filas: number;
  variantes: number;
  precio: number;
  precioTexto: string;
  marca: boolean | null;
  motivo: string | null;
}

interface GrupoParcial {
  id: number;
  sku: string;
  nombre: string;
  incluidas: number;
  excluidas: number;
}

export interface ResumenSeleccion {
  incluidos: number;
  excluidos: number;
  porMotivo: Record<string, number>;
  variantes: number;
  agotados: number;
  sinEnlace: boolean;
  productos: number;
  modo: Modo;
}

interface DatosSeleccion {
  moneda: string;
  modo: Modo;
  seleccion_disponible: boolean;
  resumen: ResumenSeleccion;
  excluidos: { id: number; sku: string; nombre: string; motivo: string }[];
  familias: Familia[];
  grupos_parciales: GrupoParcial[];
}

interface RespuestaGuardar {
  afectados: number;
  arrastrados: number;
  gruposParciales: GrupoParcial[];
}

const TODAS = '__todas__';
const MAX_VISIBLES = 200;

async function pedirJson<T>(url: string, orgId: number | undefined, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(orgId ? { 'x-organization-id': String(orgId) } : {}) } });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string | { message?: string; code?: string } };
  if (!res.ok) {
    const e = json.error;
    const err = new Error(typeof e === 'string' ? e : e?.message || `HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return json;
}

/** Guarda la selección (lo usan esta pestaña y la acción masiva del catálogo). */
export async function guardarSeleccionFeedMeta(
  organizationId: number | undefined,
  cuerpo: { accion: Accion; productIds?: number[]; todos?: boolean } | { accion: 'modo'; modo: Modo },
): Promise<RespuestaGuardar & { status?: number }> {
  return pedirJson<RespuestaGuardar>('/api/inventario/productos/facebook/seleccion', organizationId, { method: 'POST', body: JSON.stringify(cuerpo) });
}

interface Props {
  organizationId: number | undefined;
  moneda: string;
  onResumen?: (resumen: ResumenSeleccion | null) => void;
}

export function SeleccionFeedMeta({ organizationId, moneda, onResumen }: Props) {
  const t = useTranslations('productosFacebook');
  const [datos, setDatos] = useState<DatosSeleccion | null>(null);
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [vista, setVista] = useState<Vista>('elegir');
  const [busqueda, setBusqueda] = useState('');
  const [categoria, setCategoria] = useState(TODAS);
  const [etiqueta, setEtiqueta] = useState(TODAS);
  const [marcados, setMarcados] = useState<Set<number>>(() => new Set());
  const [busquedaEntran, setBusquedaEntran] = useState('');
  const [busquedaExcluidos, setBusquedaExcluidos] = useState('');
  const [modoPorConfirmar, setModoPorConfirmar] = useState<Modo | null>(null);
  const [confirmarRestablecer, setConfirmarRestablecer] = useState(false);
  const [exportando, setExportando] = useState(false);
  const avisarResumen = useRef(onResumen);
  avisarResumen.current = onResumen;

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      const q = moneda ? `&currency=${encodeURIComponent(moneda)}` : '';
      const d = await pedirJson<DatosSeleccion>(`/api/inventario/productos/facebook?formato=seleccion${q}`, organizationId);
      setDatos(d);
      avisarResumen.current?.(d.resumen);
    } catch (e) {
      toast({ variant: 'destructive', title: t('errores.diagnostico'), description: e instanceof Error ? e.message : String(e) });
    } finally {
      setCargando(false);
    }
  }, [organizationId, moneda, t]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const disponible = !!datos?.seleccion_disponible;
  const modo: Modo = datos?.modo ?? 'todos_menos_excluidos';

  const categorias = useMemo(() => Array.from(new Set((datos?.familias ?? []).map((f) => f.categoria).filter((c): c is string => !!c))).sort((a, b) => a.localeCompare(b)), [datos]);
  const etiquetas = useMemo(() => Array.from(new Set((datos?.familias ?? []).flatMap((f) => f.etiquetas))).sort((a, b) => a.localeCompare(b)), [datos]);

  const filtradas = useMemo(() => {
    const q = normalizarNombre(busqueda);
    return (datos?.familias ?? []).filter(
      (f) =>
        (!q || normalizarNombre(`${f.nombre} ${f.sku}`).includes(q)) &&
        (categoria === TODAS || f.categoria === categoria) &&
        (etiqueta === TODAS || f.etiquetas.includes(etiqueta)),
    );
  }, [datos, busqueda, categoria, etiqueta]);

  const entran = useMemo(() => {
    const q = normalizarNombre(busquedaEntran);
    return (datos?.familias ?? []).filter((f) => f.filas > 0 && (!q || normalizarNombre(`${f.nombre} ${f.sku}`).includes(q))).sort((a, b) => a.nombre.localeCompare(b.nombre));
  }, [datos, busquedaEntran]);

  const excluidosFiltrados = useMemo(() => {
    const q = normalizarNombre(busquedaExcluidos);
    return (datos?.excluidos ?? []).filter((e) => !q || normalizarNombre(`${e.nombre} ${e.sku}`).includes(q));
  }, [datos, busquedaExcluidos]);

  // Alcance de los botones: los marcados o, sin marcados, los filtrados.
  const alcance = marcados.size > 0 ? Array.from(marcados) : filtradas.map((f) => f.id);
  const todosFiltradosMarcados = filtradas.length > 0 && filtradas.every((f) => marcados.has(f.id));
  const algunoFiltradoMarcado = filtradas.some((f) => marcados.has(f.id));

  const avisarResultado = (accion: Accion, r: RespuestaGuardar) => {
    toast({
      title: t(`seleccion.hecho.${accion}`, { n: r.afectados }),
      description: [r.arrastrados > 0 ? t('seleccion.arrastradas', { n: r.arrastrados }) : '', t('seleccion.llegaMeta')].filter(Boolean).join(' '),
    });
    if (r.gruposParciales?.length) {
      toast({
        variant: 'destructive',
        title: t('seleccion.parcialesTitulo', { n: r.gruposParciales.length }),
        description: r.gruposParciales
          .slice(0, 3)
          .map((g) => t('seleccion.parcialFila', { nombre: g.nombre, incluidas: g.incluidas, total: g.incluidas + g.excluidas }))
          .join(' · '),
      });
    }
  };

  const aplicar = async (accion: Accion, ids: number[], todos = false) => {
    if (!todos && ids.length === 0) return;
    setGuardando(true);
    try {
      const r = await guardarSeleccionFeedMeta(organizationId, todos ? { accion, todos: true } : { accion, productIds: ids });
      avisarResultado(accion, r);
      setMarcados(new Set());
      await cargar();
    } catch (e) {
      const status = (e as { status?: number }).status;
      toast({ variant: 'destructive', title: status === 409 ? t('seleccion.noDisponibleTitulo') : t('seleccion.errorGuardar'), description: e instanceof Error ? e.message : String(e) });
    } finally {
      setGuardando(false);
    }
  };

  const cambiarModo = async (nuevo: Modo) => {
    setGuardando(true);
    try {
      await guardarSeleccionFeedMeta(organizationId, { accion: 'modo', modo: nuevo });
      toast({ title: t(`seleccion.modoGuardado.${nuevo}`), description: t('seleccion.llegaMeta') });
      await cargar();
    } catch (e) {
      const status = (e as { status?: number }).status;
      toast({ variant: 'destructive', title: status === 409 ? t('seleccion.noDisponibleTitulo') : t('seleccion.errorGuardar'), description: e instanceof Error ? e.message : String(e) });
    } finally {
      setGuardando(false);
      setModoPorConfirmar(null);
    }
  };

  const exportarExcel = async () => {
    if (!datos) return;
    setExportando(true);
    try {
      const XLSX = await import('xlsx');
      const libro = XLSX.utils.book_new();
      const productos = (datos.familias ?? [])
        .filter((f) => f.filas > 0)
        .sort((a, b) => a.nombre.localeCompare(b.nombre))
        .map((f) => ({
          [t('seleccion.columnas.sku')]: f.sku,
          [t('seleccion.columnas.nombre')]: f.nombre,
          [t('seleccion.columnas.categoria')]: f.categoria ?? '',
          [t('seleccion.columnas.variantes')]: f.variantes,
          [t('seleccion.columnas.filas')]: f.filas,
          [t('seleccion.columnas.precio')]: f.precioTexto,
        }));
      XLSX.utils.book_append_sheet(libro, XLSX.utils.json_to_sheet(productos), t('seleccion.hojaProductos').slice(0, 31));
      // Las filas exactas del CSV (mismo generador y misma selección que el feed).
      const res = await fetch(`/api/inventario/productos/facebook?formato=csv&currency=${encodeURIComponent(datos.moneda)}`, {
        headers: organizationId ? { 'x-organization-id': String(organizationId) } : {},
      });
      if (res.ok) {
        const csv = await res.text();
        const hoja = XLSX.read(csv, { type: 'string', raw: true });
        const primera = hoja.Sheets[hoja.SheetNames[0]];
        if (primera) XLSX.utils.book_append_sheet(libro, primera, t('seleccion.hojaFilas').slice(0, 31));
      }
      XLSX.writeFile(libro, `feed_meta_entran_${datos.moneda.toLowerCase()}.xlsx`);
    } catch (e) {
      toast({ variant: 'destructive', title: t('errores.exportar'), description: e instanceof Error ? e.message : String(e) });
    } finally {
      setExportando(false);
    }
  };

  if (cargando && !datos) {
    return (
      <p className="flex items-center gap-2 text-sm text-fg-secondary" role="status">
        <Loader2 className="size-4 animate-spin" aria-hidden="true" /> {t('productos.calculando')}
      </p>
    );
  }
  if (!datos) {
    return (
      <Button variant="outline" size="sm" className="self-start" onClick={() => void cargar()}>
        <RefreshCw className="size-4" aria-hidden="true" /> {t('reintentar')}
      </Button>
    );
  }

  const motivos = Object.entries(datos.resumen.porMotivo).filter(([m]) => m !== 'padreConVariantes');
  const textoMarca = (f: Familia) => (f.marca === true ? t('seleccion.marcaIncluido') : f.marca === false ? t('seleccion.marcaExcluido') : null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 rounded-lg bg-info-subtle p-3 text-xs text-info-text" role="note">
        <p className="flex items-start gap-2">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {t('seleccion.ayudaNoOculta')}
        </p>
        <p className="pl-6 font-medium">{t('seleccion.llegaMeta')}</p>
      </div>

      {!disponible && (
        <p className="flex items-start gap-2 rounded-lg bg-warning-subtle p-3 text-xs text-warning-text" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {t('seleccion.noDisponible')}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-fg">{t('seleccion.modo')}</span>
        <SegmentedControl<Modo>
          etiqueta={t('seleccion.modo')}
          valor={modo}
          onValorChange={(v) => v !== modo && setModoPorConfirmar(v)}
          deshabilitado={!disponible || guardando}
          anchoCompleto
          opciones={[
            { valor: 'todos_menos_excluidos', etiqueta: t('seleccion.modos.todos_menos_excluidos') },
            { valor: 'solo_seleccionados', etiqueta: t('seleccion.modos.solo_seleccionados') },
          ]}
        />
        <p className="text-xs text-fg-muted">{t(`seleccion.modosAyuda.${modo}`)}</p>
      </div>

      <KpiStrip etiqueta={t('pestanas.productos')}>
        <StatCard etiqueta={t('productos.incluidos')} valor={String(datos.resumen.incluidos)} tono="exito" detalle={t('productos.variantes', { n: datos.resumen.variantes })} />
        <StatCard etiqueta={t('productos.agotados')} valor={String(datos.resumen.agotados)} tono="advertencia" />
        <StatCard etiqueta={t('productos.excluidos')} valor={String(datos.resumen.excluidos)} tono="peligro" icono={EyeOff} />
      </KpiStrip>
      <p className="text-sm font-medium text-fg" role="status">
        {t('seleccion.conteo', { productos: datos.resumen.productos, filas: datos.resumen.incluidos })}
      </p>
      {datos.resumen.sinEnlace && (
        <p className="flex items-start gap-2 rounded-lg bg-warning-subtle p-3 text-xs text-warning-text" role="status">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {t('productos.sinEnlace')}
        </p>
      )}
      {motivos.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {motivos.map(([m, n]) => (
            <li key={m} className="rounded-full bg-subtle px-3 py-1 text-xs text-fg-secondary">
              {t(`motivos.${m}`)}: <span className="font-semibold text-fg">{n}</span>
            </li>
          ))}
        </ul>
      )}
      {!!datos.resumen.porMotivo.padreConVariantes && <p className="text-xs text-fg-muted">{t('productos.padres', { n: datos.resumen.porMotivo.padreConVariantes })}</p>}

      {datos.grupos_parciales.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg bg-warning-subtle p-3 text-xs text-warning-text" role="alert">
          <p className="flex items-start gap-2 font-medium">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> {t('seleccion.parcialesTitulo', { n: datos.grupos_parciales.length })}
          </p>
          <p>{t('seleccion.parcialesAyuda')}</p>
          <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
            {datos.grupos_parciales.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate">
                  {t('seleccion.parcialFila', { nombre: g.nombre, incluidas: g.incluidas, total: g.incluidas + g.excluidas })}
                </span>
                <span className="flex shrink-0 gap-1">
                  <Button variant="outline" size="sm" disabled={!disponible || guardando} onClick={() => void aplicar('incluir', [g.id])}>
                    {t('seleccion.grupoIncluir')}
                  </Button>
                  <Button variant="outline" size="sm" disabled={!disponible || guardando} onClick={() => void aplicar('excluir', [g.id])}>
                    {t('seleccion.grupoExcluir')}
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <SegmentedControl<Vista>
        etiqueta={t('seleccion.vista')}
        valor={vista}
        onValorChange={setVista}
        tamano="sm"
        opciones={[
          { valor: 'elegir', etiqueta: t('seleccion.vistas.elegir') },
          { valor: 'entran', etiqueta: t('seleccion.vistas.entran'), contador: datos.resumen.productos },
          { valor: 'excluidos', etiqueta: t('seleccion.vistas.excluidos'), contador: datos.resumen.excluidos },
        ]}
      />

      {vista === 'elegir' && (
        <div className="flex flex-col gap-3">
          <SearchInput value={busqueda} onChange={setBusqueda} onValueChange={setBusqueda} placeholder={t('seleccion.buscar')} atajo={false} />
          <div className="grid gap-2 sm:grid-cols-2">
            <Select value={categoria} onValueChange={setCategoria}>
              <SelectTrigger aria-label={t('seleccion.categoria')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TODAS}>{t('seleccion.todasCategorias')}</SelectItem>
                {categorias.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={etiqueta} onValueChange={setEtiqueta}>
              <SelectTrigger aria-label={t('seleccion.etiqueta')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={TODAS}>{t('seleccion.todasEtiquetas')}</SelectItem>
                {etiquetas.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <p className="text-xs text-fg-secondary">
            {marcados.size > 0 ? t('seleccion.alcanceMarcados', { n: marcados.size }) : t('seleccion.alcanceFiltrados', { n: filtradas.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!disponible || guardando || alcance.length === 0} onClick={() => void aplicar('incluir', alcance)}>
              {guardando ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <PlusCircle className="size-4" aria-hidden="true" />} {t('seleccion.incluir', { n: alcance.length })}
            </Button>
            <Button size="sm" variant="outline" disabled={!disponible || guardando || alcance.length === 0} onClick={() => void aplicar('excluir', alcance)}>
              <MinusCircle className="size-4" aria-hidden="true" /> {t('seleccion.excluir', { n: alcance.length })}
            </Button>
            <Button size="sm" variant="ghost" disabled={!disponible || guardando || alcance.length === 0} onClick={() => void aplicar('restablecer', alcance)}>
              <RotateCcw className="size-4" aria-hidden="true" /> {t('seleccion.quitarMarca', { n: alcance.length })}
            </Button>
          </div>

          <div className="rounded-lg border border-line">
            <label className="flex items-center gap-3 border-b border-line px-3 py-2 text-xs font-medium text-fg-secondary">
              <Checkbox
                checked={todosFiltradosMarcados ? true : algunoFiltradoMarcado ? 'indeterminate' : false}
                onCheckedChange={(v) =>
                  setMarcados((prev) => {
                    const s = new Set(prev);
                    for (const f of filtradas) {
                      if (v === true) s.add(f.id);
                      else s.delete(f.id);
                    }
                    return s;
                  })
                }
                aria-label={t('seleccion.marcarTodos')}
              />
              {t('seleccion.marcarTodos')} ({filtradas.length})
            </label>
            <ul className="max-h-80 divide-y divide-line overflow-y-auto">
              {filtradas.slice(0, MAX_VISIBLES).map((f) => (
                <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <Checkbox
                    checked={marcados.has(f.id)}
                    onCheckedChange={(v) =>
                      setMarcados((prev) => {
                        const s = new Set(prev);
                        if (v === true) s.add(f.id);
                        else s.delete(f.id);
                        return s;
                      })
                    }
                    aria-label={f.nombre}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-fg">{f.nombre}</span>
                    <span className="block truncate font-mono text-xs text-fg-muted">
                      {f.sku}
                      {f.categoria ? ` · ${f.categoria}` : ''}
                      {f.esPadre ? ` · ${t('productos.variantes', { n: f.variantes })}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs">
                    {f.filas > 0 ? (
                      <span className="font-medium text-success-text">{t('seleccion.entra', { n: f.filas })}</span>
                    ) : (
                      <span className="text-fg-secondary">{f.motivo ? t(`motivos.${f.motivo}`) : t('seleccion.noEntra')}</span>
                    )}
                    {textoMarca(f) && <span className="text-fg-muted">{textoMarca(f)}</span>}
                  </span>
                </li>
              ))}
            </ul>
            {filtradas.length > MAX_VISIBLES && <p className="border-t border-line px-3 py-2 text-xs text-fg-muted">{t('seleccion.mostrando', { n: MAX_VISIBLES, total: filtradas.length })}</p>}
            {filtradas.length === 0 && <p className="px-3 py-4 text-center text-xs text-fg-muted">{t('seleccion.sinResultados')}</p>}
          </div>

          <Button variant="ghost" size="sm" className="self-start" disabled={!disponible || guardando} onClick={() => setConfirmarRestablecer(true)}>
            <RotateCcw className="size-4" aria-hidden="true" /> {t('seleccion.restablecerTodo')}
          </Button>
        </div>
      )}

      {vista === 'entran' && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <SearchInput value={busquedaEntran} onChange={setBusquedaEntran} onValueChange={setBusquedaEntran} placeholder={t('seleccion.buscar')} atajo={false} />
            </div>
            <Button variant="outline" size="sm" onClick={() => void exportarExcel()} disabled={exportando || datos.resumen.productos === 0}>
              {exportando ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Download className="size-4" aria-hidden="true" />} {t('seleccion.exportarExcel')}
            </Button>
          </div>
          <div className="max-h-96 overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-subtle text-xs text-fg-secondary">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('seleccion.columnas.sku')}</th>
                  <th className="px-3 py-2 font-medium">{t('seleccion.columnas.nombre')}</th>
                  <th className="hidden px-3 py-2 font-medium sm:table-cell">{t('seleccion.columnas.categoria')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('seleccion.columnas.variantes')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('seleccion.columnas.precio')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {entran.slice(0, 500).map((f) => (
                  <tr key={f.id}>
                    <td className="max-w-[9rem] truncate px-3 py-2 font-mono text-xs text-fg-muted">{f.sku}</td>
                    <td className="max-w-[14rem] truncate px-3 py-2 text-fg">{f.nombre}</td>
                    <td className="hidden max-w-[10rem] truncate px-3 py-2 text-fg-secondary sm:table-cell">{f.categoria ?? ''}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{f.variantes}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{f.precioTexto}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {entran.length > 500 && <p className="border-t border-line px-3 py-2 text-xs text-fg-muted">{t('seleccion.mostrando', { n: 500, total: entran.length })}</p>}
            {entran.length === 0 && <p className="px-3 py-4 text-center text-xs text-fg-muted">{t('seleccion.sinResultados')}</p>}
          </div>
        </div>
      )}

      {vista === 'excluidos' && (
        <div className="flex flex-col gap-3">
          <SearchInput value={busquedaExcluidos} onChange={setBusquedaExcluidos} onValueChange={setBusquedaExcluidos} placeholder={t('productos.buscar')} atajo={false} />
          <ul className="max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {excluidosFiltrados.map((e) => (
              <li key={`${e.id}-${e.motivo}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate text-fg">{e.nombre}</span>
                  <span className="block truncate font-mono text-xs text-fg-muted">{e.sku}</span>
                </span>
                <span className="shrink-0 text-xs text-fg-secondary">{t(`motivos.${e.motivo}`)}</span>
              </li>
            ))}
            {excluidosFiltrados.length === 0 && <li className="px-3 py-4 text-center text-xs text-fg-muted">{t('seleccion.sinResultados')}</li>}
          </ul>
          {datos.excluidos.length < datos.resumen.excluidos && <p className="text-xs text-fg-muted">{t('seleccion.mostrando', { n: datos.excluidos.length, total: datos.resumen.excluidos })}</p>}
        </div>
      )}

      <Button variant="ghost" size="sm" className="self-start" onClick={() => void cargar()} disabled={cargando}>
        {cargando ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="size-4" aria-hidden="true" />} {t('productos.recalcular')}
      </Button>

      <ConfirmDialog
        open={modoPorConfirmar !== null}
        onOpenChange={(v) => !v && setModoPorConfirmar(null)}
        title={modoPorConfirmar ? t(`seleccion.confirmarModo.${modoPorConfirmar}.titulo`) : ''}
        description={modoPorConfirmar ? t(`seleccion.confirmarModo.${modoPorConfirmar}.desc`) : ''}
        confirmLabel={t('seleccion.confirmarModo.boton')}
        cancelLabel={t('cancelar')}
        loading={guardando}
        onConfirm={() => {
          if (modoPorConfirmar) void cambiarModo(modoPorConfirmar);
        }}
      />
      <ConfirmDialog
        open={confirmarRestablecer}
        onOpenChange={setConfirmarRestablecer}
        title={t('seleccion.restablecerTitulo')}
        description={t(`seleccion.restablecerDesc.${modo}`)}
        confirmLabel={t('seleccion.restablecerTodo')}
        cancelLabel={t('cancelar')}
        variant="destructive"
        loading={guardando}
        onConfirm={async () => {
          await aplicar('restablecer', [], true);
          setConfirmarRestablecer(false);
        }}
      />
    </div>
  );
}
