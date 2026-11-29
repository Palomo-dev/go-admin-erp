/**
 * Métodos de pago y promociones VIGENTES de la tienda web, por organización, para el chat de
 * atención (`ai-auto-response`), el Laboratorio de IA y el GO Assistant. SOLO lectura: no cambia
 * cómo se cobra ni cómo se calculan las promociones; describe lo que el checkout ya hace.
 * Sin imports (Deno con `.ts`; Next y Jest sin extensión). Los cargadores reciben el cliente de
 * Supabase y filtran SIEMPRE por la organización que reciben.
 *
 * Réplica de las reglas de la tienda (goadmin-websites, solo leído):
 * - `lib/checkout/metodosPagoSitio.ts` (`getWebsitePaymentMethods`): filas visibles de
 *   `organization_payment_methods` + pasarelas conectadas sin fila propia, con la lectura de
 *   respaldo cuando `website_usage` o `branch_ids` aún no existen. Con la regla de t582 (29-nov):
 *   si la pasarela tiene fila propia (por `integration_connection_id` o por el mismo proveedor),
 *   MANDA LA FILA (apagada = no sale); una fila de pasarela sin conexión activa no puede cobrar y no
 *   sale. Hoy (29-nov) eso no cambia lo que ve ninguna tienda.
 * - `lib/payments/usoPasarela.ts`: `solo_anticipo` no es forma de pago; `solo_pago_completo` nunca
 *   cobra el anticipo (`metodosPagoCompleto`).
 * - `lib/payments/metodosPorSucursal.ts` (`filtrarMetodosPorSede`) con la sede de
 *   `sedeDePedidoWeb` (`lib/orders/pedidoWeb.ts`: sin outlet ni sede elegida, la sede por defecto).
 * - `lib/contraentrega/reglaContraentrega.ts`: condiciones de la contraentrega por sede
 *   (`normalizarCondiciones` y `condicionesDeSede` copiadas byte a byte más abajo).
 * - `lib/promotions.ts`: la misma consulta que `evaluateCartPromotions` y el filtro de
 *   `filterActivePromotions` sin carrito (activa, web, ya empezó, con usos, sin vencer, de la sede).
 *   El horario semanal NO se filtra por la hora actual: se describe (el prompt estable no cambia
 *   cada hora). La combinación es la de `elegirEnComponenteWeb`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

// deno-lint-ignore no-explicit-any
type ClienteDatos = any;

// ─── Copias de goadmin-websites (usoPasarela.ts, metodosPorSucursal.ts, pedidoWeb.ts) ────────

export const USOS_TIENDA = ['ambos', 'solo_anticipo', 'solo_pago_completo'] as const;
export type UsoTienda = (typeof USOS_TIENDA)[number];

export function usoTienda(valor: unknown): UsoTienda {
  return (USOS_TIENDA as readonly string[]).includes(String(valor)) ? (valor as UsoTienda) : 'ambos';
}

interface MetodoConUso {
  type?: string;
  uso?: unknown;
}

/** ¿Se ofrece como opción de pago (pago completo)? Todo menos una pasarela «solo anticipo». */
export function sirvePagoCompleto(m: MetodoConUso): boolean {
  return !(m.type === 'gateway' && usoTienda(m.uso) === 'solo_anticipo');
}

/** ¿Cobra el anticipo de contraentrega? Todo menos una pasarela «solo pago completo». */
export function sirveAnticipo(m: MetodoConUso): boolean {
  return !(m.type === 'gateway' && usoTienda(m.uso) === 'solo_pago_completo');
}

/** Métodos del checkout (pago completo), en el mismo orden. */
export function metodosPagoCompleto<T extends MetodoConUso>(metodos: T[]): T[] {
  return metodos.filter(sirvePagoCompleto);
}

export function metodoPermitidoEnSede(branchIds: unknown, sedeId: number | null | undefined): boolean {
  if (!Array.isArray(branchIds) || branchIds.length === 0) return true;
  if (sedeId == null || !Number.isFinite(Number(sedeId))) return true;
  return branchIds.map(Number).includes(Number(sedeId));
}

export function filtrarMetodosPorSede<T extends { branchIds?: number[] | null }>(metodos: T[], sedeId: number | null | undefined): T[] {
  return metodos.filter((m) => metodoPermitidoEnSede(m.branchIds, sedeId));
}

/** ¿La BD dice que la columna no existe (migración sin aplicar)? */
export function esColumnaAusente(error: unknown, columna: string): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string; details?: string; hint?: string };
  const t = `${e.message ?? ''} ${e.details ?? ''} ${e.hint ?? ''}`;
  return (e.code === '42703' || e.code === 'PGRST204' || /does not exist|could not find/i.test(t)) && t.includes(columna);
}

interface SedeWeb {
  id: number;
  is_main?: boolean | null;
  is_web_stock_source?: boolean | null;
  is_active?: boolean | null;
}

/** Sede por defecto de pedidos web: fuente de inventario, si no la principal, si no la primera activa. */
export function sedePorDefectoPedido<T extends SedeWeb>(sedes: T[] | null | undefined): T | null {
  const activas = (sedes || []).filter((b) => b.is_active !== false).sort((a, b) => a.id - b.id);
  return activas.find((b) => b.is_web_stock_source) ?? activas.find((b) => b.is_main) ?? activas[0] ?? null;
}

function idDeSede(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isInteger(valor) && valor > 0 ? valor : null;
}

/** Sede del pedido web: outlet explícito → sede elegida → sede por defecto. */
export function sedeDePedidoWeb<T extends SedeWeb>(
  sedes: T[] | null | undefined,
  opciones?: { outletId?: number | null; sedeElegidaId?: number | null },
): number | null {
  const outlet = idDeSede(opciones?.outletId);
  if (outlet != null) return outlet;
  const elegida = idDeSede(opciones?.sedeElegidaId);
  if (elegida != null) return elegida;
  return sedePorDefectoPedido(sedes)?.id ?? null;
}

