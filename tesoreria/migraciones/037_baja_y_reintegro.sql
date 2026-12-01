-- 037_baja_y_reintegro.sql
--
-- La baja no perdona la deuda. Caso real: dos aprendices dados de baja el 9 de
-- noviembre de 2026 por falta de asistencia y pago, sin un solo pago en el año.
--
-- 1. Al dar de baja, lo vencido hasta el mes de la baja (inclusive) se sigue
--    debiendo; los meses posteriores se cancelan. Si alguno ya estaba pagado
--    por adelantado, ese pago vuelve a ser saldo a favor.
-- 2. Cada baja queda en un historial (hermano_baja) que no se borra.
-- 3. El reintegro es por regularización: genera la cuota de regularización
--    (cuesta lo mismo que una afiliación, la ceremonia es distinta) y la logia
--    decide ahí mismo si el atrasado se sigue cobrando o se condona.
-- 4. fn_asignar_capita salta los meses en que el hermano estuvo de baja, para
--    que al reasignarle la modalidad no se le cobre ese hueco.

-- ─────────────────────────────────────────────────────────────────────────────
-- Motivos de baja del formato de la Gran Logia
-- ─────────────────────────────────────────────────────────────────────────────

alter table hermano drop constraint hermano_motivo_baja_check;
alter table hermano add constraint hermano_motivo_baja_check check (
  motivo_baja in ('plancha_de_quite', 'irradiacion', 'falta_asistencia_pago', 'defuncion',
                  'traslado', 'suspension', 'expulsion', 'otro')
);

-- ─────────────────────────────────────────────────────────────────────────────
-- Historial de bajas
-- ─────────────────────────────────────────────────────────────────────────────

create table hermano_baja (
  id                      bigint generated always as identity primary key,
  hermano_id              bigint not null references hermano(id),
  fecha_baja              date not null,
  motivo_baja             text not null,
  notas                   text,
  fecha_reintegro         date,
  decision_atrasado       text check (decision_atrasado in ('cobrar', 'condonar')),
  motivo_decision         text,
  cuota_regularizacion_id bigint references cuota_grado_cargo(id),
  creado_en               timestamptz not null default now(),
  creado_por              bigint references usuario(id),
  reintegrado_en          timestamptz,
  reintegrado_por         bigint references usuario(id),
  constraint hermano_baja_reintegro_completo check (
    (fecha_reintegro is null) = (decision_atrasado is null)
    and (fecha_reintegro is null) = (motivo_decision is null)
  ),
  constraint hermano_baja_motivo_decision check (
    motivo_decision is null or btrim(motivo_decision) <> ''
  ),
  constraint hermano_baja_reintegro_posterior check (
    fecha_reintegro is null or fecha_reintegro > fecha_baja
  )
);

create unique index hermano_baja_una_abierta on hermano_baja (hermano_id)
  where fecha_reintegro is null;

comment on table hermano_baja is
  'Cada periodo de baja de un hermano y, si volvió, su reintegro: la cuota de '
  'regularización y qué decidió la logia sobre el atrasado. No se borra.';

create trigger tr_hermano_baja_no_borrar before delete on hermano_baja
  for each row execute function fn_prohibir_borrado();

create or replace function fn_hermano_baja_protegida() returns trigger
language plpgsql as $$
begin
  if old.fecha_reintegro is not null
     and (new.fecha_baja, new.fecha_reintegro, new.decision_atrasado, new.cuota_regularizacion_id)
         is distinct from
         (old.fecha_baja, old.fecha_reintegro, old.decision_atrasado, old.cuota_regularizacion_id)
  then
    raise exception 'Ese reintegro ya se registró: sus fechas y su decisión no se cambian';
  end if;
  if new.hermano_id <> old.hermano_id then
    raise exception 'Una baja no cambia de hermano';
  end if;
  return new;
end $$;

create trigger tr_hermano_baja_protegida before update on hermano_baja
  for each row execute function fn_hermano_baja_protegida();

-- Las bajas que ya existan pasan al historial.
insert into hermano_baja (hermano_id, fecha_baja, motivo_baja)
select id, fecha_baja, motivo_baja from hermano where estatus = 'baja';

