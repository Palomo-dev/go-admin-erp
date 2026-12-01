/**
 * Correos de estado del pedido web al comprador desde el ERP (Figma «Correos al comprador —
 * arreglo», C3–C8 y rechazado), armados con la plantilla única `@/lib/correo/plantillaComprador`.
 *
 * Puro: recibe los datos ya leídos y formateados (montos en la moneda del pedido, horas en la zona
 * de la organización) y devuelve el modelo del correo. Lo usan `orderStatusEmailService` (envío y
 * reintentos), la vista previa de Configuración y los tests.
 *
 * Reglas aprobadas (2026-11-25):
 * - «Listo» tiene dos variantes: recoger (sede, dirección, horario, «Cómo llegar») y domicilio
 *   («saldrá pronto» con la hora aproximada).
 * - «En camino» lleva quién lo lleva y el código de entrega: no existe un aviso «asignado a
 *   domiciliario».
 * - «Entregado» en contraentrega dice «Pagaste $X en efectivo/datáfono/transferencia» y «Lo
 *   recibió: …»; nunca «Pagas al recibir» ni «Te lo lleva» en un pedido entregado. Sin el cobro
 *   registrado: «Pago por confirmar», neutro.
 * - El valor «al recibir» es el saldo (total − anticipo pagado) que calcula `cobroEnPuerta` o el
 *   `cod_amount` del envío: aquí llega ya calculado, nunca se recalcula.
 */
import {
  fraseGiro,
  pasosPedido,
  type BloqueCorreo,
  type CorreoComprador,
  type FilaPedido,
  type GiroTienda,
  type LineaProductoCorreo,
  type MarcaComprador,
  type TipoEntregaCorreo,
} from '@/lib/correo/plantillaComprador';
import { DEFAULT_TIMEZONE } from '@/lib/utils/dateCore';

export type EstadoCorreoPedido =
  | 'pending'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'in_delivery'
  | 'delivered'
  | 'cancelled'
  | 'rejected'
  | 'novedad';

export interface DatosCorreoPedido {
  numero: string;
  cliente: string;
  marca: MarcaComprador;
  giro: GiroTienda;
  entrega: TipoEntregaCorreo;
  /** Dirección de entrega en una línea («Cra. 7 # 45-10, apto 302, Bogotá»). */
  direccionEntrega?: string | null;
  url: string | null;
  /** «hoy, 6:15 p. m.» en la zona de la organización. */
  listoAprox?: string | null;
  entregaAprox?: string | null;
  /** «hora de Bogotá». */
  zonaHoraria?: string | null;
  motivo?: string | null;
  pago: {
    /** Pagado completo en línea. */
    pagado: boolean;
    /** Contraentrega: el saldo se cobra en la puerta. */
    contraentrega: boolean;
    total: string;
    /** Saldo a cobrar en la puerta (ya calculado). */
    alRecibir?: string | null;
    /** Anticipo pagado en línea (p. ej. el envío). */
    anticipo?: string | null;
    /** «Pagado en línea · Wompi». */
    medio?: string | null;
  };
  envio?: {
    domiciliario?: string | null;
    codigo?: string | null;
    /** `cod_amount` del envío, ya formateado. */
    pagaAlRecibir?: string | null;
    recibio?: string | null;
    /** efectivo · datáfono · transferencia · QR (registrado por el domiciliario). */
    medioCobro?: string | null;
    entregadoEl?: string | null;
    transportadora?: string | null;
    guia?: string | null;
  } | null;
  productos?: LineaProductoCorreo[];
  totales?: { totales: { etiqueta: string; valor: string; descuento?: boolean }[]; total: { etiqueta: string; valor: string } } | null;
  cantidadProductos?: number;
  recoger?: { sede: string; lineas: string[]; comoLlegar?: string | null; hoyHasta?: string | null } | null;
  novedad?: { motivoCodigo?: string | null; motivo: string; cuando?: string | null; nuevoIntento?: string | null; whatsapp?: string | null } | null;
}

