/*
 * No sale dinero de una bolsa que no lo tiene (migración 038): ni un egreso ni
 * un traspaso pueden dejar su bolsa en negativo, el día que se registran ni
 * ningún día posterior. Antes del arranque del control por bolsa no se juzga.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { debeFallar, enPrueba } from './ayuda.mjs';

async function movimiento(cliente, fecha, tipo, bolsa, centavos, usuarioId, clave) {
  const { rows: concepto } = await cliente.query('select id from concepto where clave = $1', [
    clave ?? (tipo === 'ingreso' ? 'donativo' : 'papeleria'),
  ]);
  await cliente.query(
    `insert into movimiento
       (fecha, ejercicio_anio, periodo, tipo, bolsa, concepto_id, monto_centavos,
        descripcion, creado_por)
     values ($1, $2, date_trunc('month', $1::date)::date, $3, $4, $5, $6, 'Prueba', $7)`,
    [fecha, Number(fecha.slice(0, 4)), tipo, bolsa, concepto[0].id, centavos, usuarioId],
  );
}

const traspaso = (cliente, fecha, de, a, centavos, usuarioId) =>
  cliente.query(
    `insert into traspaso
       (fecha, ejercicio_anio, periodo, de_bolsa, a_bolsa, monto_centavos, descripcion,
        creado_por)
     values ($1, $2, date_trunc('month', $1::date)::date, $3, $4, $5, 'Prueba', $6)`,
    [fecha, Number(fecha.slice(0, 4)), de, a, centavos, usuarioId],
  );

/* Caja con 1,000 en el banco y el efectivo en cero. */
const cajaChica = (cliente) =>
  cliente.query(
    'update ejercicio set apertura_banco_centavos = 100000, apertura_efectivo_centavos = 0 where anio = 2026',
  );

test('un egreso no sale de una bolsa sin fondos', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    await cajaChica(cliente);

    /* El caso real: papelería en efectivo con el efectivo en cero. */
    await debeFallar(
      cliente,
      () => movimiento(cliente, '2026-03-12', 'egreso', 'efectivo', 15960, vm),
      /No hay fondos suficientes en el efectivo: con este egreso de \$159\.60 faltarían \$159\.60 el 12\/03\/2026/,
    );

    /* Con el retiro registrado antes, sí sale. */
    await traspaso(cliente, '2026-03-12', 'banco', 'efectivo', 20000, vm);
    await movimiento(cliente, '2026-03-12', 'egreso', 'efectivo', 15960, vm);

    /* Exactamente lo que hay, también: la bolsa puede quedar en cero. */
    await movimiento(cliente, '2026-03-13', 'egreso', 'efectivo', 4040, vm);
  });
});

test('un egreso con fecha atrasada no puede dejar sin fondos un día posterior', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    await cajaChica(cliente);
    await movimiento(cliente, '2026-04-20', 'egreso', 'banco', 90000, vm);

    /* El 10 de abril hay 1,000, pero el 20 ya salieron 900: cabe a lo más 100. */
    await debeFallar(
      cliente,
      () => movimiento(cliente, '2026-04-10', 'egreso', 'banco', 20000, vm),
      /faltarían \$100\.00 el 20\/04\/2026/,
    );
    await movimiento(cliente, '2026-04-10', 'egreso', 'banco', 10000, vm);
  });
});

test('un traspaso no sale de una bolsa sin fondos', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    await cajaChica(cliente);
    await debeFallar(
      cliente,
      () => traspaso(cliente, '2026-05-01', 'efectivo', 'banco', 100, vm),
      /No hay fondos suficientes en el efectivo: con este traspaso/,
    );
    await traspaso(cliente, '2026-05-01', 'banco', 'efectivo', 100000, vm);
    const { rows } = await cliente.query('select count(*)::int as n from traspaso');
    assert.equal(rows[0].n, 1);
  });
});

test('antes del arranque del control por bolsa no se juzga, ni las correcciones', async () => {
  await enPrueba(async ({ cliente, vm }) => {
    await cajaChica(cliente);
    await cliente.query("update ejercicio set bolsas_desde = '2026-06-01' where anio = 2026");

    /* Mayo: el reparto entre bolsas todavía no era confiable. */
    await movimiento(cliente, '2026-05-15', 'egreso', 'efectivo', 50000, vm);

    /* Junio sí cuenta. */
    await debeFallar(
      cliente,
      () => movimiento(cliente, '2026-06-15', 'egreso', 'efectivo', 100, vm),
      /No hay fondos suficientes en el efectivo/,
    );

    /* Una corrección de captura no es dinero que salga: no se juzga. */
    await movimiento(cliente, '2026-06-15', 'egreso', 'efectivo', 100, vm, 'ajuste_ingreso');
  });
});