/** Nombre visible de una pasarela por su código (textosContraentrega.ts). */
export function nombrePasarela(codigo: string | null | undefined): string {
  switch (codigo) {
    case 'wompi_co':
    case 'wompi':
      return 'Wompi';
    case 'mp_checkout':
    case 'mp':
    case 'mercadopago':
      return 'Mercado Pago';
    case 'bold_link':
    case 'bold':
      return 'Bold';
    case 'payu_co':
      return 'PayU';
    case 'stripe_payments':
      return 'Stripe';
    case 'paypal_checkout':
      return 'PayPal';
    default:
      return codigo ? String(codigo) : 'la pasarela';
  }
}

/** Código de conector de una pasarela desde el código con que la tienda lista sus medios (textosContraentrega.ts). */
export function codigoConector(codigo: string | null | undefined): string | null {
  switch ((codigo || '').trim()) {
    case 'wompi':
    case 'wompi_co':
      return 'wompi_co';
    case 'mp':
    case 'mercadopago':
    case 'mp_checkout':
      return 'mp_checkout';
    case 'bold':
    case 'bold_link':
      return 'bold_link';
    case 'payu_co':
      return 'payu_co';
    case 'stripe_payments':
      return 'stripe_payments';
    case 'paypal_checkout':
      return 'paypal_checkout';
    default:
      return null;
  }
}

// ─── Copia byte a byte ────────────────────────────────────────────────────────────────────────
// Origen: src/lib/contraentrega/reglaContraentrega.ts (idéntico a lib/contraentrega/
// reglaContraentrega.ts de goadmin-websites), desde `MEDIOS_AL_RECIBIR` hasta `condicionesDeSede`.
// La prueba `pagosYPromosChat.test.ts` compara este bloque con el original carácter a carácter.
// INICIO COPIA reglaContraentrega.ts
/** Medios con que el domiciliario cobra en la puerta (= CHECK shipments_cod_collected_method_check). */
export const MEDIOS_AL_RECIBIR = ['cash', 'card', 'transfer', 'qr'] as const;
export type MedioAlRecibir = (typeof MEDIOS_AL_RECIBIR)[number];

export const TIPOS_ANTICIPO = ['ninguno', 'envio', 'porcentaje', 'fijo'] as const;
export type TipoAnticipo = (typeof TIPOS_ANTICIPO)[number];

/** Plazo para pagar el anticipo (decisión del dueño, 2026-11-24). */
export const PLAZO_ANTICIPO_MINUTOS = 30;
/** Largo máximo del texto que ve el cliente bajo la opción. */
export const MAX_TEXTO_CLIENTE = 160;

export interface CondicionesContraentrega {
  /** «Ofrecer pago contra entrega en la tienda». Apagado: el efectivo no se ofrece a domicilio. */
  ofrecer: boolean;
  /** Valor de los productos con descuentos, sin el envío. `null` = sin límite. */
  montoMinimo: number | null;
  montoMaximo: number | null;
  /** Zonas de domicilio propio (Logística › Zonas). */
  zonas: { modo: 'todas' } | { modo: 'algunas'; ids: string[] };
  /** También con transportadora (envío nacional). Decisión del dueño: sí, por defecto. */
  transportadora: boolean;
  /** A qué productos aplica: todos, solo algunos o todos menos algunos (categorías o productos). */
  productos: { modo: 'todos' | 'solo' | 'excepto'; categorias: number[]; productos: number[] };
  /** Con qué puede pagar al recibir. */
  medios: MedioAlRecibir[];
  anticipo: {
    tipo: TipoAnticipo;
    /** 1–100, sobre el total con envío. */
    porcentaje: number | null;
    /** Valor fijo para todos los pedidos. */
    valorFijo: number | null;
    /** Con anticipo «el envío» y envío gratis: no pedir anticipo o pedir un valor fijo. */
    siEnvioGratis: 'sin_anticipo' | 'valor_fijo';
    valorEnvioGratis: number | null;
    /** Pasarela con que se cobra; `null` = cualquiera de las activas (el cliente elige). */
    pasarela: string | null;
    plazoMinutos: number;
  };
  /** Si el cliente no recibe el pedido: se le devuelve el anticipo o la tienda se lo queda. */
  siNoRecibe: 'devolver' | 'retener';
  /** Texto que ve el cliente bajo la opción (máx. 160). `null` = el texto por defecto. */
  texto: string | null;
  /** Apagadas por defecto (decisión del dueño). */
  soloClientesConEntregas: boolean;
  noOfrecerARechazados: boolean;
}

export const CONDICIONES_POR_DEFECTO: CondicionesContraentrega = {
  ofrecer: true,
  montoMinimo: null,
  montoMaximo: null,
  zonas: { modo: 'todas' },
  transportadora: true,
  productos: { modo: 'todos', categorias: [], productos: [] },
  medios: ['cash', 'card', 'transfer', 'qr'],
  anticipo: {
    tipo: 'ninguno',
    porcentaje: null,
    valorFijo: null,
    siEnvioGratis: 'sin_anticipo',
    valorEnvioGratis: null,
    pasarela: null,
    plazoMinutos: PLAZO_ANTICIPO_MINUTOS,
  },
  siNoRecibe: 'devolver',
  texto: null,
  soloClientesConEntregas: false,
  noOfrecerARechazados: false,
};

export interface AjustesContraentrega {
  version: 1;
  sedes: Record<string, CondicionesContraentrega>;
}

