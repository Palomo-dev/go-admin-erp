/**
 * Lecturas del inicio en el servidor (tanda 2, aprobada por el dueño el
 * 2026-09-30): ventas del periodo por canal, tienda web, resumen por módulo,
 * preferencias por usuario y «Tu turno».
 *
 * Todo con el cliente de la SESIÓN (`ctx.supabase`, RLS) y la organización del
 * contexto: nunca de la petición. Las RPC son SECURITY DEFINER con
 * `fn_assert_acceso_org`, sucursal validada y permiso resuelto en la base; un
 * 42501 se traduce a 403 y un 22023 a 400.
 *
 * Sin lógica de negocio nueva en Node: las cifras las calculan
 * `fn_inicio_ventas_periodo` (→ `fn_inicio_ventas_rango`, la regla única de
 * ventas), `fn_inicio_tienda_web` y `fn_inicio_modulos_resumen` (que reutiliza
 * `fn_cxc_listado` y `fn_stock_listado`); aquí solo se decide el rango
 * (`calcularRangoPeriodo`, la misma regla que el navegador) y qué módulos ve
 * la persona (`seccionesVisiblesServidor`, la misma que el menú).
 */
import type { ServerOrgContext } from '@/lib/utils/orgContext';
import { zonaHorariaEnServidor } from '@/lib/utils/zonaHorariaServidor';
import { getOperatingHours } from '@/lib/services/organizationOperatingHoursService';
import { moduleManagementService } from '@/lib/services/moduleManagementService';
import { getOperatingToday } from '@/lib/utils/dateRanges';
import { addPlainDays, plainDateToInstant, todayInTz } from '@/lib/utils/dateCore';
import { seccionesVisiblesServidor } from '@/lib/navigation/navegacionServidor';
import { RUTA_ANALITICA_SITIO_WEB } from '@/components/sitio-web/rutasSitioWeb';
import { calcularRangoPeriodo, type PeriodoPedido, type RangoPeriodo } from './periodo';
import { badgeSolido, resumirModulo, type CrudoResumen, type ResumenModulo } from './resumenModulos';
import { desdeFila, ordenarModulos, type PreferenciasInicio } from './preferenciasInicio';
import { calcularTurno, type TurnoCalculado } from './turno';
import { hrefMarcarCon, leerMetodoTurno, metodoEspecial, type MetodoTurnoInicio } from '@/components/marcar/marcarMetodoLogica';
import { ErrorInicio } from './errorInicio';
import { leerActividad, type Actividad, type PedidoActividad } from './actividadInicio';
import { armarPrimerosPasos, type PrimerosPasos } from './primerosPasos';
import { armarFinanzas, PAGINAS_FINANZAS, type FinanzasInicio } from './finanzasInicio';
import { leerFinanzasInicio } from './finanzasInicio.server';
import { destinoReporteFinanzas } from '@/lib/services/reportes/redireccionesFinanzas';
import { getOrganizationTimezone } from '@/lib/services/organizationTimezoneService';
import type { FilaWidget } from './widgetsInicio';
import { armarVentas, type VentasInicio } from './ventasWidgetInicio';
import { leerVentasInicio, type LecturaVentasInicio } from './ventasWidgetInicio.server';
import { armarLogistica, type LogisticaInicio } from './logisticaInicio';
import { leerLogisticaInicio } from './logisticaInicio.server';
import { armarTransporte, type TransporteInicio } from './transporteInicio';
import { leerTransporteInicio } from './transporteInicio.server';

type Ctx = Pick<ServerOrgContext, 'organizationId' | 'userId' | 'supabase' | 'memberId'>;

export { ErrorInicio };

function errorRpc(etiqueta: string, error: { code?: string; message?: string }): ErrorInicio {
  if (error.code === '42501') return new ErrorInicio(403, 'sin_permiso', 'Sin permiso');
  if (error.code === '22023') return new ErrorInicio(400, 'pedido_invalido', error.message ?? 'Pedido inválido');
  return new ErrorInicio(500, 'lectura_fallida', `${etiqueta}: ${error.message ?? 'error'}`);
}

// ─── Periodo ────────────────────────────────────────────────────────────────

/**
 * Rango del periodo en la zona de la regla única (sucursal elegida si tiene
 * zona propia; si no, la organización: `zonaHorariaEnServidor` →
 * `fn_timezone_for`), la misma que usan los KPIs en el navegador.
 */
