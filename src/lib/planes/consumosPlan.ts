/**
 * SG-38 (9-dic-2026) — lógica pura de los consumos que muestra Plan y
 * facturación además de usuarios/sucursales/créditos: facturas electrónicas,
 * minutos de voz y números de teléfono («Mis números»). Sin E/S: la usan la
 * ruta de solo lectura `GET /api/organizacion/plan/consumos`, la pantalla y
 * las pruebas.
 */

export type EstadoNumero = 'activo' | 'pendienteAsignar' | 'inactivo';
export type UsoNumero = 'llamadas' | 'whatsapp' | 'sms';

export interface NumeroOrg {
  /** id de `phone_numbers`, o `comm:<campo>` si sale de `comm_settings`, o `pendiente:<n>`. */
  id: string;
  /** E.164 (+57…); `null` en «Comprado · pendiente de asignar». */
  numero: string | null;
  etiqueta: string | null;
  usos: UsoNumero[];
  asignadoA: string | null;
  estado: EstadoNumero;
}

export interface FilaPhoneNumber {
  id: string;
  e164: string | null;
  label?: string | null;
  capabilities?: unknown;
  assigned_user_id?: string | null;
  is_active: boolean | null;
}

/** Usos de un número según `phone_numbers.capabilities` (Twilio: voice/sms/whatsapp). */
export function usosDeCapacidades(capabilities: unknown): UsoNumero[] {
  const c = (capabilities && typeof capabilities === 'object' ? capabilities : {}) as Record<string, unknown>;
  const usos: UsoNumero[] = [];
  if (c.voice === true || c.Voice === true) usos.push('llamadas');
  if (c.whatsapp === true || c.WhatsApp === true) usos.push('whatsapp');
  if (c.sms === true || c.SMS === true) usos.push('sms');
  return usos.length > 0 ? usos : ['llamadas'];
}

/** Normaliza para comparar números (solo dígitos). */
export function digitos(n: string | null | undefined): string {
  return (n ?? '').replace(/\D/g, '');
}

/**
 * Lista «Mis números»:
 * - cada fila de `phone_numbers` (Activo / Inactivo);
 * - `comm_settings.phone_number` y `whatsapp_number` si no están ya en la lista (Activo);
 * - «Comprado · pendiente de asignar» por cada número comprado (complemento
 *   `phone_number` activo) que todavía no tiene número activo.
 */
export function listaNumeros(params: {
  filas: FilaPhoneNumber[];
  nombres: Record<string, string>;
  telefonoComm: string | null;
  whatsappComm: string | null;
  comprados: number;
}): NumeroOrg[] {
  const lista: NumeroOrg[] = params.filas.map((f) => ({
    id: f.id,
    numero: f.e164 ?? null,
    etiqueta: f.label ?? null,
    usos: usosDeCapacidades(f.capabilities),
    asignadoA: f.assigned_user_id ? params.nombres[f.assigned_user_id] ?? null : null,
    estado: f.is_active ? 'activo' : 'inactivo',
  }));
  const ya = new Set(lista.map((n) => digitos(n.numero)));
  const agregarComm = (numero: string | null, uso: UsoNumero, campo: string) => {
    if (!numero || !digitos(numero)) return;
    const d = digitos(numero);
    const existente = lista.find((n) => digitos(n.numero) === d);
    if (existente) {
      if (!existente.usos.includes(uso)) existente.usos.push(uso);
      return;
    }
    if (ya.has(d)) return;
    ya.add(d);
    lista.push({ id: `comm:${campo}`, numero, etiqueta: null, usos: [uso], asignadoA: null, estado: 'activo' });
  };
  agregarComm(params.telefonoComm, 'llamadas', 'phone_number');
  agregarComm(params.whatsappComm, 'whatsapp', 'whatsapp_number');
  const activosDeTabla = params.filas.filter((f) => f.is_active).length;
  const pendientes = Math.max(0, params.comprados - activosDeTabla);
  for (let i = 0; i < pendientes; i++) {
    lista.push({ id: `pendiente:${i + 1}`, numero: null, etiqueta: null, usos: ['llamadas'], asignadoA: null, estado: 'pendienteAsignar' });
  }
  return lista;
}

export interface CupoFacturasVista {
  aplica: boolean;
  ilimitado: boolean;
  planMensual: number | null;
  usadasMesPlan: number;
  planRestante: number | null;
  paquetesRestante: number;
  totalRestante: number | null;
  firmaVigente: boolean;
  /** Vencimiento del paquete con saldo que vence primero (ISO) o null. */
  paquetesVencen: string | null;
  /** Vencimiento de la firma vigente (ISO) o null. */
  firmaVence: string | null;
}

/**
 * Medidor de facturas: usadas del mes contra lo disponible este mes (plan +
 * paquetes). `maximo = null` si el plan no tiene tope.
 */
export function medidorFacturas(c: CupoFacturasVista): { actual: number; maximo: number | null } {
  if (c.ilimitado || c.planMensual == null) return { actual: c.usadasMesPlan, maximo: null };
  return { actual: c.usadasMesPlan, maximo: c.planMensual + c.paquetesRestante };
}

/** «Tu plan no incluye facturas»: tope 0 que se hace cumplir (Esencial). */
export function planSinFacturas(c: CupoFacturasVista | null): boolean {
  return !!c && c.aplica && !c.ilimitado && c.planMensual === 0;
}

/** Ancla de «Recargas y paquetes» en Organización › Plan y facturación. */
export const ID_RECARGAS_PLAN = 'recargas-y-paquetes';
/** «Comprar paquete» desde Facturación electrónica: Plan › Recargas y paquetes. */
export const RUTA_COMPRAR_PAQUETE = `/app/organizacion/plan#${ID_RECARGAS_PLAN}`;

export type LecturaCupoFacturas =
  | { tipo: 'sinTope'; usadas: number }
  | { tipo: 'sinPlan'; dePaquetes: number }
  | { tipo: 'conTope'; quedan: number; delPlan: number; dePaquetes: number; usadas: number; maximo: number };

/**
 * Puro: qué dice la tarjeta «Cupo de facturas».
 * - sin tope: Ultimate (ilimitado) o un plan que no hace cumplir el tope;
 * - sinPlan: tope 0 que se hace cumplir (Esencial) → «Tu plan no incluye facturas…»
 *   (con paquetes comprados dice cuántas quedan de paquetes);
 * - conTope: «Te quedan N · del plan M · de paquetes P».
 */
export function lecturaCupoFacturas(c: CupoFacturasVista): LecturaCupoFacturas {
  if (!c.aplica || c.ilimitado || c.planMensual == null) return { tipo: 'sinTope', usadas: c.usadasMesPlan };
  const delPlan = Math.max(0, c.planRestante ?? c.planMensual - c.usadasMesPlan);
  const dePaquetes = Math.max(0, c.paquetesRestante);
  if (c.planMensual === 0 && dePaquetes === 0) return { tipo: 'sinPlan', dePaquetes };
  const quedan = Math.max(0, c.totalRestante ?? delPlan + dePaquetes);
  return { tipo: 'conTope', quedan, delPlan, dePaquetes, usadas: c.usadasMesPlan, maximo: c.planMensual + dePaquetes };
}
