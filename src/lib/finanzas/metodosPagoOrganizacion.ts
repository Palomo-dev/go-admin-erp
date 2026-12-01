/**
 * Lo que una organización puede personalizar de un método de pago sin tocar el
 * catálogo GLOBAL `payment_methods` (GO-sec 2026-09-28, migración
 * 20260928173749_gosec_metodos_pago_catalogo_solo_plataforma).
 *
 * Vive en `organization_payment_methods.settings` de la propia organización:
 *   - `display_name`: nombre que ven sus cajeros y documentos;
 *   - `requires_reference`: si pide número de transacción.
 * El orden propio es `organization_payment_methods.website_display_order`.
 * Si la organización no los fijó, manda el catálogo global.
 */

export interface AjustesMetodoPago {
  display_name?: string | null;
  requires_reference?: boolean | null;
  [clave: string]: unknown;
}

function comoAjustes(settings: unknown): AjustesMetodoPago {
  return settings && typeof settings === 'object' && !Array.isArray(settings) ? (settings as AjustesMetodoPago) : {};
}

/** Nombre visible: el propio de la organización, el del catálogo o el código. */
export function nombreVisibleMetodo(settings: unknown, nombreGlobal: string | null | undefined, codigo: string): string {
  const propio = comoAjustes(settings).display_name;
  if (typeof propio === 'string' && propio.trim() !== '') return propio.trim();
  return (nombreGlobal ?? '').trim() || codigo;
}

/** ¿Pide referencia? La decisión propia de la organización, si la tomó; si no, la del catálogo. */
export function requiereReferenciaMetodo(settings: unknown, requiereGlobal: boolean | null | undefined): boolean {
  const propio = comoAjustes(settings).requires_reference;
  return typeof propio === 'boolean' ? propio : !!requiereGlobal;
}

/**
 * Ordena como la organización ordenó sus métodos (`website_display_order`, el
 * mismo orden que arrastra en «Métodos de pago»); sin orden, al final. El orden
 * es estable: a igual posición se conserva el que trae la consulta.
 */
export function ordenarMetodosDeLaOrganizacion<T extends { website_display_order?: number | null; payment_method_code: string }>(filas: T[]): T[] {
  return [...filas].sort((a, b) => {
    const oa = typeof a.website_display_order === 'number' ? a.website_display_order : Number.MAX_SAFE_INTEGER;
    const ob = typeof b.website_display_order === 'number' ? b.website_display_order : Number.MAX_SAFE_INTEGER;
    return oa - ob;
  });
}

export type ClaveErrorMetodoPago = 'sinPermiso' | 'codigoInvalido' | 'codigoExiste' | 'nombreInvalido' | 'usoSinAnticipo';

/**
 * «Usar en la tienda para» de una pasarela (`organization_payment_methods.website_usage`,
 * 20261126120000). `ambos` es el valor por defecto y el comportamiento de siempre.
 */
export const USOS_TIENDA = ['ambos', 'solo_anticipo', 'solo_pago_completo'] as const;
export type UsoTienda = (typeof USOS_TIENDA)[number];

/** Uso guardado, o `ambos` si falta o no se reconoce. */
export function usoTienda(valor: unknown): UsoTienda {
  return (USOS_TIENDA as readonly string[]).includes(String(valor)) ? (valor as UsoTienda) : 'ambos';
}

/** Traduce los errores de fn_metodo_pago_personalizado_crear / de RLS a una clave de `metodosPagoSeguridad`. */
export function claveErrorMetodoPago(error: unknown): ClaveErrorMetodoPago | null {
  const e = (error ?? {}) as { message?: unknown; code?: unknown; hint?: unknown };
  const mensaje = typeof e.message === 'string' ? e.message : '';
  if (mensaje.includes('sin_permiso') || e.code === '42501') return 'sinPermiso';
  // Trigger fn_opm_validar_uso_tienda: contraentrega con anticipo sin pasarela para cobrarlo.
  if (e.hint === 'uso_tienda_sin_anticipo') return 'usoSinAnticipo';
  if (mensaje.includes('codigo_invalido')) return 'codigoInvalido';
  if (mensaje.includes('codigo_existe')) return 'codigoExiste';
  if (mensaje.includes('nombre_invalido')) return 'nombreInvalido';
  return null;
}

