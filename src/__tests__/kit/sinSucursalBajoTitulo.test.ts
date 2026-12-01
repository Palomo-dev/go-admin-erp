/**
 * Guardarraíl (2026-12-01): la sucursal activa no se repite bajo el título.
 *
 * El dueño: «arriba en el header tiene la sucursal y abajito tiene el
 * botoncito de la sucursal». El header global ya dice «Org / Sucursal» y deja
 * cambiarla; el `BranchBadgeActiva` en `debajo` de `PageHeader` (o suelto bajo
 * la cabecera) era un duplicado en ~45 listas.
 *
 * Quedan permitidos, con su motivo:
 * - el header del shell y el del POS, que SON la cabecera;
 * - formularios y detalles de inventario: el celular en modo página no muestra
 *   la sucursal, y ahí importa saber en cuál se mueve el stock (pendiente de
 *   decisión del dueño).
 */
import * as fs from 'fs';
import * as path from 'path';

const RAIZ = path.resolve(__dirname, '..', '..', '..');

const PERMITIDOS: Record<string, string> = {
  'src/components/kit/BranchBadge.tsx': 'la definición',
  'src/components/kit/index.ts': 'la exportación',
  'src/components/inventario/BranchBadge.tsx': 'envoltorio heredado',
  'src/components/shell/header/AppHeader.tsx': 'header del POS en el celular',
  'src/components/pos/venta/CabeceraPos.tsx': 'cabecera del POS',
  'src/components/inicio/ModuloSection.tsx': 'dentro de la tarjeta de un módulo de Inicio, no bajo el título',
  'src/components/inventario/ajustes/AjusteDetalle.tsx': 'detalle de inventario (pendiente)',
  'src/components/inventario/ajustes/FormularioAjuste.tsx': 'formulario de inventario (pendiente)',
  'src/components/inventario/seriales/SerialDetailPage.tsx': 'detalle de inventario (pendiente)',
  'src/components/inventario/transferencias/id/TransferenciaDetalle.tsx': 'detalle de inventario (pendiente)',
  'src/components/inventario/transferencias/nuevo/NuevaTransferenciaForm.tsx': 'formulario de inventario (pendiente)',
};

function archivos(dir: string): string[] {
  const abs = path.join(RAIZ, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return e.name === '__tests__' ? [] : archivos(rel);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [rel] : [];
  });
}

const USOS = [...archivos('src/app'), ...archivos('src/components')].filter((rel) =>
  /<BranchBadgeActiva\b|<BranchBadge\b[^>]*\/>/.test(fs.readFileSync(path.join(RAIZ, rel), 'utf-8')) &&
  // `BranchBadge` con `alcance` es la sucursal de un dato (documento, caja), no la activa.
  !/<BranchBadge\b[^>]*alcance=/.test(fs.readFileSync(path.join(RAIZ, rel), 'utf-8')),
);

describe('La sucursal activa vive en el header global, no bajo el título', () => {
  test('ninguna lista vuelve a pintar el chip de la sucursal activa', () => {
    const nuevos = USOS.filter((rel) => !(rel in PERMITIDOS));
    expect(nuevos).toEqual([]);
  });
});
