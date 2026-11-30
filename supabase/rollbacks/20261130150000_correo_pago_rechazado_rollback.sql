-- Rollback de 20261130150000_correo_pago_rechazado.
-- OJO con los datos: las filas `pago_rechazado` ya registradas impedirían volver al CHECK anterior;
-- se borran (son solo el registro de correos ya enviados: el correo no se puede «desenviar»).
delete from public.web_order_email_log where tipo = 'pago_rechazado';
alter table public.web_order_email_log drop constraint if exists web_order_email_log_tipo_check;
alter table public.web_order_email_log add constraint web_order_email_log_tipo_check
  check (tipo = any (array['pedido_pagado'::text, 'compra_pendiente'::text, 'recordatorio_pago'::text]));
