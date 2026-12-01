-- 036_donativo_aplicado_a_capita.sql
--
-- Un donativo puede destinarse, por decisión del donante, a cubrir las cápitas
-- de un hermano. El dinero ya está en la caja: no entra otra vez ni sale. Son
-- dos movimientos en la misma bolsa que se anulan entre sí, el espejo de la
-- reclasificación de cápita a donativo (017):
--
--   1. Egreso "Aplicación de donativo a cápitas": baja el donativo.
--   2. Ingreso de cápita a nombre del hermano: se aplica a sus meses.
--
-- La tabla donativo_aplicacion liga los tres movimientos (el donativo de
-- origen, la salida y el pago) y la base valida que cuadren. Lo aplicado de un
-- donativo, junto con sus ajustes, nunca pasa de lo que se donó.

insert into concepto
  (clave, nombre, naturaleza, tipo_especial, requiere_hermano, requiere_comprobante,
   seleccionable, activo, orden, clasificacion)
values
  ('donativo_a_capita', 'Aplicación de donativo a cápitas', 'egreso', 'otro',
   true, false, false, true, 96, 'ajuste')
on conflict (clave) do nothing;

create table donativo_aplicacion (
  id                     bigint generated always as identity primary key,
  movimiento_donativo_id bigint not null references movimiento(id),
  movimiento_salida_id   bigint not null unique references movimiento(id),
  movimiento_capita_id   bigint not null unique references movimiento(id),
  hermano_id             bigint not null references hermano(id),
  motivo                 text not null,
  autorizado_por         bigint not null references usuario(id),
  creado_en              timestamptz not null default now(),
  creado_por             bigint references usuario(id),
  constraint donativo_aplicacion_motivo_no_vacio check (btrim(motivo) <> '')
);

create index donativo_aplicacion_donativo_idx on donativo_aplicacion (movimiento_donativo_id);

comment on table donativo_aplicacion is
  'Donativo que el donante destinó a las cápitas de un hermano. La salida y el '
  'pago van en la misma bolsa y por el mismo monto: la caja no se mueve.';

create or replace function fn_validar_donativo_aplicacion() returns trigger
language plpgsql as $$
declare
  v_don      movimiento;
  v_sal      movimiento;
  v_cap      movimiento;
  v_clave_d  text;
  v_clave_s  text;
  v_clave_c  text;
  v_aplicado int;
  v_ajustado int;
begin
  -- Se bloquea el donativo para que dos aplicaciones simultáneas no se salten
  -- el tope.
  select * into v_don from movimiento where id = new.movimiento_donativo_id for update;
  select * into v_sal from movimiento where id = new.movimiento_salida_id;
  select * into v_cap from movimiento where id = new.movimiento_capita_id;

  select clave into v_clave_d from concepto where id = v_don.concepto_id;
  select clave into v_clave_s from concepto where id = v_sal.concepto_id;
  select clave into v_clave_c from concepto where id = v_cap.concepto_id;

  if v_don.tipo <> 'ingreso' or v_clave_d <> 'donativo' then
    raise exception 'Solo se puede aplicar un donativo (ingreso con concepto Donativo)';
  end if;
  if v_sal.tipo <> 'egreso' or v_clave_s <> 'donativo_a_capita' then
    raise exception 'La salida debe ser una aplicación de donativo a cápitas';
  end if;
  if v_cap.tipo <> 'ingreso' or v_clave_c <> 'capita' then
    raise exception 'El destino debe ser un pago de cápita';
  end if;
  if v_cap.hermano_id is distinct from new.hermano_id
     or v_sal.hermano_id is distinct from new.hermano_id then
    raise exception 'La salida y el pago deben ser del mismo hermano';
  end if;
  if v_sal.bolsa <> v_don.bolsa or v_cap.bolsa <> v_don.bolsa then
    raise exception 'La aplicación va en la misma bolsa en que entró el donativo';
  end if;
  if v_sal.monto_centavos <> v_cap.monto_centavos then
    raise exception 'La salida del donativo y el pago de cápita deben ser del mismo monto';
  end if;

  select coalesce(sum(s.monto_centavos), 0) into v_aplicado
    from donativo_aplicacion da
    join movimiento s on s.id = da.movimiento_salida_id
   where da.movimiento_donativo_id = new.movimiento_donativo_id;

  select coalesce(sum(a.monto_centavos), 0) into v_ajustado
    from movimiento_ajuste ma
    join movimiento a on a.id = ma.movimiento_ajuste_id
   where ma.movimiento_origen_id = new.movimiento_donativo_id;

  if v_aplicado + v_ajustado + v_sal.monto_centavos > v_don.monto_centavos then
    raise exception
      'Del donativo de % ya se aplicaron % y con este se llegaría a %. No se puede '
      'aplicar más de lo que se donó',
      fn_pesos(v_don.monto_centavos), fn_pesos(v_aplicado + v_ajustado),
      fn_pesos(v_aplicado + v_ajustado + v_sal.monto_centavos);
  end if;

  return new;
end $$;

create trigger tr_validar_donativo_aplicacion before insert on donativo_aplicacion
  for each row execute function fn_validar_donativo_aplicacion();

create or replace function fn_donativo_aplicacion_inmutable() returns trigger
language plpgsql as $$
begin
  raise exception
    'Una aplicación de donativo no se edita ni se borra. Si hubo un error, corrígelo '
    'con un ajuste.';
end $$;

create trigger tr_donativo_aplicacion_inmutable before update or delete on donativo_aplicacion
  for each row execute function fn_donativo_aplicacion_inmutable();

-- El tope de los ajustes (022) también cuenta lo ya aplicado de un donativo:
-- no se puede corregir a la baja dinero que ya cubrió cápitas.
create or replace function fn_ajuste_no_excede() returns trigger
language plpgsql as $$
declare
  v_origen   movimiento;
  v_ajustado int;
  v_aplicado int;
  v_nuevo    int;
begin
  select * into v_origen from movimiento where id = new.movimiento_origen_id;

  select coalesce(sum(a.monto_centavos), 0) into v_ajustado
    from movimiento_ajuste ma
    join movimiento a on a.id = ma.movimiento_ajuste_id
   where ma.movimiento_origen_id = new.movimiento_origen_id
     and ma.movimiento_ajuste_id <> new.movimiento_ajuste_id;

  select coalesce(sum(s.monto_centavos), 0) into v_aplicado
    from donativo_aplicacion da
    join movimiento s on s.id = da.movimiento_salida_id
   where da.movimiento_donativo_id = new.movimiento_origen_id;

  select monto_centavos into v_nuevo from movimiento where id = new.movimiento_ajuste_id;

  if v_aplicado > 0 and v_ajustado + v_aplicado + v_nuevo > v_origen.monto_centavos then
    raise exception
      'De este donativo ya se aplicaron % a cápitas y lleva % en ajustes; con este '
      'ajuste se pasaría del original de %',
      fn_pesos(v_aplicado), fn_pesos(v_ajustado), fn_pesos(v_origen.monto_centavos);
  end if;

  if v_ajustado + v_nuevo > v_origen.monto_centavos then
    raise exception
      'Los ajustes de este movimiento ya suman % y con este llegarían a %, más que el '
      'original de %. Un ajuste corrige el movimiento, no puede dejarlo en negativo',
      fn_pesos(v_ajustado), fn_pesos(v_ajustado + v_nuevo),
      fn_pesos(v_origen.monto_centavos);
  end if;

  return new;
end $$;
