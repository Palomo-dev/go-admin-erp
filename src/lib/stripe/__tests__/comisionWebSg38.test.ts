/** SG-38 fase 3 — comisión del 1 % por ventas web. */
import {
  aCentavosUsd,
  agruparPendientes,
  filasAAnular,
  gratisHasta,
  inicioDeMes,
  pctComisionDePlan,
  periodoACobrar,
  resumenDelMes,
  type FilaLedger,
} from '../comisionWeb';
import { cobrarComisionWeb, itemsDeFactura, marcarComisionWebPagada } from '../comisionWeb.server';

const fila = (p: Partial<FilaLedger>): FilaLedger => ({
  id: 'f1', organization_id: 7, source_id: 'w1', base_amount: 100000, currency: 'COP',
  fee_rate: 0.01, fee_amount: 1000, status: 'pending', accrued_on: '2026-11-15T15:00:00Z',
  invoiced_at: null, stripe_invoice_item_id: null, ...p,
});

describe('lógica pura', () => {
  it('corte del mes en Bogotá y periodo anterior', () => {
    const ahora = new Date('2026-12-01T06:00:00Z'); // 1-dic 01:00 Bogotá
    expect(inicioDeMes(ahora).toISOString()).toBe('2026-12-01T05:00:00.000Z');
    expect(periodoACobrar(ahora)).toBe('2026-11');
    // 1-dic 03:00 UTC sigue siendo 30-nov en Bogotá
    expect(periodoACobrar(new Date('2026-12-01T03:00:00Z'))).toBe('2026-10');
  });

  it('convierte a centavos de USD con la tasa del catálogo', () => {
    expect(aCentavosUsd(34831.1, 3483.11)).toBe(1000);
    expect(() => aCentavosUsd(1, 0)).toThrow(RangeError);
  });

  it('anula solo pendientes sin factura de pedidos cancelados o no pagados', () => {
    const filas = [
      fila({ id: 'a', source_id: 'w1' }),
      fila({ id: 'b', source_id: 'w2' }),
      fila({ id: 'c', source_id: 'w3', stripe_invoice_item_id: 'ii_1' }),
      fila({ id: 'd', source_id: 'w4' }),
    ];
    const pedidos = [
      { id: 'w1', status: 'ready', payment_status: 'paid' },
      { id: 'w2', status: 'cancelled', payment_status: 'paid' },
      { id: 'w3', status: 'cancelled', payment_status: 'refunded' },
      { id: 'w4', status: 'ready', payment_status: 'refunded' },
    ];
    expect(filasAAnular(filas, pedidos)).toEqual(['b', 'd']);
  });

  it('agrupa por org solo lo pendiente anterior al corte y sin factura', () => {
    const corte = new Date('2026-12-01T05:00:00Z');
    const g = agruparPendientes(
      [
        fila({ id: 'a' }),
        fila({ id: 'b', fee_amount: '500.5' }),
        fila({ id: 'c', accrued_on: '2026-12-02T00:00:00Z' }),
        fila({ id: 'd', status: 'waived_free_year' }),
        fila({ id: 'e', stripe_invoice_item_id: 'ii' }),
        fila({ id: 'f', organization_id: 8 }),
      ],
      corte,
    );
    expect(g).toEqual([
      { organizationId: 7, moneda: 'cop', filas: ['a', 'b'], base: 200000, comision: 1500.5 },
      { organizationId: 8, moneda: 'cop', filas: ['f'], base: 100000, comision: 1000 },
    ]);
  });

  it('gratis hasta: trial_end o alta + meses del plan; % desde features', () => {
    expect(gratisHasta({ trial_end: '2027-12-07T00:00:00Z' }, 12)?.toISOString()).toBe('2027-12-07T00:00:00.000Z');
    expect(gratisHasta({ created_at: '2026-12-07T00:00:00Z' }, 6)?.toISOString()).toBe('2027-06-07T00:00:00.000Z');
    expect(pctComisionDePlan({ web_sales_commission_pct: 1 })).toBe(1);
    expect(pctComisionDePlan({})).toBeNull();
  });

  it('resumen del mes: acumulado, exonerado y pendiente', () => {
    const r = resumenDelMes(
      [
        fila({ id: 'a', accrued_on: '2026-12-03T00:00:00Z', status: 'waived_free_year' }),
        fila({ id: 'b', accrued_on: '2026-12-04T00:00:00Z' }),
        fila({ id: 'c', accrued_on: '2026-11-04T00:00:00Z' }),
        fila({ id: 'd', accrued_on: '2026-12-04T00:00:00Z', status: 'void' }),
      ],
      new Date('2026-12-01T05:00:00Z'),
    );
    expect(r).toEqual({ pedidos: 2, base: 200000, comision: 2000, exonerada: 1000, pendiente: 2000, moneda: 'cop' });
  });

  it('lee los invoice items de la factura (API vieja y nueva)', () => {
    expect(itemsDeFactura({ lines: { data: [{ invoice_item: 'ii_1' }, { parent: { invoice_item_details: { invoice_item: 'ii_2' } } }] } }))
      .toEqual(['ii_1', 'ii_2']);
  });
});

