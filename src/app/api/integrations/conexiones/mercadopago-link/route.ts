/**
 * POST /api/integrations/conexiones/mercadopago-link — «Mercado Pago con link».
 * Body: { link, nombreCobro, accessToken?, nombre?, conexionId? }.
 *
 * Valida que el link sea de Mercado Pago y, si llega Access Token, lo prueba contra Mercado Pago
 * antes de guardarlo. Crea la conexión y enciende su método en la tienda; con `conexionId` edita la
 * existente en sitio. La respuesta nunca incluye el token. Administración (`withOrg({ admin: true })`).
 */
import { z } from 'zod';
import { withOrg } from '@/lib/utils/orgContext';
import { readOrgBody } from '@/lib/security/organizationBody';
import { getServiceClient } from '@/lib/supabase/server-service';
import { guardarMercadoPagoLink } from '@/lib/services/integrations/conexiones/conexiones.server';
import { fallo, responder } from '@/lib/services/integrations/conexiones/respuestaConexiones';

export const dynamic = 'force-dynamic';
const RUTA = '/api/integrations/conexiones/mercadopago-link';

const esquema = z.object({
  link: z.string().max(300),
  nombreCobro: z.string().max(80),
  accessToken: z.string().max(500).nullish(),
  nombre: z.string().max(80).nullish(),
  conexionId: z.string().uuid().nullish(),
});

export const POST = withOrg(async (ctx, request) => {
  const cuerpo = esquema.safeParse(await readOrgBody(ctx, request, { route: `POST ${RUTA}` }));
  if (!cuerpo.success) return fallo(400, 'VALIDATION', 'Datos inválidos.');
  return responder(RUTA, () =>
    guardarMercadoPagoLink(getServiceClient(), { organizationId: ctx.organizationId, userId: ctx.userId }, cuerpo.data),
  );
}, { admin: true });
