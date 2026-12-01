/**
 * @jest-environment jsdom
 *
 * «Descripción de Producto» dentro de «Pestañas de la ficha».
 *
 * Queja del dueño (2026-11-26): «quitaste opciones; yo quería poder personalizar las 4 opciones de
 * las descripciones». Con o sin el bloque de pestañas, el inspector ofrece SIEMPRE los cuatro
 * estilos («Texto con Ver más», «Pestañas», «Acordeón», «Ficha en tabla») y «Partes que se
 * muestran». Con pestañas, el estilo (`tabs_style`) decide cómo se presenta el bloque de
 * información, y las partes SON las pestañas de ese bloque (una sola fuente de verdad: marcar o
 * quitar una parte cambia las pestañas). En «Pestañas de la ficha», «Editar contenido» junto a
 * cada pestaña selecciona el bloque de donde sale. Textos reales (messages/*.json).
 */
import { fireEvent, screen, within } from '@testing-library/react';
import { renderConIdioma as render } from '@/test-utils/renderConIdioma';
import { EnlaceContenidoPestana, PanelSeccionFicha, bloquePestanasQueMuestra, pestanasEfectivas, type SeccionDePagina } from '../EditorSeccionesFicha';

jest.mock('@/lib/supabase/config', () => ({ supabase: { from: jest.fn() }, getProjectRef: jest.fn(() => 'test') }));
jest.mock('@/lib/hooks/useOrganization', () => ({ useOrganization: () => ({ organization: { id: 120 } }), getOrganizationId: () => 120, ORGANIZATION_CHANGED_EVENT: 'org-cambio' }));

const pagina: SeccionDePagina[] = [
  { id: 'nav', section_type: 'product_anchor_nav', is_visible: true, content: {} },
  { id: 'desc', section_type: 'product_description', is_visible: true, content: {} },
  { id: 'specs', section_type: 'product_specs', is_visible: true, content: { title: 'Características' } },
  { id: 'envio', section_type: 'product_shipping', is_visible: true, content: {} },
  { id: 'res', section_type: 'product_reviews', is_visible: true, content: {} },
];
const nav = pagina[0];
const ESTILOS = ['Texto con «Ver más»', 'Pestañas', 'Acordeón', 'Ficha en tabla'];
/** Las tarjetas de «Estilo» (los otros radios son controles segmentados). */
const tarjetas = () => screen.getAllByRole('radio').filter((r) => r.className.includes('flex-col gap-2'));
const tarjeta = (nombre: string) => tarjetas().find((r) => r.textContent?.trim() === nombre)!;

function enPestanas(extra: Record<string, unknown> = {}) {
  return { ir: jest.fn(), items: pestanasEfectivas(pagina, nav), conResenas: true, celular: 'acordeon' as const, cambiarPestanas: jest.fn(), ...extra };
}

describe('bloquePestanasQueMuestra y pestanasEfectivas', () => {
  test('con el bloque de pestañas visible y la descripción en sus pestañas (por defecto, las cuatro)', () => {
    expect(bloquePestanasQueMuestra(pagina, 'product_description')).toBe('nav');
  });
  test('sin bloque de pestañas, oculto o sin la pestaña: null', () => {
    expect(bloquePestanasQueMuestra(pagina.filter((s) => s.id !== 'nav'), 'product_description')).toBeNull();
    expect(bloquePestanasQueMuestra(pagina.map((s) => (s.id === 'nav' ? { ...s, is_visible: false } : s)), 'product_description')).toBeNull();
    const soloResenas = pagina.map((s) => (s.id === 'nav' ? { ...s, content: { items: [{ label: 'Reseñas', target: 'product_reviews' }] } } : s));
    expect(bloquePestanasQueMuestra(soloResenas, 'product_description')).toBeNull();
  });
  test('pestañas sin tocar: las de fábrica con el título propio de cada bloque (como la tienda)', () => {
    expect(pestanasEfectivas(pagina, nav)).toEqual([
      { label: 'Descripción', target: 'product_description' },
      { label: 'Características', target: 'product_specs' },
      { label: 'Envío y devoluciones', target: 'product_shipping' },
      { label: 'Reseñas', target: 'product_reviews' },
    ]);
  });
});