// ── Fake de Supabase mínimo para el servidor ──
function fakeSb(opts: { fallaLigar?: boolean; ledger?: FilaLedger[] | 'falta'; pedidos?: unknown[]; rate?: number; subs?: unknown[] }) {
  const updates: Array<{ tabla: string; valores: Record<string, unknown>; ids?: unknown[] }> = [];
  const rpc = jest.fn(async () =>
    opts.ledger === 'falta' ? { data: null, error: { code: 'PGRST202', message: 'no fn' } } : { data: 0, error: null });
  const from = jest.fn((tabla: string) => {
    const estado: { valores?: Record<string, unknown>; ids?: unknown[] } = {};
    const q: Record<string, unknown> = {};
    const resolver = () => {
      if (estado.valores) {
        updates.push({ tabla, valores: estado.valores, ids: estado.ids });
        if (opts.fallaLigar && estado.valores.stripe_invoice_item_id) return { data: null, error: { message: 'caída' } };
        return { data: (estado.ids ?? []).map((id) => ({ id })), error: null };
      }
      if (tabla === 'platform_fee_ledger') {
        if (opts.ledger === 'falta') return { data: null, error: { code: 'PGRST205', message: 'no table' } };
        return { data: opts.ledger ?? [], error: null };
      }
      if (tabla === 'web_orders') return { data: opts.pedidos ?? [], error: null };
      if (tabla === 'subscriptions') return { data: opts.subs ?? [], error: null };
      if (tabla === 'currency_rates') return { data: opts.rate ? { rate: opts.rate } : null, error: null };
      return { data: null, error: null };
    };
    for (const m of ['select', 'eq', 'is', 'not', 'lte', 'order', 'limit', 'or']) q[m] = () => q;
    q.in = (_c: string, ids: unknown[]) => { estado.ids = ids; return q; };
    q.update = (v: Record<string, unknown>) => { estado.valores = v; return q; };
    q.range = async () => resolver();
    q.maybeSingle = async () => resolver();
    q.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(ok, ko);
    return q;
  });
  return { sb: { rpc, from } as never, updates };
}

function fakeStripe() {
  return {
    customers: { retrieve: jest.fn(async () => ({ id: 'cus_1', invoice_settings: { default_payment_method: 'pm_1' } })) },
    subscriptions: { retrieve: jest.fn() },
    invoices: {
      create: jest.fn(async () => ({ id: 'in_1' })),
      finalizeInvoice: jest.fn(async () => ({ id: 'in_1' })),
      del: jest.fn(async () => ({ id: 'in_1', deleted: true })),
    },
    invoiceItems: { create: jest.fn(async () => ({ id: 'ii_1' })) },
  };
}