-- ¿Al hermano le corresponde cápita en ese mes? No, si estaba de baja: desde
-- el mes siguiente a la baja hasta antes del reintegro. Si se reintegró antes
-- del día 15 paga ese mes; del 15 en adelante, desde el siguiente (la misma
-- regla del alta).
create or replace function fn_capita_corresponde(p_hermano bigint, p_periodo date)
returns boolean language sql stable as $$
  select not exists (
    select 1 from hermano_baja b
     where b.hermano_id = p_hermano
       and p_periodo > date_trunc('month', b.fecha_baja)::date
       and (b.fecha_reintegro is null
            or p_periodo < case when extract(day from b.fecha_reintegro) < 15
                                then date_trunc('month', b.fecha_reintegro)::date
                                else (date_trunc('month', b.fecha_reintegro) + interval '1 month')::date
                           end)
  )
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- La regularización como cuota de grado
-- ─────────────────────────────────────────────────────────────────────────────

alter table cuota_grado_cargo drop constraint cuota_grado_cargo_tipo_evento_check;
alter table cuota_grado_cargo add constraint cuota_grado_cargo_tipo_evento_check check (
  tipo_evento in ('iniciacion', 'afiliacion', 'aumento_salario', 'exaltacion', 'regularizacion')
);

alter table tarifa_grado drop constraint tarifa_grado_tipo_evento_check;
alter table tarifa_grado add constraint tarifa_grado_tipo_evento_check check (
  tipo_evento in ('iniciacion', 'aumento_salario', 'exaltacion', 'afiliacion', 'regularizacion')
);

insert into concepto
  (clave, nombre, naturaleza, tipo_especial, requiere_hermano, requiere_comprobante,
   seleccionable, activo, orden, clasificacion)
select 'cuota_regularizacion', 'Cuota de regularización', 'ingreso', 'cuota_grado',
       c.requiere_hermano, c.requiere_comprobante, c.seleccionable, true, c.orden,
       c.clasificacion
  from concepto c where c.clave = 'cuota_afiliacion'
on conflict (clave) do nothing;

create or replace function fn_cuota_tipo_de_concepto(p_concepto bigint) returns text
language sql stable as $$
  select substr(c.clave, 7)
    from concepto c
   where c.id = p_concepto
     and c.tipo_especial = 'cuota_grado'
     and c.clave in ('cuota_iniciacion', 'cuota_afiliacion', 'cuota_aumento_salario',
                     'cuota_exaltacion', 'cuota_regularizacion')
$$;

-- Tarifa de la regularización: la propia si se capturó, si no la de afiliación,
-- que cuesta lo mismo.
create or replace function fn_tarifa_regularizacion() returns int
language sql stable as $$
  select coalesce(
    (select monto_centavos from v_tarifa_vigente where tipo_evento = 'regularizacion'),
    (select monto_centavos from v_tarifa_vigente where tipo_evento = 'afiliacion')
  )
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Baja
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function fn_dar_de_baja(
  p_hermano bigint,
  p_fecha   date,
  p_motivo  text,
  p_notas   text default null
) returns bigint
language plpgsql as $$
declare
  v_h        hermano;
  v_baja_id  bigint;
  v_corte    date := date_trunc('month', p_fecha)::date;
