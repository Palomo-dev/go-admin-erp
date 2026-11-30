-- GO-tienda · Correo «Tu pago no se aprobó» al comprador (aprobado por el dueño, 2026-11-30).
--
-- La tienda manda el correo ~10 minutos después de que la pasarela rechaza el pago (o el anticipo
-- de una contraentrega), solo si el pedido sigue sin pagar y no hubo otro intento aprobado o
-- pendiente. Tope: 1 cada 6 horas y 2 por pedido. El control de envíos vive en
-- `web_order_email_log` (el mismo registro de «Termina tu pago» y «Compra pendiente»): solo hace
-- falta admitir el tipo nuevo. Aditiva: no cambia ninguna fila.

alter table public.web_order_email_log drop constraint if exists web_order_email_log_tipo_check;
alter table public.web_order_email_log add constraint web_order_email_log_tipo_check
  check (tipo = any (array['pedido_pagado'::text, 'compra_pendiente'::text, 'recordatorio_pago'::text, 'pago_rechazado'::text]));
