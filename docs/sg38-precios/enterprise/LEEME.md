# SG-38 · Precios de extras del plan Enterprise (`addon_pricing`)

**Estado: PREPARADO, SIN APLICAR.** Necesita un OK nuevo y explícito de Juan (punto 7 de sus decisiones del 10-dic-2026).

- Inserta 3 filas `plan_code = 'enterprise'`: usuario extra 500 ¢, sucursal extra 2000 ¢, número 4900 ¢ (usd, mínimo 1, sin máximo, activas). Iguales a los otros 5 planes.
- La tabla pasa de 15 a 18 filas. Idempotente.
- No toca `pricing_config` ni `/api/pricing/enterprise`.
- El código ya lo lee solo: `precioComplemento` (`src/lib/stripe/preciosCompras.ts`) resuelve el `plan_code` de la organización con `get_current_plan` y busca su fila en `addon_pricing`. Sin filas, Enterprise usa el respaldo 500/2000 y el número sale «No disponible en tu plan»; con filas, usa las de la tabla.

Orden: `1_RESPALDO.sql` → `2_APLICAR.sql` → `4_VERIFICAR.sql`. Deshacer: `3_DESHACER.sql`.
