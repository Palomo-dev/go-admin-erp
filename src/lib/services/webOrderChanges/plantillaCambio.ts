/**
 * Plantillas (WhatsApp y correo) del link de pago de la diferencia de un cambio de pedido.
 * Con la marca de la tienda: nombre visible del negocio y su color principal si lo hay.
 * Pura, sin I/O.
 */
import { renderizarCorreoComprador } from '@/lib/correo/plantillaComprador';

export interface DatosPlantillaCambio {
  negocio: string;
  numeroPedido: string;
  nombreCliente: string;
  montoTexto: string;
  url: string;
  vence?: string | null;
  colorMarca?: string | null;
}

const colorSeguro = (c?: string | null): string | null => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null);

export function textoWhatsappCambio(d: DatosPlantillaCambio): string {
  return [
    `Hola ${d.nombreCliente || ''}`.trim() + ',',
    `actualizamos tu pedido ${d.numeroPedido} en ${d.negocio}.`,
    `La diferencia a pagar es ${d.montoTexto}. Puedes pagarla aquí: ${d.url}`,
    d.vence ? `El link vence ${d.vence}.` : '',
  ].filter(Boolean).join('\n');
}

/** wa.me con el texto; el teléfono se normaliza a dígitos (sin él, WhatsApp pide el contacto). */
export function urlWhatsappCambio(telefono: string | null | undefined, d: DatosPlantillaCambio): string {
  const digitos = String(telefono ?? '').replace(/\D/g, '');
  const destino = digitos.length === 10 ? `57${digitos}` : digitos;
  return `https://wa.me/${destino}?text=${encodeURIComponent(textoWhatsappCambio(d))}`;
}

/**
 * Correo «Diferencia por pagar» con la plantilla única de los avisos al comprador (Figma
 * 3316:304603): cabecera de la tienda, bloque de pago pendiente, botón y pie. Texto de los mismos
 * bloques.
 */
export function correoCambio(d: DatosPlantillaCambio): { asunto: string; html: string; text: string } {
  const r = renderizarCorreoComprador({
    marca: { nombre: d.negocio, color: colorSeguro(d.colorMarca) },
    asunto: `Diferencia por pagar — Pedido ${d.numeroPedido} · ${d.negocio}`,
    preencabezado: `La diferencia a pagar es ${d.montoTexto}.`,
    icono: 'dinero',
    titulo: 'Actualizamos tu pedido',
    nombreCliente: d.nombreCliente || null,
    mensaje: `Actualizamos los productos de tu pedido ${d.numeroPedido}. Falta pagar la diferencia.`,
    pedido: { numero: d.numeroPedido },
    bloques: [{ tipo: 'pago', tono: 'pendiente', titulo: 'Diferencia por pagar', detalle: d.vence ? `El link vence ${d.vence}.` : null, monto: d.montoTexto }],
    boton: { texto: 'Pagar diferencia', url: d.url },
  });
  return { asunto: r.asunto, html: r.html, text: r.text };
}
