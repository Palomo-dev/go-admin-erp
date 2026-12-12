/**
 * Marcas de rendimiento del arranque del ERP (SG-48). Solo se registran con la
 * bandera de depuración localStorage «ga_perf» = "1"; sin ella no hacen nada.
 *
 * Marcas: ga:bundle, ga:mensajes-listos, ga:sesion-lista, ga:hoy-visible y
 * ga:todo-listo. Con la bandera, «ga:todo-listo» imprime en la consola la
 * tabla de tiempos (ms desde el inicio de la navegación).
 */
function activo(): boolean {
  try {
    return typeof window !== 'undefined' && typeof performance !== 'undefined' && window.localStorage.getItem('ga_perf') === '1';
  } catch {
    return false;
  }
}

const hechas = new Set<string>();

export function marcarArranque(nombre: string): void {
  if (hechas.has(nombre) || !activo()) return;
  hechas.add(nombre);
  try {
    performance.mark(nombre);
    if (nombre === 'ga:todo-listo') {
      const filas = performance
        .getEntriesByType('mark')
        .filter((m) => m.name.startsWith('ga:'))
        .map((m) => ({ marca: m.name, ms: Math.round(m.startTime) }));
      console.table(filas);
    }
  } catch {
    // Navegadores sin User Timing: se ignora.
  }
}