begin
  select * into v_h from hermano where id = p_hermano for update;
  if v_h.id is null then
    raise exception 'Ese hermano no está en el padrón';
  end if;
  if v_h.estatus <> 'activo' then
    raise exception 'Solo se da de baja a un hermano activo';
  end if;
  if p_fecha < v_h.fecha_ingreso then
    raise exception 'La fecha de baja no puede ser anterior a la de ingreso';
  end if;

  -- Una exención en un mes posterior a la baja se quita antes, a mano: no se
  -- decide sola.
  if exists (
    select 1 from capita_cargo cc
      join capita_condonacion co on co.capita_cargo_id = cc.id
      join ejercicio e on e.anio = cc.ejercicio_anio
     where cc.hermano_id = p_hermano and cc.estado = 'vigente'
       and cc.clase = 'mensual' and cc.periodo > v_corte and e.estado <> 'cerrado'
  ) then
    raise exception
      'Hay un mes exento posterior a la baja. Quita esa exención antes de dar de baja';
  end if;

  update hermano set estatus = 'baja', fecha_baja = p_fecha, motivo_baja = p_motivo
   where id = p_hermano;

  insert into hermano_baja (hermano_id, fecha_baja, motivo_baja, notas, creado_por)
  values (p_hermano, p_fecha, p_motivo, nullif(btrim(p_notas), ''), fn_usuario_actual())
  returning id into v_baja_id;

  -- Los meses posteriores a la baja dejan de cobrarse. Si alguno ya tenía
  -- pago, ese pago vuelve a ser saldo a favor. Lo de antes no se toca: se
  -- sigue debiendo. La promoción (anual) ya se debía desde que se asignó.
  delete from capita_aplicacion ca
   using capita_cargo cc, ejercicio e
   where ca.capita_cargo_id = cc.id and e.anio = cc.ejercicio_anio
     and cc.hermano_id = p_hermano and cc.estado = 'vigente'
     and cc.clase = 'mensual' and cc.periodo > v_corte and e.estado <> 'cerrado';

  update capita_cargo cc
     set estado = 'cancelado',
         motivo_cancelacion = 'posterior a la baja',
         cancelado_por = fn_usuario_actual(),
         cancelado_en = now()
    from ejercicio e
   where e.anio = cc.ejercicio_anio
     and cc.hermano_id = p_hermano and cc.estado = 'vigente'
     and cc.clase = 'mensual' and cc.periodo > v_corte and e.estado <> 'cerrado';

  -- El plan del año de la baja termina en ese mes; los de años posteriores
  -- dejan de estar vigentes.
  update capita_plan p
     set mes_hasta = extract(month from p_fecha)::int,
         monto_total_centavos = greatest(
           p.monto_total_centavos
             - p.monto_mensual_centavos * (p.mes_hasta - extract(month from p_fecha)::int),
           0),
         actualizado_por = fn_usuario_actual()
   where p.hermano_id = p_hermano and p.vigente
     and p.modalidad <> 'promocion'
     and p.ejercicio_anio = extract(year from p_fecha)::int
     and p.mes_desde <= extract(month from p_fecha)::int
     and p.mes_hasta > extract(month from p_fecha)::int;

  update capita_plan p
     set vigente = false, actualizado_por = fn_usuario_actual()
    from ejercicio e
   where e.anio = p.ejercicio_anio and e.estado <> 'cerrado'
     and p.hermano_id = p_hermano and p.vigente
     and p.modalidad <> 'promocion'
     and make_date(p.ejercicio_anio, p.mes_desde, 1) > v_corte;

  return v_baja_id;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- Reintegro por regularización
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function fn_reintegrar(
  p_hermano        bigint,
  p_fecha          date,
  p_monto          int,
  p_decision       text,
  p_motivo         text,
  p_autorizado_por bigint
) returns bigint
language plpgsql as $$
declare
  v_h       hermano;
  v_baja    hermano_baja;
  v_monto   int;
  v_cuota   bigint;
  r         record;