// ─── Lectura tolerante del jsonb ──────────────────────────────────────────────────────────────

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function montoONulo(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function enteros(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  const vistos = new Set<number>();
  for (const x of v) {
    const n = Number(x);
    if (Number.isInteger(n) && n > 0) vistos.add(n);
  }
  return Array.from(vistos);
}

function textos(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return Array.from(new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim())));
}

/** Condiciones de una sede desde lo guardado; cualquier campo ausente o inválido toma el defecto. */
export function normalizarCondiciones(crudo: unknown): CondicionesContraentrega {
  const d = CONDICIONES_POR_DEFECTO;
  if (!esObjeto(crudo)) return { ...d, zonas: { modo: 'todas' }, productos: { ...d.productos }, medios: [...d.medios], anticipo: { ...d.anticipo } };
  const zonasCrudo = esObjeto(crudo.zonas) ? crudo.zonas : {};
  const idsZonas = textos(zonasCrudo.ids);
  const productosCrudo = esObjeto(crudo.productos) ? crudo.productos : {};
  const modoProductos = productosCrudo.modo === 'solo' || productosCrudo.modo === 'excepto' ? productosCrudo.modo : 'todos';
  const anticipoCrudo = esObjeto(crudo.anticipo) ? crudo.anticipo : {};
  const tipo = (TIPOS_ANTICIPO as readonly string[]).includes(String(anticipoCrudo.tipo)) ? (anticipoCrudo.tipo as TipoAnticipo) : 'ninguno';
  const porcentaje = montoONulo(anticipoCrudo.porcentaje);
  const medios = textos(crudo.medios).filter((m): m is MedioAlRecibir => (MEDIOS_AL_RECIBIR as readonly string[]).includes(m));
  const plazo = Number(anticipoCrudo.plazoMinutos);
  const texto = typeof crudo.texto === 'string' && crudo.texto.trim() ? crudo.texto.trim().slice(0, MAX_TEXTO_CLIENTE) : null;
  return {
    ofrecer: crudo.ofrecer !== false,
    montoMinimo: montoONulo(crudo.montoMinimo),
    montoMaximo: montoONulo(crudo.montoMaximo),
    zonas: zonasCrudo.modo === 'algunas' ? { modo: 'algunas', ids: idsZonas } : { modo: 'todas' },
    transportadora: crudo.transportadora !== false,
    productos: { modo: modoProductos, categorias: enteros(productosCrudo.categorias), productos: enteros(productosCrudo.productos) },
    medios: medios.length > 0 ? medios : [...d.medios],
    anticipo: {
      tipo,
      porcentaje: porcentaje !== null && porcentaje > 0 && porcentaje <= 100 ? porcentaje : null,
      valorFijo: montoONulo(anticipoCrudo.valorFijo),
      siEnvioGratis: anticipoCrudo.siEnvioGratis === 'valor_fijo' ? 'valor_fijo' : 'sin_anticipo',
      valorEnvioGratis: montoONulo(anticipoCrudo.valorEnvioGratis),
      pasarela: typeof anticipoCrudo.pasarela === 'string' && anticipoCrudo.pasarela.trim() ? anticipoCrudo.pasarela.trim() : null,
      plazoMinutos: Number.isInteger(plazo) && plazo >= 5 && plazo <= 1440 ? plazo : PLAZO_ANTICIPO_MINUTOS,
    },
    siNoRecibe: crudo.siNoRecibe === 'retener' ? 'retener' : 'devolver',
    texto,
    soloClientesConEntregas: crudo.soloClientesConEntregas === true,
    noOfrecerARechazados: crudo.noOfrecerARechazados === true,
  };
}

/**
 * Condiciones de la sede del pedido, o `null` si esa sede no tiene (= como hoy). `settings` es la
 * columna `organization_payment_methods.settings` de la fila `cash`.
 */
export function condicionesDeSede(settings: unknown, branchId: number | string | null | undefined): CondicionesContraentrega | null {
  if (!esObjeto(settings) || !esObjeto(settings.contraentrega)) return null;
  const sedes = settings.contraentrega.sedes;
  if (!esObjeto(sedes) || branchId === null || branchId === undefined) return null;
  const propias = sedes[String(branchId)];
  return esObjeto(propias) ? normalizarCondiciones(propias) : null;
}

// FIN COPIA reglaContraentrega.ts

// ─── Métodos de pago de la tienda ─────────────────────────────────────────────────────────────

/** Fila de `organization_payment_methods` (TODAS, encendidas o no). */
export interface FilaMetodoPago {
  payment_method_code: string;
  is_active?: boolean | null;
  show_on_website?: boolean | null;
  website_display_order?: number | null;
  website_display_name?: string | null;
  integration_connection_id?: string | null;
  branch_ids?: unknown;
  website_usage?: unknown;
  settings?: unknown;
  payment_methods?: { name?: string | null } | null;
}

/** Conexión de pasarela (`integration_connections` activa o conectada) con su conector. */
export interface ConexionPasarela {
  id: string;
  status?: string | null;
  integration_connectors: { code: string; name?: string | null } | null;
}

/** Método tal como lo lista el checkout (misma forma que `getWebsitePaymentMethods`, sin icono). */
export interface MetodoPagoChat {
  code: string;
  name: string;
  connectionId: string | null;
  type: 'gateway' | 'native';
  branchIds: number[] | null;
  uso: UsoTienda;
}

export interface ContraentregaChat {
  /** Condiciones de la sede; `null` = sin condiciones (se paga todo al recibir, como siempre). */
  condiciones: CondicionesContraentrega | null;
  /** Códigos de conector con que se puede pagar el anticipo hoy. */
  pasarelasAnticipo: string[];
}