export async function rangoDelPeriodo(ctx: Ctx, pedido: PeriodoPedido, sucursal: number | null = null, ahora: Date = new Date()): Promise<RangoPeriodo> {
  const [zona, horasOrg] = await Promise.all([
    zonaHorariaEnServidor(ctx, sucursal),
    getOperatingHours(ctx.organizationId, ctx.supabase),
  ]);
  return calcularRangoPeriodo({
    periodo: pedido.periodo,
    hoyOperativo: getOperatingToday(zona, horasOrg),
    zona,
    horasOrg,
    horas: pedido.horas,
    fechas: pedido.fechas,
    ahora,
  });
}

function argsRango(ctx: Ctx, r: RangoPeriodo, sucursal: number | null) {
  return {
    p_organization_id: ctx.organizationId,
    p_desde: r.inicio,
    p_hasta: r.fin,
    p_desde_anterior: r.inicioAnterior,
    p_hasta_anterior: r.finAnterior,
    p_branch_id: sucursal,
  };
}

/** ¿La persona ve esta página en su menú? (las secciones las resuelve el servidor). */
/**
 * SG-48 punto 6: memo por instancia (20 s, clave usuario + organización) del menú
 * visible, SOLO para decidir los enlaces «Ir» / «Ver ventas» de ventas, tienda
 * web y primeros pasos: antes se leía 3 veces por carga del inicio (3 consultas
 * + capacidades cada vez). No se usa para decidir qué datos se calculan ni para
 * autorizar: eso sigue leyendo en cada petición (módulos y permisos del servidor).
 */
const MEMO_SECCIONES_MS = 20_000;
const memoSecciones = new Map<string, { vence: number; valor: Promise<Awaited<ReturnType<typeof seccionesVisiblesServidor>>> }>();
function seccionesParaEnlaces(ctx: Ctx): Promise<Awaited<ReturnType<typeof seccionesVisiblesServidor>>> {
  const clave = `${ctx.userId}:${ctx.organizationId}`;
  const ahora = Date.now();
  const guardado = memoSecciones.get(clave);
  if (guardado && guardado.vence > ahora) return guardado.valor;
  if (memoSecciones.size > 500) memoSecciones.clear();
  const valor = seccionesVisiblesServidor(ctx).catch(() => {
    memoSecciones.delete(clave);
    return [];
  });
  memoSecciones.set(clave, { vence: ahora + MEMO_SECCIONES_MS, valor });
  return valor;
}

function paginaVisible(secciones: Awaited<ReturnType<typeof seccionesVisiblesServidor>>, href: string): boolean {
  return secciones.some((s) => s.modulos.some((m) => m.paginas.some((p) => p.href === href)));
}

// ─── Ventas del periodo ─────────────────────────────────────────────────────

export interface CifrasVentasPeriodo {
  cobrado: number;
  reintegros: number;
  neto: number;
  num_cobros: number;
  ventas_cobradas: number;
  ticket_promedio?: number;
  /**
   * «Recaudado del periodo» suma lo cobrado tal cual: con IVA/INC y con la
   * propina (pasivo 28150501). Estas son sus partes, para decirlo en la tarjeta
   * (`fn_inicio_ventas_rango`, migración 20261123233000). Anticipos no entran.
   */
  impuestos?: number;
  propinas?: number;
  por_canal?: Record<string, number>;
  por_sucursal?: Record<string, number>;
  /**
   * Neto por hora o por día LOCAL del periodo (`fn_inicio_ventas_rango`,
   * migración 20260930230100): la gráfica de la tarjeta y del detalle.
   */
  granularidad?: 'hora' | 'dia';
  serie?: Array<{ b: string; v: number }>;
}

export interface VentasPeriodo {
  desde: string;
  hasta: string;
  moneda_base: string;
  monedas: string[];
  actual: CifrasVentasPeriodo;
  anterior: CifrasVentasPeriodo;
  /**
   * «Por cobrar del periodo»: saldo hoy de las ventas del periodo (lo vendido a
   * crédito menos lo ya cobrado de ellas; regla única de ventas). null = no se
   * pudo calcular.
   */
  por_cobrar?: number | null;
  /** Nombres de las sucursales del desglose «Todas» (id → nombre). */
  sucursales: Record<string, string>;
  /** «Ver ventas» del detalle, solo si la persona ve esa página del menú. */
  hrefVentas: string | null;
}

