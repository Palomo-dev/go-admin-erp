'use client';

/**
 * Coropleta en SVG (Figma 464:237485, «Visitantes por país» / «Colombia»).
 * Presentacional: recibe los trazos ya proyectados y los valores por código.
 *
 * Accesibilidad:
 *  - El mapa es UNA parada de tabulación (tabindex itinerante): con las flechas
 *    se recorren todas las regiones (primero las que tienen visitas, de más a
 *    menos), Inicio/Fin van a los extremos, Enter/Espacio elige.
 *  - Cada región lleva `aria-label` con nombre, visitantes y % del total; el
 *    tooltip visual aparece igual al pasar el ratón o al enfocar con teclado.
 *  - Sin visitas: gris claro, `aria-disabled`. La tabla vecina tiene los mismos
 *    datos (alternativa no gráfica).
 */
import { useId, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { PASOS_ESCALA, pasoEscala, rellenoPaso, type ValorRegion } from '@/lib/analiticaWeb/mapa';
import { useTextosSeoAnalitica } from '@/components/sitio-web/seoanalitica/textos';
import type { FormaDibujada, Recuadro } from './proyeccion';

/**
 * Punto por ciudad ya proyectado (Figma 16 Sitio web › 3336:98648 y «en vivo como
 * radar» 3360:100316): azul suave «en el periodo» y verde con onda de radar «ahora».
 * Los del periodo son decorativos; los «ahora» se pueden apuntar (mouse, toque o
 * teclado) y muestran dónde y cuántas personas hay en vivo.
 */
export interface PuntoDibujado {
  clave: string;
  /** Ciudad del catálogo (para el tooltip del punto en vivo). */
  nombre?: string;
  /** País ISO-2 de la ciudad. */
  pais?: string;
  x: number;
  y: number;
  r: number;
  /** Personas ahora (últimos 5 minutos). */
  ahora: number;
  /** ¿Tuvo visitantes en el periodo? */
  periodo: boolean;
}

export interface MapaCoropleticoProps {
  formas: FormaDibujada[];
  ancho: number;
  alto: number;
  valores: Map<string, ValorRegion>;
  /** Nombre visible de una región (p. ej. país traducido con Intl.DisplayNames). */
  nombreDe?: (forma: FormaDibujada) => string;
  seleccionado?: string | null;
  onElegir?: (codigo: string) => void;
  /** Nombre accesible del mapa. */
  etiqueta: string;
  recuadro?: Recuadro | null;
  testId?: string;
  /** Puntos por ciudad; sin ellos (o vacíos) el mapa es la coropleta de siempre. */
  puntos?: PuntoDibujado[];
  /** Mapa del mundo: el tooltip del punto dice «Ciudad, País». */
  puntosConPais?: boolean;
}

interface TooltipPunto {
  clave: string;
  x: number;
  y: number;
  titulo: string;
  ahora: number;
}

interface Tooltip {
  codigo: string;
  x: number;
  y: number;
}

export function MapaCoropletico({ formas, ancho, alto, valores, nombreDe, seleccionado = null, onElegir, etiqueta, recuadro, testId, puntos, puntosConPais = false }: MapaCoropleticoProps) {
  const t = useTranslations('analiticaWeb.geo.mapa');
  const locale = useLocale();
  const nf = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const pf = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }), [locale]);
  const idAyuda = useId();
  const svgRef = useRef<SVGSVGElement>(null);

  const max = useMemo(() => {
    let m = 0;
    valores.forEach((v) => {
      if (v.visitantes > m) m = v.visitantes;
    });
    return m;
  }, [valores]);

  const nombre = (f: FormaDibujada) => (nombreDe ? nombreDe(f) : f.nombre);

  // Orden del recorrido con teclado: con visitas (de más a menos), luego el resto por nombre.
  const orden = useMemo(() => {
    const conCodigo = formas.filter((f): f is FormaDibujada & { codigo: string } => f.codigo !== null);
    const vistos = new Set<string>();
    const unicos = conCodigo.filter((f) => (vistos.has(f.codigo) ? false : (vistos.add(f.codigo), true)));
    return unicos
      .map((f) => ({ codigo: f.codigo, v: valores.get(f.codigo)?.visitantes ?? 0, n: nombreDe ? nombreDe(f) : f.nombre }))
      .sort((a, b) => b.v - a.v || a.n.localeCompare(b.n, locale))
      .map((x) => x.codigo);
  }, [formas, valores, nombreDe, locale]);

  const [activo, setActivo] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);
  const [tooltipPunto, setTooltipPunto] = useState<TooltipPunto | null>(null);
  const nombresPais = useMemo(() => {
    try {
      return new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      return null;
    }
  }, [locale]);
  const tituloPunto = (p: PuntoDibujado): string => {
    const ciudad = p.nombre ?? '';
    if (!puntosConPais || !p.pais) return ciudad;
    const pais = nombresPais?.of(p.pais) ?? p.pais;
    return ciudad ? `${ciudad}, ${pais}` : pais;
  };
  const mostrarPunto = (p: PuntoDibujado) => {
    setTooltip(null);
    setTooltipPunto({ clave: p.clave, x: p.x, y: p.y, titulo: tituloPunto(p), ahora: p.ahora });
  };
  const enfocable = activo && orden.includes(activo) ? activo : seleccionado && orden.includes(seleccionado) ? seleccionado : orden[0] ?? null;

  const etiquetaRegion = (f: FormaDibujada): string => {
    const v = f.codigo ? valores.get(f.codigo) : undefined;
    if (!v || v.visitantes <= 0) return t('regionSinVisitas', { nombre: nombre(f) });
    return t('region', { nombre: nombre(f), n: v.visitantes, v: nf.format(v.visitantes), pct: pf.format(v.pct) });
  };

  const enfocar = (codigo: string) => {
    setActivo(codigo);
    const el = svgRef.current?.querySelector<SVGPathElement>(`[data-codigo="${codigo}"]`);
    el?.focus();
  };

  const alTeclado = (e: React.KeyboardEvent<SVGPathElement>, codigo: string) => {
    const i = orden.indexOf(codigo);
    let destino: string | undefined;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        destino = orden[(i + 1) % orden.length];
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        destino = orden[(i - 1 + orden.length) % orden.length];
        break;
      case 'Home':
        destino = orden[0];
        break;
      case 'End':
        destino = orden[orden.length - 1];
        break;
      case 'Enter':
      case ' ': {
        e.preventDefault();
        if (onElegir && (valores.get(codigo)?.visitantes ?? 0) > 0) onElegir(codigo);
        return;
      }
      case 'Escape':
        setTooltip(null);
        return;
      default:
        return;
    }
    e.preventDefault();
    if (destino) enfocar(destino);
  };

  const alMoverRaton = (e: React.MouseEvent<SVGPathElement>, codigo: string) => {
    const svg = svgRef.current;
    const caja = svg?.getBoundingClientRect();
    if (!caja || caja.width === 0) return;
    setTooltip({ codigo, x: ((e.clientX - caja.left) / caja.width) * ancho, y: ((e.clientY - caja.top) / caja.height) * alto });
  };

  const formaTooltip = tooltip ? formas.find((f) => f.codigo === tooltip.codigo) : undefined;
  const valorTooltip = tooltip ? valores.get(tooltip.codigo) : undefined;

  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <div className="relative">
        <p id={idAyuda} className="sr-only">
          {t('ayudaTeclado')}
        </p>
        <svg
          ref={svgRef}
          viewBox={`0 0 ${ancho} ${alto}`}
          role="group"
          aria-label={etiqueta}
          aria-describedby={idAyuda}
          className="block h-auto w-full"
          onMouseLeave={() => {
            setTooltip(null);
            setTooltipPunto(null);
          }}
        >
          {recuadro && (
            <rect
              x={recuadro.x}
              y={recuadro.y}
              width={recuadro.ancho}
              height={recuadro.alto}
              rx={4}
              fill="none"
              stroke="rgb(var(--border-strong))"
              strokeDasharray="3 3"
              aria-hidden="true"
            />
          )}
          {formas.map((f, i) => {
            const v = f.codigo ? valores.get(f.codigo) : undefined;
            const paso = v ? pasoEscala(v.visitantes, max) : 0;
            const conVisitas = paso > 0;
            const elegido = f.codigo !== null && f.codigo === seleccionado;
            if (!f.codigo) {
              return <path key={`sin-codigo-${i}`} d={f.d} fill={rellenoPaso(0)} stroke="rgb(var(--bg-surface))" strokeWidth={0.5} aria-hidden="true" />;
            }
            const codigo = f.codigo;
            const primera = formas.findIndex((g) => g.codigo === codigo) === i;
            return (
              <path
                key={`${codigo}-${i}`}
                d={f.d}
                data-codigo={primera ? codigo : undefined}
                data-paso={paso}
                fill={rellenoPaso(paso)}
                stroke={elegido ? 'rgb(var(--text-primary))' : 'rgb(var(--bg-surface))'}
                strokeWidth={elegido ? 1.5 : 0.5}
                role={primera ? 'button' : undefined}
                aria-hidden={primera ? undefined : true}
                tabIndex={primera ? (codigo === enfocable ? 0 : -1) : undefined}
                aria-label={primera ? etiquetaRegion(f) : undefined}
                aria-pressed={primera && onElegir ? elegido : undefined}
                aria-disabled={primera && !conVisitas ? true : undefined}
                className={`outline-none focus-visible:stroke-[rgb(var(--text-primary))] focus-visible:[stroke-width:2] ${conVisitas && onElegir ? 'cursor-pointer hover:opacity-80' : ''}`}
                onClick={() => {
                  if (onElegir && conVisitas) onElegir(codigo);
                }}
                onKeyDown={(e) => alTeclado(e, codigo)}
                onFocus={() => {
                  setActivo(codigo);
                  setTooltip({ codigo, x: f.centro[0], y: f.centro[1] });
                }}
                onBlur={() => setTooltip(null)}
                onMouseMove={(e) => alMoverRaton(e, codigo)}
              />
            );
          })}
          {puntos && puntos.length > 0 && (
            <PuntosCiudad
              puntos={puntos}
              etiquetaPunto={(p) => `${tituloPunto(p)}: ${t('puntoEnVivo', { n: p.ahora, v: nf.format(p.ahora) })}`}
              onMostrar={mostrarPunto}
              onOcultar={() => setTooltipPunto(null)}
              activo={tooltipPunto?.clave ?? null}
            />
          )}
        </svg>
        {tooltipPunto && (
          <div
            aria-hidden="true"
            data-testid="mapa-tooltip-punto"
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+14px)] whitespace-nowrap rounded-md bg-tooltip px-2 py-1 text-xs text-fg-on-brand shadow-md"
            style={{ left: `${(tooltipPunto.x / ancho) * 100}%`, top: `${(tooltipPunto.y / alto) * 100}%` }}
          >
            <p className="font-semibold">{tooltipPunto.titulo}</p>
            <p className="tabular-nums" style={{ color: 'rgb(var(--state-success))' }}>{t('puntoEnVivo', { n: tooltipPunto.ahora, v: nf.format(tooltipPunto.ahora) })}</p>
            <p className="opacity-80">{t('puntoUltimos')}</p>
          </div>
        )}
        {!tooltipPunto && tooltip && formaTooltip && (
          <div
            aria-hidden="true"
            data-testid="mapa-tooltip"
            className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-[calc(100%+8px)] whitespace-nowrap rounded-md bg-tooltip px-2 py-1 text-xs text-fg-on-brand shadow-md"
            style={{ left: `${(tooltip.x / ancho) * 100}%`, top: `${(tooltip.y / alto) * 100}%` }}
          >
            <p className="font-semibold">{nombre(formaTooltip)}</p>
            {valorTooltip && valorTooltip.visitantes > 0 ? (
              <p className="tabular-nums">
                {t('tooltip', { n: valorTooltip.visitantes, v: nf.format(valorTooltip.visitantes), pct: pf.format(valorTooltip.pct) })}
              </p>
            ) : (
              <p>{t('sinVisitas')}</p>
            )}
          </div>
        )}
      </div>
      <Leyenda />
      {puntos && puntos.length > 0 && <LeyendaPuntos />}
    </div>
  );
}

