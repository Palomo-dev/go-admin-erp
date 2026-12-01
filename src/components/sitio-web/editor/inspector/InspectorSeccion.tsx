'use client';

/**
 * Inspector derecho de la sección seleccionada (Figma A/05a-05d, figma-estilo/01, D/05-23):
 * nombre, «menu_preview · variante «Pestañas»», Duplicar · Ocultar · Eliminar y las pestañas por
 * intención (A/05m): Diseño (variante y opciones de diseño), Contenido (datos del ERP con
 * enlaces de edición), Estilo (fondo, entrada, tipografía, dispositivos y colores) y Avanzado
 * (los campos de STYLE_FIELDS, con aviso).
 *
 * En una sede, las secciones compartidas con el sitio principal se editan igual: el primer cambio
 * pregunta «¿Cambiar solo en <Sede> o en todas las sedes?» (`PreguntaSede`, desde el hook).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Copy, Eye, EyeOff, ExternalLink, Info, Trash2, TriangleAlert, UtensilsCrossed } from 'lucide-react';
import { cn } from '@/utils/Utils';
import { AvisoTonal, TabBar, clasesBoton, idPanel, idPestana } from '@/components/kit';
import { getSectionDefinition, type ContentFieldDef, type WebsitePageSection } from '@/lib/services/websitePageBuilderService';
import { contenidoTrasEditarBody } from '@/lib/website/legales/documentoLegal';
import type { AvisoFaltanDatos } from '@/lib/services/website/fuentesDatosSecciones';
import { AvisoConAccion } from '@/components/organization/branding/editor/AvisoConAccion';
import type { ThemePalette } from '@/components/organization/branding/editor/fields/types';
import { SectionThumbnail } from '@/components/sitio-web/ui/SectionThumbnail';
import { RAIZ_SITIO_WEB } from '@/components/sitio-web/rutasSitioWeb';
import type { CategoriaInventarioMenu } from '@/components/sitio-web/paginas/tiposPaginas';
import { escribirEstiloSeccion, leerEstiloSeccion, visibilidadDeSeccion, type EstiloSeccion, type Visibilidad } from '@/lib/website/v2/estiloSeccion';
import { miniaturaDeSeccion, nombreDeSeccion, nombreDeVariante } from '../iconosSeccion';
import { useTextosEditor } from '../textos';
import { ControlEspaciado } from './EditorCascaron';
import { anchoEfectivo, cambioAncho } from './espacioUnico';
import { espacioSeccion } from '@/lib/website/espacioSeccion';
import { clavesPropiasTarjeta, esSeccionTarjetaProducto, heredadoTarjetaSeccion, restablecerClaveTarjeta, type EstiloTarjetaProducto } from '@/lib/website/tarjetaProducto';
import { CampoSeccion, campoVisible } from './CampoSeccion';
import { campoLayoutCategorias } from './layoutCategorias';
import { CampoColorIconoCategoria } from './CampoColorIconoCategoria';
import { InspectorBanners } from './InspectorBanners';
import { EditorCamposContacto, EditorCanales, EditorRedes } from './EditoresContacto';
import { EditorPlanesMembresia } from './EditorPlanesMembresia';
import { EditorAccionesFicha } from './EditorAccionesFicha';
import { InterruptorAvisoFicha } from './AvisoContraentregaEditor';
import { EditorEtiquetasFicha } from './EditorEtiquetasFicha';
import { CAMPOS_CUBIERTOS_FICHA, EnlaceContenidoPestana, PanelSeccionFicha, bloquePestanasQueMuestra, esSeccionFichaConPanel, pestanasEfectivas } from './EditorSeccionesFicha';
import { bloquesFichaRepetidos, partesConBloquePropio } from '@/lib/website/v2/seccionesFicha';
import { normalizarPestanasAncla } from '@/lib/website/contrato/seccionesTienda';
import { CLAVES_BARRA_FIJA_EDITOR, EditorBarraFija } from './EditorBarraFija';
import { InspectorTarjetaProducto } from './InspectorTarjetaProducto';
import { InspectorEstilo, type SedeEstilo, type TemaEstiloSeccion } from './InspectorEstilo';
import { PanelCarrusel, PanelPaginacion } from './PanelesListaCarrusel';
import { AjustesAnteriores } from './InspectorEncabezado';
import type { Apariencia } from './estiloUnico';
import { carruselGlobalActivo, carruselDesdeClavesAnteriores, cambioTextoEncabezado, valorTextoEncabezado, aplicarCambioContenido, capaAlSubirPrimeraImagen, campoCubiertoPorEstilo, entradasAnterioresSeccion, campoUnicoPortada, valorUnicoPortada, cambioUnicoPortada } from './espaciadoSeccion';
import { TIPOS_CARRUSEL, TIPOS_PAGINACION, sanitizarCarrusel, sanitizarPaginacion } from '@/lib/website/v2/paginacionCarrusel';

export type PestanaSeccion = 'diseno' | 'contenido' | 'estilo' | 'avanzado';

const GRUPOS: Record<PestanaSeccion, readonly string[]> = {
  diseno: ['layout', 'carousel', 'behavior'],
  contenido: ['content', 'data'],
  estilo: [],
  avanzado: ['style', 'advanced'],
};

export const RUTA_CARTA_SITIO = `${RAIZ_SITIO_WEB}/carta`;

export interface InspectorSeccionProps {
  seccion: WebsitePageSection;
  organizationId?: number;
  enBorrador: boolean;
  onCambiarContenido: (contenido: Record<string, unknown>) => void;
  onCambiarVariante: (variante: string) => void;
  onCambiarEstilo: (estilo: EstiloSeccion | null) => void;
  /** Bloque 4: Estilo escribe ajustes y contenido a la vez (una sola opción por función). */
  onCambiarApariencia?: (a: Apariencia) => void;
  onCambiarVisibilidad: (v: Visibilidad) => void;
  onAlternarVisible: () => void;
  onDuplicar: () => void;
  onEliminar: () => void;
  /** Abrir el constructor de la carta (`menu_full`, orden y destacados). */
  onEditarCarta?: () => void;
  tema: TemaEstiloSeccion;
  paleta?: ThemePalette;
  catalogoFuentes: readonly string[];
  categorias: { lista: readonly CategoriaInventarioMenu[]; cargando: boolean; recargar?: () => void | Promise<void> };
  aviso?: AvisoFaltanDatos | null;
  /** Edición de una sede V2. */
  sede?: {
    nombre: string;
    estilo: SedeEstilo | null;
  } | null;
  pestanaInicial?: PestanaSeccion;
  className?: string;
  /** Primera sección visible y ajustes del sitio: para mostrar el espacio real de la sección. */
  entornoEspacio?: { primera: boolean; ajustesSitio: Record<string, unknown> | null };
  /** `product_card_style` del sitio, para mostrarlo cuando la sección no lo reemplaza. */
  estiloTarjetaSitio?: unknown;
  /** Carrusel global del tema (`documento.tema.carrusel`). */
  carruselSitio?: unknown;
  /** Copia el estilo de esta tarjeta a las demás secciones de productos de la página. */
  onAplicarTarjeta?: (estilo: EstiloTarjetaProducto) => void;
  /** Abre Estilo del sitio › Tarjeta de producto (enlace del panel «Etiquetas» de la ficha). */
  onAbrirEstiloTarjeta?: () => void;
  /**
   * Cambia ajustes del sitio (el `cambiarAjustes` del editor). Lo usa el interruptor «Aviso de
   * contraentrega» de la ficha, que escribe `header_carrito.avisoContraentrega.ficha` (el mismo
   * dato de Encabezado › Carrito). Sin él, el interruptor no sale.
   */
  onCambiarAjustes?: (cambio: Record<string, unknown>) => void;
  /**
   * Secciones de la página y selección de otra: enlaces entre «Pestañas de la ficha» y los bloques
   * que muestra (Descripción, Especificaciones, Envío y devoluciones, Reseñas).
   */
  seccionesPagina?: readonly WebsitePageSection[];
  onSeleccionarSeccion?: (id: string) => void;
  /**
   * Cambia el contenido de OTRA sección de la página: la descripción dentro de «Pestañas de la
   * ficha» cambia las pestañas de ese bloque (partes, orden, nombres y celular: una sola fuente).
   */
  onCambiarContenidoDe?: (id: string, contenido: Record<string, unknown>) => void;
}

