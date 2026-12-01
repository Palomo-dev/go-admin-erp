import { CarritosPage } from '@/components/pos/carritos/CarritosPage';

/**
 * Ventas › Carritos (Figma «Ventas › Carritos — para aprobar (2026-11-30)», sección
 * 3353:212911): carritos de la tienda web en vivo, hermana de Pedidos online. Los datos los pagina
 * el servidor (`GET /api/pos/carritos`); el detalle es una hoja, sin página propia.
 */
export default function CarritosRoute() {
  return <CarritosPage />;
}
