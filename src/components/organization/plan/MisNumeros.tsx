'use client';

/**
 * «Mis números» en Plan y facturación (SG-38 parte 3, 9-dic-2026). Solo
 * lectura: `phone_numbers` de la organización y `comm_settings.phone_number` /
 * `whatsapp_number` (vía `GET /api/organizacion/plan/consumos`).
 *
 * Estados con `StatusBadge`: Activo · Comprado, pendiente de asignar (hay
 * complemento `phone_number` activo y aún no hay número) · Inactivo. Arriba
 * «Disponibles: N de M» con el tope de `src/lib/planes/cupoTelefonos.ts`.
 *
 * La compra REAL del número en Twilio y su asignación siguen siendo un paso
 * manual de GO Admin (pendiente de Juan: a nombre de quién se registra).
 * Editar el número (etiqueta, asignado, activo) sigue en Configuración › CRM ›
 * Telefonía.
 */
import Link from 'next/link';
import { Phone, Settings2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { EmptyState, StatusBadge, Tarjeta, clasesBoton } from '@/components/kit';
import { useFormatoEntero } from '@/components/kit/useIdiomaKit';
import type { EstadoNumero } from '@/lib/planes/consumosPlan';
import type { ConsumosPlan } from './useConsumosPlan';

export const HREF_TELEFONIA = '/app/configuracion?modulo=crm&tab=telefonia';

const TONO: Record<EstadoNumero, 'exito' | 'advertencia' | 'neutro'> = {
  activo: 'exito',
  pendienteAsignar: 'advertencia',
  inactivo: 'neutro',
};

/** +573001234567 → +57 300 123 4567 (solo Colombia; el resto tal cual). */
export function formatoNumero(e164: string): string {
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(e164.replace(/\s/g, ''));
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export function MisNumeros({ numeros, onAgregar }: { numeros: ConsumosPlan['numeros'] | null; onAgregar?: () => void }) {
  const t = useTranslations('org.plan.numeros');
  const entero = useFormatoEntero();
  if (!numeros) return null;
  const { lista, maximo, usados } = numeros;
  const disponibles = maximo == null ? null : Math.max(0, maximo - usados);
  const accion = (
    <Link href={HREF_TELEFONIA} className={clasesBoton({ variante: 'fantasma', tamano: 'sm' })}>
      <Settings2 aria-hidden="true" className="size-4" strokeWidth={1.5} />
      {/* En celular solo el icono (el título «Mis números» no se corta); el nombre sigue para el lector. */}
      <span className="sr-only sm:not-sr-only">{t('configurar')}</span>
    </Link>
  );
  return (
    <Tarjeta
      titulo={t('titulo')}
      icono={Phone}
      descripcion={disponibles == null ? t('sinTope', { usados: entero(usados) }) : t('disponibles', { n: entero(disponibles), m: entero(maximo as number) })}
      accion={accion}
    >
      {lista.length === 0 ? (
        <EmptyState
          compacto
          icono={Phone}
          titulo={t('vacio.titulo')}
          descripcion={t('vacio.descripcion')}
          accion={onAgregar ? { etiqueta: t('vacio.agregar'), onClick: onAgregar } : undefined}
        />
      ) : (
        <>
          {/* Celular (390 px): una fila por número con el estado a la derecha, sin tabla que se corte. */}
          <ul className="flex flex-col divide-y divide-line sm:hidden">
            {lista.map((n) => (
              <li key={n.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-medium tabular-nums text-fg">{n.numero ? formatoNumero(n.numero) : t('porAsignar')}</span>
                  <span className="text-xs text-fg-secondary">
                    {[n.etiqueta, n.usos.map((u) => t(`usos.${u}`)).join(' · ') || null, n.asignadoA ?? t('sinAsignar')].filter(Boolean).join(' · ')}
                  </span>
                </div>
                <StatusBadge estado={n.estado} etiqueta={t(`estados.${n.estado}`)} tono={TONO[n.estado]} tamano="sm" className="shrink-0" />
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto sm:block">
          <table className="w-full min-w-[520px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-fg-secondary">
                <th scope="col" className="py-2 pr-3 font-medium">{t('columnas.numero')}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{t('columnas.uso')}</th>
                <th scope="col" className="py-2 pr-3 font-medium">{t('columnas.asignado')}</th>
                <th scope="col" className="py-2 font-medium">{t('columnas.estado')}</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((n) => (
                <tr key={n.id} className="border-b border-line last:border-0">
                  <td className="py-2.5 pr-3 font-medium tabular-nums text-fg">
                    {n.numero ? formatoNumero(n.numero) : t('porAsignar')}
                    {n.etiqueta && <span className="block text-xs font-normal text-fg-secondary">{n.etiqueta}</span>}
                  </td>
                  <td className="py-2.5 pr-3 text-fg-secondary">{n.usos.map((u) => t(`usos.${u}`)).join(' · ')}</td>
                  <td className="py-2.5 pr-3 text-fg-secondary">{n.asignadoA ?? t('sinAsignar')}</td>
                  <td className="py-2.5">
                    <StatusBadge estado={n.estado} etiqueta={t(`estados.${n.estado}`)} tono={TONO[n.estado]} tamano="sm" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
      <p className="mt-3 text-xs text-fg-muted">{t('notaManual')}</p>
    </Tarjeta>
  );
}
