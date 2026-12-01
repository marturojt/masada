-- 038_bolsa_sin_fondos.sql
--
-- No puede salir dinero de una bolsa que no lo tiene. Caso real: el 12 de
-- noviembre de 2026 se registró un egreso de papelería en efectivo cuando el
-- efectivo estaba en cero (recién contado en el arqueo inicial), y la bolsa
-- quedó en negativo hasta el retiro del 30 de noviembre.
--
-- La regla: un egreso o un traspaso no puede dejar su bolsa en negativo, ni el
-- día en que se registra ni ningún día posterior del ejercicio (un egreso con
-- fecha atrasada también le quita fondos a lo que vino después). Se cuenta día
-- por día: el orden de captura dentro del mismo día no importa.
--
-- Solo vale desde el mes en que arranca el control por bolsa (bolsas_desde, o
-- enero si el ejercicio lo lleva desde el inicio): antes de eso el reparto
-- entre banco y efectivo no era confiable y no se juzga.
--
-- No se juzgan los movimientos de clasificación 'ajuste' (correcciones de
-- captura y reclasificaciones): no son dinero que salga, corrigen o cambian de
-- concepto lo que ya está.
--
-- No se revisa lo ya registrado: la regla aplica a lo que se capture de aquí
-- en adelante.

-- El saldo más bajo de una bolsa desde un día hasta el fin del ejercicio, y el
-- primer día en que se alcanza.
create or replace function fn_bolsa_minimo_desde(p_anio int, p_bolsa text, p_desde date)
returns table (saldo int, fecha date)
language sql stable as $$
  with deltas as (
    select make_date(e.anio, 1, 1) as f,
           case p_bolsa when 'banco' then e.apertura_banco_centavos
                        else e.apertura_efectivo_centavos end as delta
      from ejercicio e where e.anio = p_anio
    union all
    select m.fecha, case m.tipo when 'ingreso' then m.monto_centavos else -m.monto_centavos end
      from movimiento m where m.ejercicio_anio = p_anio and m.bolsa = p_bolsa
    union all
    select t.fecha, t.monto_centavos
      from traspaso t where t.ejercicio_anio = p_anio and t.a_bolsa = p_bolsa
    union all
    select t.fecha, -t.monto_centavos
      from traspaso t where t.ejercicio_anio = p_anio and t.de_bolsa = p_bolsa
  ), por_dia as (
    select f, sum(delta)::int as delta from deltas group by f
  ), acumulado as (
    select f, (sum(delta) over (order by f))::int as saldo from por_dia
  )
  select a.saldo, a.f
    from acumulado a
   where a.f >= p_desde
   order by a.saldo, a.f
   limit 1
$$;

-- ¿Cuenta la regla en esa fecha? Desde bolsas_desde, o todo el año si no hay.
create or replace function fn_bolsa_controlada(p_anio int, p_fecha date)
returns boolean language sql stable as $$
  select p_fecha >= coalesce(e.bolsas_desde, make_date(e.anio, 1, 1))
    from ejercicio e where e.anio = p_anio
$$;

create or replace function fn_bolsa_nombre(p_bolsa text) returns text
language sql immutable as $$
  select case p_bolsa when 'banco' then 'el banco' else 'el efectivo' end
$$;

create or replace function fn_validar_fondos_movimiento() returns trigger
language plpgsql as $$
declare
  v_clasif text;
  v_min    record;
begin
  if new.tipo <> 'egreso' then
    return new;
  end if;
  select clasificacion into v_clasif from concepto where id = new.concepto_id;
  if v_clasif = 'ajuste' then
    return new;
  end if;
  if not coalesce(fn_bolsa_controlada(new.ejercicio_anio, new.fecha), false) then
    return new;
  end if;

  select * into v_min from fn_bolsa_minimo_desde(new.ejercicio_anio, new.bolsa, new.fecha);
  if v_min.saldo < 0 then
    raise exception
      'No hay fondos suficientes en %: con este egreso de % faltarían % el %. '
      'Registra antes el traspaso o el ingreso que lo cubre, o elige la otra bolsa',
      fn_bolsa_nombre(new.bolsa), fn_pesos(new.monto_centavos), fn_pesos(-v_min.saldo),
      to_char(v_min.fecha, 'DD/MM/YYYY');
  end if;
  return new;
end $$;

-- AFTER: la fila ya cuenta en el saldo cuando se revisa.
create trigger tr_validar_fondos_movimiento
  after insert or update of tipo, bolsa, monto_centavos, fecha on movimiento
  for each row execute function fn_validar_fondos_movimiento();

create or replace function fn_validar_fondos_traspaso() returns trigger
language plpgsql as $$
declare
  v_min record;
begin
  if not coalesce(fn_bolsa_controlada(new.ejercicio_anio, new.fecha), false) then
    return new;
  end if;

  select * into v_min from fn_bolsa_minimo_desde(new.ejercicio_anio, new.de_bolsa, new.fecha);
  if v_min.saldo < 0 then
    raise exception
      'No hay fondos suficientes en %: con este traspaso de % faltarían % el %. '
      'Revisa la dirección del traspaso y el monto',
      fn_bolsa_nombre(new.de_bolsa), fn_pesos(new.monto_centavos), fn_pesos(-v_min.saldo),
      to_char(v_min.fecha, 'DD/MM/YYYY');
  end if;
  return new;
end $$;

create trigger tr_validar_fondos_traspaso
  after insert or update of de_bolsa, monto_centavos, fecha on traspaso
  for each row execute function fn_validar_fondos_traspaso();
