/**
 * @jest-environment jsdom
 *
 * Ficha de producto: un bloque de cada cosa (queja del dueño, org 338, 2026-12-01).
 *
 * 1. Dos «Descripción de Producto» en la lista: el ojo de cualquiera de las dos «ocultaba la
 *    misma». No era el id (eran distintos): la tienda mandaba la primera a las pestañas y la
 *    segunda quedaba suelta; al ocultar cualquiera, la que quedaba se iba a las pestañas y
 *    desaparecía siempre el bloque suelto. Ahora la tienda pinta una (la primera visible) y la
 *    lista lo dice: «Se muestra dentro de «Pestañas de la ficha»» y «Repetida».
 * 2. Ids repetidos: si un documento los trae, cada sección recibe el suyo al cargar.
 * 3. La descripción no repite una parte que ya pinta su propio bloque (Envío, Especificaciones).
 * 4. «Etiquetas › Cuáles › Promociones»: la muestra es la promoción real («3 X 2»), nunca «2 X 1».
 */
import { fireEvent, screen } from '@testing-library/react';
import { renderConIdioma as render } from '@/test-utils/renderConIdioma';
import { ListaSecciones } from '../ListaSecciones';
import { PanelSeccionFicha, bloquePestanasQueMuestra } from '../inspector/EditorSeccionesFicha';
import { muestraDePromociones, type FilaPromoMuestra } from '../inspector/muestraPromocion';
import { conIdsSeccionUnicos } from '@/lib/website/v2/vistaEditor';
import {
  bloquesFichaRepetidos,
  descripcionSinPartesConBloque,
  leerOpcionesDescripcion,
  partesConBloquePropio,
  textoEtiquetaPromocion,
} from '@/lib/website/v2/seccionesFicha';
import type { WebsitePageSection } from '@/lib/services/websitePageBuilderService';
import type { DocumentoSitio } from '@/lib/website/contrato/documentoSitio';

jest.mock('@/lib/supabase/config', () => ({ supabase: { from: jest.fn() }, getProjectRef: jest.fn(() => 'test') }));
jest.mock('@/lib/hooks/useOrganization', () => ({ useOrganization: () => ({ organization: { id: 120 } }), getOrganizationId: () => 120, ORGANIZATION_CHANGED_EVENT: 'org-cambio' }));

const sec = (id: string, section_type: string, content: Record<string, unknown> = {}, is_visible = true): WebsitePageSection =>
  ({
    id,
    page_id: 'p',
    organization_id: 120,
    section_type,
    section_variant: 'default',
    content,
    settings: {},
    sort_order: 0,
    is_visible,
    created_at: '',
    updated_at: '',
    branch_id: null,
  }) as WebsitePageSection;

/** La ficha de la org 338 el 2026-12-01 (sin nombres de cliente). */
const ficha = (cambios: Record<string, Partial<WebsitePageSection>> = {}) =>
  [
    sec('gal', 'product_gallery'),
    sec('info', 'product_info'),
    sec('acc', 'product_actions'),
    sec('env', 'product_shipping'),
    sec('ben', 'product_benefits', { items: [{ title: 'Envío rápido' }] }),
    sec('nav', 'product_anchor_nav'),
    sec('d1', 'product_description', { parts: ['descripcion', 'preguntas'], description_style: 'tabla' }),
    sec('d2', 'product_description', { description_style: 'ver_mas' }),
    sec('spe', 'product_specs', { title: 'Características' }),
    sec('res', 'product_reviews'),
    sec('rel', 'related_products'),
  ].map((s) => ({ ...s, ...(cambios[s.id] ?? {}) }));

function lista(secciones: WebsitePageSection[], onAlternarVisible = jest.fn()) {
  render(
    <ListaSecciones
      tituloPagina="Ficha de producto"
      secciones={secciones}
      seleccionada={null}
      zona={null}
      onSeleccionar={jest.fn()}
      onSeleccionarZona={jest.fn()}
      onAlternarVisible={onAlternarVisible}
      onDuplicar={jest.fn()}
      onEliminar={jest.fn()}
      onMover={jest.fn()}
      onAnadir={jest.fn()}
      onEstiloSitio={jest.fn()}
    />,
  );
  return onAlternarVisible;
}

const notas = () => Array.from(document.querySelectorAll('[data-nota-ficha]')).map((n) => n.textContent);