describe('Descripción dentro de las pestañas: las cuatro formas y las partes', () => {
  test('Diseño: aviso corto con enlace y los CUATRO estilos (lo guardado hoy se ve como Pestañas)', () => {
    const datos = enPestanas();
    render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ description_style: 'ver_mas', parts: ['descripcion', 'preguntas'] }} onCambiar={jest.fn()} enPestanas={datos} />);
    expect(screen.getByText(/Va dentro de «Pestañas de la ficha»/)).toBeTruthy();
    expect(screen.queryByText(/no aplican/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ir a «Pestañas de la ficha»' }));
    expect(datos.ir).toHaveBeenCalled();
    expect(tarjetas().map((r) => r.textContent?.trim())).toEqual(ESTILOS);
    // Sin `tabs_style` la tienda pinta pestañas: el inspector marca «Pestañas».
    expect(tarjeta('Pestañas').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Partes que se muestran')).toBeTruthy();
  });

  test('elegir un estilo guarda tabs_style y lo copia en description_style', () => {
    for (const [nombre, valor] of [['Acordeón', 'acordeon'], ['Ficha en tabla', 'tabla'], ['Texto con «Ver más»', 'ver_mas'], ['Pestañas', 'pestanas']] as const) {
      const onCambiar = jest.fn();
      const { unmount } = render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ tabs_style: valor === 'pestanas' ? 'acordeon' : 'pestanas' }} onCambiar={onCambiar} enPestanas={enPestanas()} />);
      fireEvent.click(tarjeta(nombre));
      expect(onCambiar).toHaveBeenLastCalledWith(expect.objectContaining({ tabs_style: valor, description_style: valor }));
      unmount();
    }
  });

  test('«Partes que se muestran» son las pestañas: quitar Especificaciones cambia el bloque de pestañas y copia las partes', () => {
    const onCambiar = jest.fn();
    const datos = enPestanas();
    render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{}} onCambiar={onCambiar} enPestanas={datos} />);
    const grupo = screen.getByRole('group', { name: 'Partes que se muestran' });
    const chips = within(grupo).getAllByRole('button');
    expect(chips.map((c) => c.textContent?.replace('✓', ''))).toEqual(['Descripción', 'Especificaciones', 'Envío y devoluciones', 'Preguntas frecuentes', 'Reseñas']);
    expect(chips.map((c) => c.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'true', 'false', 'true']);
    fireEvent.click(within(grupo).getByRole('button', { name: /Especificaciones/ }));
    expect(datos.cambiarPestanas).toHaveBeenCalledWith({
      items: [
        { label: 'Descripción', target: 'product_description' },
        { label: 'Envío y devoluciones', target: 'product_shipping' },
        { label: 'Reseñas', target: 'product_reviews' },
      ],
    });
    expect(onCambiar).toHaveBeenLastCalledWith(expect.objectContaining({ parts: ['descripcion', 'envio'] }));
  });

  test('marcar Preguntas frecuentes la agrega al final de las pestañas con su título', () => {
    const datos = enPestanas();
    render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ title_faq: 'Dudas' }} onCambiar={jest.fn()} enPestanas={datos} />);
    fireEvent.click(within(screen.getByRole('group', { name: 'Partes que se muestran' })).getByRole('button', { name: /Preguntas frecuentes/ }));
    expect(datos.cambiarPestanas.mock.calls[0][0].items.at(-1)).toEqual({ label: 'Dudas', target: 'product_faq' });
  });

  test('«En celular» con Pestañas cambia el del bloque de pestañas', () => {
    const datos = enPestanas();
    render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ tabs_style: 'pestanas' }} onCambiar={jest.fn()} enPestanas={datos} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Igual que escritorio' }));
    expect(datos.cambiarPestanas).toHaveBeenCalledWith({ mobile_mode: 'pestanas' });
  });

  test('«Líneas antes de Ver más» también con Pestañas y Acordeón (el texto de la descripción); no en Ficha en tabla', () => {
    for (const [valor, sale] of [['pestanas', true], ['acordeon', true], ['ver_mas', true], ['tabla', false]] as const) {
      const { unmount } = render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{ tabs_style: valor }} onCambiar={jest.fn()} enPestanas={enPestanas()} />);
      expect(Boolean(screen.queryByText('Líneas antes de «Ver más»'))).toBe(sale);
      unmount();
    }
  });

  test('Contenido: los títulos vuelven; el de una parte con pestaña es el nombre de la pestaña', () => {
    const datos = enPestanas();
    render(<PanelSeccionFicha tipo="product_description" pestana="contenido" contenido={{}} onCambiar={jest.fn()} enPestanas={datos} />);
    expect(screen.getByText('Títulos')).toBeTruthy();
    const especificaciones = screen.getByLabelText('Especificaciones') as HTMLInputElement;
    expect(especificaciones.value).toBe('Características');
  });

  test('fuera de las pestañas, los cuatro estilos y las partes de siempre', () => {
    const onCambiar = jest.fn();
    render(<PanelSeccionFicha tipo="product_description" pestana="diseno" contenido={{}} onCambiar={onCambiar} />);
    expect(screen.queryByText(/Va dentro de «Pestañas de la ficha»/)).toBeNull();
    expect(tarjetas().map((r) => r.textContent?.trim())).toEqual(ESTILOS);
    fireEvent.click(tarjeta('Acordeón'));
    expect(onCambiar).toHaveBeenLastCalledWith({ description_style: 'acordeon' });
    expect(within(screen.getByRole('group', { name: 'Partes que se muestran' })).getAllByRole('button')).toHaveLength(4);
  });
});

describe('Pestañas de la ficha: «Editar contenido»', () => {
  test('selecciona el bloque de la pestaña; la descripción enlaza además Inventario', () => {
    const onSeleccionar = jest.fn();
    const { rerender } = render(<EnlaceContenidoPestana target="product_shipping" secciones={pagina} onSeleccionar={onSeleccionar} />);
    fireEvent.click(screen.getByRole('button', { name: /Editar contenido/ }));
    expect(onSeleccionar).toHaveBeenCalledWith('envio');
    rerender(<EnlaceContenidoPestana target="product_description" secciones={pagina} onSeleccionar={onSeleccionar} />);
    expect(screen.getByRole('link', { name: 'Texto en Inventario' })).toBeTruthy();
  });

  test('sin el bloque en la página, nada', () => {
    const { container } = render(<EnlaceContenidoPestana target="product_faq" secciones={pagina} onSeleccionar={jest.fn()} />);
    expect(container.querySelector('[data-editar-contenido-pestana]')).toBeNull();
  });
});
