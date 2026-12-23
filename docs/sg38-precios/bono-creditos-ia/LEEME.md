# SG-38 · Bonificación de créditos de IA (+10 / +15 / +20 %)

**Estado: APLICADO.** Verificado con SELECT en producción el 23-dic-2026. No volver a correrlo.

## Qué hace
- `ai_credit_pack_catalog.bonus_pct` (fuente única del %): ia_25 0 %, ia_50 +10 %, ia_100 +15 %, ia_250 +20 % (Figma `421:176765`).
- `ai_credit_purchases.bonus_credits`: regalo de cada compra, fijado por la base al crearla.
- `fn_aplicar_creditos_compra_ia` suma `credits_amount + bonus_credits` una sola vez.
- **Quita `trg_sync_ai_credits`**: hallazgo del 10-dic. Ese trigger viejo también suma los créditos al pasar a `completed`, además de `trg_aplicar_creditos_compra_ia`, así que hoy la primera compra se acreditaría **dos veces**. Hay 0 compras: nadie quedó con créditos de más.

## No cambia el cobro
Stripe cobra lo mismo (`/api/stripe/purchase-ai-credits` y su metadata no cambian). El regalo es solo de créditos.

## Pantalla
El ERP ya lee `bonus_pct` (`bonosCreditosIa` en `src/lib/stripe/preciosCompras.ts`). Mientras la columna no exista, el % es 0 y el diálogo no muestra bonificación: no promete créditos que la base no acredita. Al aplicar este SQL aparece sola («+10 % de bonificación = 55 en total», filas «Bonificación» y «Créditos que recibes»).

Orden: `1_RESPALDO.sql` → `2_APLICAR.sql` → `4_VERIFICAR.sql`. Deshacer: `3_DESHACER.sql`.
