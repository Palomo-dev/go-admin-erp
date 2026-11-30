import { cache } from 'react';
import type { Metadata } from 'next';
import { cargarGuiaPublica } from '@/lib/logistica/guiaPublica.server';
import { GuiaEnvioPublica } from '@/components/logistica/rotulo/GuiaEnvioPublica';

export const dynamic = 'force-dynamic';

/**
 * /g/<token> — guía del envío para el comprador, enlazada desde el chat de atención
 * (`ai-auto-response`, marca `[ENVIAR_GUIA]`). Sin sesión: el token firmado (7 días) es la
 * credencial y lo valida `cargarGuiaPublica`. Es LA MISMA plantilla de Logística (`RotuloEnvio`);
 * «Descargar PDF» abre el diálogo del navegador para guardarla. Fuera del shell de /app y sin la
 * marca de GO Admin (el título es la tienda y la guía).
 */
const cargar = cache((token: string) => cargarGuiaPublica(decodeURIComponent(token)));

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  const guia = await cargar(token);
  return {
    title: { absolute: guia ? [guia.tienda, guia.guia].filter(Boolean).join(' · ') : '—' },
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default async function GuiaPublicaPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <GuiaEnvioPublica guia={await cargar(token)} />;
}
