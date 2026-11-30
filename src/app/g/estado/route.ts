import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /g/estado — sonda pública de `ai-auto-response`: si responde `{ guiaEnvio: 1 }`, el ERP ya
 * sirve la guía pública (`/g/<token>`) y el chat puede adjuntarla. Mientras este código no esté en
 * producción, la sonda da 404 y el chat no manda enlaces rotos. Sin datos ni sesión.
 */
export function GET() {
  return NextResponse.json({ guiaEnvio: 1 }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