/**
 * Onda de radar de los puntos «ahora» (Figma 3360:100316): tres ondas que salen del punto
 * y se desvanecen en un ciclo de 2 s, escalonadas, mientras haya alguien en línea. Sin
 * movimiento si el sistema lo pide (queda el punto verde con su halo).
 */
const ESTILO_RADAR = `
@keyframes analitica-radar {
  0% { transform: scale(1); opacity: 0.85; }
  100% { transform: scale(4); opacity: 0; }
}
.analitica-radar {
  transform-box: fill-box;
  transform-origin: center;
  animation: analitica-radar 2s cubic-bezier(0.2, 0.6, 0.4, 1) infinite;
}
@media (prefers-reduced-motion: reduce) {
  .analitica-radar { animation: none; opacity: 0; }
}
`;

const RETRASOS_RADAR = ['0s', '0.66s', '1.33s'];
const VERDE = 'rgb(var(--state-success))';

/**
 * Azul suave = en el periodo (debajo, decorativo); verde con radar = ahora (encima de todo).
 * Cada punto «ahora» tiene un área para apuntar más grande que el punto: al pasar el mouse,
 * al tocarlo o al enfocarlo con el teclado muestra dónde y cuántas personas hay en vivo.
 */
function PuntosCiudad({
  puntos,
  etiquetaPunto,
  onMostrar,
  onOcultar,
  activo,
}: {
  puntos: PuntoDibujado[];
  etiquetaPunto: (p: PuntoDibujado) => string;
  onMostrar: (p: PuntoDibujado) => void;
  onOcultar: () => void;
  activo: string | null;
}) {
  const orden = (a: PuntoDibujado, b: PuntoDibujado) => b.r - a.r || a.clave.localeCompare(b.clave);
  const periodo = puntos.filter((p) => p.ahora <= 0).sort(orden);
  const enVivo = puntos.filter((p) => p.ahora > 0).sort(orden);
  return (
    <g data-testid="puntos-ciudad">
      <style>{ESTILO_RADAR}</style>
      <g aria-hidden="true" pointerEvents="none">
        {periodo.map((p) => (
          <circle
            key={p.clave}
            data-punto="periodo"
            cx={p.x}
            cy={p.y}
            r={Math.max(2, p.r * 0.8)}
            fill="rgb(var(--brand-deep))"
            fillOpacity={0.45}
            stroke="rgb(var(--bg-surface))"
            strokeWidth={0.75}
            strokeOpacity={0.7}
          />
        ))}
        {enVivo.map((p) => {
          const r = Math.max(3.5, Math.min(p.r, 6));
          return (
            <g key={p.clave} data-punto="ahora">
              {RETRASOS_RADAR.map((retraso) => (
                <circle
                  key={retraso}
                  cx={p.x}
                  cy={p.y}
                  r={r + 1}
                  fill="rgb(var(--state-success) / 0.22)"
                  stroke={VERDE}
                  strokeWidth={1.25}
                  className="analitica-radar"
                  style={{ animationDelay: retraso }}
                />
              ))}
              <circle cx={p.x} cy={p.y} r={r + 2.5} fill="rgb(var(--state-success) / 0.25)" />
              <circle cx={p.x} cy={p.y} r={r} fill={VERDE} stroke="rgb(var(--bg-surface))" strokeWidth={1.25} />
            </g>
          );
        })}
      </g>
      {enVivo.map((p) => (
        <circle
          key={`zona-${p.clave}`}
          data-zona-punto={p.clave}
          cx={p.x}
          cy={p.y}
          r={Math.max(12, p.r + 8)}
          fill="transparent"
          pointerEvents="all"
          role="img"
          tabIndex={0}
          aria-label={etiquetaPunto(p)}
          className="cursor-pointer outline-none"
          onMouseEnter={() => onMostrar(p)}
          onMouseMove={() => onMostrar(p)}
          onMouseLeave={onOcultar}
          onFocus={() => onMostrar(p)}
          onBlur={onOcultar}
          onClick={(e) => {
            e.stopPropagation();
            if (activo === p.clave) onOcultar();
            else onMostrar(p);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onOcultar();
          }}
        />
      ))}
    </g>
  );
}