const PAGINA_VENTAS = '/app/pos/ventas';

export async function ventasDelPeriodo(ctx: Ctx, rango: RangoPeriodo, sucursal: number | null): Promise<VentasPeriodo> {
  const [res, secciones] = await Promise.all([
    ctx.supabase.rpc('fn_inicio_ventas_periodo', argsRango(ctx, rango, sucursal)),
    seccionesParaEnlaces(ctx),
  ]);
  if (res.error) throw errorRpc('fn_inicio_ventas_periodo', res.error);
  const r = res.data as Omit<VentasPeriodo, 'sucursales' | 'hrefVentas'>;
  const ids = Object.keys(r.actual?.por_sucursal ?? {}).map(Number).filter((n) => Number.isInteger(n));
  let sucursales: Record<string, string> = {};
  if (ids.length > 0) {
    const nombres = await ctx.supabase.from('branches').select('id, name').eq('organization_id', ctx.organizationId).in('id', ids);
    if (!nombres.error) sucursales = Object.fromEntries((nombres.data ?? []).map((b: { id: number; name: string }) => [String(b.id), b.name]));
  }
  return {
    ...r,
    monedas: Array.isArray(r.monedas) ? r.monedas : [],
    sucursales,
    hrefVentas: paginaVisible(secciones, PAGINA_VENTAS) ? PAGINA_VENTAS : null,
  };
}

// ─── Tienda web ─────────────────────────────────────────────────────────────

export interface TiendaWeb {
  activa: boolean;
  actual?: { visitantes: number; sesiones: number; sesiones_nuevas: number; pedidos: number; pedidos_pagados: number };
  anterior?: { visitantes: number; sesiones: number; pedidos: number; pedidos_pagados: number };
  pendientes?: number;
  /** De los pendientes, los que expiran en 30 min y antes de acabar el día. */
  por_expirar?: number;
  expiran_hoy?: number;
  /** Miniaturas: visitantes, pedidos y pagados por hora o día LOCAL del periodo. */
  granularidad?: 'hora' | 'dia';
  serie?: Array<{ b: string; visitantes: number; pedidos: number; pagados: number }>;
  /** Enlace a los pedidos online, solo si la persona ve esa página en el menú. */
  hrefPedidos: string | null;
  /**
   * «Ver analítica web»: la página «Analítica» del módulo Sitio web
   * (`/app/sitio-web/analitica`), solo si la persona la ve en su menú. El dato
   * lo sigue protegiendo `GET /api/analitica-web` (panel completo).
   */
  hrefAnalitica: string | null;
}

/** Página del menú donde viven los pedidos de la tienda (se busca en el catálogo visible). */
const PAGINA_PEDIDOS_ONLINE = '/app/pos/pedidos-online';
const PAGINA_ANALITICA_WEB = RUTA_ANALITICA_SITIO_WEB;

export async function tiendaWeb(ctx: Ctx, rango: RangoPeriodo, sucursal: number | null): Promise<TiendaWeb> {
  const [res, secciones] = await Promise.all([
    ctx.supabase.rpc('fn_inicio_tienda_web', argsRango(ctx, rango, sucursal)),
    seccionesParaEnlaces(ctx),
  ]);
  if (res.error) throw errorRpc('fn_inicio_tienda_web', res.error);
  const visible = paginaVisible(secciones, PAGINA_PEDIDOS_ONLINE);
  const analitica = paginaVisible(secciones, PAGINA_ANALITICA_WEB);
  return {
    ...(res.data as Omit<TiendaWeb, 'hrefPedidos' | 'hrefAnalitica'>),
    hrefPedidos: visible ? PAGINA_PEDIDOS_ONLINE : null,
    hrefAnalitica: analitica ? PAGINA_ANALITICA_WEB : null,
  };
}

// ─── Actividad reciente ─────────────────────────────────────────────────────

/**
 * «Actividad reciente» del periodo y la sucursal: `fn_inicio_actividad`
 * decide en la base qué tipos ve la persona (módulo activo + permiso) y
 * devuelve el conteo por tipo y una página.
 */