/**
 * «Cobrar dentro de la tienda» (Figma «16 Sitio web» › «Pagar sin salir de la tienda», pantalla 12;
 * aprobado 2026-11-30): la pasarela se abre encima del checkout de la tienda en vez de llevar al
 * comprador a su página. Se guarda en `settings.cobrar_en_tienda` de la fila de la organización (sin
 * migración) y lo lee la tienda (goadmin-websites, lib/payments/cobroEnTiendaServidor.ts). Prendido por
 * defecto: solo `false` lo apaga (y se cobra como antes, redirigiendo).
 */
export const CLAVE_COBRAR_EN_TIENDA = 'cobrar_en_tienda';

/**
 * Métodos con el interruptor y la marca que ve el comercio: el Botón de pagos de Bold (ventana encima
 * de la tienda), Wompi (su Widget encima de la tienda; códigos `wompi` y `wompi_co`) y Mercado Pago
 * (Payment Brick DENTRO de la página; Figma «16 Sitio web» 12b 3349:100363, aprobado 2026-11-30).
 */
export const PASARELAS_COBRO_EN_TIENDA: Readonly<Record<string, string>> = {
  bold_link: 'Bold',
  wompi: 'Wompi',
  wompi_co: 'Wompi',
  mp: 'Mercado Pago',
  mercadopago: 'Mercado Pago',
  mp_checkout: 'Mercado Pago',
};

/**
 * Mercado Pago viene APAGADO por defecto (decisión del dueño, 2026-11-30): el comercio lo prende y lo
 * prueba. Solo `true` lo prende; sin la clave, la tienda redirige a Mercado Pago como siempre. La
 * tienda lee la misma regla (goadmin-websites, lib/payments/mercadoPagoEnTienda.ts).
 */
export const COBRO_EN_TIENDA_APAGADO_POR_DEFECTO: ReadonlySet<string> = new Set(['mp', 'mercadopago', 'mp_checkout']);

/** ¿Es Mercado Pago? (interruptor apagado por defecto, lista de medios y llave pública obligatoria). */
export function esMercadoPagoCobroEnTienda(codigo: string | null | undefined): boolean {
  return COBRO_EN_TIENDA_APAGADO_POR_DEFECTO.has(String(codigo ?? ''));
}

/** Cómo paga cada medio con Mercado Pago dentro de la tienda (filas del diseño 12b, en este orden). */
export const MEDIOS_MERCADOPAGO_EN_TIENDA = ['tarjeta', 'pse', 'bancolombia', 'efecty', 'nequi'] as const;

export function admiteCobroEnTienda(codigo: string | null | undefined): boolean {
  return Object.prototype.hasOwnProperty.call(PASARELAS_COBRO_EN_TIENDA, String(codigo ?? ''));
}

/** Marca de la pasarela para el texto del interruptor («Bold se abre en una ventana…»). */
export function marcaCobroEnTienda(codigo: string | null | undefined): string {
  return admiteCobroEnTienda(codigo) ? PASARELAS_COBRO_EN_TIENDA[String(codigo)] : '';
}

/**
 * El interruptor guardado. Bold y Wompi: prendido salvo `false` explícito. Mercado Pago (con su
 * código): apagado salvo `true` explícito.
 */
export function cobrarEnTienda(settings: unknown, codigo?: string | null): boolean {
  const valor = comoAjustes(settings)[CLAVE_COBRAR_EN_TIENDA];
  return esMercadoPagoCobroEnTienda(codigo) ? valor === true : valor !== false;
}