const MEDIOS_PUERTA = 'Efectivo, datáfono o transferencia.';

function mayuscula(t: string): string {
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

/** La zona solo acompaña a una hora («hoy, 6:15 p. m. (hora de Bogotá)»); un día entero no la lleva. */
function conZona(hora: string | null | undefined, zona: string | null | undefined): string | null {
  if (!hora) return null;
  return zona && /[ap]\. m\./.test(hora) ? `${hora} (${zona})` : hora;
}

function etiquetaEntrega(d: DatosCorreoPedido): string {
  return d.entrega === 'recoger' ? 'Recoger en tienda' : 'Domicilio';
}

function resumen(d: DatosCorreoPedido): BloqueCorreo | null {
  const n = d.cantidadProductos ?? d.productos?.reduce((s, l) => s + (Number(l.cantidad) || 0), 0) ?? 0;
  const total = d.totales?.total.valor ?? d.pago.total;
  if (!n && !total) return null;
  const texto = n ? `${n} ${n === 1 ? 'producto' : 'productos'} · ${total}` : total;
  return { tipo: 'resumen', texto, enlace: d.url ? { texto: 'Ver detalle', url: d.url } : null };
}

function productos(d: DatosCorreoPedido, titulo: string): BloqueCorreo | null {
  if (!d.productos?.length || !d.totales) return null;
  return { tipo: 'productos', titulo, lineas: d.productos, totales: d.totales.totales, total: d.totales.total };
}

/** Bloque de pago ANTES de entregar: pagado, pagas al recibir (saldo) o pendiente. */
function pagoAntesDeEntregar(d: DatosCorreoPedido, opciones: { codigo?: string | null; domiciliario?: string | null; recoger?: boolean } = {}): BloqueCorreo | null {
  if (d.pago.pagado) {
    return { tipo: 'pago', tono: 'pagado', titulo: 'Ya está pagado', detalle: d.pago.medio || 'Pagado en línea.', monto: d.pago.total };
  }
  const saldo = d.envio?.pagaAlRecibir || d.pago.alRecibir || d.pago.total;
  if (opciones.recoger) {
    return { tipo: 'pago', tono: 'pendiente', titulo: 'Pagas al recoger', detalle: MEDIOS_PUERTA, monto: saldo };
  }
  if (!d.pago.contraentrega) {
    return { tipo: 'pago', tono: 'pendiente', titulo: 'Pago pendiente', detalle: d.pago.medio || null, monto: saldo };
  }
  const partes = [MEDIOS_PUERTA];
  if (opciones.codigo) partes.push(`Dale el código ${opciones.codigo}${opciones.domiciliario ? ` a ${opciones.domiciliario}` : ''} cuando lo recibas.`);
  if (d.pago.anticipo) partes.push(`Ya pagaste ${d.pago.anticipo} en línea.`);
  return { tipo: 'pago', tono: 'pendiente', titulo: 'Pagas al recibir', detalle: partes.join(' '), monto: saldo };
}

/** Bloque de pago de un pedido ENTREGADO: nunca «Pagas al recibir». */
function pagoEntregado(d: DatosCorreoPedido): BloqueCorreo {
  if (d.pago.pagado && !d.pago.contraentrega) {
    return { tipo: 'pago', tono: 'pagado', titulo: 'Pagado en línea', detalle: d.pago.medio || null, monto: d.pago.total };
  }
  const saldo = d.envio?.pagaAlRecibir || d.pago.alRecibir || d.pago.total;
  const medio = d.envio?.medioCobro;
  if (medio) {
    const detalle = [`Al recibir${d.envio?.entregadoEl ? ` · ${d.envio.entregadoEl}` : ''}`, d.pago.anticipo ? `más ${d.pago.anticipo} pagado en línea` : null]
      .filter(Boolean)
      .join(' · ');
    return { tipo: 'pago', tono: 'pagado', titulo: `Pagaste en ${medio}`, detalle, monto: saldo };
  }
  if (d.pago.pagado) {
    return { tipo: 'pago', tono: 'pagado', titulo: 'Pagado', detalle: d.pago.medio || null, monto: d.pago.total };
  }
  return { tipo: 'pago', tono: 'neutro', titulo: 'Pago por confirmar', detalle: 'La tienda está registrando el pago de tu pedido.', monto: saldo };
}

function quitarNulos<T>(xs: (T | null | undefined | false)[]): T[] {
  return xs.filter((x): x is T => !!x);
}

/** Modelo del correo por estado. */
export function correoEstadoPedido(estado: EstadoCorreoPedido, d: DatosCorreoPedido): CorreoComprador {
  const base = { marca: d.marca, nombreCliente: d.cliente };
  const boton = (texto: string) => (d.url ? { texto, url: d.url } : null);
  const domicilio = d.entrega === 'domicilio';

  switch (estado) {
    case 'pending': {
      const pago = pagoAntesDeEntregar(d);
      return {
        ...base,
        asunto: `Recibimos tu pedido ${d.numero}`,
        preencabezado: d.pago.contraentrega && !d.pago.pagado
          ? `Pagas ${d.pago.alRecibir || d.pago.total} al recibir. Te avisamos cuando lo confirmemos.`
          : 'Te avisamos cuando lo confirmemos.',
        icono: 'pedido',
        titulo: 'Recibimos tu pedido',
        mensaje: 'Lo estamos revisando y te avisamos apenas lo confirmemos.',
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido(d.entrega, 'recibido'),
          filas: quitarNulos<FilaPedido>([domicilio && d.direccionEntrega ? { clave: 'Entrega en', valor: d.direccionEntrega } : null]),
        },
        bloques: quitarNulos([pago, productos(d, 'Tu pedido')]),
        boton: boton('Seguir mi pedido'),
      };
    }
    case 'confirmed':
    case 'preparing': {
      const aprox = domicilio ? conZona(d.entregaAprox, d.zonaHoraria) : conZona(d.listoAprox, d.zonaHoraria);
      return {
        ...base,
        asunto: `Tu pedido ${d.numero} está confirmado`,
        preencabezado: aprox ? `${domicilio ? 'Entrega aprox.' : 'Listo aprox.'} ${aprox}.` : fraseGiro(d.giro),
        icono: 'pago',
        titulo: 'Tu pedido está confirmado',
        mensaje: fraseGiro(d.giro),
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido(d.entrega, 'preparando'),
          filas: quitarNulos<FilaPedido>([
            !domicilio && d.listoAprox ? { clave: 'Listo aprox.', valor: conZona(d.listoAprox, d.zonaHoraria) as string } : null,
            domicilio && d.entregaAprox ? { clave: 'Entrega aprox.', valor: conZona(d.entregaAprox, d.zonaHoraria) as string } : null,
            domicilio && d.direccionEntrega ? { clave: 'Entrega en', valor: d.direccionEntrega } : null,
          ]),
        },
        bloques: quitarNulos([pagoAntesDeEntregar(d, { recoger: !domicilio }), resumen(d)]),
        boton: boton('Seguir mi pedido'),
      };
    }
    case 'ready': {
      if (!domicilio) {
        const r = d.recoger;
        return {
          ...base,
          asunto: `Tu pedido ${d.numero} está listo para recoger`,
          preencabezado: r ? `Pasa por él en ${r.sede}${r.hoyHasta ? ` ${r.hoyHasta}` : ''}.` : 'Ya puedes pasar por él.',
          icono: 'tienda',
          titulo: 'Listo para recoger',
          mensaje: 'Ya puedes pasar por tu pedido. Dinos el número del pedido cuando lo recojas.',
          pedido: { numero: d.numero, etiqueta: etiquetaEntrega(d), pasos: pasosPedido('recoger', 'listo') },
          bloques: quitarNulos([
            r ? { tipo: 'lugar' as const, titulo: 'Dónde recogerlo', nombre: r.sede, lineas: r.lineas, enlace: r.comoLlegar ? { texto: 'Cómo llegar', url: r.comoLlegar } : null } : null,
            pagoAntesDeEntregar(d, { recoger: true }),
            resumen(d),
          ]),
          boton: boton('Ver mi pedido'),
        };
      }
      const llega = conZona(d.entregaAprox, d.zonaHoraria);
      return {
        ...base,
        asunto: `Tu pedido ${d.numero} está listo y saldrá pronto`,
        preencabezado: `${llega ? `Llega aprox. ${llega}. ` : ''}Te avisamos cuando salga.`,
        icono: 'listo',
        titulo: 'Tu pedido está listo',
        mensaje: d.envio?.transportadora
          ? 'Lo estamos entregando a la transportadora. Te avisamos cuando salga hacia tu dirección.'
          : 'Lo estamos entregando al domiciliario. Te avisamos cuando salga hacia tu dirección.',
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido('domicilio', 'listo'),
          filas: quitarNulos<FilaPedido>([
            llega ? { clave: 'Llega aprox.', valor: llega } : null,
            d.direccionEntrega ? { clave: 'Entrega en', valor: d.direccionEntrega } : null,
          ]),
        },
        bloques: quitarNulos([pagoAntesDeEntregar(d), resumen(d)]),
        boton: boton('Seguir mi pedido'),
      };
    }
    case 'in_delivery': {
      const quien = d.envio?.domiciliario ?? null;
      const transportadora = d.envio?.transportadora ? `${d.envio.transportadora}${d.envio.guia ? ` · guía ${d.envio.guia}` : ''}` : null;
      const codigo = d.envio?.codigo ?? null;
      const llega = conZona(d.entregaAprox, d.zonaHoraria);
      const mensaje = quien
        ? `${quien} lo lleva a tu dirección.${codigo ? ' Ten a mano el código de entrega.' : ''}`
        : transportadora
          ? `Lo lleva ${d.envio?.transportadora} a tu dirección.`
          : `Va en camino a tu dirección.${codigo ? ' Ten a mano el código de entrega.' : ''}`;
      return {
        ...base,
        asunto: `Tu pedido ${d.numero} va en camino`,
        preencabezado: [quien ? `${quien} lo lleva.` : null, d.entregaAprox ? `Llega aprox. ${d.entregaAprox}.` : null].filter(Boolean).join(' ') || 'Va en camino.',
        icono: 'camino',
        titulo: 'Tu pedido va en camino',
        mensaje,
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido('domicilio', 'en_camino'),
          filas: quitarNulos<FilaPedido>([
            llega ? { clave: 'Llega aprox.', valor: llega } : null,
            quien || transportadora ? { clave: 'Te lo lleva', valor: (quien || transportadora) as string } : null,
            codigo ? { clave: 'Código de entrega', valor: codigo, grande: true } : null,
          ]),
        },
        bloques: quitarNulos([pagoAntesDeEntregar(d, { codigo, domiciliario: quien })]),
        boton: boton('Seguir mi pedido'),
      };
    }
    case 'novedad': {
      const n = d.novedad ?? { motivo: 'tuvimos un inconveniente' };
      const mensaje = n.motivoCodigo === 'not_home'
        ? `Pasamos${n.cuando ? ` ${n.cuando}` : ''} y no había nadie para recibirlo.`
        : `Pasamos${n.cuando ? ` ${n.cuando}` : ''} y no pudimos entregarlo: ${n.motivo}.`;
      const pago: BloqueCorreo = d.pago.pagado
        ? { tipo: 'pago', tono: 'pagado', titulo: 'Ya está pagado', detalle: 'No tienes que pagar nada más.', monto: d.pago.total }
        : { tipo: 'pago', tono: 'neutro', titulo: 'Todavía no se cobró nada', detalle: 'Pagas cuando lo recibas.', monto: d.envio?.pagaAlRecibir || d.pago.alRecibir || d.pago.total };
      return {
        ...base,
        asunto: `No pudimos entregar tu pedido ${d.numero}`,
        preencabezado: `${n.nuevoIntento ? `Lo intentamos de nuevo ${n.nuevoIntento}. ` : ''}¿Cambias la dirección o la hora?`,
        icono: 'alerta',
        titulo: 'No pudimos entregar tu pedido',
        mensaje,
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido('domicilio', 'no_entregado'),
          filas: [{ clave: 'Motivo', valor: mayuscula(n.motivo) }],
        },
        bloques: [
          {
            tipo: 'aviso',
            titulo: n.nuevoIntento ? 'Lo intentamos de nuevo' : 'Acordemos una nueva entrega',
            destacado: n.nuevoIntento ? mayuscula(n.nuevoIntento.replace(/^el\s+/i, '')) : 'Te contactamos para acordar la nueva entrega.',
            texto: `¿Otra dirección u otra hora? Respóndenos este correo${n.whatsapp ? ` o escríbenos al WhatsApp ${n.whatsapp}` : ''}.`,
          },
          pago,
        ],
        boton: boton('Cambiar dirección u hora'),
      };
    }
    case 'delivered': {
      const pago = pagoEntregado(d);
      const contraentrega = !(d.pago.pagado && !d.pago.contraentrega);
      const pre = contraentrega && d.envio?.medioCobro
        ? `Recibiste tu pedido y pagaste ${d.envio.pagaAlRecibir || d.pago.alRecibir || d.pago.total} en ${d.envio.medioCobro}.`
        : contraentrega
          ? 'Recibiste tu pedido. Aquí queda el resumen de tu compra.'
          : `Tu pedido fue entregado. Pagado en línea: ${d.pago.total}.`;
      return {
        ...base,
        asunto: `Gracias por tu compra · pedido ${d.numero}`,
        preencabezado: pre,
        icono: 'entregado',
        titulo: domicilio ? '¡Pedido entregado!' : '¡Pedido recogido!',
        mensaje: 'Esperamos que lo disfrutes. Aquí queda el resumen de tu compra.',
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          pasos: pasosPedido(d.entrega, 'entregado'),
          filas: quitarNulos<FilaPedido>([
            d.envio?.entregadoEl ? { clave: domicilio ? 'Entregado' : 'Recogido', valor: d.envio.entregadoEl } : null,
            d.envio?.recibio ? { clave: 'Lo recibió', valor: d.envio.recibio } : null,
            domicilio && d.envio?.domiciliario ? { clave: 'Lo entregó', valor: d.envio.domiciliario } : null,
          ]),
        },
        bloques: quitarNulos([pago, productos(d, 'Tu compra') ?? resumen(d)]),
        boton: boton('Ver mi compra'),
        nota: '¿Algo no llegó bien? Responde este correo y lo resolvemos.',
      };
    }
    case 'cancelled':
    case 'rejected': {
      const rechazado = estado === 'rejected';
      return {
        ...base,
        asunto: rechazado ? `No pudimos atender tu pedido ${d.numero}` : `Tu pedido ${d.numero} fue cancelado`,
        preencabezado: d.pago.pagado ? 'Te devolvemos el dinero.' : 'No se cobró nada.',
        icono: 'cancelado',
        titulo: rechazado ? 'No pudimos atender tu pedido' : 'Tu pedido fue cancelado',
        mensaje: rechazado ? 'Lo sentimos: esta vez no pudimos aceptar tu pedido.' : 'Lo sentimos: tu pedido quedó cancelado.',
        pedido: {
          numero: d.numero,
          etiqueta: etiquetaEntrega(d),
          filas: quitarNulos<FilaPedido>([d.motivo ? { clave: 'Motivo', valor: d.motivo } : null]),
        },
        bloques: [
          d.pago.pagado || d.pago.anticipo
            ? { tipo: 'pago', tono: 'neutro', titulo: 'Te devolvemos el dinero', detalle: 'Si tienes dudas sobre la devolución, responde este correo.', monto: d.pago.pagado ? d.pago.total : d.pago.anticipo }
            : { tipo: 'pago', tono: 'neutro', titulo: 'No se cobró nada', detalle: null, monto: null },
        ],
        boton: boton('Ver mi pedido'),
      };
    }
  }
}