/** ● Ahora (últimos 5 min) · ● En el periodo · el tamaño = visitantes (Figma 3336:98648). */
export function LeyendaPuntos() {
  const t = useTextosSeoAnalitica();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary" data-testid="leyenda-puntos">
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-success" />
        {t('analitica.geo.leyendaAhora')}
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: 'rgb(var(--brand-deep))' }} />
        {t('analitica.geo.leyendaPeriodo')}
      </span>
      <span>· {t('analitica.geo.leyendaTamano')}</span>
    </div>
  );
}

/** Menos ■■■■■ Más · ■ Sin visitas (Figma: leyenda bajo el mapa). */
export function Leyenda() {
  const t = useTranslations('analiticaWeb.geo.mapa');
  const pasos = Array.from({ length: PASOS_ESCALA }, (_, i) => i + 1);
  return (
    <div role="img" aria-label={t('leyendaAria')} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary">
      <span className="flex items-center gap-1.5">
        <span>{t('menos')}</span>
        {pasos.map((p) => (
          <span key={p} className="h-2.5 w-5 rounded-sm" style={{ background: rellenoPaso(p) }} />
        ))}
        <span>{t('mas')}</span>
      </span>
      <span className="flex items-center gap-1.5">
        <span className="h-2.5 w-5 rounded-sm" style={{ background: rellenoPaso(0) }} />
        <span>{t('sinVisitas')}</span>
      </span>
    </div>
  );
}
