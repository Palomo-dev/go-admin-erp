import {
  elegirSuscripcionVigente,
  elegirSuscripcionVigentePorOrganizacion,
  esEstadoVigente,
  FILTRO_VIGENTE_REST,
  leerSuscripcionVigente,
} from '../suscripcionVigente';

const fila = (id: string, status: string, created_at: string, extra: Record<string, unknown> = {}) => ({
  id,
  status,
  created_at,
  updated_at: created_at,
  ...extra,
});

describe('elegirSuscripcionVigente', () => {
  it('sin filas devuelve null', () => {
    expect(elegirSuscripcionVigente([])).toBeNull();
    expect(elegirSuscripcionVigente(null)).toBeNull();
    expect(elegirSuscripcionVigente(undefined)).toBeNull();
  });

  it('caso SG-46: una cancelada más nueva NO tapa a la vigente (trialing)', () => {
    const filas = [
      fila('stripe-cancelada', 'canceled', '2026-11-28T02:49:24Z'),
      fila('año-gratis', 'trialing', '2026-11-03T00:00:00Z'),
    ];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('año-gratis');
  });

  it('da igual el orden en que lleguen las filas', () => {
    const a = fila('a', 'canceled', '2026-11-28T00:00:00Z');
    const b = fila('b', 'active', '2026-11-03T00:00:00Z');
    expect(elegirSuscripcionVigente([a, b])?.id).toBe('b');
    expect(elegirSuscripcionVigente([b, a])?.id).toBe('b');
  });

  it('entre varias vigentes toma la más reciente', () => {
    const filas = [
      fila('vieja', 'active', '2026-01-01T00:00:00Z'),
      fila('nueva', 'trialing', '2026-06-01T00:00:00Z'),
      fila('past', 'past_due', '2026-03-01T00:00:00Z'),
    ];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('nueva');
  });

  it('past_due cuenta como vigente (y gana a una cancelada más nueva)', () => {
    const filas = [fila('c', 'canceled', '2026-06-01T00:00:00Z'), fila('p', 'past_due', '2026-01-01T00:00:00Z')];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('p');
  });

  it('sin ninguna vigente toma la más reciente de cualquier estado (se sigue viendo cancelada)', () => {
    const filas = [
      fila('vieja', 'canceled', '2026-01-01T00:00:00Z'),
      fila('nueva', 'incomplete_expired', '2026-05-01T00:00:00Z'),
    ];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('nueva');
    expect(elegirSuscripcionVigente([fila('sola', 'canceled', '2026-01-01T00:00:00Z')])?.id).toBe('sola');
  });

  it('incomplete no es vigente', () => {
    const filas = [fila('i', 'incomplete', '2026-06-01T00:00:00Z'), fila('t', 'trialing', '2026-01-01T00:00:00Z')];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('t');
  });

  it('una sola fila vigente se ve igual que antes', () => {
    expect(elegirSuscripcionVigente([fila('u', 'active', '2026-01-01T00:00:00Z')])?.id).toBe('u');
  });

  it('empate en created_at: desempata por updated_at desc', () => {
    const filas = [
      { id: 'x', status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z' },
      { id: 'y', status: 'active', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-03-01T00:00:00Z' },
    ];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('y');
  });

  it('empate total: conserva el orden de llegada (determinista)', () => {
    const f = [fila('1', 'active', '2026-01-01T00:00:00Z'), fila('2', 'active', '2026-01-01T00:00:00Z')];
    expect(elegirSuscripcionVigente(f)?.id).toBe('1');
  });

  it('fechas nulas o inválidas van al final', () => {
    const filas = [
      { id: 'sin-fecha', status: 'active', created_at: null },
      { id: 'con-fecha', status: 'active', created_at: '2026-01-01T00:00:00Z' },
    ];
    expect(elegirSuscripcionVigente(filas)?.id).toBe('con-fecha');
  });

  it('plan_id nulo (si la consulta lo trae) no cuenta como vigente, igual que el SQL; si no viene, no se exige', () => {
    const conPlanNulo = [
      fila('sin-plan', 'active', '2026-06-01T00:00:00Z', { plan_id: null }),
      fila('con-plan', 'trialing', '2026-01-01T00:00:00Z', { plan_id: 5 }),
    ];
    expect(elegirSuscripcionVigente(conPlanNulo)?.id).toBe('con-plan');
    const sinColumna = [fila('a', 'active', '2026-06-01T00:00:00Z'), fila('b', 'trialing', '2026-01-01T00:00:00Z')];
    expect(elegirSuscripcionVigente(sinColumna)?.id).toBe('a');
  });

  it('no modifica el arreglo recibido', () => {
    const filas = [fila('a', 'canceled', '2026-02-01T00:00:00Z'), fila('b', 'active', '2026-01-01T00:00:00Z')];
    const copia = [...filas];
    elegirSuscripcionVigente(filas);
    expect(filas).toEqual(copia);
  });
});

describe('elegirSuscripcionVigentePorOrganizacion', () => {
  it('elige por organización, sin mezclar', () => {
    const filas = [
      fila('358-stripe', 'canceled', '2026-11-28T00:00:00Z', { organization_id: 358 }),
      fila('358-gratis', 'trialing', '2026-11-03T00:00:00Z', { organization_id: 358 }),
      fila('1-cancelada', 'canceled', '2026-01-01T00:00:00Z', { organization_id: 1 }),
      fila('2-activa', 'active', '2026-01-01T00:00:00Z', { organization_id: '2' }),
    ] as Array<ReturnType<typeof fila> & { organization_id: number | string }>;
    const mapa = elegirSuscripcionVigentePorOrganizacion(filas);
    expect(mapa.get(358)?.id).toBe('358-gratis');
    expect(mapa.get(1)?.id).toBe('1-cancelada');
    expect(mapa.get(2)?.id).toBe('2-activa');
    expect(mapa.size).toBe(3);
  });
});

describe('esEstadoVigente / filtro REST', () => {
  it('estados', () => {
    expect(['active', 'trialing', 'past_due'].every(esEstadoVigente)).toBe(true);
    expect(['canceled', 'incomplete', 'incomplete_expired', 'unpaid', null, undefined].some((s) => esEstadoVigente(s))).toBe(false);
  });
  it('el filtro para el middleware lista los mismos estados', () => {
    expect(FILTRO_VIGENTE_REST).toBe('status=in.(active,trialing,past_due)&plan_id=not.is.null');
  });
});

describe('leerSuscripcionVigente', () => {
  function clienteFalso(respuestas: Array<{ data: unknown; error?: { message: string } | null }>) {
    const llamadas: string[][] = [];
    let n = 0;
    const db = {
      from(tabla: string) {
        const pasos: string[] = [`from:${tabla}`];
        llamadas.push(pasos);
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'in', 'not', 'order', 'limit']) {
          q[m] = (...args: unknown[]) => {
            pasos.push(`${m}:${args.map((a) => JSON.stringify(a)).join(',')}`);
            return q;
          };
        }
        q.maybeSingle = async () => {
          const r = respuestas[n++] ?? { data: null };
          return { data: r.data, error: r.error ?? null };
        };
        return q;
      },
    };
    return { db, llamadas };
  }

  it('si hay vigente, hace una sola consulta filtrada por estado y plan', async () => {
    const { db, llamadas } = clienteFalso([{ data: { id: 'v' } }]);
    const r = await leerSuscripcionVigente<{ id: string }>(db, 358, 'id, status');
    expect(r).toEqual({ data: { id: 'v' }, error: null });
    expect(llamadas).toHaveLength(1);
    expect(llamadas[0]).toEqual(
      expect.arrayContaining([
        'from:subscriptions',
        'eq:"organization_id",358',
        'in:"status",["active","trialing","past_due"]',
        'not:"plan_id","is",null',
        'order:"created_at",{"ascending":false}',
        'order:"updated_at",{"ascending":false}',
        'limit:1',
      ]),
    );
  });

  it('sin vigente, cae a la más reciente de cualquier estado (sin filtro de estado)', async () => {
    const { db, llamadas } = clienteFalso([{ data: null }, { data: { id: 'c', status: 'canceled' } }]);
    const r = await leerSuscripcionVigente<{ id: string }>(db, 7, 'id');
    expect(r.data?.id).toBe('c');
    expect(llamadas).toHaveLength(2);
    expect(llamadas[1].some((p) => p.startsWith('in:'))).toBe(false);
  });

  it('sin filas devuelve null sin error', async () => {
    const { db } = clienteFalso([{ data: null }, { data: null }]);
    expect(await leerSuscripcionVigente(db, 7, 'id')).toEqual({ data: null, error: null });
  });

  it('propaga el error de la consulta (no lo confunde con «sin suscripción»)', async () => {
    const { db } = clienteFalso([{ data: null, error: { message: 'boom' } }]);
    const r = await leerSuscripcionVigente(db, 7, 'id');
    expect(r.data).toBeNull();
    expect(r.error?.message).toBe('boom');
  });
});