export async function actividadDelInicio(ctx: Ctx, rango: RangoPeriodo, sucursal: number | null, pedido: PedidoActividad): Promise<Actividad> {
  const { data, error } = await ctx.supabase.rpc('fn_inicio_actividad', {
    p_organization_id: ctx.organizationId,
    p_desde: rango.inicio,
    p_hasta: rango.fin,
    p_branch_id: sucursal,
    p_tipo: pedido.tipo,
    p_limite: pedido.tamano,
    p_offset: (pedido.pagina - 1) * pedido.tamano,
  });
  if (error) throw errorRpc('fn_inicio_actividad', error);
  return leerActividad(data);
}

// ─── Primeros pasos ─────────────────────────────────────────────────────────

/**
 * Módulos de base, activos en todas las organizaciones: no cuentan como «activar módulos».
 * 'roles' se queda aunque desde el 2026-11-13 no sea un módulo del menú (su página es de
 * Organización): sus filas siguen en `organization_modules` y sin él el conteo subiría.
 */
const MODULOS_BASE = ['clientes', 'organizations', 'roles', 'configuracion'];

/**
 * «Primeros pasos» y «Todavía no hay movimientos» (Figma 445:137617): los
 * conteos del antiguo onboarding del navegador, ahora en el servidor con el
 * cliente de la sesión (RLS) y la organización del contexto. Cada conteo es
 * `head` o `limit 1`: nada de traer filas.
 */
export async function primerosPasos(ctx: Ctx): Promise<PrimerosPasos> {
  const org = ctx.organizationId;
  const db = ctx.supabase;
  // «Existe al menos uno» en vez de conteos exactos (SG-48): armarPrimerosPasos
  // solo compara «> 0» (y «miembros > 1»), así que basta traer hasta 1 o 2
  // ids. Con count exact la base recorría todas las filas (p. ej. 10 mil
  // clientes con la política RLS por fila); con limit es inmediato.
  const existen = async (
    q: PromiseLike<{ data: unknown[] | null; error: { message?: string; code?: string } | null }>,
    etiqueta: string,
  ) => {
    const r = await q;
    if (r.error) throw errorRpc(etiqueta, r.error);
    return (r.data ?? []).length;
  };
  const alguno = async (tabla: string) => {
    const r = await db.from(tabla).select('id').eq('organization_id', org).limit(1);
    if (r.error) throw errorRpc(tabla, r.error);
    return (r.data ?? []).length > 0;
  };
  const [modulos, sucursales, miembros, productos, impuestos, clientes, movimientos, inventarioInicial, secciones] = await Promise.all([
    existen(
      db.from('organization_modules').select('id').eq('organization_id', org).eq('is_active', true)
        .not('module_code', 'in', `(${MODULOS_BASE.join(',')})`).limit(1),
      'organization_modules',
    ),
    existen(db.from('branches').select('id').eq('organization_id', org).limit(1), 'branches'),
    // Límite 2: el paso «equipo» exige más de un miembro activo.
    existen(db.from('organization_members').select('id').eq('organization_id', org).eq('is_active', true).limit(2), 'organization_members'),
    existen(db.from('products').select('id').eq('organization_id', org).eq('status', 'active').limit(1), 'products'),
    existen(db.from('organization_taxes').select('id').eq('organization_id', org).limit(1), 'organization_taxes'),
    existen(db.from('customers').select('id').eq('organization_id', org).limit(1), 'customers'),
    Promise.all(['sales', 'invoice_sales', 'stock_movements', 'reservations'].map(alguno)).then((r) => r.some(Boolean)),
    (async () => {
      const r = await db.from('stock_movements').select('id').eq('organization_id', org).eq('source', 'initial').limit(1);
      if (r.error) throw errorRpc('stock_movements', r.error);
      if ((r.data ?? []).length > 0) return true;
      const a = await db.from('inventory_adjustments').select('id').eq('organization_id', org).in('reason', ['initial_setup', 'saldo_inicial']).limit(1);
      if (a.error) throw errorRpc('inventory_adjustments', a.error);
      return (a.data ?? []).length > 0;
    })(),
    seccionesParaEnlaces(ctx),
  ]);
  return armarPrimerosPasos(
    { modulos, sucursales, miembros, productos, impuestos, clientes, inventarioInicial },
    movimientos,
    (href) => paginaVisible(secciones, href),
  );
}

// ─── Preferencias ───────────────────────────────────────────────────────────

