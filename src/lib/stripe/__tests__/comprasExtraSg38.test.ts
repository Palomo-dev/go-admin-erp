import { filaComisionExtra, montoComision, registrarComisionExtra } from '../comisionVendedorExtra';
import { aplicarCompraExtra, tipoCompraExtra, vencimientoPaquete } from '../aplicarComprasExtra';
import { metadataDeCargo } from '../clienteStripeOrg';
import { lineasPagoUnico } from '../checkoutPagoUnico';
import {
  ivaCentavos,
  ivaPctComplemento,
  PAQUETES_COMPLEMENTO,
  PRECIO_COMPLEMENTO_RESPALDO,
  precioComplemento,
  PrecioNoDisponibleError,
  proximoCobroComplemento,
} from '../preciosCompras';

type Fila = Record<string, unknown> | null;

function clienteFalso(fila: Fila) {
  const updates: Array<Record<string, unknown>> = [];
  const cadena = (resultado: () => unknown) => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'not']) c[m] = () => c;
    c.maybeSingle = async () => resultado();
    return c;
  };
  return {
    updates,
    from: () => ({
      select: () => cadena(() => ({ data: fila, error: null })),
      update: (cambios: Record<string, unknown>) => {
        updates.push(cambios);
        return cadena(() => ({ data: { id: 'x' }, error: null }));
      },
    }),
  };
}

const checkout = (over: Record<string, unknown> = {}) =>
  ({
    id: 'cs_1',
    mode: 'payment',
    payment_status: 'paid',
    payment_intent: 'pi_1',
    metadata: { organizationId: '7', type: 'comm_recharge_purchase' },
    ...over,
  }) as never;

describe('SG-38 fase 2 — compras de extras', () => {
  it('reconoce solo los pagos únicos de extras', () => {
    expect(tipoCompraExtra({ mode: 'payment', metadata: { type: 'comm_recharge_purchase' } } as never)).toBe('comm_recharge_purchase');
    expect(tipoCompraExtra({ mode: 'payment', metadata: { type: 'invoice_pack_purchase' } } as never)).toBe('invoice_pack_purchase');
    expect(tipoCompraExtra({ mode: 'subscription', metadata: { type: 'invoice_pack_purchase' } } as never)).toBeNull();
    expect(tipoCompraExtra({ mode: 'payment', metadata: { type: 'ai_credit_purchase' } } as never)).toBeNull();
  });

  it('marca completed una recarga pendiente (la base suma los minutos)', async () => {
    const db = clienteFalso({ id: 'r1', organization_id: 7, status: 'pending' });
    const r = await aplicarCompraExtra(db as never, checkout());
    expect(r).toEqual({ estado: 'aplicado', organizationId: 7, tabla: 'comm_recharge_purchases' });
    expect(db.updates[0]).toMatchObject({ status: 'completed', stripe_payment_intent_id: 'pi_1' });
    expect(db.updates[0].expires_at).toBeUndefined();
  });

  it('idempotente: una compra ya completed no se toca', async () => {
    const db = clienteFalso({ id: 'r1', organization_id: 7, status: 'completed' });
    expect((await aplicarCompraExtra(db as never, checkout())).estado).toBe('ya_aplicado');
    expect(db.updates).toHaveLength(0);
  });

  it('sin pagar o de otra org no aplica', async () => {
    const db = clienteFalso({ id: 'r1', organization_id: 8, status: 'pending' });
    expect((await aplicarCompraExtra(db as never, checkout({ payment_status: 'unpaid' }))).estado).toBe('sin_pagar');
    expect((await aplicarCompraExtra(db as never, checkout())).estado).toBe('invalido');
  });

  it('paquete de facturas: vence a los valid_months', async () => {
    const db = clienteFalso({ id: 'p1', organization_id: 7, status: 'pending', metadata: { valid_months: '12' } });
    const ahora = new Date('2026-12-07T15:00:00Z');
    const r = await aplicarCompraExtra(db as never, checkout({ metadata: { organizationId: '7', type: 'invoice_pack_purchase' } }), ahora);
    expect(r.estado).toBe('aplicado');
    expect(db.updates[0].expires_at).toBe('2027-12-07T15:00:00.000Z');
    expect(vencimientoPaquete(ahora, 0)).toBe('2027-12-07T15:00:00.000Z');
  });

  it('sin fila pendiente lanza (Stripe reintenta)', async () => {
    const db = clienteFalso(null);
    await expect(aplicarCompraExtra(db as never, checkout())).rejects.toThrow(/no hay compra pendiente/);
  });

  it('metadata del cargo: org y vendedor (2.5), sin organizationId', () => {
    const m = metadataDeCargo(7, 'sel-1', 'extra_users', { quantity: 2, vacio: null });
    expect(m).toEqual({ org_id: '7', commission_type: 'extra', extra_type: 'extra_users', seller_id: 'sel-1', quantity: '2' });
    expect(m.organizationId).toBeUndefined();
    expect(metadataDeCargo(7, null, 'voice_minutes').seller_id).toBeUndefined();
  });

  it('IVA aparte en una línea propia', () => {
    expect(ivaCentavos(2700, 19)).toBe(513);
    const lineas = lineasPagoUnico({ nombre: 'Recarga', currency: 'usd', netoCentavos: 2700, ivaCentavos: 513, ivaPct: 19 });
    expect(lineas).toHaveLength(2);
    expect(lineas[1].price_data?.unit_amount).toBe(513);
    expect(lineasPagoUnico({ nombre: 'Facturas', currency: 'cop', netoCentavos: 800000 })).toHaveLength(1);
  });

  it('el número de teléfono no tiene precio de respaldo', async () => {
    const sb = {
      rpc: async () => ({ data: [{ plan_code: 'pro' }] }),
      from: () => {
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq']) c[m] = () => c;
        c.maybeSingle = async () => ({ data: null });
        return c;
      },
    };
    await expect(precioComplemento(sb as never, 1, 'phone_number')).rejects.toBeInstanceOf(PrecioNoDisponibleError);
    await expect(precioComplemento(sb as never, 1, 'extra_users')).resolves.toMatchObject({ unitarioCentavos: 500 });
    await expect(precioComplemento(sb as never, 1, 'extra_branches')).resolves.toMatchObject({ unitarioCentavos: 2000 });
  });

  it('SG-38 9-dic: el respaldo es US$5 por usuario y US$20 por sucursal (nunca 10 ni 8)', () => {
    expect(PRECIO_COMPLEMENTO_RESPALDO).toEqual({ extra_users: 500, extra_branches: 2000 });
    expect(PRECIO_COMPLEMENTO_RESPALDO.phone_number).toBeUndefined();
  });

  it('la tabla addon_pricing manda sobre el respaldo (cambiar la fila cambia el precio sin tocar código)', async () => {
    const sb = {
      rpc: async () => ({ data: [{ plan_code: 'ultimate' }] }),
      from: () => {
        const c: Record<string, unknown> = {};
        for (const m of ['select', 'eq']) c[m] = () => c;
        c.maybeSingle = async () => ({ data: { unit_price_monthly_cents: 700, currency: 'usd', min_quantity: 2, max_quantity: 40 } });
        return c;
      },
    };
    await expect(precioComplemento(sb as never, 358, 'extra_users')).resolves.toEqual({
      planCode: 'ultimate',
      unitarioCentavos: 700,
      moneda: 'usd',
      minimo: 2,
      maximo: 40,
    });
  });

  it('paquetes del servidor, IVA por tipo igual que el cobro y próximo cobro a un mes', () => {
    expect(PAQUETES_COMPLEMENTO.extra_users).toEqual([5, 10, 25, 50]);
    expect(PAQUETES_COMPLEMENTO.extra_branches).toEqual([1, 3, 5, 10]);
    expect(ivaPctComplemento('extra_users')).toBe(0);
    expect(ivaPctComplemento('extra_branches')).toBe(0);
    expect(ivaPctComplemento('phone_number')).toBe(19);
    expect(proximoCobroComplemento(new Date('2026-12-09T15:00:00Z'))).toBe('2027-01-09');
    expect(proximoCobroComplemento(new Date('2027-01-31T15:00:00Z'))).toBe('2027-02-28');
  });
});


