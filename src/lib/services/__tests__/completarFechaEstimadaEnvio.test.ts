/**
 * Envío creado con `expected_delivery_date` vacío (el pedido aún no tenía sus tiempos, caso real de
 * orgs 333 y 338): al terminar de confirmar se copia el día del pedido, solo si el envío sigue vacío.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

jest.mock('@/lib/supabase/config', () => ({ supabase: { from: jest.fn() } }));
jest.mock('../organizationTimezoneService', () => ({ getOrganizationTimezone: jest.fn(async () => 'America/Bogota') }));
jest.spyOn(console, 'warn').mockImplementation(() => {});

import { deliveryIntegrationService } from '../deliveryIntegrationService';

function cliente(estimado: string | null) {
  const llamadas: { tabla: string; metodo: string; args: unknown[] }[] = [];
  const from = (tabla: string) => {
    const c: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'update', 'is']) {
      c[m] = (...args: unknown[]) => {
        llamadas.push({ tabla, metodo: m, args });
        return c;
      };
    }
    c.maybeSingle = async () => ({ data: { estimated_delivery_at: estimado }, error: null });
    c.then = (ok: (r: unknown) => unknown) => Promise.resolve({ error: null }).then(ok);
    return c;
  };
  return { client: { from } as unknown as SupabaseClient, llamadas };
}

describe('completarFechaEstimadaEnvio', () => {
  test('copia el día del pedido (en la zona de la org) solo al envío sin fecha', async () => {
    const { client, llamadas } = cliente('2026-12-16T03:00:00Z'); // 15-dic 22:00 en Bogotá
    await deliveryIntegrationService.completarFechaEstimadaEnvio(client, 'w1', 358);
    const update = llamadas.find((l) => l.tabla === 'shipments' && l.metodo === 'update');
    expect(update?.args[0]).toEqual({ expected_delivery_date: '2026-12-15' });
    expect(llamadas).toContainEqual({ tabla: 'shipments', metodo: 'is', args: ['expected_delivery_date', null] });
    expect(llamadas).toContainEqual({ tabla: 'shipments', metodo: 'eq', args: ['organization_id', 358] });
  });

  test('pedido sin fecha: no escribe nada', async () => {
    const { client, llamadas } = cliente(null);
    await deliveryIntegrationService.completarFechaEstimadaEnvio(client, 'w1', 358);
    expect(llamadas.some((l) => l.tabla === 'shipments')).toBe(false);
  });
});