export async function leerPreferencias(ctx: Ctx): Promise<PreferenciasInicio> {
  const { data, error } = await ctx.supabase
    .from('user_dashboard_preferences')
    .select('bloques_ocultos, modulos_orden, modulos_ocultos')
    .eq('organization_id', ctx.organizationId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) throw errorRpc('user_dashboard_preferences', error);
  return desdeFila(data);
}

export async function guardarPreferencias(ctx: Ctx, p: PreferenciasInicio): Promise<PreferenciasInicio> {
  const { data, error } = await ctx.supabase
    .from('user_dashboard_preferences')
    .upsert(
      {
        user_id: ctx.userId,
        organization_id: ctx.organizationId,
        bloques_ocultos: p.bloquesOcultos,
        modulos_orden: p.modulosOrden,
        modulos_ocultos: p.modulosOcultos,
      },
      { onConflict: 'user_id,organization_id' },
    )
    .select('bloques_ocultos, modulos_orden, modulos_ocultos')
    .single();
  if (error) throw errorRpc('user_dashboard_preferences', error);
  return desdeFila(data);
}

// ─── Módulos ────────────────────────────────────────────────────────────────

export interface ModuloInicio {
  codigo: string;
  /** `ModuloNav.id` del catálogo (icono y nombre `nav.<etiqueta>` en el cliente). */
  idNav: string;
  etiqueta: string;
  /** «Ver módulo»: su primera página visible en el menú. */
  href: string;
  oculto: boolean;
  resumen: ResumenModulo | null;
  /**
   * Solo Finanzas: indicadores y pendientes del panel desplegado («Inicio —
   * pendientes de Finanzas en el módulo», 2360:42276). Con él, `resumen.badge`
   * y `resumen.tono` salen de `finanzas.fila` y sus claves son del namespace
   * `inicioFinanzas`.
   */
  finanzas?: FinanzasInicio | null;
  /**
   * Ventas, Logística y Transporte (Figma `03` › Inicio, 2915:45356, aprobado
   * el 2026-11-23): panel propio y la fila plegada `filaWidget`, cuyas claves
   * son del namespace `inicioWidgets` (con ella, `resumen.badge` y
   * `resumen.tono` salen de `filaWidget`).
   */
  ventas?: VentasInicio | null;
  logistica?: LogisticaInicio | null;
  transporte?: TransporteInicio | null;
  filaWidget?: FilaWidget | null;
}

/** Opciones de `modulosDelInicio` para los widgets que miran «hoy» además del periodo. */
export interface OpcionesModulos {
  /** Rango de «hoy» con la regla del inicio (horas de operación, zona de la sede). */
  rangoHoy?: RangoPeriodo;
}

export interface ModulosInicio {
  modulos: ModuloInicio[];
  /** Código del único badge sólido de la lista (el más grave). */
  badgeSolido: string | null;
  moneda: string;
  zona: string;
  calculadoEn: string;
}

/** Módulos del menú visibles para la persona, con su enlace (sin «Inicio»). */
export async function modulosVisibles(ctx: Ctx): Promise<Array<{ codigo: string; idNav: string; etiqueta: string; href: string }>> {
  return modulosDeSecciones(await seccionesVisiblesServidor(ctx));
}

function modulosDeSecciones(
  secciones: Awaited<ReturnType<typeof seccionesVisiblesServidor>>,
): Array<{ codigo: string; idNav: string; etiqueta: string; href: string }> {
  return secciones.flatMap((s) =>
    s.modulos
      .filter((m) => m.modulo.codigo !== null)
      .map((m) => ({ codigo: m.modulo.codigo as string, idNav: m.modulo.id, etiqueta: m.modulo.etiqueta, href: m.href })),
  );
}

/**
 * Filas de «Módulos»: los módulos que el menú le muestra a la persona Y para
 * los que la base devolvió resumen (activos + permiso de lectura). Los
 * ocultos por preferencia NO se consultan (`p_omitir`: «al ocultar un módulo
 * dejan de lanzarse sus consultas») y se listan con `oculto: true` para el
 * modo «Reordenar y ocultar».
 */
