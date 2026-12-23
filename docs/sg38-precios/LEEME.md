# SG-38 · Precios de extras (usuario, sucursal, número) desde una sola fuente

**Estado: APLICADO el 10-dic-2026** con el OK de Juan (ver «Estado al 10-dic-2026» al final). Lo de abajo describe la situación previa.

## Qué hace
`addon_pricing` (por `plan_code` y `addon_type`) es la única fuente del precio del usuario extra,
la sucursal extra y el número de celular. Hoy (SELECT en producción, 9-dic-2026) solo tiene
**3 filas**, todas del plan `esencial` (500 ¢, 2000 ¢ y 4900 ¢). Los planes con clientes
(Ultimate 34, Pro 12, Business 2, Free 1) no tienen fila.

El SQL inserta **12 filas nuevas** y la tabla pasa de **3 a 15**:

| Plan | extra_users | extra_branches | phone_number |
|---|---|---|---|
| free | 500 ¢ (US$5) nueva | 2000 ¢ (US$20) nueva | 4900 ¢ (US$49) nueva |
| pro | 500 nueva | 2000 nueva | 4900 nueva |
| business | 500 nueva | 2000 nueva | 4900 nueva |
| ultimate | 500 nueva | 2000 nueva | 4900 nueva |
| esencial | 500 ya existe (no cambia) | 2000 ya existe | 4900 ya existe |
| enterprise | — (no se incluye) | — | — |

Todas en `usd`, `min_quantity = 1`, `max_quantity = NULL`, `is_active = true`.
La inserción es idempotente (`ON CONFLICT (plan_code, addon_type) DO NOTHING`): correrla dos veces no duplica.

## No cambia ningún cobro existente
`subscription_addons` tiene 0 filas: nadie ha comprado extras. Cada compra crea su precio en
Stripe en el momento; no hay precios fijos de Stripe que cambiar. El IVA 19 % del número lo
suma el cobro (`create-addon-subscription`), no la tabla.

## Orden recomendado
1. `1_RESPALDO_addon_pricing.sql` (copia `bak_addon_pricing_20261209`, cerrada a la API).
2. `2_APLICAR_addon_pricing_5_20.sql`.
3. `4_VERIFICAR.sql` (15 filas; 500/2000/4900 en los 5 planes; 0 complementos).

El código ya subido usa como respaldo 500/2000 cuando un plan no tiene fila, así que el orden
entre el SQL y el código no importa: ambos dan US$5 y US$20. El número **no** tiene respaldo en
código: sin el SQL, en Free/Pro/Business/Ultimate la tarjeta del número se ve pero dice que no
está disponible en el plan.

## Deshacer
`3_DESHACER.sql` borra solo las filas que no estaban en el respaldo (las 12 nuevas) y comprueba
que la tabla quedó igual al respaldo.

## Estado al 10-dic-2026
Juan aprobó las 12 filas y las aplicó Soporte: `addon_pricing` tiene **15 filas** (esencial, free, pro,
business, ultimate × 500/2000/4900, verificado con SELECT el 10-dic). Enterprise sigue sin filas: su SQL
está en `enterprise/` (necesita otro OK). La bonificación de créditos de IA está en `bono-creditos-ia/`.
