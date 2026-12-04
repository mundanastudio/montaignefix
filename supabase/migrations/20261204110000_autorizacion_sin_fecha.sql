-- Autorizaciones: la fecha de salida pasa a ser opcional ("Sin fecha definida"),
-- para salidas que se repiten durante semanas o meses.
alter table montaigne_fix.authorizations alter column exit_date drop not null;

comment on column montaigne_fix.authorizations.exit_date is
  'Fecha de salida. Vacía = sin fecha definida (salida habitual durante un periodo).';
