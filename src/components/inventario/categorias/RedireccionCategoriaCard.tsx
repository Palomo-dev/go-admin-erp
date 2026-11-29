'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CornerDownRight, Info } from 'lucide-react';
import { FormSection } from '@/components/kit';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import type { CategoriaListado } from '@/lib/services/categoryService';
import {
  ErrorRedireccion,
  guardarRedireccion,
  obtenerRedireccion,
  quitarRedireccion,
  rutaCategoriaTienda,
} from '@/lib/services/websiteRedirectsService';

const SIN_DESTINO = '__sin_destino__';

/**
 * «Si esta categoría no está disponible en la tienda web, ¿a dónde lleva su URL?»
 *
 * Al desactivar una categoría (sin borrarla) su URL `/categorias/<slug>` deja de existir en la
 * tienda. Aquí se elige otra categoría activa de la misma organización: la URL vieja responde con
 * redirección permanente a la nueva. Sin elegir, la tienda muestra su página 404 en español.
 *
 * Guarda en `website_redirects` (por organización, todas las sedes). No toca la categoría, ni el
 * editor del sitio (lienzo, borrador, publicar, menús). Sin la tabla (migración pendiente), la
 * tarjeta lo dice y no deja guardar.
 */
export function RedireccionCategoriaCard({
  organizationId,
  categoria,
  todas,
  puedeEditar,
}: {
  organizationId: number;
  categoria: CategoriaListado;
  todas: CategoriaListado[];
  puedeEditar: boolean;
}) {
  const t = useTranslations('categorias.detalle.redireccion');
  const { toast } = useToast();
  const desde = rutaCategoriaTienda(categoria.slug);

  const [disponible, setDisponible] = useState<boolean | null>(null);
  const [actual, setActual] = useState<string | null>(null);
  const [elegido, setElegido] = useState<string>(SIN_DESTINO);
  const [guardando, setGuardando] = useState(false);

  const opciones = useMemo(
    () =>
      todas
        .filter((c) => c.id !== categoria.id && c.is_active !== false && c.slug)
        .sort((a, b) => a.name.localeCompare(b.name, 'es'))
        .map((c) => ({ ruta: rutaCategoriaTienda(c.slug), nombre: c.name })),
    [todas, categoria.id],
  );

  const cargar = useCallback(async () => {
    try {
      const r = await obtenerRedireccion(organizationId, desde);
      setDisponible(r.disponible);
      const destino = r.redireccion?.is_active ? r.redireccion.to_path : null;
      setActual(destino);
      setElegido(destino ?? SIN_DESTINO);
    } catch {
      setDisponible(false);
    }
  }, [organizationId, desde]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const nombreDe = (ruta: string | null) => opciones.find((o) => o.ruta === ruta)?.nombre ?? ruta;

  const guardar = async () => {
    setGuardando(true);
    try {
      if (elegido === SIN_DESTINO) await quitarRedireccion(organizationId, desde);
      else await guardarRedireccion(organizationId, desde, elegido);
      toast({
        title: elegido === SIN_DESTINO ? t('toastQuitada') : t('toastGuardada'),
        description: elegido === SIN_DESTINO ? desde : `${desde} → ${elegido}`,
      });
      await cargar();
    } catch (e) {
      toast({
        title: t('toastError'),
        description: e instanceof ErrorRedireccion ? e.message : undefined,
        variant: 'destructive',
      });
    } finally {
      setGuardando(false);
    }
  };

  const cambio = elegido !== (actual ?? SIN_DESTINO);

  return (
    <FormSection titulo={t('titulo')} descripcion={categoria.is_active ? t('descripcionActiva') : t('descripcionInactiva')}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-fg-secondary">
          {t('urlVieja')} <code className="rounded bg-subtle px-1.5 py-0.5 text-[13px] text-fg">{desde}</code>
        </p>

        {disponible === false ? (
          <p className="flex items-start gap-2 rounded-lg bg-info-subtle px-3 py-2.5 text-[13px] leading-[18px] text-info-text">
            <Info aria-hidden="true" className="mt-px size-4 shrink-0" strokeWidth={1.5} />
            {t('noDisponible')}
          </p>
        ) : (
          <>
            <Select value={elegido} onValueChange={setElegido} disabled={!puedeEditar || disponible === null || guardando}>
              <SelectTrigger aria-label={t('destino')}>
                <SelectValue placeholder={t('destino')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SIN_DESTINO}>{t('sinDestino')}</SelectItem>
                {opciones.map((o) => (
                  <SelectItem key={o.ruta} value={o.ruta}>
                    {o.nombre}
                  </SelectItem>
                ))}
                {actual && !opciones.some((o) => o.ruta === actual) ? <SelectItem value={actual}>{actual}</SelectItem> : null}
              </SelectContent>
            </Select>
            <p className="flex items-start gap-2 text-[13px] leading-[18px] text-fg-secondary">
              <CornerDownRight aria-hidden="true" className="mt-px size-4 shrink-0" strokeWidth={1.5} />
              {actual ? t('estadoConDestino', { destino: nombreDe(actual) ?? actual }) : t('estadoSinDestino')}
            </p>
            {puedeEditar ? (
              <div>
                <Button type="button" size="sm" onClick={() => void guardar()} disabled={!cambio || guardando || disponible !== true}>
                  {t('guardar')}
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </FormSection>
  );
}