// ─── Datos de apoyo (puros) ─────────────────────────────────────────────────────────────────

const DIAS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

/** «18:00» → «6:00 p. m.». */
export function horaAmPm(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm.trim());
  if (!m) return hhmm;
  const h = Number(m[1]);
  const sufijo = h >= 12 ? 'p. m.' : 'a. m.';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${sufijo}`;
}

type HorarioDia = { open?: string; close?: string; closed?: boolean } | null | undefined;

function franja(d: HorarioDia): string | null {
  if (!d || d.closed || !d.open || !d.close) return null;
  return `${horaAmPm(d.open)} – ${horaAmPm(d.close)}`;
}

/**
 * Horario de la sede (`branches.opening_hours`) en una línea: «Lun a sáb 9:00 a. m. – 8:00 p. m.
 * · Dom 10:00 a. m. – 4:00 p. m.». Agrupa días seguidos con la misma franja, de lunes a domingo.
 */
export function horarioEnLinea(horario: unknown): string | null {
  if (!horario || typeof horario !== 'object') return null;
  const h = horario as Record<string, HorarioDia>;
  const orden = [1, 2, 3, 4, 5, 6, 0];
  const grupos: { desde: number; hasta: number; franja: string }[] = [];
  for (const i of orden) {
    const f = franja(h[DIAS[i]]);
    if (!f) continue;
    const ultimo = grupos[grupos.length - 1];
    const anterior = ultimo ? orden[orden.indexOf(ultimo.hasta) + 1] : undefined;
    if (ultimo && ultimo.franja === f && anterior === i) ultimo.hasta = i;
    else grupos.push({ desde: i, hasta: i, franja: f });
  }
  if (!grupos.length) return null;
  return grupos
    .map((g) => `${g.desde === g.hasta ? DIAS_CORTOS[g.desde] : `${DIAS_CORTOS[g.desde]} a ${DIAS_CORTOS[g.hasta].toLowerCase()}`} ${g.franja}`)
    .join(' · ');
}

/** «Hoy hasta las 8:00 p. m.» con el día de la semana de la zona de la organización. */
export function hoyHastaEn(horario: unknown, zona: string | null | undefined, ahora: Date = new Date()): string | null {
  if (!horario || typeof horario !== 'object') return null;
  let dia: number;
  try {
    const nombre = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: zona || DEFAULT_TIMEZONE }).format(ahora).toLowerCase();
    dia = DIAS.indexOf(nombre as (typeof DIAS)[number]);
  } catch {
    dia = ahora.getDay();
  }
  const d = (horario as Record<string, HorarioDia>)[DIAS[dia]];
  if (!d || d.closed || !d.close) return null;
  return `hoy hasta las ${horaAmPm(d.close)}`;
}

/** Zona IANA → «hora de Bogotá» (con tildes en las ciudades de la región). */
const CIUDADES: Record<string, string> = {
  Bogota: 'Bogotá',
  Mexico_City: 'Ciudad de México',
  Panama: 'Panamá',
  Asuncion: 'Asunción',
  Merida: 'Mérida',
  Cancun: 'Cancún',
  Sao_Paulo: 'São Paulo',
};

export function nombreZonaHoraria(zona: string | null | undefined): string | null {
  if (!zona) return null;
  const ciudad = zona.split('/').pop() ?? zona;
  return `hora de ${CIUDADES[ciudad] ?? ciudad.replace(/_/g, ' ')}`;
}

/** Dirección de entrega (`web_orders.delivery_address`, jsonb o texto) en una línea. */
export function direccionEnLinea(valor: unknown): string | null {
  if (!valor) return null;
  if (typeof valor === 'string') return valor.trim() || null;
  if (typeof valor !== 'object') return null;
  const v = valor as Record<string, unknown>;
  const partes = [v.address, v.details ?? v.apartment, v.neighborhood, v.city]
    .map((x) => (typeof x === 'string' ? x.trim() : ''))
    .filter(Boolean);
  return partes.length ? Array.from(new Set(partes)).join(', ') : null;
}
