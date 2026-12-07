/*
 * Informe anual del tesorero: el ejercicio completo, de enero a diciembre.
 *
 * Se lee en tenida igual que el informe mensual, así que tampoco nombra a
 * quienes deben. Las cifras salen de los mismos cortes, para que la suma de
 * los doce informes de tenida dé exactamente este informe.
 *
 * Normalmente se lee en la tenida de informes y elecciones, a principios de
 * diciembre, con diciembre todavía abierto. Eso no lo vuelve borrador: es un
 * informe con fecha de corte, y el cierre definitivo llega con el corte de
 * diciembre. Solo es borrador si quedó sin cerrar un mes que ya terminó.
 */
import { consulta, unaFila, type Tx } from '../db';
import { formatoMXN } from '../dinero';
import { formatoFechaLarga, nombrePeriodo } from '../fechas';
import type { Clasificacion } from './cortes';
import type { EstadoAplomo } from './gt';

export interface ConceptoAnual {
  tipo: 'ingreso' | 'egreso';
  clave: string;
  clasificacion: Clasificacion;
  concepto_nombre: string;
  movimientos: number;
  monto_centavos: number;
}

/** Ingresos y egresos del año por clasificación y concepto, de mayor a menor. */
export const conceptosDelAnio = (anio: number): Promise<ConceptoAnual[]> =>
  consulta<ConceptoAnual>(
    `select m.tipo, c.clave, c.clasificacion, c.nombre as concepto_nombre,
            count(*)::int as movimientos, sum(m.monto_centavos)::int as monto_centavos
       from movimiento m
       join concepto c on c.id = m.concepto_id
      where m.ejercicio_anio = $1
      group by m.tipo, c.clave, c.clasificacion, c.nombre
      order by m.tipo, c.clasificacion, sum(m.monto_centavos) desc`,
    [anio],
  );

/*
 * Egresos que no sacan dinero: pasan un ingreso de un concepto a otro, como un
 * donativo aplicado a las cápitas de un hermano. Aparecen una vez como ingreso
 * del concepto original y otra como ingreso del nuevo, así que el informe los
 * resta de los dos lados para no contar dos veces el mismo dinero.
 */
const CLAVES_RECLASIFICACION = new Set(['donativo_a_capita', 'capita_a_donativo']);
export const esReclasificacion = (c: ConceptoAnual): boolean =>
  c.tipo === 'egreso' && CLAVES_RECLASIFICACION.has(c.clave);

/** Grupos por clasificación con su subtotal, en el orden en que llegan. */
export function agruparPorClasificacion(
  filas: ConceptoAnual[],
  tipo: 'ingreso' | 'egreso',
): { clasificacion: Clasificacion; total: number; conceptos: ConceptoAnual[] }[] {
  const grupos: { clasificacion: Clasificacion; total: number; conceptos: ConceptoAnual[] }[] = [];
  for (const f of filas.filter((x) => x.tipo === tipo)) {
    let g = grupos.find((x) => x.clasificacion === f.clasificacion);
    if (!g) {
      g = { clasificacion: f.clasificacion, total: 0, conceptos: [] };
      grupos.push(g);
    }
    g.total += f.monto_centavos;
    g.conceptos.push(f);
  }
  return grupos.sort((a, b) => b.total - a.total);
}

export const especieDelAnio = (
  anio: number,
): Promise<{ fecha: string; aportante_nombre: string; descripcion: string; destino: string | null; valor_estimado_centavos: number | null }[]> =>
  consulta(
    `select fecha::text, aportante_nombre, descripcion, destino, valor_estimado_centavos
       from v_aportaciones_especie_periodo
      where extract(year from fecha)::int = $1
      order by fecha, id`,
    [anio],
  );

export interface MensajeAnual {
  mensaje: string;
  actualizado_nombre: string | null;
  actualizado_en: string;
}

export const mensajeDelInformeAnual = (anio: number): Promise<MensajeAnual | null> =>
  unaFila<MensajeAnual>(
    `select i.mensaje, u.nombre as actualizado_nombre, i.actualizado_en::text
       from informe_anual_mensaje i
       left join usuario u on u.id = coalesce(i.actualizado_por, i.creado_por)
      where i.anio = $1`,
    [anio],
  );

/** Guarda el mensaje anual; vacío lo borra. Devuelve qué pasó. */
export async function guardarMensajeAnualEnBase(
  tx: Tx,
  anio: number,
  mensaje: string | undefined,
  usuarioId: number,
): Promise<'creado' | 'actualizado' | 'borrado' | 'sin_cambio'> {
  const previo = await tx.unaFila<{ mensaje: string }>(
    'select mensaje from informe_anual_mensaje where anio = $1 for update',
    [anio],
  );
  if (mensaje === undefined) {
    if (!previo) return 'sin_cambio';
    await tx.consulta('delete from informe_anual_mensaje where anio = $1', [anio]);
    return 'borrado';
  }
  if (previo?.mensaje === mensaje) return 'sin_cambio';
  await tx.consulta(
    `insert into informe_anual_mensaje (anio, mensaje, creado_por, actualizado_por)
     values ($1, $2, $3, $3)
     on conflict (anio) do update set mensaje = excluded.mensaje,
                                      actualizado_por = excluded.actualizado_por`,
    [anio, mensaje, usuarioId],
  );
  return previo ? 'actualizado' : 'creado';
}

/**
 * Borrador solo si quedó abierto un mes que ya terminó. El mes en curso y los
 * que todavía no llegan no cuentan: el informe se lee con fecha de corte.
 */