export interface PagosChat {
  /** Lo que el cliente puede elegir en el checkout (`metodosPagoCompleto` filtrado por sede). */
  opcionesDePago: MetodoPagoChat[];
  /** Pasarelas «solo anticipo»: NO son forma de pago. */
  soloAnticipo: MetodoPagoChat[];
  /** Contraentrega (el método `cash`), si está entre las opciones. */
  contraentrega: ContraentregaChat | null;
  sedeId: number | null;
  /** Código → nombre visible (todas las filas y pasarelas), para las promociones y los pedidos. */
  nombresMetodos: Record<string, string>;
}

const CODIGOS_CONECTOR_PASARELA = ['wompi_co', 'mp_checkout', 'payu_co', 'stripe_payments', 'paypal_checkout', 'bold_link'];

function ordenWeb(a: FilaMetodoPago, b: FilaMetodoPago): number {
  const oa = typeof a.website_display_order === 'number' ? a.website_display_order : Number.MAX_SAFE_INTEGER;
  const ob = typeof b.website_display_order === 'number' ? b.website_display_order : Number.MAX_SAFE_INTEGER;
  return oa - ob;
}

/**
 * Los métodos que lista el checkout, desde TODAS las filas de la organización y las conexiones de
 * pasarela activas. Mismo orden y misma forma que `getWebsitePaymentMethods`.
 */
export function armarMetodosWeb(filas: FilaMetodoPago[], conexiones: ConexionPasarela[]): MetodoPagoChat[] {
  const activas = new Map(conexiones.filter((c) => c && c.integration_connectors?.code).map((c) => [c.id, c]));
  const proveedoresActivos = new Set([...activas.values()].map((c) => codigoConector(c.integration_connectors?.code)));
  const visibles = filas.filter((f) => f.is_active === true && f.show_on_website === true).sort(ordenWeb);
  const metodos: MetodoPagoChat[] = [];
  for (const m of visibles) {
    const proveedor = codigoConector(m.payment_method_code);
    if (proveedor) {
      // Una fila de pasarela solo cobra con su conexión activa (o una del mismo proveedor).
      const conectada = m.integration_connection_id ? activas.has(m.integration_connection_id) : proveedoresActivos.has(proveedor);
      if (!conectada) continue;
    }
    metodos.push({
      code: m.payment_method_code,
      name: m.website_display_name || m.payment_methods?.name || m.payment_method_code,
      connectionId: m.integration_connection_id || null,
      type: m.integration_connection_id ? 'gateway' : 'native',
      branchIds: Array.isArray(m.branch_ids) && m.branch_ids.length > 0 ? (m.branch_ids as number[]) : null,
      uso: usoTienda(m.website_usage),
    });
  }
  // Pasarelas conectadas SIN fila propia (ni por conexión ni por proveedor): como siempre.
  const conFila = new Set(filas.map((f) => f.integration_connection_id).filter(Boolean));
  const proveedoresConFila = new Set(filas.map((f) => codigoConector(f.payment_method_code)).filter(Boolean));
  for (const c of activas.values()) {
    const code = c.integration_connectors?.code as string;
    if (conFila.has(c.id) || proveedoresConFila.has(codigoConector(code))) continue;
    metodos.push({ code, name: c.integration_connectors?.name || nombrePasarela(code), connectionId: c.id, type: 'gateway', branchIds: null, uso: 'ambos' });
  }
  return metodos;
}

/** Arma todo lo de pagos con los datos ya leídos (puro: lo prueban los tests). */
export function armarPagosChat(filas: FilaMetodoPago[], conexiones: ConexionPasarela[], sedes: SedeWeb[]): PagosChat {
  const sedeId = sedeDePedidoWeb(sedes);
  const enSede = filtrarMetodosPorSede(armarMetodosWeb(filas, conexiones), sedeId);
  const opcionesDePago = metodosPagoCompleto(enSede);
  const soloAnticipo = enSede.filter((m) => !sirvePagoCompleto(m));
  const nombresMetodos: Record<string, string> = {};
  for (const f of filas) nombresMetodos[f.payment_method_code] = f.website_display_name || f.payment_methods?.name || nombrePasarela(f.payment_method_code);
  for (const c of conexiones) if (c.integration_connectors?.code) nombresMetodos[c.integration_connectors.code] ??= c.integration_connectors.name || nombrePasarela(c.integration_connectors.code);
  for (const m of enSede) nombresMetodos[m.code] = m.name;

  let contraentrega: ContraentregaChat | null = null;
  if (opcionesDePago.some((m) => m.code === 'cash')) {
    const filaCash = filas.find((f) => f.payment_method_code === 'cash' && f.is_active === true && f.show_on_website === true);
    const condiciones = condicionesDeSede(filaCash?.settings, sedeId);
    const activasAnticipo = [...new Set(enSede.filter((m) => m.type === 'gateway' && sirveAnticipo(m)).map((m) => codigoConector(m.code)).filter((c): c is string => !!c))];
    const fija = condiciones?.anticipo.pasarela ?? null;
    contraentrega = { condiciones, pasarelasAnticipo: fija ? (activasAnticipo.includes(fija) ? [fija] : []) : activasAnticipo };
  }
  return { opcionesDePago, soloAnticipo, contraentrega, sedeId, nombresMetodos };
}

/**
 * Lee lo mismo que el checkout y lo arma. `null` si la lectura principal falla: quien llama
 * sigue con la lista de siempre (`cargarCheckoutConfig`).
 */
