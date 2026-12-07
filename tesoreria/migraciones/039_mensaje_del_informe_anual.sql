-- 039_mensaje_del_informe_anual.sql
--
-- El informe anual que se lee en la tenida de informes y elecciones lleva,
-- además del texto que arma el sistema con las cifras, un mensaje del tesorero:
-- la historia del año que las cifras no cuentan (cómo se recibió la tesorería,
-- quién llevó el cargo). Igual que el mensaje mensual (034), va en una tabla
-- propia y se puede escribir aunque el ejercicio ya esté cerrado.
--
-- No es dinero: se puede corregir y borrar. Cada cambio queda en la bitácora.

create table informe_anual_mensaje (
  anio            int primary key references ejercicio(anio),
  mensaje         text not null,
  creado_en       timestamptz not null default now(),
  creado_por      bigint references usuario(id),
  actualizado_en  timestamptz not null default now(),
  actualizado_por bigint references usuario(id),
  constraint informe_anual_mensaje_no_vacio check (btrim(mensaje) <> ''),
  constraint informe_anual_mensaje_largo check (char_length(mensaje) <= 6000)
);

comment on table informe_anual_mensaje is
  'Mensaje del tesorero para el informe anual. Se imprime junto al texto que el '
  'sistema arma con las cifras del ejercicio.';

create trigger tr_informe_anual_mensaje_toca before update on informe_anual_mensaje
  for each row execute function fn_toca_timestamp();
