/*
 * Baja y reintegro. La baja no perdona la deuda: lo vencido hasta el mes de la
 * baja se sigue debiendo y los meses posteriores se cancelan. El reintegro es
 * por regularización y ahí se decide si el atrasado se cobra o se condona.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { crearHermano, debeFallar, enPrueba, pagarCapita } from './ayuda.mjs';

const ANIO = 2026;

async function mensual(cliente) {
  const { rows } = await cliente.query('select capita_mensual_centavos as m from ejercicio where anio = $1', [ANIO]);
  return rows[0].m;
}

async function cargos(cliente, hermanoId) {
  const { rows } = await cliente.query(
    `select to_char(periodo, 'MM') as mes, estado, motivo_cancelacion
       from capita_cargo where hermano_id = $1 and ejercicio_anio = $2 order by periodo, id`,
    [hermanoId, ANIO],
  );
  return rows;
}

const vigentes = (lista) => lista.filter((c) => c.estado === 'vigente').map((c) => c.mes);

async function saldo(cliente, hermanoId) {
  const { rows } = await cliente.query(
    'select coalesce(sum(saldo_centavos), 0)::int as s from v_adeudo_capita_mes where hermano_id = $1',
    [hermanoId],
  );
  return rows[0].s;
}

async function aprendizConCapita(cliente, nombre) {
  const id = await crearHermano(cliente, nombre, '2025-12-31', 'aprendiz');
  await cliente.query('select fn_asignar_capita($1, $2, $3)', [id, ANIO, 'mensual']);
  return id;
}

test('la baja conserva lo vencido hasta su mes y cancela lo posterior', async () => {
  await enPrueba(async ({ cliente }) => {
    const m = await mensual(cliente);
    const id = await aprendizConCapita(cliente, 'Aprendiz Moroso');
    assert.equal(await saldo(cliente, id), 12 * m);

    await cliente.query("select fn_dar_de_baja($1, '2026-11-09', 'falta_asistencia_pago')", [id]);

    const lista = await cargos(cliente, id);
    assert.deepEqual(vigentes(lista), ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11']);
    assert.equal(lista.find((c) => c.mes === '12').motivo_cancelacion, 'posterior a la baja');
    assert.equal(await saldo(cliente, id), 11 * m, 'la deuda hasta noviembre sigue');

    const { rows: h } = await cliente.query('select estatus, motivo_baja from hermano where id = $1', [id]);
    assert.equal(h[0].estatus, 'baja');
    const { rows: hist } = await cliente.query('select count(*)::int as n from hermano_baja where hermano_id = $1', [id]);
    assert.equal(hist[0].n, 1);

    await debeFallar(
      cliente,
      () => cliente.query("select fn_dar_de_baja($1, '2026-11-20', 'otro')", [id]),
      /Solo se da de baja a un hermano activo/,
    );
  });
});

test('un mes pagado por adelantado después de la baja vuelve a ser saldo a favor', async () => {
  await enPrueba(async ({ cliente, tesorero }) => {
    const m = await mensual(cliente);
    const id = await aprendizConCapita(cliente, 'Aprendiz Adelantado');
    await pagarCapita(cliente, id, '2026-01-15', 12 * m, tesorero);

    await cliente.query("select fn_dar_de_baja($1, '2026-11-09', 'traslado')", [id]);

    const { rows } = await cliente.query(
      'select saldo_a_favor_centavos as f, adeudo_centavos as a from v_estado_cuenta_capita where hermano_id = $1 and ejercicio_anio = $2',
      [id, ANIO],
    );
    assert.equal(rows[0].f, m, 'diciembre pagado vuelve como saldo a favor');
    assert.equal(rows[0].a, 0);
  });
});

test('reintegro cobrando el atrasado: genera la regularización y no cobra el hueco', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    const m = await mensual(cliente);
    const id = await aprendizConCapita(cliente, 'Aprendiz que Vuelve');
    await cliente.query("select fn_dar_de_baja($1, '2026-05-09', 'falta_asistencia_pago')", [id]);
    assert.equal(await saldo(cliente, id), 5 * m);

    await debeFallar(
      cliente,
      () => cliente.query("select fn_reintegrar($1, '2026-09-20', 400000, 'cobrar', '  ', $2)", [id, vm]),
      /Falta el motivo/,
    );
    await debeFallar(
      cliente,
      () => cliente.query("select fn_reintegrar($1, '2026-05-01', 400000, 'cobrar', 'Acuerdo', $2)", [id, vm]),
      /posterior a la baja/,
    );

    await cliente.query("select fn_reintegrar($1, '2026-09-20', 400000, 'cobrar', 'Acuerdo de tenida', $2)", [id, vm]);

    const { rows: h } = await cliente.query('select estatus, fecha_baja from hermano where id = $1', [id]);
    assert.equal(h[0].estatus, 'activo');
    assert.equal(h[0].fecha_baja, null);
    assert.equal(await saldo(cliente, id), 5 * m, 'el atrasado se sigue cobrando');

    /* La cuota de regularización queda por cobrar y un ingreso de ese concepto la salda. */
    const { rows: cuota } = await cliente.query(
      "select saldo_centavos from v_cuota_grado_saldo where hermano_id = $1 and tipo_evento = 'regularizacion'",
      [id],
    );
    assert.equal(cuota[0].saldo_centavos, 400000);
    const { rows: concepto } = await cliente.query("select id from concepto where clave = 'cuota_regularizacion'");
    await cliente.query(
      `insert into movimiento (fecha, ejercicio_anio, periodo, tipo, bolsa, concepto_id, monto_centavos,
                               descripcion, hermano_id, creado_por)
       values ('2026-09-20', 2026, '2026-09-01', 'ingreso', 'banco', $1, 400000, 'Regularización', $2, $3)`,
      [concepto[0].id, id, vm],
    );
    const { rows: pagada } = await cliente.query(
      "select saldo_centavos from v_cuota_grado_saldo where hermano_id = $1 and tipo_evento = 'regularizacion'",
      [id],
    );
    assert.equal(pagada[0].saldo_centavos, 0);

    /* Al reasignarle la modalidad, junio a septiembre (de baja) no se cobran. */
    await cliente.query('select fn_asignar_capita($1, $2, $3)', [id, ANIO, 'mensual']);
    assert.deepEqual(vigentes(await cargos(cliente, id)), ['01', '02', '03', '04', '05', '10', '11', '12']);
    assert.equal(await saldo(cliente, id), 8 * m);

    const { rows: hist } = await cliente.query(
      'select decision_atrasado, cuota_regularizacion_id is not null as con_cuota from hermano_baja where hermano_id = $1',
      [id],
    );
    assert.equal(hist[0].decision_atrasado, 'cobrar');
    assert.ok(hist[0].con_cuota);
    await debeFallar(cliente, () => cliente.query('delete from hermano_baja where hermano_id = $1', [id]), /no se borran/);
  });
});

test('reintegro condonando el atrasado: la exención cubre exactamente lo que debía', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    const m = await mensual(cliente);
    const id = await aprendizConCapita(cliente, 'Aprendiz Perdonado');
    await cliente.query("select fn_dar_de_baja($1, '2026-11-09', 'falta_asistencia_pago')", [id]);

    await cliente.query("select fn_reintegrar($1, '2026-11-25', 400000, 'condonar', 'Acuerdo de tenida', $2)", [id, vm]);

    assert.equal(await saldo(cliente, id), 0, 'nada de antes de la baja queda debiendo');
    const { rows } = await cliente.query(
      `select coalesce(sum(co.monto_centavos), 0)::int as total, bool_and(co.autorizado_por = $2) as del_vm
         from capita_condonacion co join capita_cargo cc on cc.id = co.capita_cargo_id
        where cc.hermano_id = $1`,
      [id, vm],
    );
    assert.equal(rows[0].total, 11 * m);
    assert.ok(rows[0].del_vm);
  });
});