export async function cargarMetodosPagoChat(supabase: ClienteDatos, organizationId: number): Promise<PagosChat | null> {
  try {
    const leer = (extra: string) => supabase
      .from('organization_payment_methods')
      .select(`payment_method_code, is_active, show_on_website, website_display_order, website_display_name, integration_connection_id, settings, payment_methods (name)${extra}`)
      .eq('organization_id', organizationId);
    let { data: filas, error } = await leer(', branch_ids, website_usage');
    if (error && esColumnaAusente(error, 'website_usage')) ({ data: filas, error } = await leer(', branch_ids'));
    if (error && esColumnaAusente(error, 'branch_ids')) ({ data: filas, error } = await leer(''));
    if (error) throw error;
    const [{ data: conexiones }, { data: sedes }] = await Promise.all([
      supabase
        .from('integration_connections')
        .select('id, status, integration_connectors!inner (code, name)')
        .eq('organization_id', organizationId)
        .in('status', ['active', 'connected'])
        .in('integration_connectors.code', CODIGOS_CONECTOR_PASARELA),
      supabase.from('branches').select('id, is_main, is_web_stock_source, is_active').eq('organization_id', organizationId),
    ]);
    return armarPagosChat((filas ?? []) as FilaMetodoPago[], (conexiones ?? []) as ConexionPasarela[], (sedes ?? []) as SedeWeb[]);
  } catch (e) {
    console.error('No se pudieron leer los métodos de pago del chat:', e);
    return null;
  }
}

function pesos(valor: number | string | null | undefined): string {
  return `$${Number(valor || 0).toLocaleString('es-CO')}`;
}

/** «A», «A y B», «A, B y C». */
function listaConY(nombres: readonly string[]): string {
  const limpios = nombres.map((n) => String(n).trim()).filter(Boolean);
  if (limpios.length <= 1) return limpios[0] ?? '';
  return `${limpios.slice(0, -1).join(', ')} y ${limpios[limpios.length - 1]}`;
}

function listaConO(nombres: readonly string[]): string {
  const limpios = nombres.map((n) => String(n).trim()).filter(Boolean);
  if (limpios.length <= 1) return limpios[0] ?? '';
  return `${limpios.slice(0, -1).join(', ')} o ${limpios[limpios.length - 1]}`;
}

const MEDIO_AL_RECIBIR: Record<MedioAlRecibir, string> = {
  cash: 'efectivo',
  card: 'tarjeta (datáfono)',
  transfer: 'transferencia',
  qr: 'QR',
};

/** Condiciones de la contraentrega en una frase para el prompt. */
export function textoContraentrega(c: ContraentregaChat): string {
  const cond = c.condiciones;
  if (!cond) return 'sin anticipo: se paga el total al recibir.';
  if (!cond.ofrecer) return 'a domicilio NO se ofrece (solo «pagar al recoger» en la tienda).';
  const partes: string[] = [];
  const a = cond.anticipo;
  let anticipo: string | null = null;
  if (a.tipo === 'fijo' && (a.valorFijo ?? 0) > 0) anticipo = `anticipo fijo de ${pesos(a.valorFijo)}`;
  else if (a.tipo === 'porcentaje' && (a.porcentaje ?? 0) > 0) anticipo = `anticipo del ${a.porcentaje} % del total (con envío)`;
  else if (a.tipo === 'envio') {
    anticipo = 'anticipo igual al valor del envío';
    anticipo += a.siEnvioGratis === 'valor_fijo' && (a.valorEnvioGratis ?? 0) > 0
      ? ` (con envío gratis, anticipo fijo de ${pesos(a.valorEnvioGratis)})`
      : ' (con envío gratis no se pide anticipo)';
  }
  if (anticipo) {
    if (c.pasarelasAnticipo.length === 0) {
      return `pide ${anticipo}, pero hoy no hay ninguna pasarela activa para cobrarlo: la contraentrega no está disponible a domicilio.`;
    }
    partes.push(`${anticipo} que se paga en línea con ${listaConO(c.pasarelasAnticipo.map(nombrePasarela))} en los próximos ${a.plazoMinutos} minutos para confirmar el pedido (si no se paga, el pedido se cancela sin cobro); el resto se paga al recibir`);
  } else {
    partes.push('sin anticipo: se paga todo al recibir');
  }
  partes.push(`al recibir se paga en ${listaConO(cond.medios.map((m) => MEDIO_AL_RECIBIR[m]))}`);
  if (cond.montoMinimo !== null) partes.push(`desde ${pesos(cond.montoMinimo)} en productos`);
  if (cond.montoMaximo !== null) partes.push(`hasta ${pesos(cond.montoMaximo)} en productos`);
  partes.push(cond.transportadora ? 'también con envío por transportadora' : 'con transportadora NO (solo domicilio propio)');
  if (cond.zonas.modo === 'algunas') partes.push('solo en algunas zonas de domicilio (el checkout lo confirma con la dirección)');
  if (cond.productos.modo !== 'todos') partes.push('no aplica a todos los productos (el checkout lo confirma con el carrito)');
  if (cond.soloClientesConEntregas) partes.push('solo para clientes con compras entregadas antes');
  if (anticipo) partes.push(cond.siNoRecibe === 'retener' ? 'si no recibe el pedido, el anticipo no se devuelve' : 'si no recibe el pedido, se le devuelve el anticipo');
  if (cond.texto) partes.push(`texto de la tienda: «${cond.texto}»`);
  return `${partes.join('; ')}.`;
}

/** Bloque `MÉTODOS DE PAGO (configuración real):` del prompt estable. */
export function textoMetodosPago(p: PagosChat): string {
  let t = 'MÉTODOS DE PAGO (configuración real):\n';
  t += p.opcionesDePago.length > 0
    ? `- Formas de pago que el cliente puede elegir en la tienda: ${listaConY(p.opcionesDePago.map((m) => m.name))}.\n`
    : '- La tienda no tiene formas de pago activas en la web: no ofrezcas ninguna; ofrece un asesor.\n';
  for (const m of p.soloAnticipo) {
    t += `- ${m.name}: solo se usa para pagar el anticipo de la contraentrega; NO es una forma de pago del pedido.\n`;
  }
  if (p.contraentrega) {
    const cash = p.opcionesDePago.find((m) => m.code === 'cash');
    t += `- ${cash?.name ?? 'Pago contra entrega'} (domicilio): ${textoContraentrega(p.contraentrega)}\n`;
  }
  return t;
}

