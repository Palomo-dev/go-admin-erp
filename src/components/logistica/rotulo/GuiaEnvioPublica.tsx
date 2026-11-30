'use client';

import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { GuiaPublica } from '@/lib/logistica/guiaPublica.server';
import { ROTULO_MM } from '@/lib/logistica/rotuloEnvio';
import { RotuloEnvio } from './RotuloEnvio';

/**
 * Vista pública de la guía de un envío (`/g/<token>`), la que el chat de atención le adjunta al
 * comprador. Pinta el MISMO `RotuloEnvio` de Logística en 10 × 15 (un rótulo por paquete) y
 * «Descargar PDF» abre el diálogo del navegador para guardarlo (igual que `/imprimir/guias`). Sin
 * marca de GO Admin: arriba solo la tienda y la guía. Enlace vencido o inválido → aviso sin datos.
 */
export function GuiaEnvioPublica({ guia }: { guia: GuiaPublica | null }) {
  const t = useTranslations('logistica.rotulo.publica');

  if (!guia) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-canvas p-6 text-center">
        <div className="flex max-w-sm flex-col items-center gap-2">
          <h1 className="text-lg font-semibold text-fg">{t('noDisponibleTitulo')}</h1>
          <p className="text-sm text-fg-secondary">{t('noDisponible')}</p>
        </div>
      </main>
    );
  }

  return (
    <>
      <style>{`
        @page { size: ${ROTULO_MM.ancho}mm ${ROTULO_MM.alto}mm; margin: 0; }
        @media print {
          html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
          body * { visibility: hidden !important; }
          .zona-impresion, .zona-impresion * { visibility: visible !important; }
          .zona-impresion { position: absolute; left: 0; top: 0; }
          .pagina-guia { box-shadow: none !important; margin: 0 !important; break-after: page; page-break-after: always; break-inside: avoid; }
          .pagina-guia:last-child { break-after: auto; page-break-after: auto; }
          * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        }
      `}</style>
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-line bg-surface px-4 py-3 print:hidden">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold text-fg">{guia.tienda ?? t('titulo')}</h1>
          <p className="text-xs text-fg-secondary">{t('resumen', { guia: guia.guia, count: guia.rotulos.length })}</p>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-action px-4 text-sm font-medium text-fg-on-brand hover:bg-brand-action-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <Download aria-hidden="true" className="size-4" strokeWidth={1.5} />
          {t('descargar')}
        </button>
        <p className="w-full text-xs text-fg-secondary">{t('ayudaDescargar')}</p>
      </header>
      <main className="zona-impresion flex flex-col items-center gap-6 bg-subtle py-6 print:block print:gap-0 print:bg-white print:p-0">
        {guia.rotulos.map((r, i) => (
          <div key={i} className="pagina-guia max-w-full overflow-x-auto shadow-md">
            <RotuloEnvio textos={r} formato="10x15" />
          </div>
        ))}
      </main>
    </>
  );
}
