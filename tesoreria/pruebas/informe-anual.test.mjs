/*
 * Mensaje del tesorero para el informe anual (migración 039): uno por
 * ejercicio, se corrige y se borra, y no admite textos vacíos.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { debeFallar, enPrueba } from './ayuda.mjs';

const guardar = (cliente, anio, mensaje, usuarioId) =>
  cliente.query(
    `insert into informe_anual_mensaje (anio, mensaje, creado_por, actualizado_por)
     values ($1, $2, $3, $3)
     on conflict (anio) do update set mensaje = excluded.mensaje`,
    [anio, mensaje, usuarioId],
  );

test('el mensaje anual se escribe, se corrige y se borra', async () => {
  await enPrueba(async ({ cliente, tesorero }) => {
    await guardar(cliente, 2026, 'El ejercicio se recibió prácticamente en cero.', tesorero);
    await guardar(cliente, 2026, 'Mensaje corregido.', tesorero);
    const { rows } = await cliente.query('select mensaje from informe_anual_mensaje where anio = 2026');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].mensaje, 'Mensaje corregido.');

    await cliente.query('delete from informe_anual_mensaje where anio = 2026');
    const { rows: despues } = await cliente.query('select count(*)::int as n from informe_anual_mensaje');
    assert.equal(despues[0].n, 0);
  });
});

test('el mensaje anual no va vacío ni en un ejercicio que no existe', async () => {
  await enPrueba(async ({ cliente, tesorero }) => {
    await debeFallar(cliente, () => guardar(cliente, 2026, '  ', tesorero), /informe_anual_mensaje_no_vacio/);
    await debeFallar(cliente, () => guardar(cliente, 1999, 'Hola', tesorero), /foreign key|llave foránea/);
  });
});
