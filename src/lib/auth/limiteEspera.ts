/**
 * Tiempos límite del paso de entrada (login → «Elegir organización» → «Elegir
 * sucursal»). QA de Soporte 8-dic: tras elegir la organización la pantalla se
 * quedaba en «Entrando…» (2 de 2 veces) porque algún `await` (getSession,
 * ensureSessionSynced, el GET /api/me/sucursales) no volvía. Con estos límites,
 * si algo tarda más de unos 8 s se SIGUE AL DESTINO en vez de quedarse en el
 * spinner; el paso de sucursal es opcional (con 0 o 1 sucursal ya se salta).
 */

/** Tiempo máximo del paso de entrada antes de seguir al destino. */
export const LIMITE_ENTRADA_MS = 8000;

export class LimiteEsperaVencido extends Error {
  constructor(mensaje = 'Se venció el tiempo de espera') {
    super(mensaje);
    this.name = 'LimiteEsperaVencido';
  }
}

/**
 * Arma un vigilante: si pasan `ms` sin que se cancele, llama a `ir` (la
 * navegación al destino). Devuelve la función que lo cancela (error: la pantalla
 * muestra su aviso y NO debe navegar sola después).
 */
export function armarLimiteDeEntrada(ms: number, ir: () => void): () => void {
  const t = setTimeout(ir, ms);
  return () => clearTimeout(t);
}

/**
 * `fetch` con tiempo límite. Si vence lanza `LimiteEsperaVencido` (y aborta la
 * petición); los demás errores se relanzan tal cual. El límite cubre hasta que
 * llegan los encabezados de la respuesta.
 */
export async function fetchConLimite(
  entrada: RequestInfo | URL,
  init: RequestInit = {},
  ms: number = LIMITE_ENTRADA_MS,
  fetchFn: typeof fetch = (...a) => fetch(...a),
): Promise<Response> {
  const control = new AbortController();
  let vencio = false;
  const t = setTimeout(() => {
    vencio = true;
    control.abort();
  }, ms);
  try {
    return await fetchFn(entrada, { ...init, signal: control.signal });
  } catch (err) {
    if (vencio) throw new LimiteEsperaVencido();
    throw err;
  } finally {
    clearTimeout(t);
  }
}
