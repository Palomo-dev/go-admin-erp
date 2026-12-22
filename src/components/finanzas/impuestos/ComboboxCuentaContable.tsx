"use client";

import React, { useMemo, useState } from 'react';
import { AlertTriangle, Check, ChevronsUpDown, Search, X } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { PROPS_SCROLL_EN_CAPA } from '@/components/kit/scrollEnCapa';
import { cn } from '@/utils/Utils';
import {
  filtrarCuentas,
  indicePrioridadPrefijo,
  ordenarCuentasPorPrefijos,
  type CuentaOpcion,
} from './comboboxCuentaLogica';

export interface ComboboxCuentaContableProps {
  id?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  ariaInvalid?: boolean;
  /** Código de cuenta actualmente seleccionado (vacío si no hay selección). */
  valor: string;
  onCambiar: (codigo: string) => void;
  /** Solo cuentas activas de detalle (movimiento) de la clase correspondiente. */
  cuentas: readonly CuentaOpcion[];
  /** Prefijos PUC a priorizar arriba sin excluir otras cuentas de detalle. */
  prefijosPrioritarios: readonly string[];
  /**
   * Si la cuenta guardada ya no existe en el PUC o quedó marcada como título,
   * se muestra explícitamente en el disparador en lugar de borrarla en silencio.
   */
  cuentaInvalida?: string | null;
  placeholder?: string;
  placeholderBuscar?: string;
  textoSinResultados?: string;
  textoEtiquetaSugeridas?: string;
  textoEtiquetaOtras?: string;
  permitirLimpiar?: boolean;
  textoLimpiar?: string;
  deshabilitado?: boolean;
  className?: string;
}

export function ComboboxCuentaContable({
  id,
  ariaLabelledBy,
  ariaDescribedBy,
  ariaInvalid,
  valor,
  onCambiar,
  cuentas,
  prefijosPrioritarios,
  cuentaInvalida = null,
  placeholder = 'Selecciona una cuenta de detalle',
  placeholderBuscar = 'Buscar por código o nombre…',
  textoSinResultados = 'No se encontraron cuentas de detalle',
  textoEtiquetaSugeridas = 'Cuentas sugeridas',
  textoEtiquetaOtras = 'Otras cuentas de detalle',
  permitirLimpiar = false,
  textoLimpiar = 'Quitar selección',
  deshabilitado = false,
  className,
}: ComboboxCuentaContableProps) {
  const [abierto, setAbierto] = useState(false);
  const [busqueda, setBusqueda] = useState('');

  const ordenadas = useMemo(
    () => ordenarCuentasPorPrefijos(cuentas, prefijosPrioritarios),
    [cuentas, prefijosPrioritarios],
  );

  const filtradas = useMemo(
    () => filtrarCuentas(ordenadas, busqueda),
    [ordenadas, busqueda],
  );

  const { sugeridas, otras } = useMemo(() => {
    const sug: CuentaOpcion[] = [];
    const rest: CuentaOpcion[] = [];
    for (const c of filtradas) {
      if (indicePrioridadPrefijo(c.codigo, prefijosPrioritarios) < prefijosPrioritarios.length) {
        sug.push(c);
      } else {
        rest.push(c);
      }
    }
    return { sugeridas: sug, otras: rest };
  }, [filtradas, prefijosPrioritarios]);

  const seleccionada = useMemo(
    () => cuentas.find((c) => c.codigo === valor) ?? null,
    [cuentas, valor],
  );

  const mostrarInvalida = !seleccionada && !!cuentaInvalida;

  const elegir = (codigo: string) => {
    onCambiar(codigo);
    setAbierto(false);
    setBusqueda('');
  };

  const renderOpcion = (cta: CuentaOpcion) => {
    const activa = cta.codigo === valor;
    return (
      <button
        key={cta.codigo}
        type="button"
        role="option"
        aria-selected={activa}
        onClick={() => elegir(cta.codigo)}
        className={cn(
          'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors',
          activa
            ? 'bg-brand-tint text-brand-deep font-medium'
            : 'text-fg hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none',
        )}
      >
        <Check className={cn('h-4 w-4 shrink-0', activa ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
        <span className="font-mono text-xs font-medium tabular-nums shrink-0">{cta.codigo}</span>
        <span className="truncate text-fg-secondary">{cta.nombre}</span>
      </button>
    );
  };

  return (
    <Popover
      open={abierto}
      onOpenChange={(next) => {
        setAbierto(next);
        if (!next) setBusqueda('');
      }}
    >
      <div className="relative flex items-center gap-1.5">
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={abierto}
            aria-haspopup="listbox"
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            aria-invalid={ariaInvalid || mostrarInvalida || undefined}
            disabled={deshabilitado}
            className={cn(
              'flex h-10 w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors',
              'border-line-strong bg-surface text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/30',
              'disabled:cursor-not-allowed disabled:opacity-50',
              mostrarInvalida && 'border-line-danger bg-danger-subtle/30',
              className,
            )}
          >
            <span className="flex min-w-0 items-center gap-2 truncate">
              {seleccionada ? (
                <>
                  <span className="font-mono text-xs font-medium tabular-nums shrink-0">{seleccionada.codigo}</span>
                  <span className="truncate text-fg-secondary">· {seleccionada.nombre}</span>
                </>
              ) : valor && !mostrarInvalida ? (
                // Código guardado que todavía no está en la lista (PUC cargando): se muestra
                // el código sin marcarlo como inválido ni caer en «Selecciona la cuenta».
                <span className="font-mono text-xs font-medium tabular-nums shrink-0">{valor}</span>
              ) : mostrarInvalida ? (
                <>
                  <AlertTriangle className="h-4 w-4 shrink-0 text-danger-text" aria-hidden="true" />
                  <span className="font-mono text-xs font-medium tabular-nums text-danger-text shrink-0">
                    {cuentaInvalida}
                  </span>
                  <span className="truncate text-xs text-danger-text">· Requiere cuenta de detalle</span>
                </>
              ) : (
                <span className="text-fg-muted">{placeholder}</span>
              )}
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
          </button>
        </PopoverTrigger>

        {permitirLimpiar && (seleccionada || mostrarInvalida) && !deshabilitado && (
          <button
            type="button"
            aria-label={textoLimpiar}
            title={textoLimpiar}
            onClick={() => elegir('')}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-line bg-surface text-fg-secondary hover:bg-subtle hover:text-fg"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] min-w-[320px] p-0 border-line-strong bg-surface text-fg shadow-lg"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
          <input
            type="search"
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder={placeholderBuscar}
            aria-label={placeholderBuscar}
            autoFocus
            className="w-full bg-transparent text-sm text-fg placeholder:text-fg-muted focus:outline-none"
          />
        </div>

        <div
          role="listbox"
          className="max-h-64 overflow-y-auto p-1.5"
          {...PROPS_SCROLL_EN_CAPA}
        >
          {filtradas.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-fg-muted">{textoSinResultados}</p>
          ) : (
            <>
              {sugeridas.length > 0 && (
                <div className="mb-1">
                  <p className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-fg-muted">
                    {textoEtiquetaSugeridas}
                  </p>
                  {sugeridas.map(renderOpcion)}
                </div>
              )}
              {otras.length > 0 && (
                <div>
                  {sugeridas.length > 0 && (
                    <p className="mt-1 border-t border-line px-2.5 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-fg-muted">
                      {textoEtiquetaOtras}
                    </p>
                  )}
                  {otras.map(renderOpcion)}
                </div>
              )}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export default ComboboxCuentaContable;