// ─── Promociones ──────────────────────────────────────────────────────────────────────────────

export interface ReglaPromoChat {
  rule_type: string;
  product_id?: number | null;
  category_id?: number | null;
  brand?: string | null;
}

export interface FilaPromoChat {
  id: string;
  name: string;
  promotion_type: string;
  discount_value?: number | string | null;
  buy_quantity?: number | string | null;
  get_quantity?: number | string | null;
  min_purchase_amount?: number | string | null;
  min_purchase_scope?: string | null;
  min_quantity?: number | string | null;
  repeat_every_quantity?: number | string | null;
  max_discount_amount?: number | string | null;
  applies_to: string;
  start_date?: string | null;
  end_date?: string | null;
  is_active?: boolean | null;
  usage_limit?: number | string | null;
  usage_count?: number | string | null;
  is_combinable?: boolean | null;
  priority?: number | string | null;
  branches?: unknown;
  applies_to_web?: boolean | null;
  payment_method_codes?: unknown;
  applicable_days?: unknown;
  start_time?: string | null;
  end_time?: string | null;
  schedule_windows?: unknown;
  bundle_price?: number | string | null;
  customer_segment_id?: string | null;
  usage_limit_per_customer?: number | string | null;
  promotion_rules?: ReglaPromoChat[] | null;
  promotion_tiers?: Array<{ min_quantity?: number | string | null; unit_price?: number | string | null; discount_percent?: number | string | null; sort_order?: number | null }> | null;
}

export interface PromocionChat {
  id: string;
  nombre: string;
  tipo: string;
  /** Descuento en palabras («20 % de descuento», «lleva 3 y paga 2»…). */
  beneficio: string;
  valor: number | null;
  compra: number | null;
  lleva: number | null;
  cantidadMinima: number | null;
  compraMinima: number | null;
  alcanceCompraMinima: 'eligible' | 'cart' | null;
  /** «toda la tienda» o los nombres (máximo `MAX_NOMBRES_ALCANCE`). */
  alcance: string;
  metodosRequeridos: Array<{ code: string; nombre: string; disponible: boolean }>;
  /** Hay métodos requeridos y ninguno está hoy en las opciones de pago. */
  metodoNoDisponible: boolean;
  horario: string | null;
  fin: string | null;
  combinable: boolean;
  prioridad: number;
  soloSegmento: boolean;
  usosRestantes: number | null;
  limitePorCliente: number | null;
  topeDescuento: number | null;
}

export const MAX_NOMBRES_ALCANCE = 5;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function enteroPositivo(v: unknown): number | null {
  const n = num(v);
  return n !== null && Number.isInteger(n) && n > 0 ? n : null;
}

/** `end_date` nulo = no vence; ilegible = vencida (`dentroDeFechaFin` de promotions.ts). */
function dentroDeFechaFin(endDate: unknown, instante: Date): boolean {
  if (endDate === null || endDate === undefined || endDate === '') return true;
  const limite = new Date(String(endDate)).getTime();
  if (!Number.isFinite(limite)) return false;
  return limite >= instante.getTime();
}

/**
 * `filterActivePromotions` sin carrito ni hora del día: activa, para la web, ya empezó, con usos,
 * sin vencer y de la sede (sin sede, solo las de todas las sucursales). Método de pago y grupo de
 * clientes NO se filtran: se describen (el cliente decide cómo paga).
 */
export function filtrarPromocionesChat(promos: FilaPromoChat[], ctx: { ahora: Date; sedeId: number | null }): FilaPromoChat[] {
  return promos.filter((p) => {
    if (!p.is_active) return false;
    if (p.applies_to_web === false) return false;
    if (p.start_date && new Date(p.start_date) > ctx.ahora) return false;
    if (p.usage_limit && Number(p.usage_count || 0) >= Number(p.usage_limit)) return false;
    if (!dentroDeFechaFin(p.end_date, ctx.ahora)) return false;
    if (Array.isArray(p.branches) && p.branches.length > 0) {
      if (ctx.sedeId == null) return false;
      if (!p.branches.map(Number).includes(Number(ctx.sedeId))) return false;
    }
    return true;
  });
}

const DIAS_ES: Record<string, string> = {
  monday: 'lunes', tuesday: 'martes', wednesday: 'miércoles', thursday: 'jueves', friday: 'viernes', saturday: 'sábado', sunday: 'domingo',
};

function hhmm(v: unknown): string | null {
  const m = typeof v === 'string' ? v.trim().match(/^(\d{1,2}):(\d{2})/) : null;
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

/** Días y franjas en palabras; null = todos los días, todo el día. */
export function horarioPromocion(p: Pick<FilaPromoChat, 'schedule_windows' | 'applicable_days' | 'start_time' | 'end_time'>): string | null {
  if (Array.isArray(p.schedule_windows) && p.schedule_windows.length > 0) {
    const franjas = (p.schedule_windows as any[])
      .map((f) => (f && DIAS_ES[f.desde_dia] && DIAS_ES[f.hasta_dia] && hhmm(f.desde_hora) && hhmm(f.hasta_hora)
        ? `${DIAS_ES[f.desde_dia]} ${hhmm(f.desde_hora)} a ${DIAS_ES[f.hasta_dia]} ${hhmm(f.hasta_hora)}`
        : null))
      .filter(Boolean) as string[];
    return franjas.length > 0 ? `solo ${franjas.join('; ')}` : 'horario no válido (no se aplica)';
  }
  const dias = Array.isArray(p.applicable_days) && p.applicable_days.length > 0 ? (p.applicable_days as string[]).map((d) => DIAS_ES[d]).filter(Boolean) : [];
  const ini = hhmm(p.start_time);
  const fin = hhmm(p.end_time);
  const partes: string[] = [];
  if (dias.length > 0 && dias.length < 7) partes.push(`solo ${listaConY(dias)}`);
  if (ini || fin) partes.push(`de ${ini ?? '00:00'} a ${fin ?? '23:59'}`);
  return partes.length > 0 ? partes.join(', ') : null;
}

function fechaFin(v: string | null | undefined, zona: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: zona });
  } catch {
    return d.toLocaleDateString('es-CO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Bogota' });
  }
}