begin
  select * into v_h from hermano where id = p_hermano for update;
  if v_h.id is null then
    raise exception 'Ese hermano no está en el padrón';
  end if;
  if v_h.estatus <> 'baja' then
    raise exception 'Solo se reintegra a un hermano que está de baja';
  end if;

  select * into v_baja from hermano_baja
   where hermano_id = p_hermano and fecha_reintegro is null;
  if v_baja.id is null then
    raise exception 'No se encontró la baja de este hermano en el historial';
  end if;
  if p_fecha <= v_baja.fecha_baja then
    raise exception 'El reintegro tiene que ser posterior a la baja del %',
      to_char(v_baja.fecha_baja, 'DD/MM/YYYY');
  end if;
  if p_decision is null or p_decision not in ('cobrar', 'condonar') then
    raise exception 'Falta decidir si el atrasado se sigue cobrando o se condona';
  end if;
  if p_motivo is null or btrim(p_motivo) = '' then
    raise exception 'Falta el motivo de la decisión sobre el atrasado';
  end if;

  v_monto := coalesce(p_monto, fn_tarifa_regularizacion());
  if v_monto is null or v_monto <= 0 then
    raise exception 'Falta el monto de la regularización: no hay tarifa capturada';
  end if;

  insert into cuota_grado_cargo (hermano_id, tipo_evento, monto_centavos, fecha, notas, creado_por)
  values (p_hermano, 'regularizacion', v_monto, p_fecha,
          'Reintegro tras la baja del ' || to_char(v_baja.fecha_baja, 'DD/MM/YYYY'),
          fn_usuario_actual())
  returning id into v_cuota;

  -- Condonar es cubrir con exención todo lo que quedó debiendo hasta la baja.
  if p_decision = 'condonar' then
    for r in
      select x.capita_cargo_id, x.saldo_centavos
        from v_adeudo_capita_mes x
       where x.hermano_id = p_hermano
         and x.saldo_centavos > 0
         and x.periodo <= date_trunc('month', v_baja.fecha_baja)::date
    loop
      insert into capita_condonacion
        (capita_cargo_id, monto_centavos, motivo, autorizado_por, creado_por)
      values (r.capita_cargo_id, r.saldo_centavos, 'Reintegro: ' || p_motivo,
              p_autorizado_por, fn_usuario_actual())
      on conflict (capita_cargo_id) do update
        set monto_centavos = capita_condonacion.monto_centavos + excluded.monto_centavos,
            motivo = excluded.motivo,
            autorizado_por = excluded.autorizado_por,
            autorizado_en = now();
    end loop;
  end if;

  update hermano_baja
     set fecha_reintegro = p_fecha,
         decision_atrasado = p_decision,
         motivo_decision = p_motivo,
         cuota_regularizacion_id = v_cuota,
         reintegrado_en = now(),
         reintegrado_por = fn_usuario_actual()
   where id = v_baja.id;

  update hermano set estatus = 'activo', fecha_baja = null, motivo_baja = null
   where id = p_hermano;

  insert into hermano_grado (hermano_id, grado, fecha, tipo_evento, notas, creado_por)
  values (p_hermano, v_h.grado, p_fecha, 'regularizacion',
          'Reintegro tras la baja del ' || to_char(v_baja.fecha_baja, 'DD/MM/YYYY'),
          fn_usuario_actual())
  on conflict (hermano_id, tipo_evento, fecha) do nothing;

  return v_baja.id;
end $$;

-- ─────────────────────────────────────────────────────────────────────────────
-- fn_asignar_capita: la de 031 sin cobrar los meses de baja
-- ─────────────────────────────────────────────────────────────────────────────

create or replace function fn_asignar_capita(
  p_hermano_id       bigint,
  p_anio             int,
  p_modalidad        text,
  p_mes_promocion    int default null,
  p_autorizado_por   bigint default null,
  p_motivo           text default null,
  p_monto_promocion  int default null
) returns bigint
language plpgsql as $$
declare
  v_ej            ejercicio;
  v_h             hermano;
  v_mes_alta      int;
  v_mes_baja      int;
  v_cubierto      int := 0;
  v_total         int;
  v_plan_anterior bigint;
  v_plan_id       bigint;
  v_mes           int;
  v_periodo       date;
