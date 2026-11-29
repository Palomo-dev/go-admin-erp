jest.mock('@/lib/supabase/config', () => ({ supabase: {} }));

import { destinoValido, ErrorRedireccion, normalizarRutaTienda, rutaCategoriaTienda } from '../websiteRedirectsService';

describe('websiteRedirectsService (reglas puras)', () => {
  it('normaliza la ruta de la tienda', () => {
    expect(normalizarRutaTienda('/categorias/vieja/')).toBe('/categorias/vieja');
    expect(normalizarRutaTienda('categorias//vieja?page=2#x')).toBe('/categorias/vieja');
    expect(normalizarRutaTienda('/')).toBe('/');
    expect(rutaCategoriaTienda('hogar')).toBe('/categorias/hogar');
  });

  it('solo acepta destinos internos y distintos del origen', () => {
    expect(destinoValido('/categorias/vieja', '/categorias/nueva')).toBe(true);
    expect(destinoValido('/categorias/vieja', 'https://otro.test')).toBe(false);
    expect(destinoValido('/categorias/vieja', '//otro.test')).toBe(false);
    expect(destinoValido('/categorias/vieja', '/categorias/vieja/')).toBe(false);
    expect(destinoValido('/a', '/b c')).toBe(false);
  });

  it('reconoce la tabla ausente (migración pendiente) sin tratarla como fallo', () => {
    expect(new ErrorRedireccion({ code: 'PGRST205', message: "Could not find the table 'public.website_redirects' in the schema cache" }).sinTabla).toBe(true);
    expect(new ErrorRedireccion({ code: '42P01' }).sinTabla).toBe(true);
    expect(new ErrorRedireccion({ code: '42501' }).sinPermiso).toBe(true);
    expect(new ErrorRedireccion({ code: '23505', message: 'duplicate' }).sinTabla).toBe(false);
  });
});