function beneficioDe(p: FilaPromoChat): string {
  const v = num(p.discount_value) ?? 0;
  switch (p.promotion_type) {
    case 'percentage':
      return `${v} % de descuento`;
    case 'fixed_amount':
      return `${pesos(v)} de descuento`;
    case 'buy_x_get_y': {
      const x = enteroPositivo(p.buy_quantity);
      const y = enteroPositivo(p.get_quantity);
      if (!x || !y) return 'compra y lleva';
      // `unidadesGratisCompraLleva`: si Y < X, «llevas X, pagas Y»; si no, Y gratis además de las X.
      return y < x ? `lleva ${x} y paga ${y}` : `compra ${x} y lleva ${y} más gratis`;
    }
    case 'bundle': {
      const precio = num(p.bundle_price);
      return precio && precio > 0 ? `paquete por ${pesos(precio)}` : `paquete con ${v} % de descuento`;
    }
    case 'free_shipping':
      return 'envío gratis';
    case 'volume_tiers': {
      const escalones = [...(p.promotion_tiers ?? [])]
        .map((e) => ({ min: enteroPositivo(e.min_quantity), precio: num(e.unit_price), pct: num(e.discount_percent) }))
        .filter((e) => e.min)
        .sort((a, b) => (a.min as number) - (b.min as number));
      if (escalones.length === 0) return 'precio por volumen';
      return `precio por volumen: ${escalones.map((e) => `desde ${e.min} unidades ${e.precio && e.precio > 0 ? `${pesos(e.precio)} c/u` : `${e.pct ?? 0} % de descuento`}`).join('; ')}`;
    }
    default:
      return 'descuento';
  }
}

/** Arma una promoción para el chat. `nombres` resuelve ids de productos y categorías. */
export function armarPromocionChat(
  p: FilaPromoChat,
  ctx: { zona?: string | null; codigosDisponibles: string[]; nombresMetodos?: Record<string, string>; nombres?: { productos: Record<number, string>; categorias: Record<number, string> } },
): PromocionChat {
  const reglas = p.promotion_rules ?? [];
  const incluidos: string[] = [];
  const excluidos: string[] = [];
  for (const r of reglas) {
    const nombre = r.brand
      ? `marca ${r.brand}`
      : r.category_id != null
        ? ctx.nombres?.categorias[r.category_id] ?? null
        : r.product_id != null
          ? ctx.nombres?.productos[r.product_id] ?? null
          : null;
    if (!nombre) continue;
    (r.rule_type.startsWith('exclude') ? excluidos : incluidos).push(nombre);
  }
  const recortar = (xs: string[]) => (xs.length > MAX_NOMBRES_ALCANCE ? `${xs.slice(0, MAX_NOMBRES_ALCANCE).join(', ')} y ${xs.length - MAX_NOMBRES_ALCANCE} más` : xs.join(', '));
  let alcance = p.applies_to === 'all' || incluidos.length === 0 ? 'toda la tienda' : recortar(incluidos);
  if (p.applies_to !== 'all' && incluidos.length === 0) alcance = 'algunos productos (el checkout confirma cuáles)';
  if (excluidos.length > 0) alcance += `, excepto ${recortar(excluidos)}`;
  const codigos = Array.isArray(p.payment_method_codes) ? (p.payment_method_codes as unknown[]).map((c) => String(c ?? '').trim()).filter(Boolean) : [];
  const metodosRequeridos = codigos.map((code) => ({
    code,
    nombre: ctx.nombresMetodos?.[code] || nombrePasarela(code),
    disponible: ctx.codigosDisponibles.includes(code),
  }));
  const limite = num(p.usage_limit);
  const alcanceMin = p.min_purchase_scope === 'cart' || p.min_purchase_scope === 'eligible' ? p.min_purchase_scope : null;
  return {
    id: p.id,
    nombre: p.name,
    tipo: p.promotion_type,
    beneficio: beneficioDe(p),
    valor: num(p.discount_value),
    compra: enteroPositivo(p.buy_quantity),
    lleva: enteroPositivo(p.get_quantity),
    cantidadMinima: enteroPositivo(p.min_quantity),
    compraMinima: num(p.min_purchase_amount) && (num(p.min_purchase_amount) as number) > 0 ? num(p.min_purchase_amount) : null,
    alcanceCompraMinima: alcanceMin,
    alcance,
    metodosRequeridos,
    metodoNoDisponible: metodosRequeridos.length > 0 && !metodosRequeridos.some((m) => m.disponible),
    horario: horarioPromocion(p),
    fin: fechaFin(p.end_date ?? null, ctx.zona || 'America/Bogota'),
    combinable: !!p.is_combinable,
    prioridad: num(p.priority) ?? 0,
    soloSegmento: !!p.customer_segment_id,
    usosRestantes: limite && limite > 0 ? Math.max(0, limite - (num(p.usage_count) ?? 0)) : null,
    limitePorCliente: enteroPositivo(p.usage_limit_per_customer),
    topeDescuento: num(p.max_discount_amount) && (num(p.max_discount_amount) as number) > 0 ? num(p.max_discount_amount) : null,
  };
}

