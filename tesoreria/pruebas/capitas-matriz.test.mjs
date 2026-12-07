/*
 * Cómo se dibuja la anualidad en la matriz de cápitas: abarca los meses que
 * cubre, y la de dos pagos se parte en sus dos mitades para que se vea cuál falta.
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { tramosDeFila, textoDeMeses } from '../src/lib/capitas-matriz.ts';

const DOS_PAGOS = 550000;

const anualidad = (pagado, estado_pago, monto = DOS_PAGOS, condonado = 0) => ({
  capita_cargo_id: 1,
  hermano_id: 1,
  periodo: '2026-08-01',
  clase: 'promocion',
  monto_esperado_centavos: monto,
  pagado_centavos: pagado,
  condonado_centavos: condonado,
  saldo_centavos: monto - pagado - condonado,
  estado_pago,
});

const resumen = (tramos) =>
  tramos.map((t) => (t.tipo === 'anual' ? `${t.desde}-${t.hasta} ${t.estado} ${t.texto}` : `${t.mes}`));

test('la anualidad de dos pagos con la mitad pagada: primer pago cubierto, segundo vencido', () => {
  const fila = new Map([[8, anualidad(275000, 'vencido_parcial')]]);
  assert.deepEqual(resumen(tramosDeFila(fila, DOS_PAGOS)), [
    '1-6 cubierto Primer pago cubierto',
    '7-12 vencido Segundo pago vencido',
  ]);
  assert.equal(textoDeMeses(fila, DOS_PAGOS)[0], 'cubierto (primer pago cubierto)');
  assert.equal(textoDeMeses(fila, DOS_PAGOS)[11], 'vencido (segundo pago vencido)');
});

test('la de dos pagos completa o sin pagar se parte igual', () => {
  assert.deepEqual(resumen(tramosDeFila(new Map([[8, anualidad(550000, 'cubierto')]]), DOS_PAGOS)), [
    '1-6 cubierto Primer pago cubierto',
    '7-12 cubierto Segundo pago cubierto',
  ]);
  assert.deepEqual(resumen(tramosDeFila(new Map([[8, anualidad(100000, 'vencido_parcial')]]), DOS_PAGOS)), [
    '1-6 vencido_parcial Primer pago vencido, parcial',
    '7-12 vencido Segundo pago vencido',
  ]);
});

test('la anualidad de un pago no se parte', () => {
  const fila = new Map([[8, anualidad(500000, 'cubierto', 500000)]]);
  assert.deepEqual(resumen(tramosDeFila(fila, DOS_PAGOS)), ['1-12 cubierto Anualidad cubierta']);
});

test('convertida a mensual a mitad de año: la anualidad abarca solo el primer tramo', () => {
  const fila = new Map([[6, anualidad(275000, 'cubierto', DOS_PAGOS, 275000)]]);
  for (let m = 7; m <= 12; m++) {
    fila.set(m, { ...anualidad(50000, 'cubierto', 50000), clase: 'mensual', capita_cargo_id: m });
  }
  assert.deepEqual(resumen(tramosDeFila(fila, DOS_PAGOS)), [
    '1-6 cubierto Anualidad cubierta', '7', '8', '9', '10', '11', '12',
  ]);
});
