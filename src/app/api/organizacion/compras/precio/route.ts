/**
 * GET /api/organizacion/compras/precio — precio unitario de las compras de cupo
 * de la organización de la sesión, para el desglose del diálogo «Comprar
 * usuarios / sucursales / créditos de IA» (Figma 08, sección 9).
 *
 * Mismo cálculo que el cobro (`src/lib/stripe/preciosCompras.ts`). Además de
 * precio unitario, devuelve lo que el diálogo muestra TAL CUAL lo cobra el
 * servidor (SG-38 parte 1, 9-dic): paquetes ofrecidos, IVA que se suma aparte
 * por tipo (`ivaPct`, 0 = no se suma), moneda, si es mensual y la fecha del
 * próximo cobro de un complemento mensual comprado hoy (`renuevaEl`). No hay
 * prorrateo: los extras son una suscripción mensual aparte que cobra desde hoy.
 *
 * Solo lee
 * precios de catálogo y el plan de la propia organización; no requiere permiso
 * de facturación para MIRAR (el cobro sí lo exige).
 */
import { NextResponse } from 'next/server';
import { withOrg } from '@/lib/utils/orgContext';
import { getServiceClient } from '@/lib/supabase/server-service';
import {
  PAQUETES_COMPLEMENTO,
  PrecioNoDisponibleError,
  bonosCreditosIa,
  ivaPctComplemento,
  ivaRecargasPct,
  paquetesCreditosIa,
  paquetesFacturas,
  precioComplemento,
  precioCreditosIa,
  proximoCobroComplemento,
  recargasComm,
  tasasUsd,
} from '@/lib/stripe/preciosCompras';

export const dynamic = 'force-dynamic';

/** Complemento que no se vende en este plan (`addon_pricing` inactivo) → `null`; otro error, sí falla. */
async function precioOnull<T>(precio: Promise<T>): Promise<T | null> {
  try {
    return await precio;
  } catch (err) {
    if (err instanceof PrecioNoDisponibleError) return null;
    throw err;
  }
}

export const GET = withOrg(async (ctx) => {
  const servicio = getServiceClient();
  try {
    const [usuarios, sucursales, creditos, telefono, paquetesIa, recargas, facturas, bonos] = await Promise.all([
      precioOnull(precioComplemento(servicio, ctx.organizationId, 'extra_users')),
      precioOnull(precioComplemento(servicio, ctx.organizationId, 'extra_branches')),
      precioCreditosIa(servicio),
      // SG-38 §2.4: el número solo se vende si el plan lo tiene en addon_pricing.
      precioOnull(precioComplemento(servicio, ctx.organizationId, 'phone_number')),
      paquetesCreditosIa(servicio),
      recargasComm(servicio),
      paquetesFacturas(servicio),
      bonosCreditosIa(servicio),
    ]);
    // SG-38 (10-dic): equivalente en USD de lo que se cobra en otra moneda (paquetes de
    // facturas y firma, en pesos). Solo se muestra; el cobro sigue en su moneda.
    const tasas = await tasasUsd(servicio, facturas.map((f) => f.moneda));
    // SG-38 §2.2: el mínimo es el paquete más chico del catálogo (100 si aún no hay catálogo).
    const minimoCreditos = paquetesIa.length > 0 ? paquetesIa[0].credits : 100;
    const renuevaEl = proximoCobroComplemento();
    return NextResponse.json(
      {
        usuarios: usuarios
          ? {
              unitarioCentavos: usuarios.unitarioCentavos,
              moneda: usuarios.moneda,
              minimo: usuarios.minimo,
              maximo: usuarios.maximo,
              paquetes: PAQUETES_COMPLEMENTO.extra_users,
              ivaPct: ivaPctComplemento('extra_users'),
              mensual: true,
              renuevaEl,
            }
          : null,
        sucursales: sucursales
          ? {
              unitarioCentavos: sucursales.unitarioCentavos,
              moneda: sucursales.moneda,
              minimo: sucursales.minimo,
              maximo: sucursales.maximo,
              paquetes: PAQUETES_COMPLEMENTO.extra_branches,
              ivaPct: ivaPctComplemento('extra_branches'),
              mensual: true,
              renuevaEl,
            }
          : null,
        creditos: {
          unitarioCentavos: creditos.unitarioCentavos,
          moneda: creditos.moneda,
          minimo: minimoCreditos,
          maximo: null,
          paquetes: paquetesIa.map((p) => p.credits),
          ivaPct: 0,
          mensual: false,
          renuevaEl: null,
        },
        telefono: telefono
          ? {
              unitarioCentavos: telefono.unitarioCentavos,
              moneda: telefono.moneda,
              minimo: telefono.minimo,
              maximo: telefono.maximo,
              paquetes: [1],
              ivaPct: ivaPctComplemento('phone_number'),
              mensual: true,
              renuevaEl,
            }
          : null,
        // SG-38 (10-dic): bonificación por paquete (0 si la base aún no la tiene).
        paquetesCreditosIa: paquetesIa.map((p) => ({ ...p, bonusPct: bonos[p.code] ?? 0 })),
        recargasMinutos: recargas.filter((r) => r.channel === 'voice'),
        paquetesFacturas: facturas,
        ivaRecargasPct: ivaRecargasPct(),
        tasasUsd: tasas,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    console.error('[api/organizacion/compras/precio]', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'No se pudo leer el precio' }, { status: 500 });
  }
});