export function InspectorSeccion(p: InspectorSeccionProps) {
  const t = useTextosEditor();
  // Sin pestaña elegida: «Diseño», salvo que esté vacía (bloques de la ficha de producto,
  // beneficios, relacionados…): entonces «Contenido», donde están sus opciones.
  const [pestanaElegida, setPestana] = useState<PestanaSeccion | null>(p.pestanaInicial ?? null);
  const s = p.seccion;
  const definicion = getSectionDefinition(s.section_type);
  const nombre = nombreDeSeccion(s.section_type);
  const variante = nombreDeVariante(s.section_type, s.section_variant);
  const contenido = (s.content ?? {}) as Record<string, unknown>;
  const onCambiarContenido = (siguiente: Record<string, unknown>) =>
    p.onCambiarContenido(capaAlSubirPrimeraImagen(s.section_type, s.section_variant, contenido, siguiente));
  const estilo = useMemo(() => leerEstiloSeccion(s.settings), [s.settings]);
  const visibilidad = useMemo(() => visibilidadDeSeccion(s), [s]);
  const idTabs = `inspector-seccion-${s.id}`;
  // Relleno y margen que la tienda aplica hoy (mismo cálculo que SectionWrapperBase).
  const primera = p.entornoEspacio?.primera;
  const ajustesSitio = p.entornoEspacio?.ajustesSitio ?? null;
  // Origen de reseñas de la tienda si los ajustes del editor traen la columna (puede ser null);
  // si no la traen, el panel de Reseñas lo pide (OrigenResenasEditor).
  const origenTiendaResenas = ajustesSitio && 'reviews_default_source' in ajustesSitio ? ajustesSitio.reviews_default_source : undefined;
  // Descripción dentro de «Pestañas de la ficha»: aviso con enlace a ese bloque.
  const seleccionar = p.onSeleccionarSeccion;
  const idPestanas = s.section_type === 'product_description' ? bloquePestanasQueMuestra(p.seccionesPagina, s.section_type, s.id) : null;
  // Un segundo bloque del mismo tipo (otra «Descripción de Producto»): la tienda pinta solo el primero.
  const repetida = useMemo(() => bloquesFichaRepetidos(p.seccionesPagina).has(s.id), [p.seccionesPagina, s.id]);
  const partesConBloque = useMemo(() => partesConBloquePropio(p.seccionesPagina), [p.seccionesPagina]);
  const navPestanas = idPestanas ? p.seccionesPagina?.find((x) => x.id === idPestanas) ?? null : null;
  const cambiarDe = p.onCambiarContenidoDe;
  const enPestanas = idPestanas
    ? {
        ir: seleccionar ? () => seleccionar(idPestanas) : undefined,
        items: navPestanas && p.seccionesPagina ? pestanasEfectivas(p.seccionesPagina, navPestanas) : undefined,
        conResenas: (p.seccionesPagina ?? []).some((x) => x.section_type === 'product_reviews' && x.is_visible !== false),
        celular: normalizarPestanasAncla((navPestanas?.content ?? {}) as Record<string, unknown>).celular,
        cambiarPestanas: navPestanas && cambiarDe
          ? (cambio: Record<string, unknown>) => cambiarDe(navPestanas.id, { ...((navPestanas.content ?? {}) as Record<string, unknown>), ...cambio })
          : undefined,
      }
    : null;
  // «Pestañas de la ficha»: «Editar contenido» junto a cada pestaña.
  const secciones = p.seccionesPagina;
  const pieItemPestana =
    s.section_type === 'product_anchor_nav' && secciones && seleccionar
      ? (e: Record<string, unknown>) => <EnlaceContenidoPestana target={e.target} secciones={secciones} onSeleccionar={seleccionar} />
      : undefined;
  const espacio = useMemo(
    () => espacioSeccion(s.content ?? {}, { tipo: s.section_type, variante: s.section_variant, primera, ajustesSitio, espaciado: estilo.espaciado ?? null }),
    [s.content, s.section_type, s.section_variant, primera, ajustesSitio, estilo.espaciado],
  );

  const boletin = (definicion?.contentFields ?? []).some((c) => c.type === 'newsletter');
  const campos = (pest: PestanaSeccion): ContentFieldDef[] =>
    (definicion?.contentFields ?? []).filter((c) => {
      // El inspector del boletín ya escribe título, botón e imagen. Esos campos siguen
      // declarados porque el sitio público los pinta, pero no se muestran dos veces.
      if (boletin && c.type !== 'newsletter') return false;
      if (!GRUPOS[pest].includes(c.group ?? 'content')) return false;
      // Espaciado y ancho: una sola opción, en Estilo (Figma v2). Lo guardado sale en «Ajustes de versiones anteriores».
      if (campoCubiertoPorEstilo(c, s.section_type)) return false;
      // PAGINA-01: «Mostrar paginación» se pinta una vez, dentro del panel de paginación.
      if (c.key === 'show_pagination' && (TIPOS_PAGINACION as readonly string[]).includes(s.section_type)) return false;
      // «Barra fija en el celular» se pinta dentro de «Barra fija al bajar» (EditorBarraFija, Figma 2859:71538).
      if (s.section_type === 'product_actions' && CLAVES_BARRA_FIJA_EDITOR.includes(c.key)) return false;
      // Beneficios, reseñas, relacionados y descripción: su panel ya pinta estos campos (Figma 2983:72501).
      if (esSeccionFichaConPanel(s.section_type) && CAMPOS_CUBIERTOS_FICHA[s.section_type].includes(c.key)) return false;
      if (!campoVisible(c, contenido, s.section_variant)) return false;
      if (!campoLayoutCategorias(c, contenido, s.section_type)) return false;
      // Ítems manuales: se esconden si la sección ya toma sus datos del ERP y no tiene ítems (A/05b).
      if (c.type === 'repeater' && c.key === 'items') {
        const conErp = definicion?.contentFields.some((x) => x.type === 'entity' && x.entity === 'category');
        const items = contenido.items;
        if (conErp && (!Array.isArray(items) || items.length === 0)) return false;
      }
      return true;
    }).map((c) => campoLayoutCategorias(c, contenido, s.section_type) ?? c);

  const disenoVacio =
    !esSeccionFichaConPanel(s.section_type) &&
    !(definicion && definicion.variants.length > 1) &&
    !esSeccionTarjetaProducto(s.section_type) &&
    s.section_type !== 'promo_banners' &&
    !(TIPOS_PAGINACION as readonly string[]).includes(s.section_type) &&
    !(TIPOS_CARRUSEL as readonly string[]).includes(s.section_type) &&
    campos('diseno').length === 0;
  const pestana: PestanaSeccion = pestanaElegida ?? (disenoVacio && campos('contenido').length > 0 ? 'contenido' : 'diseno');

  const pintarCampo = (c: ContentFieldDef) => {
    // Contacto v2 (Figma 3108:85760, 3108:86969, 3112:87143): editores propios que escriben su clave.
    if (c.type === 'contact_fields') {
      return <EditorCamposContacto key={c.key} valor={contenido[c.key]} onCambiar={(v) => onCambiarContenido({ ...contenido, [c.key]: v })} />;
    }
    if (c.type === 'contact_channels') {
      return <EditorCanales key={c.key} valor={contenido[c.key]} ajustes={ajustesSitio} onCambiar={(v) => onCambiarContenido({ ...contenido, [c.key]: v })} />;
    }
    if (c.type === 'social_networks') {
      return <EditorRedes key={c.key} valor={contenido[c.key]} ajustes={ajustesSitio} onCambiar={(v) => onCambiarContenido({ ...contenido, [c.key]: v })} />;
    }
    // Planes de membresía (Figma «16 Sitio web» E2): orden, ojo y «Popular» de los planes reales.
    if (c.type === 'membership_plans') {
      return <EditorPlanesMembresia key={c.key} organizationId={p.organizationId} contenido={contenido} onCambiarContenido={onCambiarContenido} />;
    }
    if (c.type === 'carta') {
      return (
        <div key={c.key} className="flex flex-col gap-2 rounded-lg border border-line p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-fg">
            <UtensilsCrossed aria-hidden="true" className="size-4 text-fg-secondary" strokeWidth={1.5} />
            {c.label}
          </p>
          <p className="text-[13px] leading-[18px] text-fg-secondary">{t('contenido.cartaAyuda')}</p>
          <div className="flex flex-wrap gap-2">
            {p.onEditarCarta && (
              <button type="button" onClick={p.onEditarCarta} className={clasesBoton({ variante: 'secundario', tamano: 'sm' })}>
                {t('contenido.editarCartaAqui')}
              </button>
            )}
            <Link href={RUTA_CARTA_SITIO} target="_blank" rel="noopener noreferrer" className={clasesBoton({ variante: 'fantasma', tamano: 'sm' })}>
              <ExternalLink aria-hidden="true" className="size-4" strokeWidth={1.5} />
              {t('contenido.editarEnCarta')}
            </Link>
          </div>
        </div>
      );
    }
    // Colores con chips + color propio: «Color del ícono» de categorías ('category' | 'primary' |
    // 'secondary' | '#hex') y «Color del separador» de la franja («Del texto» borra la clave).
    const campoColor =
      s.section_type === 'categories_grid' && c.key === 'icon_color'
        ? { vacio: 'category' }
        : s.section_type === 'marquee' && c.key === 'separator_color'
          ? { vacio: 'inherit' }
          : null;
    if (campoColor) {
      return (
        <CampoColorIconoCategoria
          key={c.key}
          campo={c}
          valor={contenido[c.key]}
          vacio={campoColor.vacio}
          colorInicial={p.paleta?.primary ?? '#111827'}
          fondo={p.tema.colores.fondo ?? undefined}
          onCambiar={(v) => {
            const siguiente: Record<string, unknown> = { ...contenido };
            if (v === null) delete siguiente[c.key];
            else siguiente[c.key] = v;
            onCambiarContenido(siguiente);
          }}
        />
      );
    }
    if (campoUnicoPortada(s.section_type, s.section_variant, c.key)) {
      const clave = c.key as 'radius' | 'shadow';
      return (
        <CampoSeccion
          key={c.key}
          campo={c}
          valor={valorUnicoPortada(contenido, clave)}
          contenido={contenido}
          onCambiar={(v) => onCambiarContenido(cambioUnicoPortada(contenido, clave, v))}
          onCambiarContenido={onCambiarContenido}
          organizationId={p.organizationId}
          paleta={p.paleta}
          fondo={p.tema.colores.fondo ?? null}
          fuentes={p.tema.fuentes}
          categorias={p.categorias}
        />
      );
    }
    return (
      <CampoSeccion
        key={c.key}
        campo={c}
        valor={c.key === 'body' ? (contenido.body ?? contenido.content) : valorTextoEncabezado(contenido, c.key, s.section_type)}
        contenido={contenido}
        onCambiar={(v) => {
          const siguiente: Record<string, unknown> =
            c.key === 'body' ? contenidoTrasEditarBody(contenido, String(v ?? ''), new Date().toISOString()) : cambioTextoEncabezado(contenido, c.key, v, s.section_type);
          // Exclusión mutua de categories_grid (como en el editor anterior).
          if (c.key === 'show_icon' && v === true) siguiente.show_image = false;
          if (c.key === 'show_image' && v === true) siguiente.show_icon = false;
          onCambiarContenido(siguiente);
        }}
        onCambiarContenido={onCambiarContenido}
        organizationId={p.organizationId}
        paleta={p.paleta}
        fondo={p.tema.colores.fondo ?? null}
        fuentes={p.tema.fuentes}
        categorias={p.categorias}
        espacio={espacio}
        pieElementoRepetidor={c.key === 'items' ? pieItemPestana : undefined}
      />
    );
  };

  /** Campos con el título de su bloque («TEXTOS», «PAGO»…) cuando el bloque cambia (lámina 17). */
  const pintarConBloques = (lista: readonly ContentFieldDef[]) => {
    let bloque: string | undefined;
    // Dos campos `half` seguidos del mismo bloque van en una fila: el segundo lo pinta el primero.
    let enFila = -1;
    return lista.flatMap((c, i) => {
      if (i === enFila) return [];
      const nodos = [];
      // Tras los bloques propios de la sección, los campos comunes (ancho, espaciado) van aparte.
      const titulo = c.section ?? (bloque ? t('inspector.masOpciones') : undefined);
      if (titulo && c.section !== bloque) {
        nodos.push(
          <h3 key={`bloque-${titulo}`} className="-mb-1 pt-1 text-xs font-semibold uppercase leading-4 tracking-wide text-fg-secondary">
            {titulo}
          </h3>,
        );
      }
      bloque = c.section;
      const siguiente = lista[i + 1];
      if (c.half && siguiente?.half && siguiente.section === c.section) {
        enFila = i + 1;
        nodos.push(
          <div key={`fila-${c.key}`} className="grid grid-cols-2 gap-3">
            {pintarCampo(c)}
            {pintarCampo(siguiente)}
          </div>,
        );
      } else {
        nodos.push(pintarCampo(c));
      }
      return nodos;
    });
  };

  const avisoBorrador = (
    <AvisoTonal
      tono="informacion"
      compacto
      titulo={p.enBorrador ? t('inspector.borradorTitulo') : t('inspector.legacyTitulo')}
      descripcion={p.enBorrador ? t('inspector.borradorDescripcion') : t('inspector.legacyDescripcion')}
    />
  );

  return (
    <aside aria-label={t('inspector.etiqueta', { nombre })} className={cn('flex min-h-0 flex-col bg-surface', p.className)}>
      <div className="flex items-start gap-2 px-4 pt-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold leading-6 text-fg">
            {p.sede ? t('inspector.tituloSede', { nombre, sede: p.sede.nombre }) : nombre}
          </h2>
          <p className="truncate text-[13px] leading-[18px] text-fg-secondary">
            {t('inspector.tipoVariante', { tipo: s.section_type, variante })}
          </p>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" onClick={p.onDuplicar} aria-label={t('inspector.duplicar')} title={t('inspector.duplicarAtajo')} className={cn(clasesBoton({ variante: 'fantasma', tamano: 'sm' }), 'w-8 px-0')}>
            <Copy aria-hidden="true" className="size-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            onClick={p.onAlternarVisible}
            aria-label={s.is_visible ? t('inspector.ocultar') : t('inspector.mostrar')}
            aria-pressed={!s.is_visible}
            className={cn(clasesBoton({ variante: 'fantasma', tamano: 'sm' }), 'w-8 px-0')}
          >
            {s.is_visible ? <EyeOff aria-hidden="true" className="size-4" strokeWidth={1.5} /> : <Eye aria-hidden="true" className="size-4" strokeWidth={1.5} />}
          </button>
          <button type="button" onClick={p.onEliminar} aria-label={t('inspector.eliminar')} title={t('inspector.eliminarAtajo')} className={cn(clasesBoton({ variante: 'fantasma', tamano: 'sm' }), 'w-8 px-0')}>
            <Trash2 aria-hidden="true" className="size-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>

      <TabBar
        id={idTabs}
        etiqueta={t('inspector.pestanas')}
        pestanas={[
          { valor: 'diseno', etiqueta: t('inspector.diseno') },
          { valor: 'contenido', etiqueta: t('inspector.contenido') },
          { valor: 'estilo', etiqueta: t('inspector.estilo') },
          { valor: 'avanzado', etiqueta: t('inspector.avanzado') },
        ]}
        valor={pestana}
        onValorChange={setPestana}
        className="mt-2 px-2"
      />

      <div role="tabpanel" id={idPanel(idTabs, pestana)} aria-labelledby={idPestana(idTabs, pestana)} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        {p.aviso && pestana !== 'estilo' && <AvisoConAccion titulo={p.aviso.titulo} detalle={p.aviso.detalleLienzo} accion={p.aviso.accion} />}
        {repetida && (
          <AvisoTonal
            tono="advertencia"
            compacto
            icono={TriangleAlert}
            titulo={t('inspector.repetidaTitulo', { nombre })}
            descripcion={t('inspector.repetidaDescripcion')}
          />
        )}

        {pestana === 'diseno' && (
          <>
            {definicion && definicion.variants.length > 1 && (
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-semibold leading-[18px] text-fg">{t('inspector.variante')}</h3>
                </div>
                <div role="group" aria-label={t('inspector.variante')} className="grid grid-cols-2 gap-3">
                  {definicion.variants.map((v) => (
                    <SectionThumbnail
                      key={v.id}
                      tipo={miniaturaDeSeccion(s.section_type, v.id)}
                      etiqueta={v.label}
                      seleccionada={s.section_variant === v.id}
                      onSeleccionar={() => p.onCambiarVariante(v.id)}
                    />
                  ))}
                </div>
              </div>
            )}
            {esSeccionTarjetaProducto(s.section_type) && (
              <InspectorTarjetaProducto
                guardado={contenido.product_card_style}
                heredado={heredadoTarjetaSeccion(contenido, p.estiloTarjetaSitio, s.section_type, s.section_variant)}
                onCambiar={(estilo) => onCambiarContenido({ ...contenido, product_card_style: estilo })}
                onQuitar={() => {
                  const siguiente = { ...contenido };
                  delete siguiente.product_card_style;
                  onCambiarContenido(siguiente);
                }}
                onAplicarTodas={p.onAplicarTarjeta}
                propias={clavesPropiasTarjeta(contenido)}
                onRestablecer={(clave) => onCambiarContenido(restablecerClaveTarjeta(contenido, clave))}
              />
            )}
            {s.section_type === 'promo_banners' && (
              <InspectorBanners contenido={contenido} onCambiar={onCambiarContenido} />
            )}
            {/* Beneficios, reseñas, relacionados y descripción de la ficha (Figma 2983:72501). */}
            {esSeccionFichaConPanel(s.section_type) && (
              <PanelSeccionFicha tipo={s.section_type} pestana="diseno" contenido={contenido} onCambiar={onCambiarContenido} origenTiendaResenas={origenTiendaResenas} enPestanas={enPestanas} partesConBloque={partesConBloque} />
            )}
            {pintarConBloques(campos('diseno'))}
            {/* Aviso de contraentrega debajo del precio, junto a «Mostrar countdown» (Figma 3099:83909). */}
            {s.section_type === 'product_info' && p.onCambiarAjustes && (
              <InterruptorAvisoFicha ajustes={ajustesSitio ?? {}} cambiar={p.onCambiarAjustes} enBorrador={p.enBorrador} />
            )}
            {(TIPOS_PAGINACION as readonly string[]).includes(s.section_type) && (
              <PanelPaginacion
                valor={sanitizarPaginacion(contenido.paginacion)}
                usarGlobal={sanitizarPaginacion(contenido.paginacion)?.usar_global !== false}
                onUsarGlobal={(v) => {
                  if (v) {
                    const siguiente = { ...contenido };
                    delete siguiente.paginacion;
                    onCambiarContenido(siguiente);
                  } else {
                    onCambiarContenido({ ...contenido, paginacion: { usar_global: false } });
                  }
                }}
                onCambiar={(val) => onCambiarContenido({ ...contenido, paginacion: { usar_global: false, ...val } })}
                color="#111827"
                mostrar={definicion?.contentFields.some((c) => c.key === 'show_pagination')
                  ? { valor: contenido.show_pagination !== false, onCambiar: (b) => onCambiarContenido({ ...contenido, show_pagination: b }) }
                  : undefined}
              />
            )}
            {(TIPOS_CARRUSEL as readonly string[]).includes(s.section_type) && (
              <PanelCarrusel
                valor={sanitizarCarrusel(contenido.carrusel)}
                usarGlobal={sanitizarCarrusel(contenido.carrusel)?.usar_global !== false}
                onUsarGlobal={(v) => {
                  if (v) {
                    const siguiente = { ...contenido };
                    delete siguiente.carrusel;
                    onCambiarContenido(siguiente);
                  } else {
                    // Arranca con lo que la sección ya tenía (claves anteriores), para que se vea igual.
                    onCambiarContenido({ ...contenido, carrusel: { usar_global: false, ...(carruselGlobalActivo(p.carruselSitio) ? {} : carruselDesdeClavesAnteriores(contenido, s.section_type)) } });
                  }
                }}
                onCambiar={(val) => onCambiarContenido({ ...contenido, carrusel: { usar_global: false, ...val } })}
              />
            )}
            {avisoBorrador}
          </>
        )}

        {/* Acciones de compra de la ficha: distribución y botones (Figma 2779:65038). */}
        {pestana === 'contenido' && s.section_type === 'product_actions' && (
          <EditorAccionesFicha contenido={contenido} onCambiar={onCambiarContenido} numeroWhatsapp={ajustesSitio?.whatsapp_number} />
        )}
        {pestana === 'contenido' && esSeccionFichaConPanel(s.section_type) && (
          <PanelSeccionFicha tipo={s.section_type} pestana="contenido" contenido={contenido} onCambiar={onCambiarContenido} origenTiendaResenas={origenTiendaResenas} enPestanas={enPestanas} partesConBloque={partesConBloque} />
        )}
        {pestana === 'contenido' &&
          (campos('contenido').length === 0 ? (
            esSeccionFichaConPanel(s.section_type) ? null :
            <p className="text-[13px] leading-[18px] text-fg-secondary">{t('inspector.sinContenido')}</p>
          ) : (
            pintarConBloques(campos('contenido'))
          ))}
        {/* Etiquetas de la tarjeta en la ficha: sobre la foto, junto al título o ambas (Figma 3040:78682). */}
        {pestana === 'contenido' && s.section_type === 'product_info' && (
          <EditorEtiquetasFicha
            contenido={contenido}
            onCambiar={onCambiarContenido}
            estiloTarjetaSitio={p.estiloTarjetaSitio}
            colorPrimario={p.paleta?.primary}
            onAbrirEstiloTarjeta={p.onAbrirEstiloTarjeta}
          />
        )}
        {/* Barra fija al bajar, celular y computador (Figma 2836:69391, propuesta 9). */}
        {pestana === 'contenido' && s.section_type === 'product_actions' && (
          <EditorBarraFija contenido={contenido} onCambiar={onCambiarContenido} />
        )}

        {pestana === 'estilo' && esSeccionFichaConPanel(s.section_type) && (
          <PanelSeccionFicha tipo={s.section_type} pestana="estilo" contenido={contenido} onCambiar={onCambiarContenido} origenTiendaResenas={origenTiendaResenas} enPestanas={enPestanas} partesConBloque={partesConBloque} />
        )}
        {pestana === 'estilo' && (
          <InspectorEstilo
            estilo={estilo}
            visibilidad={visibilidad}
            onCambiarEstilo={p.onCambiarEstilo}
            onCambiarVisibilidad={p.onCambiarVisibilidad}
            tema={p.tema}
            catalogoFuentes={p.catalogoFuentes}
            sede={p.sede?.estilo ?? null}
            controlEspaciado={
              <ControlEspaciado
                valor={contenido.section_background}
                espacio={espacio}
                etiquetasAtajo={{ compacto: t('estilo.espaciado.compacto'), normal: t('estilo.espaciado.normal'), amplio: t('estilo.espaciado.amplio') }}
                onCambiar={(v) => {
                  const siguiente: Record<string, unknown> = { ...contenido, section_background: v };
                  if (v == null) delete siguiente.section_background;
                  onCambiarContenido(siguiente);
                }}
              />
            }
            ancho={
              p.sede
                ? null
                : {
                    valor: anchoEfectivo(contenido, estilo.ancho, s.section_type, s.section_variant),
                    cambiar: (a) => {
                      const r = cambioAncho(contenido, estilo, a, s.section_type, s.section_variant);
                      if (r.estilo === estilo) return;
                      if (r.contenido === contenido || !p.onCambiarApariencia) {
                        p.onCambiarEstilo(r.estilo);
                        if (r.contenido !== contenido) onCambiarContenido(r.contenido);
                      } else {
                        p.onCambiarApariencia({ settings: escribirEstiloSeccion(s.settings, r.estilo), contenido: r.contenido });
                      }
                    },
                  }
            }
            encabezado={{
              apariencia: { settings: (s.settings ?? {}) as Record<string, unknown>, contenido },
              aplicar: (a) => onCambiarContenido(a.contenido),
            }}
            unico={
              p.onCambiarApariencia && !p.sede
                ? {
                    apariencia: { settings: (s.settings ?? {}) as Record<string, unknown>, contenido },
                    aplicar: p.onCambiarApariencia,
                    campoImagen: (valor, onCambiar) => (
                      <CampoSeccion
                        campo={{ key: 'bg_image', label: t('estilo.fondoImagen'), type: 'image', group: 'style' }}
                        valor={valor}
                        contenido={contenido}
                        onCambiar={(v) => onCambiar(typeof v === 'string' && v ? v : undefined)}
                        onCambiarContenido={onCambiarContenido}
                        organizationId={p.organizationId}
                        paleta={p.paleta}
                        categorias={p.categorias}
                      />
                    ),
                  }
                : null
            }
          />
        )}
        {pestana === 'estilo' && (
          <AjustesAnteriores
            ajustes={contenido}
            entradas={entradasAnterioresSeccion(contenido, s.section_type)}
            cambiar={(c) => onCambiarContenido(aplicarCambioContenido(contenido, c))}
          />
        )}

        {pestana === 'avanzado' && (
          <>
            <AvisoTonal tono="advertencia" icono={TriangleAlert} titulo={t('avanzado.titulo')} descripcion={t('avanzado.descripcion')} />
            {pintarConBloques(campos('avanzado'))}
            <p className="flex items-start gap-1.5 text-xs leading-4 text-fg-secondary">
              <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} />
              {t('avanzado.precedencia')}
            </p>
          </>
        )}
      </div>
    </aside>
  );
}