export async function modulosDelInicio(
  ctx: Ctx,
  rango: RangoPeriodo,
  sucursal: number | null,
  prefs: PreferenciasInicio,
  opciones: OpcionesModulos = {},
): Promise<ModulosInicio> {
  const secciones = await seccionesVisiblesServidor(ctx);
  const visibles = modulosDeSecciones(secciones);
  const codigos = visibles.map((v) => v.codigo);
  const ocultos = prefs.modulosOcultos.filter((c) => codigos.includes(c));
  const visible = (href: string) => paginaVisible(secciones, href);
  const seMuestra = (codigo: string) => codigos.includes(codigo) && !ocultos.includes(codigo);
  const rangoHoy = opciones.rangoHoy ?? rango;

  // Finanzas y Ventas leen su panel en paralelo al resumen (y solo si la fila
  // se muestra): el panel desplegado no hace otra consulta.
  const conFinanzas = seMuestra('finance');
  const [principal, crudoFinanzas, lecturaVentas] = await Promise.all([
    ctx.supabase.rpc('fn_inicio_modulos_resumen', { ...argsRango(ctx, rango, sucursal), p_omitir: ocultos }),
    conFinanzas
      ? leerFinanzasInicio(ctx, sucursal, visible).catch((err: unknown) => {
          console.error('[inicio/finanzas]', { organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
          return null;
        })
      : Promise.resolve(null),
    seMuestra('pos')
      ? getOrganizationTimezone(ctx.organizationId, ctx.supabase)
          .then((zona) => leerVentasInicio(ctx, { rango, rangoHoy, dia: todayInTz(zona), sucursal, zona }))
          .catch((err: unknown): LecturaVentasInicio | null => {
            // Sin permiso o con error, la fila de Ventas conserva su resumen de siempre.
            console.error('[inicio/ventas]', { organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
            return null;
          })
      : Promise.resolve(null),
  ]);
  if (principal.error) throw errorRpc('fn_inicio_modulos_resumen', principal.error);
  const crudo = principal.data as CrudoResumen;
  const hrefReportes = visible(PAGINAS_FINANZAS.reportes) ? destinoReporteFinanzas('/app/finanzas/reportes') : null;
  const href = (pagina: string) => (visible(pagina) ? pagina : null);

  // Logística y Transporte: solo si la base devolvió su fila (módulo activo +
  // permiso). Sus cifras salen de los servicios del módulo, con la zona y el
  // día de la organización que calculó la base.
  const crudoDe = (codigo: string) => (crudo.modulos ?? []).find((m) => m.codigo === codigo && !m.error);
  const mLogistica = crudoDe('logistica');
  const mTransporte = crudoDe('transport');
  const [crudoLogistica, crudoTransporte] = await Promise.all([
    mLogistica
      ? leerLogisticaInicio(ctx, { sucursal, zona: crudo.zona, dia: crudo.dia, hayEnvios: mLogistica.hay_envios === true }).catch((err: unknown) => {
          console.error('[inicio/logistica]', { organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
          return null;
        })
      : Promise.resolve(null),
    mTransporte
      ? leerTransporteInicio(ctx, {
          sucursal,
          dia: crudo.dia,
          // Sin las marcas (base anterior a la migración) se asume que hay datos.
          hayViajes: mTransporte.hay_viajes !== false,
          hayVehiculos: mTransporte.hay_vehiculos !== false,
        }).catch((err: unknown) => {
          console.error('[inicio/transporte]', { organizationId: ctx.organizationId, message: err instanceof Error ? err.message : String(err) });
          return null;
        })
      : Promise.resolve(null),
  ]);
  const periodoEsHoy = rango.inicio === rangoHoy.inicio && rango.fin === rangoHoy.fin;

  /** Panel y fila de Ventas, Logística o Transporte (vacío si no aplica o su lectura falló). */
  const armarWidget = (codigo: string, m: CrudoResumen['modulos'][number]): Partial<ModuloInicio> => {
    if (codigo === 'pos' && lecturaVentas) {
      const ventas = armarVentas({
        crudo: lecturaVentas.crudo,
        ultimas: lecturaVentas.ultimas,
        dias: lecturaVentas.dias,
        monedaBase: crudo.moneda,
        periodoEsHoy,
        sucursal,
        cajas: { abiertas: Number(m.cajas_abiertas ?? 0), anteriores: Number(m.cajas_de_dias_anteriores ?? 0) },
        href,
      });
      return { ventas, filaWidget: ventas.fila };
    }
    if (codigo === 'logistica' && crudoLogistica) {
      const logistica = armarLogistica({ crudo: crudoLogistica, moneda: crudo.moneda, href });
      return { logistica, filaWidget: logistica.fila };
    }
    if (codigo === 'transport' && crudoTransporte) {
      const transporte = armarTransporte({ crudo: crudoTransporte, href });
      return { transporte, filaWidget: transporte.fila };
    }
    return {};
  };

  const porCodigo = new Map((crudo.modulos ?? []).map((m) => [m.codigo, m]));
  const filas: ModuloInicio[] = [];
  for (const v of visibles) {
    const m = porCodigo.get(v.codigo);
    if (m) {
      const resumen = resumirModulo(m, crudo.moneda);
      if (!resumen) continue;
      let finanzas: FinanzasInicio | null = null;
      if (v.codigo === 'finance' && crudoFinanzas && !resumen.error) {
        finanzas = armarFinanzas({
          crudo: crudoFinanzas,
          moneda: crudo.moneda,
          vencidas: Number(m.cuentas_vencidas ?? 0),
          kpis: resumen.kpis,
          href: (pagina) => (visible(pagina) ? pagina : null),
          hrefResultado: (desde, hasta) =>
            hrefReportes ? destinoReporteFinanzas('/app/finanzas/contabilidad/estado-resultados', { desde, hasta }) : null,
          hrefReportes,
        });
        resumen.tono = finanzas.fila.tono;
        resumen.badge = finanzas.fila.badge;
      }
      const widgets = resumen.error ? {} : armarWidget(v.codigo, m);
      if (widgets.filaWidget) {
        resumen.tono = widgets.filaWidget.tono;
        resumen.badge = widgets.filaWidget.badge;
      }
      filas.push({ ...v, oculto: false, resumen, ...(finanzas ? { finanzas } : {}), ...widgets });
    } else if (ocultos.includes(v.codigo)) {
      // Oculto por la persona: no se consulta; se lista para poder volver a
      // mostrarlo. Solo pudo ocultarlo desde esta misma lista, así que es un
      // módulo con resumen (si perdió el permiso, al mostrarlo desaparece).
      filas.push({ ...v, oculto: true, resumen: null });
    }
  }
  const ordenadas = ordenarModulos(filas, prefs.modulosOrden);
  return {
    modulos: ordenadas,
    badgeSolido: badgeSolido(ordenadas.filter((f) => !f.oculto && f.resumen).map((f) => f.resumen as ResumenModulo)),
    moneda: crudo.moneda,
    zona: crudo.zona,
    calculadoEn: crudo.calculado_en,
  };
}

// ─── Tu turno ───────────────────────────────────────────────────────────────

export interface TurnoInicio extends TurnoCalculado {
  visible: boolean;
  sucursal: string | null;
  /** Flujo de marcación existente de HRM (escáner QR a pantalla completa). */
  hrefMarcar: string;
  /** «Mi asistencia» (Figma 20.9.12): el historial propio, siempre del empleado. */
  hrefMarcaciones: string | null;
  /** Descanso planeado del turno en minutos y si es pagado (variante «en descanso»). */
  descansoMin?: number | null;
  descansoPagado?: boolean;
  /**
   * Marcación M0 (Figma 20.30.7): métodos de la sede para esta persona y el que
   * abre el botón directo (`/marcar?metodo=qr`). Ausente si la base no lo dice:
   * entonces el botón es el de siempre.
   */
  metodo?: MetodoTurnoInicio | null;
}

/** Entrada del flujo de marcación existente (`src/app/marcar`), fuera del menú. */
export const RUTA_MARCAR = '/marcar';
/** Historial propio del empleado (Figma 20.9.12, migas «Inicio › Mi asistencia»). */
export const RUTA_MI_ASISTENCIA = '/app/inicio/mi-asistencia';

const TURNO_OCULTO: TurnoInicio = {
  visible: false,
  estado: 'sinTurno',
  entradaProgramada: null,
  salidaProgramada: null,
  entradaMarcada: null,
  salidaMarcada: null,
  minutos: 0,
  sucursal: null,
  hrefMarcar: RUTA_MARCAR,
  hrefMarcaciones: null,
};

/**
 * Método con que marca la persona de la sesión (`fn_hr_mi_metodo_marcacion`,
 * SECURITY DEFINER para `authenticated`). Si la RPC falla o no responde lo
 * esperado, «Tu turno» sigue como antes: nunca rompe el inicio.
 */
async function metodoDeLaSede(ctx: Ctx): Promise<MetodoTurnoInicio | null> {
  try {
    const { data, error } = await ctx.supabase.rpc('fn_hr_mi_metodo_marcacion', { p_org: ctx.organizationId });
    if (error) return null;
    const m = leerMetodoTurno(data);
    return m ? { especial: metodoEspecial(m), metodos: m.metodos } : null;
  } catch {
    return null;
  }
}

type Rel<T> = T | T[] | null;
const uno = <T,>(v: Rel<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);

/**
 * Estado de «Tu turno» de la persona de la sesión. Solo se muestra a quien
 * tiene el módulo HRM activo y un contrato activo en esta organización (el
 * mismo requisito que el flujo de marcación `/marcar`). Sin contrato —el dueño
 * o el administrador que no marca— no hay tarjeta ni botón (Figma, frames 5 y
 * 10).
 */
export async function turnoDeHoy(ctx: Ctx, ahora: Date = new Date()): Promise<TurnoInicio> {
  if (!ctx.memberId) return TURNO_OCULTO;
  const modulos = await moduleManagementService.getActiveModules(ctx.organizationId, ctx.supabase);
  if (!modulos.some((m) => m.code === 'hrm')) return TURNO_OCULTO;

  const emp = await ctx.supabase
    .from('employments')
    .select('id, branch_id, branches(name)')
    .eq('organization_member_id', ctx.memberId)
    .eq('status', 'active')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (emp.error) throw errorRpc('employments', emp.error);
  if (!emp.data) return TURNO_OCULTO;
  const empleo = emp.data as { id: string; branch_id: number | null; branches: Rel<{ name: string }> };
  // Horas del turno en la zona de la sucursal del contrato (regla única).
  const zona = await zonaHorariaEnServidor(ctx, empleo.branch_id);

  const hoy = todayInTz(zona);
  const desde = plainDateToInstant(addPlainDays(hoy, -1), zona);
  const [turnoRes, eventosRes, metodo] = await Promise.all([
    ctx.supabase
      .from('shift_assignments')
      .select('status, actual_start_time, actual_end_time, break_minutes, branch_id, branches(name), shift_templates(start_time, end_time, paid_break)')
      .eq('organization_id', ctx.organizationId)
      .eq('employment_id', empleo.id)
      .eq('work_date', hoy)
      .eq('is_draft', false)
      .not('status', 'in', '(cancelled,swapped)')
      .maybeSingle(),
    ctx.supabase
      .from('attendance_events')
      .select('event_type, event_at')
      .eq('organization_id', ctx.organizationId)
      .eq('employment_id', empleo.id)
      .gte('event_at', desde)
      .order('event_at', { ascending: true })
      .limit(50),
    metodoDeLaSede(ctx),
  ]);
  if (turnoRes.error) throw errorRpc('shift_assignments', turnoRes.error);
  if (eventosRes.error) throw errorRpc('attendance_events', eventosRes.error);

  const t = turnoRes.data as
    | {
        actual_start_time: string | null;
        actual_end_time: string | null;
        break_minutes: number | null;
        branches: Rel<{ name: string }>;
        shift_templates: Rel<{ start_time: string; end_time: string; paid_break: boolean | null }>;
      }
    | null;
  const plantilla = t ? uno(t.shift_templates) : null;
  const inicio = t?.actual_start_time ?? plantilla?.start_time ?? null;
  const fin = t?.actual_end_time ?? plantilla?.end_time ?? null;

  const calculado = calcularTurno({
    hoy,
    zona,
    ahora,
    turno: inicio && fin ? { inicio, fin } : null,
    marcaciones: ((eventosRes.data ?? []) as Array<{ event_type: string; event_at: string }>).map((e) => ({ tipo: e.event_type, en: e.event_at })),
  });
  return {
    ...calculado,
    visible: true,
    sucursal: uno(t?.branches ?? null)?.name ?? uno(empleo.branches)?.name ?? null,
    hrefMarcar: hrefMarcarCon(RUTA_MARCAR, metodo?.especial),
    hrefMarcaciones: RUTA_MI_ASISTENCIA,
    descansoMin: t?.break_minutes ?? null,
    descansoPagado: plantilla?.paid_break === true,
    metodo,
  };
}
