/**
 * Corre `fn` cuando el navegador esté libre (requestIdleCallback) con un tope
 * de `topeMs`, para que lo no crítico (p. ej. la campana de la cabecera) no
 * compita con los datos del inicio en el arranque (SG-48 punto 7). Sin
 * requestIdleCallback (Safari, pruebas) usa un setTimeout corto.
 * Devuelve la función para cancelarlo (limpieza de un efecto).
 */
export function cuandoEsteLibre(fn: () => void, topeMs = 1500): () => void {
  if (typeof window === 'undefined') {
    fn();
    return () => {};
  }
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === 'function') {
    const id = w.requestIdleCallback(fn, { timeout: topeMs });
    return () => w.cancelIdleCallback?.(id);
  }
  const t = window.setTimeout(fn, 200);
  return () => window.clearTimeout(t);
}