begin
  select * into v_ej from ejercicio where anio = p_anio;
  if v_ej.anio is null then
    raise exception 'No existe el ejercicio %', p_anio;
  end if;
  if v_ej.estado = 'cerrado' then
    raise exception 'El ejercicio % está cerrado', p_anio;
  end if;

  select * into v_h from hermano where id = p_hermano_id;
  if v_h.id is null then
    raise exception 'Ese hermano no está en el padrón';
  end if;

  -- Una promoción con pagos vigente no se reasigna por aquí: el cargo pagado
  -- sobrevive y nacerían meses duplicados (el estado de 11,000 que ya pasó).
  -- El camino correcto es la conversión, que salda la promoción en lo pagado.
  if exists (
    select 1 from capita_cargo cc
     where cc.hermano_id = p_hermano_id
       and cc.ejercicio_anio = p_anio
       and cc.estado = 'vigente'
       and cc.clase = 'promocion'
       and exists (select 1 from capita_aplicacion ca where ca.capita_cargo_id = cc.id)
  ) then
    raise exception
      'Este hermano tiene una promoción con pagos. Cambiarle la modalidad por aquí '
      'duplicaría cargos: usa "Convertir la promoción a mensual" en su ficha de cápitas';
  end if;

  -- Mes en que empieza a contar dentro del ejercicio, y último mes exigible.
  -- Quien ingresa antes del día 15 paga ese mes; del 15 en adelante, empieza
  -- el mes siguiente. Ingresar del 15 de diciembre en adelante ya es del año
  -- siguiente.
  v_mes_alta := case
    when v_h.fecha_ingreso >= make_date(p_anio, 12, 15) then null
    when v_h.fecha_ingreso < make_date(p_anio, 1, 1) then 1
    when extract(day from v_h.fecha_ingreso)::int < 15
      then extract(month from v_h.fecha_ingreso)::int
    else extract(month from v_h.fecha_ingreso)::int + 1
  end;

  if v_mes_alta is null then
    raise exception
      'El hermano ingresó el % y su cápita empieza en el año siguiente, no le '
      'corresponde cápita de %',
      to_char(v_h.fecha_ingreso, 'DD/MM/YYYY'), p_anio;
  end if;

  v_mes_baja := case
    when v_h.fecha_baja is not null and extract(year from v_h.fecha_baja)::int = p_anio
      then extract(month from v_h.fecha_baja)::int
    when v_h.fecha_baja is not null and extract(year from v_h.fecha_baja)::int < p_anio
      then 0
    else 12
  end;

  if v_mes_baja = 0 then
    raise exception 'Ese hermano causó baja antes de %, no le corresponde cápita', p_anio;
  end if;

  -- Reglas de modalidad según el mes de alta.
  if p_modalidad = 'promocion' and v_mes_alta > 1 then
    raise exception
      'La promoción es solo para quien está desde enero. Este hermano ingresó en el mes %, '
      'le corresponde prorrateo', v_mes_alta;
  end if;
  if p_modalidad = 'prorrateo' and v_mes_alta = 1 then
    raise exception
      'El prorrateo es para quien ingresa dentro del año. Este hermano ya estaba desde enero, '
      'le corresponde mensual o promoción';
  end if;
  if p_modalidad = 'mensual' and v_mes_alta > 1 then
    raise exception
      'Este hermano ingresó en el mes %, su modalidad es prorrateo', v_mes_alta;
  end if;

  -- Los meses que quedaron fuera de lo que le corresponde (por ejemplo, el mes
  -- de ingreso cuando entró del 15 en adelante) se cancelan aunque tengan pago:
  -- ese pago vuelve a ser saldo a favor del hermano, para aplicarlo a un mes que
  -- sí le toca. Una exención en esos meses se quita antes, a mano.
  if exists (
    select 1 from capita_cargo cc
      join capita_condonacion co on co.capita_cargo_id = cc.id
     where cc.hermano_id = p_hermano_id and cc.ejercicio_anio = p_anio
       and cc.estado = 'vigente' and cc.clase = 'mensual'
       and (extract(month from cc.periodo)::int not between v_mes_alta and v_mes_baja
            or not fn_capita_corresponde(p_hermano_id, cc.periodo))
  ) then
    raise exception
      'Hay un mes exento fuera de los meses que le corresponden. Quita esa exención '
      'antes de cambiar la modalidad';
  end if;

  delete from capita_aplicacion ca
   using capita_cargo cc
   where ca.capita_cargo_id = cc.id
     and cc.hermano_id = p_hermano_id and cc.ejercicio_anio = p_anio
     and cc.estado = 'vigente' and cc.clase = 'mensual'
     and (extract(month from cc.periodo)::int not between v_mes_alta and v_mes_baja
          or not fn_capita_corresponde(p_hermano_id, cc.periodo));

  update capita_cargo cc
     set estado = 'cancelado',
         motivo_cancelacion = 'fuera de los meses que le corresponden',
         cancelado_por = fn_usuario_actual(),
         cancelado_en = now()
   where cc.hermano_id = p_hermano_id and cc.ejercicio_anio = p_anio
     and cc.estado = 'vigente' and cc.clase = 'mensual'
     and (extract(month from cc.periodo)::int not between v_mes_alta and v_mes_baja
          or not fn_capita_corresponde(p_hermano_id, cc.periodo));

  -- Lo ya cubierto del ejercicio, en pagos y en exenciones.
  select coalesce(sum(
           coalesce((select sum(ca.monto_aplicado_centavos) from capita_aplicacion ca
                      where ca.capita_cargo_id = cc.id), 0)
           + coalesce((select sum(co.monto_centavos) from capita_condonacion co
                        where co.capita_cargo_id = cc.id), 0)
         ), 0)
    into v_cubierto
    from capita_cargo cc
   where cc.hermano_id = p_hermano_id
     and cc.ejercicio_anio = p_anio
     and cc.estado = 'vigente';

  -- Los meses sin nada cubierto se cancelan; los que ya tienen algo se conservan.
  update capita_cargo cc
     set estado = 'cancelado',
         motivo_cancelacion = coalesce(p_motivo, 'cambio de modalidad de cápita'),
         cancelado_por = fn_usuario_actual(),
         cancelado_en = now()
   where cc.hermano_id = p_hermano_id
     and cc.ejercicio_anio = p_anio
     and cc.estado = 'vigente'
     and not exists (select 1 from capita_aplicacion ca where ca.capita_cargo_id = cc.id)
     and not exists (select 1 from capita_condonacion co where co.capita_cargo_id = cc.id);

  select id into v_plan_anterior
    from capita_plan
   where hermano_id = p_hermano_id and ejercicio_anio = p_anio and vigente;

  update capita_plan set vigente = false
   where hermano_id = p_hermano_id and ejercicio_anio = p_anio and vigente;

  -- Total esperado según la modalidad.
  if p_modalidad = 'promocion' then
    if p_monto_promocion is not null and p_monto_promocion <= 0 then
      raise exception 'El monto de la dispensa debe ser mayor que cero';
    end if;
    v_total := coalesce(p_monto_promocion, v_ej.capita_promocion_centavos) - v_cubierto;
    if v_total <= 0 then
      raise exception
        'La promoción no procede: este hermano ya cubrió % del ejercicio, igual o más que '
        'la promoción de %',
        (v_cubierto::numeric / 100)::text,
        (coalesce(p_monto_promocion, v_ej.capita_promocion_centavos)::numeric / 100)::text;
    end if;
  else
    v_total := v_ej.capita_mensual_centavos
                 * (select count(*)::int from generate_series(v_mes_alta, v_mes_baja) g(m)
                     where fn_capita_corresponde(p_hermano_id, make_date(p_anio, g.m, 1)))
               - v_cubierto;
    if v_total < 0 then v_total := 0; end if;
  end if;

  insert into capita_plan
    (hermano_id, ejercicio_anio, modalidad, mes_desde, mes_hasta, monto_mensual_centavos,
     monto_total_centavos, autorizado_por, autorizado_en, motivo, reemplaza_a,
     creado_por, actualizado_por)
  values (
    p_hermano_id, p_anio, p_modalidad,
    case when p_modalidad = 'promocion' then coalesce(p_mes_promocion, 1) else v_mes_alta end,
    case when p_modalidad = 'promocion' then coalesce(p_mes_promocion, 1) else v_mes_baja end,
    case when p_modalidad = 'promocion' then v_total else v_ej.capita_mensual_centavos end,
    v_total,
    case when p_modalidad = 'promocion'
           then coalesce(p_autorizado_por, fn_usuario_actual()) end,
    case when p_modalidad = 'promocion' then now() end,
    p_motivo, v_plan_anterior, fn_usuario_actual(), fn_usuario_actual()
  )
  returning id into v_plan_id;

  if p_modalidad = 'promocion' then
    v_periodo := make_date(p_anio, coalesce(p_mes_promocion, 1), 1);
    -- Si ese mes ya tiene un cargo mensual cubierto, la promoción va al mes siguiente
    -- libre, para no chocar con el índice de un cargo vigente por mes.
    while exists (
      select 1 from capita_cargo
       where hermano_id = p_hermano_id and periodo = v_periodo and estado = 'vigente'
    ) and extract(month from v_periodo)::int < 12 loop
      v_periodo := v_periodo + interval '1 month';
    end loop;

    insert into capita_cargo
      (plan_id, hermano_id, ejercicio_anio, periodo, monto_esperado_centavos, clase, creado_por)
    values (v_plan_id, p_hermano_id, p_anio, v_periodo, v_total, 'promocion',
            fn_usuario_actual());
  else
    for v_mes in v_mes_alta .. v_mes_baja loop
      -- Los meses en que estuvo de baja no se cobran.
      if fn_capita_corresponde(p_hermano_id, make_date(p_anio, v_mes, 1)) and not exists (
        select 1 from capita_cargo
         where hermano_id = p_hermano_id
           and periodo = make_date(p_anio, v_mes, 1)
           and estado = 'vigente'
      ) then
        insert into capita_cargo
          (plan_id, hermano_id, ejercicio_anio, periodo, monto_esperado_centavos, clase,
           creado_por)
        values (v_plan_id, p_hermano_id, p_anio, make_date(p_anio, v_mes, 1),
                v_ej.capita_mensual_centavos, 'mensual', fn_usuario_actual());
      end if;
    end loop;
  end if;

  return v_plan_id;
end $$;