export function esBorrador(
  cortes: { periodo: string; estado_corte: string | null }[],
  hoy: string,
): boolean {
  return cortes.some((c) => c.estado_corte !== 'cerrado' && c.periodo.slice(0, 7) < hoy);
}

/** Lo que se lee de un grado: cuántos de sus hermanos activos van al corriente. */
export interface GradoAlCorriente {
  titulo: string;
  alCorriente: number;
  total: number;
}

export interface DatosAnuales {
  anio: number;
  /** Cortes cerrados del ejercicio, de 12. */
  cerrados: number;
  /** true si el ejercicio todavía no termina en el calendario. */
  enCurso: boolean;
  /** true si quedó sin cerrar un mes que ya terminó. */
  borrador: boolean;
  /** La fecha de las cifras, AAAA-MM-DD. */
  fechaCorte: string;
  saldoInicial: number;
  ingresos: number;
  egresos: number;
  saldoFinal: number;
  bolsas: { banco: number; efectivo: number } | null;
  pagadoGT: number;
  /** Activos: los de baja van aparte en `bajas`. */
  capitas: { esperado: number; pagado: number; alCorriente: number; conAdeudo: number; vencido: number };
  porGrado: GradoAlCorriente[];
  bajas: { hermanos: number; adeudo: number };
  aplomo: EstadoAplomo;
}

/* Por debajo de esto, el saldo con que se recibe el ejercicio es simbólico. */
const SALDO_SIMBOLICO = 10000;

/** El texto en palabras con que abre el informe anual. */
export function parrafosAnuales(d: DatosAnuales): string[] {
  const p: string[] = [];
  const resultado = d.ingresos - d.egresos;
  const cierre = d.enCurso ? 'al día de hoy cuenta con' : 'lo cerró con';

  p.push(
    `Durante el ejercicio ${d.anio} ingresaron a la tesorería ${formatoMXN(d.ingresos)} y salieron ` +
      `${formatoMXN(d.egresos)}, ` +
      (resultado > 0
        ? `con un resultado a favor de ${formatoMXN(resultado)}. `
        : resultado < 0
          ? `con un resultado en contra de ${formatoMXN(-resultado)}. `
          : 'así que el año quedó parejo. ') +
      (d.saldoInicial < SALDO_SIMBOLICO
        ? `La tesorería recibió el ejercicio prácticamente en cero, con ${formatoMXN(d.saldoInicial)}, y ${cierre} ${formatoMXN(d.saldoFinal)}.`
        : `La logia empezó el año con ${formatoMXN(d.saldoInicial)} y ${cierre} ${formatoMXN(d.saldoFinal)}.`) +
      (d.bolsas
        ? ` De ese saldo, ${formatoMXN(d.bolsas.banco)} están en el banco y ${formatoMXN(d.bolsas.efectivo)} en efectivo.`
        : ''),
  );


  const c = d.capitas;
  p.push(
    (c.esperado > 0
      ? `De las cápitas del año se esperaban ${formatoMXN(c.esperado)} y se han cobrado ${formatoMXN(c.pagado)}, ` +
        `el ${Math.round((c.pagado / c.esperado) * 100)}%.`
      : 'El ejercicio no tuvo cápitas por cobrar.') +
      (c.conAdeudo === 0
        ? ' Al día de hoy todos los hermanos están al corriente.'
        : ` Al día de hoy, ${c.alCorriente} ${c.alCorriente === 1 ? 'hermano está' : 'hermanos están'} al corriente y ` +
          `${c.conAdeudo} ${c.conAdeudo === 1 ? 'tiene' : 'tienen'} adeudo vencido por ${formatoMXN(c.vencido)}.`) +
      (d.porGrado.length > 0
        ? ` Al corriente por grado: ${d.porGrado
            .map((g) => `${g.titulo.toLowerCase()} ${g.alCorriente} de ${g.total}`)
            .join(', ')}.`
        : '') +
      (d.bajas.hermanos > 0
        ? ` Además, ${d.bajas.hermanos === 1 ? 'un hermano dado de baja debe' : `${d.bajas.hermanos} hermanos dados de baja deben`} ` +
          `${formatoMXN(d.bajas.adeudo)}: la baja no perdona la deuda y se les sigue cobrando.`
        : ''),
  );

  const cubierta = d.aplomo.cubierto_hasta
    ? `, con lo ordinario cubierto hasta ${nombrePeriodo(d.aplomo.cubierto_hasta.slice(0, 7))}`
    : '';
  p.push(
    (d.pagadoGT > 0 ? `A la Gran Tesorería se le pagaron ${formatoMXN(d.pagadoGT)} en el año. ` : '') +
      (d.aplomo.ordinario_a_plomo
        ? `Con la Gran Tesorería, la logia está a plomo${cubierta}.`
        : `Con la Gran Tesorería, la logia tiene ${d.aplomo.meses_pendientes} ` +
          `${d.aplomo.meses_pendientes === 1 ? 'mes ordinario pendiente' : 'meses ordinarios pendientes'}${cubierta}.`),
  );

  if (d.borrador) {
    p.push(
      `Este informe es un borrador: hay ${d.cerrados} de 12 cortes cerrados y las cifras pueden cambiar ` +
        'hasta que se cierren los meses pendientes.',
    );
  } else if (d.cerrados < 12) {
    p.push(
      `Las cifras son al ${formatoFechaLarga(d.fechaCorte)}. El ejercicio sigue abierto: las cápitas que ` +
        'entren y los gastos que falten se reflejarán en el cierre, que se entrega con el corte de diciembre.',
    );
  }
  return p;
}
