'use client';

/**
 * SG-38 Parte 4 (9-dic-2026) — «Cupo de facturas» en Configuración ›
 * Facturación electrónica (Servicio y Resoluciones y numeración) y en la
 * bandeja de envíos. SOLO MUESTRA: lo que queda del plan y de los paquetes
 * (`fn_facturas_cupo`, la misma función con la que la cola retiene por cupo),
 * la firma digital Factus comprada y cuántos documentos esperan cupo. «Comprar
 * paquete» lleva a Plan y facturación › Recargas y paquetes. No toca la emisión,
 * ni «Pasos para activar», ni «Solicitar activación».
 *
 * Con `cupo` en props usa ese dato (Servicio ya lee `GET /api/factus/config`);
 * sin props lo lee él mismo de esa ruta (`finance.view`). Si el cupo no existe
 * (SQL sin aplicar o sin permiso) no dibuja nada.
 */
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { FileText, ShoppingCart } from 'lucide-react';
import { FilaDato, ListaDatos, PlanUsageMeter, StatusBadge, Tarjeta, clasesBoton } from '@/components/kit';
import { AvisoTonal } from '@/components/kit/AvisoTonal';
import { useFormatoEntero } from '@/components/kit/useIdiomaKit';
import { useFormatDate } from '@/lib/context/OrganizationTimezoneContext';
import { RUTA_COMPRAR_PAQUETE, lecturaCupoFacturas, type CupoFacturasVista } from '@/lib/planes/consumosPlan';
import { pedirJson } from './bandeja/bandejaCliente';

export interface CupoFacturasTarjetaProps {
  /** `undefined` = leerlo de `GET /api/factus/config`; `null` = no hay cupo que mostrar. */
  cupo?: CupoFacturasVista | null;
  retenidosSinCupo?: number;
  className?: string;
}

export function CupoFacturasTarjeta({ cupo: cupoProp, retenidosSinCupo: retenidosProp, className }: CupoFacturasTarjetaProps) {
  const t = useTranslations('finanzasDocumentosR3.cupoFacturas');
  const entero = useFormatoEntero();
  const { formatDate } = useFormatDate();
  const propio = cupoProp === undefined;
  const [leido, setLeido] = useState<{ cupo: CupoFacturasVista | null; retenidosSinCupo: number } | null>(null);

  useEffect(() => {
    if (!propio) return;
    let vivo = true;
    pedirJson<{ cupo?: CupoFacturasVista | null; retenidosSinCupo?: number }>('/api/factus/config')
      .then((r) => vivo && setLeido({ cupo: r.cupo ?? null, retenidosSinCupo: Number(r.retenidosSinCupo) || 0 }))
      .catch(() => vivo && setLeido({ cupo: null, retenidosSinCupo: 0 }));
    return () => {
      vivo = false;
    };
  }, [propio]);

  const cupo = propio ? leido?.cupo ?? null : cupoProp;
  const retenidos = propio ? leido?.retenidosSinCupo ?? 0 : Math.max(0, retenidosProp ?? 0);
  if (!cupo) return null;

  const l = lecturaCupoFacturas(cupo);
  const comprar = (
    <Link href={RUTA_COMPRAR_PAQUETE} className={clasesBoton({ variante: l.tipo === 'sinPlan' || retenidos > 0 ? 'primario' : 'secundario', tamano: 'sm' })}>
      <ShoppingCart aria-hidden="true" className="size-4" strokeWidth={1.5} />
      {t('comprarPaquete')}
    </Link>
  );

  let valor: string;
  let detalle: string;
  if (l.tipo === 'sinTope') {
    valor = t('sinTope');
    detalle = t('sinTopeDetalle', { n: entero(l.usadas) });
  } else if (l.tipo === 'sinPlan') {
    valor = t('quedan', { n: entero(0) });
    detalle = t('sinPlanDetalle');
  } else {
    valor = t('quedan', { n: entero(l.quedan) });
    detalle =
      l.dePaquetes > 0 && cupo.paquetesVencen
        ? t('detalleVence', { plan: entero(l.delPlan), paquetes: entero(l.dePaquetes), fecha: formatDate(cupo.paquetesVencen) })
        : t('detalle', { plan: entero(l.delPlan), paquetes: entero(l.dePaquetes) });
  }

  return (
    // «Comprar paquete» va al pie: en la columna angosta de Servicio el título no se corta.
    <Tarjeta titulo={t('titulo')} descripcion={t('descripcion')} pie={comprar} className={className}>
      <div className="flex flex-col gap-4">
        {l.tipo === 'sinPlan' && <AvisoTonal tono="advertencia" titulo={t('sinPlan')} compacto />}
        <PlanUsageMeter
          etiqueta={t('medidor')}
          icono={FileText}
          actual={l.tipo === 'conTope' ? l.usadas : 0}
          maximo={l.tipo === 'conTope' ? l.maximo : l.tipo === 'sinPlan' ? 0 : null}
          valor={valor}
          detalle={detalle}
        />
        <ListaDatos>
          <FilaDato
            etiqueta={t('firma')}
            valor={
              cupo.firmaVigente ? (
                <StatusBadge
                  estado="vigente"
                  tono="exito"
                  etiqueta={cupo.firmaVence ? t('firmaVigenteHasta', { fecha: formatDate(cupo.firmaVence) }) : t('firmaVigente')}
                />
              ) : (
                <StatusBadge estado="sin_firma" tono="neutro" etiqueta={t('firmaNoComprada')} />
              )
            }
          />
        </ListaDatos>
        {retenidos > 0 && (
          <AvisoTonal
            tono="advertencia"
            titulo={t('retenidos', { count: retenidos, n: entero(retenidos) })}
            descripcion={t('retenidosDescripcion')}
            compacto
          />
        )}
      </div>
    </Tarjeta>
  );
}
