import {
  costoDeTokens,
  creditosPorCosto,
  cubreElCosto,
  divisorCostoCredito,
  esModeloProOpenAI,
  proveedorDeModelo,
  skuBaseDeModelo,
} from '../creditosPorCosto';
import { cabeOtroTelefono } from '@/lib/planes/cupoTelefonos';

describe('SG-38 §2.2 créditos por costo real', () => {
  it('sku base y proveedor desde el nombre del modelo', () => {
    expect(skuBaseDeModelo('gpt-5.6-luna')).toBe('gpt_5_6_luna');
    expect(skuBaseDeModelo('claude-haiku-5.5')).toBe('claude_haiku_5_5');
    expect(skuBaseDeModelo('grok-4.3')).toBe('grok_4_3');
    expect(proveedorDeModelo('claude-sonnet-5.5')).toBe('anthropic');
    expect(proveedorDeModelo('grok-4.7')).toBe('xai');
    expect(proveedorDeModelo('gemini-3.8-flash')).toBe('google');
    expect(proveedorDeModelo('gpt-5.6-terra')).toBe('openai');
  });

  it('excluye los modelos «pro» de OpenAI', () => {
    expect(esModeloProOpenAI('gpt-5-pro')).toBe(true);
    expect(esModeloProOpenAI('gpt-5.5-pro')).toBe(true);
    expect(esModeloProOpenAI('gpt-5.6-luna')).toBe(false);
    expect(esModeloProOpenAI('gemini-3.1-pro-preview')).toBe(false);
  });

  it('costo con entrada, salida y razonamiento', () => {
    // 10k entrada a 0,20/M + 2k salida a 1,20/M = 0,002 + 0,0024
    expect(costoDeTokens({ input: 10_000, output: 2_000 }, { input: 0.2, output: 1.2 })).toBeCloseTo(0.0044, 6);
    // razonamiento ya incluido en la salida (OpenAI): no se suma dos veces
    expect(costoDeTokens({ input: 0, output: 1_000, reasoning: 800 }, { input: 1, output: 10 })).toBeCloseTo(0.01, 6);
    // razonamiento aparte (se factura como salida)
    expect(
      costoDeTokens({ input: 0, output: 1_000, reasoning: 1_000, reasoningIncludedInOutput: false }, { input: 1, output: 10 }),
    ).toBeCloseTo(0.02, 6);
    // caché a su tarifa
    expect(costoDeTokens({ input: 1_000_000, cached: 500_000, output: 0 }, { input: 2, output: 12, cached: 0.2 })).toBeCloseTo(1.1, 6);
    expect(costoDeTokens({ input: 1, output: 1 }, { input: null, output: 1 })).toBeNull();
  });

  it('créditos = max(1, ceil(costo / 0,07))', () => {
    expect(divisorCostoCredito()).toBe(0.07);
    expect(creditosPorCosto(0.0044)).toBe(1);
    expect(creditosPorCosto(0.07)).toBe(1);
    expect(creditosPorCosto(0.14)).toBe(2);
    expect(creditosPorCosto(0.15)).toBe(3);
    expect(creditosPorCosto(0)).toBe(1);
  });

  it('el divisor se edita por entorno', () => {
    const antes = process.env.AI_CREDIT_COST_DIVISOR_USD;
    process.env.AI_CREDIT_COST_DIVISOR_USD = '0.05';
    expect(creditosPorCosto(0.15)).toBe(3);
    process.env.AI_CREDIT_COST_DIVISOR_USD = 'x';
    expect(divisorCostoCredito()).toBe(0.07);
    if (antes === undefined) delete process.env.AI_CREDIT_COST_DIVISOR_USD;
    else process.env.AI_CREDIT_COST_DIVISOR_USD = antes;
  });

  it('créditos × precio de venta deben cubrir el costo', () => {
    expect(cubreElCosto(3, 0.2, 0.15)).toBe(true);
    expect(cubreElCosto(1, 0.04, 0.07)).toBe(false);
  });
});

describe('SG-38 §2.4 tope de teléfonos', () => {
  it('sin tope o con cupo', () => {
    expect(cabeOtroTelefono({ maximo: null, usados: 9 })).toBe(true);
    expect(cabeOtroTelefono({ maximo: 1, usados: 0 })).toBe(true);
    expect(cabeOtroTelefono({ maximo: 1, usados: 1 })).toBe(false);
  });
});