describe('Un bloque de cada cosa en la ficha', () => {
  test('reglas del contrato: la segunda descripción es la repetida; ocultar la primera le pasa el turno', () => {
    expect([...bloquesFichaRepetidos(ficha())]).toEqual(['d2']);
    expect([...bloquesFichaRepetidos(ficha({ d1: { is_visible: false } }))]).toEqual([]);
    expect([...bloquesFichaRepetidos(ficha({ d2: { is_visible: false } }))]).toEqual([]);
    // Beneficios no es de una sola vez.
    expect([...bloquesFichaRepetidos([sec('a', 'product_benefits'), sec('b', 'product_benefits')])]).toEqual([]);
    // La regla del aviso del inspector, por bloque: la repetida no va a ninguna pestaña.
    expect(bloquePestanasQueMuestra(ficha(), 'product_description', 'd1')).toBe('nav');
    expect(bloquePestanasQueMuestra(ficha(), 'product_description', 'd2')).toBeNull();
    expect(bloquePestanasQueMuestra(ficha({ d1: { is_visible: false } }), 'product_description', 'd2')).toBe('nav');
  });

  test('la lista dice dónde sale cada bloque y cada fila conserva su propio ojo', () => {
    const ojo = lista(ficha());
    // Envío, la primera descripción, Características y Reseñas van en las pestañas; la segunda, repetida.
    expect(notas()).toEqual([
      'Se muestra dentro de «Pestañas de la ficha»',
      'Se muestra dentro de «Pestañas de la ficha»',
      'Repetida: la ficha muestra solo la primera',
      'Se muestra dentro de «Pestañas de la ficha»',
      'Se muestra dentro de «Pestañas de la ficha»',
    ]);
    const ojos = screen.getAllByRole('button', { name: /Descripción de Producto/ }).filter((b) => /ocultar/i.test(b.getAttribute('aria-label') ?? ''));
    expect(ojos).toHaveLength(2);
    fireEvent.click(ojos[1]);
    expect(ojo).toHaveBeenLastCalledWith('d2', false);
    fireEvent.click(ojos[0]);
    expect(ojo).toHaveBeenLastCalledWith('d1', false);
  });

  test('sin «Pestañas de la ficha»: solo la nota de la repetida', () => {
    lista(ficha({ nav: { is_visible: false } }));
    expect(notas()).toEqual(['Repetida: la ficha muestra solo la primera']);
  });

  test('ids repetidos: cada sección recibe el suyo al cargar; sin repetidos, el mismo objeto', () => {
    const s = (id: string, tipo: string) => ({ id, tipo, variante: null, version: 1, contenido: {}, diseno: {}, visibilidad: { movil: true, escritorio: true } });
    const doc = {
      paginas: [
        { id: 'p1', slug: 'plantillas/product-detail', tipo: 'product_detail', titulo: 'Ficha', publicada: true, secciones: [s('a', 'product_description'), s('a', 'product_description'), s('b', 'product_specs')] },
      ],
    } as unknown as DocumentoSitio;
    let n = 0;
    const arreglado = conIdsSeccionUnicos(doc, () => `nuevo-${(n += 1)}`);
    expect(arreglado.paginas[0].secciones.map((x) => x.id)).toEqual(['a', 'nuevo-1', 'b']);
    expect(arreglado.paginas[0].secciones[1].tipo).toBe('product_description');
    const limpio = { paginas: [{ ...doc.paginas[0], secciones: [s('a', 'x'), s('b', 'y')] }] } as unknown as DocumentoSitio;
    expect(conIdsSeccionUnicos(limpio)).toBe(limpio);
  });

  test('la descripción no repite las partes que pinta su propio bloque, y el panel lo dice sin quitar el chip', () => {
    expect(partesConBloquePropio(ficha())).toEqual(['especificaciones', 'envio']);
    expect(partesConBloquePropio(ficha({ env: { is_visible: false } }))).toEqual(['especificaciones']);
    const o = descripcionSinPartesConBloque(leerOpcionesDescripcion({ description_style: 'acordeon', open_first: 'envio' }), ['envio']);
    expect(o.partes).toEqual(['descripcion', 'especificaciones']);
    expect(o.abierta).toBe('descripcion');

    render(
      <PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ description_style: 'ver_mas' }} onCambiar={jest.fn()} partesConBloque={['especificaciones', 'envio']} />,
    );
    // Los cuatro chips siguen.
    for (const parte of ['Descripción', 'Especificaciones', 'Envío y devoluciones', 'Preguntas frecuentes']) {
      expect(screen.getByRole('button', { name: parte })).toBeTruthy();
    }
    expect(screen.getByText(/Ya tienen su propio bloque en la ficha, así que la descripción no las repite: Especificaciones, Envío y devoluciones\./)).toBeTruthy();
  });

  test('muestra de «Promociones»: la promoción real de la organización, nunca un 2X1 inventado', () => {
    const fila = (extra: Partial<FilaPromoMuestra>): FilaPromoMuestra => ({
      promotion_type: 'buy_x_get_y', discount_value: 0, buy_quantity: 3, get_quantity: 2, bundle_price: null, min_quantity: null,
      min_purchase_amount: null, priority: 0, start_date: '2026-11-27T05:00:00Z', end_date: null, created_at: '2026-11-27T05:00:00Z', ...extra,
    });
    const ahora = new Date('2026-12-01T12:00:00Z');
    // La org 338: un 3x2 y un 20 %, misma prioridad; gana la más antigua (el 3x2).
    expect(muestraDePromociones([fila({ promotion_type: 'percentage', discount_value: '20.00', buy_quantity: null, get_quantity: null, created_at: '2026-11-28T05:00:00Z' }), fila({})], ahora)).toBe('3 X 2');
    expect(muestraDePromociones([fila({ promotion_type: 'percentage', discount_value: '20.00', priority: 5 }), fila({})], ahora)).toBe('−20 %');
    // Vencida, sin empezar o con compra mínima: no se muestra.
    expect(muestraDePromociones([fila({ end_date: '2026-11-30T00:00:00Z' })], ahora)).toBeNull();
    expect(muestraDePromociones([fila({ start_date: '2026-12-10T00:00:00Z' })], ahora)).toBeNull();
    expect(muestraDePromociones([fila({ min_purchase_amount: 100000 })], ahora)).toBeNull();
    expect(muestraDePromociones([], ahora)).toBeNull();
    // La misma regla de la tienda.
    expect(textoEtiquetaPromocion({ tipo: 'buy_x_get_y', valor: 0, compra: 2, lleva: 1, precioCombo: 0, minCantidad: null }, String)).toBe('2 X 1');
    expect(textoEtiquetaPromocion({ tipo: 'free_shipping', valor: 0, compra: 0, lleva: 0, precioCombo: 0, minCantidad: null }, String)).toBeNull();
  });
});