describe('cobrarComisionWeb', () => {
  const ahora = new Date('2026-12-01T12:00:00Z');
  const ledger = [fila({ id: 'a', fee_amount: 34831.1 })];
  const pedidos = [{ id: 'w1', status: 'ready', payment_status: 'paid' }];

  it('sin el bloque E aplicado no hace nada', async () => {
    const { sb } = fakeSb({ ledger: 'falta' });
    const r = await cobrarComisionWeb(null, sb, { ahora, cobrar: true });
    expect(r.estado).toBe('sin_migracion');
  });

  it('ensayo (cobro no activado): no llama a Stripe', async () => {
    const { sb, updates } = fakeSb({ ledger, pedidos, rate: 3483.11 });
    const stripe = fakeStripe();
    const r = await cobrarComisionWeb(stripe as never, sb, { ahora, cobrar: false });
    expect(r.orgs).toEqual([expect.objectContaining({ organizationId: 7, estado: 'ensayo', centavosUsd: 1000 })]);
    expect(stripe.invoices.create).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('cobro: factura INDEPENDIENTE (excluye items pendientes; el item va ligado a esa factura)', async () => {
    const { sb, updates } = fakeSb({ ledger, pedidos, rate: 3483.11, subs: [{ stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_anual' }] });
    const stripe = fakeStripe();
    const r = await cobrarComisionWeb(stripe as never, sb, { ahora, cobrar: true });
    expect(r.orgs[0]).toMatchObject({ estado: 'facturada', invoiceId: 'in_1' });
    const [factura] = stripe.invoices.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(factura).toMatchObject({ customer: 'cus_1', pending_invoice_items_behavior: 'exclude', default_payment_method: 'pm_1', currency: 'usd' });
    expect(factura).not.toHaveProperty('subscription');
    const [item] = stripe.invoiceItems.create.mock.calls[0] as unknown as [Record<string, unknown>];
    expect(item).toMatchObject({ invoice: 'in_1', amount: 1000, currency: 'usd' });
    expect(item).not.toHaveProperty('subscription');
    expect(updates).toEqual([{ tabla: 'platform_fee_ledger', valores: { stripe_invoice_item_id: 'ii_1' }, ids: ['a'] }]);
    expect(stripe.invoices.finalizeInvoice).toHaveBeenCalledWith('in_1', { auto_advance: true });
  });

  it('si no se pueden ligar los pedidos a la factura, el borrador se borra (no se cobran dos veces)', async () => {
    const { sb } = fakeSb({ fallaLigar: true, ledger, pedidos, rate: 3483.11, subs: [{ stripe_customer_id: 'cus_1', stripe_subscription_id: 'sub_anual' }] });
    const stripe = fakeStripe();
    jest.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    const r = await cobrarComisionWeb(stripe as never, sb, { ahora, cobrar: true });
    expect(r.orgs[0]).toMatchObject({ estado: 'omitida', motivo: 'error_stripe' });
    expect(stripe.invoices.del).toHaveBeenCalledWith('in_1');
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled();
  });

  it('pedido cancelado no facturado → void y no se cobra', async () => {
    const { sb, updates } = fakeSb({ ledger, pedidos: [{ id: 'w1', status: 'cancelled', payment_status: 'paid' }], rate: 3483.11 });
    const stripe = fakeStripe();
    const r = await cobrarComisionWeb(stripe as never, sb, { ahora, cobrar: true });
    expect(r.anuladas).toBe(1);
    expect(updates[0]).toEqual({ tabla: 'platform_fee_ledger', valores: { status: 'void' }, ids: ['a'] });
  });

  it('sin método de pago guardado: se omite', async () => {
    const { sb } = fakeSb({ ledger, pedidos, rate: 3483.11, subs: [{ stripe_customer_id: 'cus_1', stripe_subscription_id: null }] });
    const stripe = fakeStripe();
    stripe.customers.retrieve.mockResolvedValueOnce({ id: 'cus_1', invoice_settings: { default_payment_method: null } } as never);
    const r = await cobrarComisionWeb(stripe as never, sb, { ahora, cobrar: true });
    expect(r.orgs[0]).toMatchObject({ estado: 'omitida', motivo: 'sin_metodo_pago' });
    expect(stripe.invoices.create).not.toHaveBeenCalled();
  });

  it('al pagarse la factura marca las filas invoiced', async () => {
    const { sb, updates } = fakeSb({});
    await marcarComisionWebPagada(sb, { lines: { data: [{ invoice_item: 'ii_1' }] } }, ahora);
    expect(updates[0]).toEqual({ tabla: 'platform_fee_ledger', valores: { status: 'invoiced', invoiced_at: ahora.toISOString() }, ids: ['ii_1'] });
  });
});