describe('SG-38 §2.5 — comisión del vendedor sobre extras (contrato propuestas/sellers)', () => {
  const cargo = {
    organizationId: 7,
    sellerId: 'sel-1',
    extraType: 'voice_minutes' as const,
    baseAmount: 27,
    currency: 'USD',
    sourceType: 'stripe_payment_intent' as const,
    sourceId: 'pi_1',
  };

  it('monto = base neta × tasa; sin tasa queda por definir (null)', () => {
    expect(montoComision(27, 0, 10)).toBe(2.7);
    expect(montoComision(27, 7, 10)).toBe(2);
    expect(montoComision(27, 0, null)).toBeNull();
  });

  it('fila con tipo extra, fuente única y sin stripe_invoice_id en pagos únicos', () => {
    const f = filaComisionExtra(cargo, null);
    expect(f).toMatchObject({
      commission_type: 'extra',
      extra_type: 'voice_minutes',
      base_amount: 27,
      refunded_amount: 0,
      rate_used: null,
      amount: null,
      currency: 'usd',
      source_type: 'stripe_payment_intent',
      source_id: 'pi_1',
      stripe_invoice_id: null,
    });
  });

  function sb(insertError: unknown, tasa: unknown = 10) {
    const inserts: unknown[] = [];
    return {
      inserts,
      from: (t: string) => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: t === 'sellers' ? { commission_rate: tasa } : null }) }) }),
        insert: async (fila: unknown) => {
          inserts.push(fila);
          return { error: insertError };
        },
      }),
    };
  }

  it('sin vendedor no hay comisión', async () => {
    const d = sb(null);
    expect(await registrarComisionExtra(d as never, { ...cargo, sellerId: null })).toBe('sin_vendedor');
    expect(d.inserts).toHaveLength(0);
  });

  it('con la migración aplicada se crea; repetida no duplica; un error de la base se propaga para que Stripe reintente', async () => {
    const ok = sb(null);
    expect(await registrarComisionExtra(ok as never, cargo)).toBe('creada');
    expect((ok.inserts[0] as { amount: number }).amount).toBe(2.7);
    expect(await registrarComisionExtra(sb({ code: '23505', message: 'duplicate' }) as never, cargo)).toBe('ya_existe');
    await expect(
      registrarComisionExtra(sb({ code: 'PGRST204', message: "Could not find the 'commission_type' column" }) as never, cargo),
    ).rejects.toThrow();
  });
});