/**
 * Promociones vigentes de la tienda web. Misma consulta que `evaluateCartPromotions` (org, activa,
 * web, `start_date <= ahora`) y el filtro de `filtrarPromocionesChat`. `null` si la lectura falla:
 * el prompt sale sin bloque de promociones (como antes), nunca con uno inventado.
 */
export async function cargarPromocionesChat(
  supabase: ClienteDatos,
  organizationId: number,
  ctx: { ahora?: Date; zona?: string | null; sedeId: number | null; codigosDisponibles: string[]; nombresMetodos?: Record<string, string> },
): Promise<PromocionChat[] | null> {
  const ahora = ctx.ahora ?? new Date();
  try {
    const { data, error } = await supabase
      .from('promotions')
      .select('*, promotion_rules(id, rule_type, product_id, category_id, quantity, brand, tier_group), promotion_tiers(min_quantity, unit_price, discount_percent, sort_order)')
      .eq('organization_id', organizationId)
      .eq('is_active', true)
      .eq('applies_to_web', true)
      .lte('start_date', ahora.toISOString());
    if (error) throw error;
    const vigentes = filtrarPromocionesChat((data ?? []) as FilaPromoChat[], { ahora, sedeId: ctx.sedeId })
      .sort((a, b) => (num(b.priority) ?? 0) - (num(a.priority) ?? 0) || (String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0));
    const reglas = vigentes.flatMap((p) => p.promotion_rules ?? []);
    const idsProductos = [...new Set(reglas.map((r) => r.product_id).filter((x): x is number => x != null))].slice(0, 200);
    const idsCategorias = [...new Set(reglas.map((r) => r.category_id).filter((x): x is number => x != null))].slice(0, 200);
    const nombres = { productos: {} as Record<number, string>, categorias: {} as Record<number, string> };
    try {
      const [rp, rc] = await Promise.all([
        idsProductos.length ? supabase.from('products').select('id, name').eq('organization_id', organizationId).in('id', idsProductos) : Promise.resolve({ data: [] }),
        idsCategorias.length ? supabase.from('categories').select('id, name').eq('organization_id', organizationId).in('id', idsCategorias) : Promise.resolve({ data: [] }),
      ]);
      for (const x of (rp?.data ?? []) as any[]) nombres.productos[x.id] = x.name;
      for (const x of (rc?.data ?? []) as any[]) nombres.categorias[x.id] = x.name;
    } catch (e) {
      console.error('No se pudieron leer los nombres del alcance de las promociones:', e);
    }
    return vigentes.map((p) => armarPromocionChat(p, { zona: ctx.zona, codigosDisponibles: ctx.codigosDisponibles, nombresMetodos: ctx.nombresMetodos, nombres }));
  } catch (e) {
    console.error('No se pudieron leer las promociones del chat:', e);
    return null;
  }
}

/** Una promoción en una línea, con sus condiciones reales. */
export function lineaPromocion(p: PromocionChat): string {
  const partes: string[] = [p.beneficio];
  if (p.cantidadMinima) partes.push(`desde ${p.cantidadMinima} unidades`);
  if (p.compraMinima) partes.push(`en compras desde ${pesos(p.compraMinima)}${p.alcanceCompraMinima === 'eligible' ? ' en productos de la promoción' : ''}`);
  if (p.topeDescuento) partes.push(`descuento máximo ${pesos(p.topeDescuento)}`);
  partes.push(`aplica a ${p.alcance}`);
  if (p.metodosRequeridos.length > 0) {
    const nombres = listaConO(p.metodosRequeridos.map((m) => m.nombre));
    partes.push(p.metodoNoDisponible
      ? `requiere pagar con ${nombres}, que hoy NO está disponible en la tienda: hoy no se puede usar`
      : `solo pagando con ${listaConO(p.metodosRequeridos.filter((m) => m.disponible).map((m) => m.nombre))}`);
  }
  if (p.horario) partes.push(p.horario);
  partes.push(p.fin ? `hasta el ${p.fin}` : 'sin fecha de fin');
  if (p.soloSegmento) partes.push('solo para un grupo de clientes (con sesión iniciada)');
  if (p.limitePorCliente) partes.push(`máximo ${p.limitePorCliente} ${p.limitePorCliente === 1 ? 'uso' : 'usos'} por cliente`);
  if (p.usosRestantes !== null) partes.push(`quedan ${p.usosRestantes} usos`);
  partes.push(p.combinable ? 'COMBINABLE' : 'NO combinable');
  if (p.prioridad) partes.push(`prioridad ${p.prioridad}`);
  return `- «${p.nombre}»: ${partes.join('; ')}.`;
}

/** Regla de combinación del checkout (`elegirEnComponenteWeb`) en palabras. */
export const REGLA_COMBINACION =
  'REGLA DE COMBINACIÓN: las promociones COMBINABLES que aplican a los mismos productos se suman entre sí. Una NO combinable no se suma con otras: si descuenta igual o más que la suma de las combinables, se aplica sola; si no, se aplican las combinables (entre varias no combinables gana la de mayor prioridad, luego la que más descuenta y luego la más reciente). El descuento exacto lo calcula el checkout.';

/** Bloque `PROMOCIONES VIGENTES EN LA WEB:` del prompt estable. */
export function textoPromociones(promos: PromocionChat[]): string {
  if (promos.length === 0) return 'PROMOCIONES VIGENTES EN LA WEB: ninguna en este momento. No ofrezcas descuentos ni promociones.\n';
  return `PROMOCIONES VIGENTES EN LA WEB:\n${promos.map(lineaPromocion).join('\n')}\n${REGLA_COMBINACION}\n`;
}
