/**
 * GET /api/sitio-web/analitica/en-vivo[?desde=YYYY-MM-DD&hasta=YYYY-MM-DD[&sucursal=N]]
 *
 * «Ahora» de la analítica web (Figma 16 Sitio web › 3336:98648): personas de
 * los últimos 5 minutos por última página, paso del checkout y ciudad, en una
 * llamada a `fn_analitica_web_en_vivo` (SECURITY INVOKER; migración
 * 20261130180000). Con `desde` y `hasta` trae además las ciudades del periodo
 * (puntos azules del mapa del mundo); sin fechas, solo lo de «ahora» (la
 * pantalla lo vuelve a pedir cada 30 s y ante cada visita nueva).
 *
 * MISMA regla de acceso y misma validación del periodo que
 * `GET /api/sitio-web/analitica/trafico` (`puedeVerAnaliticaWeb`,
 * `leerPeticion`). La organización sale de la sesión (`withOrg`), nunca de la
 * query. Sin la función en la base: `{ disponible: false }` y la pantalla no
 * pinta cifras «en vivo» (sin error). Sin caché: son cifras de este minuto.
 */
import { NextResponse } from 'next/server';
import { withOrg, jsonError } from '@/lib/utils/orgContext';
import { puedeVerAnaliticaWeb } from '@/lib/navigation/capacidadesNav.server';
import { leerPeticion } from '@/lib/analiticaWeb/analiticaWeb';
import { mapearEnVivo, type DatosEnVivo } from '@/lib/analiticaWeb/enVivo';

export const dynamic = 'force-dynamic';

/** Ventana de «ahora»: la misma que el «en vivo» de Inicio (`useLiveVisitors`). */
const MINUTOS_EN_VIVO = 5;

const SIN_FUNCION = new Set(['42883', 'PGRST202']);

type Respuesta = { disponible: boolean; organizationId: number; enVivo: DatosEnVivo | null };

export const GET = withOrg(async (ctx, req) => {
  if (!(await puedeVerAnaliticaWeb(ctx))) return jsonError(403, 'SIN_PERMISO', 'No tienes acceso a la analítica web');

  const params = new URL(req.url).searchParams;
  let desde: string | null = null;
  let hasta: string | null = null;
  let sucursal: number | null = null;
  if (params.has('desde') || params.has('hasta')) {
    const peticion = leerPeticion(params);
    if (!peticion.ok) return jsonError(400, peticion.codigo);
    ({ desde, hasta, sucursal } = peticion.valor);
  }

  const rpc = await ctx.supabase.rpc('fn_analitica_web_en_vivo', {
    p_organization_id: ctx.organizationId,
    p_minutos: MINUTOS_EN_VIVO,
    p_desde: desde,
    p_hasta: hasta,
    p_branch_id: sucursal,
  });
  const cabeceras = { 'Cache-Control': 'private, no-store' };
  if (rpc.error) {
    const codigo = (rpc.error as { code?: string }).code ?? '';
    if (SIN_FUNCION.has(codigo)) {
      return NextResponse.json({ disponible: false, organizationId: ctx.organizationId, enVivo: null } satisfies Respuesta, { headers: cabeceras });
    }
    if (codigo === '42501' && sucursal !== null) return jsonError(400, 'SUCURSAL_INVALIDA');
    if (codigo === '22023') return jsonError(400, 'PETICION_INVALIDA', rpc.error.message);
    if (codigo === '42501') return jsonError(403, 'SIN_ACCESO');
    console.error('[api/sitio-web/analitica/en-vivo]', rpc.error.message);
    return NextResponse.json({ error: 'No se pudo calcular la analítica en vivo' }, { status: 500 });
  }
  return NextResponse.json(
    { disponible: true, organizationId: ctx.organizationId, enVivo: mapearEnVivo(rpc.data) } satisfies Respuesta,
    { headers: cabeceras },
  );
});
