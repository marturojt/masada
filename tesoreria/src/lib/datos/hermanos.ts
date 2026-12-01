/*
 * Consultas del padrón. Todo parametrizado, nunca select *, y una función por
 * consulta: cuando la interfaz y el SQL cambian, cambian juntos.
 */
import { consulta, unaFila, type Tx } from '../db';
import type { Grado } from '../tipos';

export interface HermanoFila {
  id: number;
  nombre_completo: string;
  grado: Grado;
  fecha_ingreso: string;
  motivo_ingreso: string;
  fecha_iniciacion: string | null;
  fecha_afiliacion: string | null;
  /*
   * Las consultas del padrón solo traen activo y baja; candidato y desistio
   * viven en su propia lista (listarCandidatos), sin grado ni fecha de ingreso.
   */
  estatus: 'activo' | 'baja' | 'candidato' | 'desistio';
  fecha_baja: string | null;
  motivo_baja: string | null;
  correo: string | null;
  telefono: string | null;
  notas: string | null;
}

export interface HermanoListado extends HermanoFila {
  cargo_nombre: string | null;
  cargo_clave: string | null;
}

const COLUMNAS = `h.id, h.nombre_completo, h.grado, h.fecha_ingreso, h.motivo_ingreso,
       h.fecha_iniciacion, h.fecha_afiliacion, h.estatus, h.fecha_baja, h.motivo_baja,
       h.correo, h.telefono, h.notas`;

export interface FiltroPadron {
  estatus?: 'activo' | 'baja' | 'todos';
  grado?: Grado;
  anio: number;
}

/** Padrón con el cargo que cada hermano ocupa en el año indicado. */
export async function listarHermanos(filtro: FiltroPadron): Promise<HermanoListado[]> {
  const condiciones: string[] = [];
  const params: unknown[] = [filtro.anio];

  if (filtro.estatus && filtro.estatus !== 'todos') {
    params.push(filtro.estatus);
    condiciones.push(`h.estatus = $${params.length}`);
  } else {
    /* "Todos" es el padrón: activos y bajas. Los candidatos tienen su lista. */
    condiciones.push(`h.estatus in ('activo', 'baja')`);
  }
  if (filtro.grado) {
    params.push(filtro.grado);
    condiciones.push(`h.grado = $${params.length}::grado_masonico`);
  }

  const donde = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  return consulta<HermanoListado>(
    `select ${COLUMNAS}, c.nombre as cargo_nombre, c.clave as cargo_clave
       from hermano h
       left join cuadro_asignacion ca on ca.hermano_id = h.id and ca.anio = $1
       left join cargo c on c.id = ca.cargo_id
       ${donde}
      order by h.grado desc, h.nombre_completo`,
    params,
  );
}

export const obtenerHermano = (id: number): Promise<HermanoListado | null> =>
  unaFila<HermanoListado>(
    `select ${COLUMNAS}, c.nombre as cargo_nombre, c.clave as cargo_clave
       from hermano h
       left join cuadro_asignacion ca on ca.hermano_id = h.id
         and ca.anio = (select max(anio) from ejercicio)
       left join cargo c on c.id = ca.cargo_id
      where h.id = $1`,
    [id],
  );

/** Hermanos activos, para los selectores de los formularios. */
export const hermanosActivos = (): Promise<
  Pick<HermanoFila, 'id' | 'nombre_completo' | 'grado'>[]
> =>
  consulta(
    `select id, nombre_completo, grado
       from hermano
      where estatus = 'activo'
      order by grado desc, nombre_completo`,
  );

export interface DatosHermano {
  nombre_completo: string;
  grado: Grado;
  fecha_ingreso: string;
  motivo_ingreso: string;
  fecha_iniciacion?: string | undefined;
  fecha_afiliacion?: string | undefined;
  correo?: string | undefined;
  telefono?: string | undefined;
  notas?: string | undefined;
}

export async function insertarHermano(
  tx: Tx,
  datos: DatosHermano,
  usuarioId: number,
): Promise<number> {
  const fila = await tx.laFila<{ id: number }>(
    `insert into hermano
       (nombre_completo, grado, fecha_ingreso, motivo_ingreso, fecha_iniciacion,
        fecha_afiliacion, correo, telefono, notas, creado_por, actualizado_por)
     values ($1, $2::grado_masonico, $3, $4, $5, $6, $7, $8, $9, $10, $10)
     returning id`,
    [
      datos.nombre_completo,
      datos.grado,
      datos.fecha_ingreso,
      datos.motivo_ingreso,
      datos.fecha_iniciacion ?? null,
      datos.fecha_afiliacion ?? null,
      datos.correo ?? null,
      datos.telefono ?? null,
      datos.notas ?? null,
      usuarioId,
    ],
  );
  return fila.id;
}

export async function actualizarHermano(
  tx: Tx,
  id: number,
  datos: DatosHermano,
): Promise<void> {
  await tx.consulta(
    `update hermano set
       nombre_completo = $2, grado = $3::grado_masonico, fecha_ingreso = $4,
       motivo_ingreso = $5, fecha_iniciacion = $6, fecha_afiliacion = $7,
       correo = $8, telefono = $9, notas = $10
     where id = $1`,
    [
      id,
      datos.nombre_completo,
      datos.grado,
      datos.fecha_ingreso,
      datos.motivo_ingreso,
      datos.fecha_iniciacion ?? null,
      datos.fecha_afiliacion ?? null,
      datos.correo ?? null,
      datos.telefono ?? null,
      datos.notas ?? null,
    ],
  );
}

/**
 * Lo que debe de cápitas: lo vencido y, aparte, todo lo que tiene saldo. En un
 * hermano de baja los dos coinciden, porque ya no tiene meses por vencer.
 */
export const adeudoCapitasDe = async (
  hermanoId: number,
): Promise<{ vencido_centavos: number; saldo_centavos: number; meses: number }> =>
  (await unaFila<{ vencido_centavos: number; saldo_centavos: number; meses: number }>(
    `select coalesce(sum(saldo_centavos) filter (where estado_pago like 'vencido%'), 0)::int
              as vencido_centavos,
            coalesce(sum(saldo_centavos), 0)::int as saldo_centavos,
            count(*) filter (where saldo_centavos > 0)::int as meses
       from v_adeudo_capita_mes
      where hermano_id = $1 and saldo_centavos > 0`,
    [hermanoId],
  )) ?? { vencido_centavos: 0, saldo_centavos: 0, meses: 0 };

/** La tarifa de la regularización: la propia o, si no hay, la de afiliación. */
export const tarifaRegularizacion = async (): Promise<number | null> =>
  (await unaFila<{ monto: number | null }>('select fn_tarifa_regularizacion() as monto'))?.monto ??
  null;

/** Las bajas y reintegros de un hermano, de la más antigua a la más nueva. */
export interface BajaHistorial {
  id: number;
  fecha_baja: string;
  motivo_baja: string;
  notas: string | null;
  fecha_reintegro: string | null;
  decision_atrasado: 'cobrar' | 'condonar' | null;
  motivo_decision: string | null;
  regularizacion_centavos: number | null;
}

export const historialBajas = (hermanoId: number): Promise<BajaHistorial[]> =>
  consulta<BajaHistorial>(
    `select b.id, b.fecha_baja::text, b.motivo_baja, b.notas, b.fecha_reintegro::text,
            b.decision_atrasado, b.motivo_decision, c.monto_centavos as regularizacion_centavos
       from hermano_baja b
       left join cuota_grado_cargo c on c.id = b.cuota_regularizacion_id
      where b.hermano_id = $1
      order by b.fecha_baja, b.id`,
    [hermanoId],
  );

export interface EventoGrado {
  id: number;
  grado: Grado;
  fecha: string;
  tipo_evento: string;
  notas: string | null;
}

export const historialGrados = (hermanoId: number): Promise<EventoGrado[]> =>
  consulta<EventoGrado>(
    `select id, grado, fecha, tipo_evento, notas
       from hermano_grado
      where hermano_id = $1
      order by fecha, id`,
    [hermanoId],
  );

export async function registrarEventoGrado(
  tx: Tx,
  hermanoId: number,
  evento: { grado: Grado; fecha: string; tipoEvento: string; notas?: string | undefined },
  usuarioId: number,
): Promise<void> {
  await tx.consulta(
    `insert into hermano_grado (hermano_id, grado, fecha, tipo_evento, notas, creado_por)
     values ($1, $2::grado_masonico, $3, $4, $5, $6)
     on conflict (hermano_id, tipo_evento, fecha) do nothing`,
    [hermanoId, evento.grado, evento.fecha, evento.tipoEvento, evento.notas ?? null, usuarioId],
  );
}

/** Conteo por grado y estatus, para el encabezado del padrón. */
export const resumenPadron = (): Promise<
  { grado: Grado; activos: number; bajas: number }[]
> =>
  consulta(
    `select grado,
            count(*) filter (where estatus = 'activo')::int as activos,
            count(*) filter (where estatus = 'baja')::int as bajas
       from hermano
      where estatus in ('activo', 'baja')
      group by grado
      order by grado desc`,
  );

// ── Candidatos ───────────────────────────────────────────────────────────────

export type CandidatoPara = 'iniciacion' | 'afiliacion';

export interface CandidatoFila {
  id: number;
  nombre_completo: string;
  estatus: 'candidato' | 'desistio';
  candidato_para: CandidatoPara;
  fecha_programada: string | null;
  correo: string | null;
  telefono: string | null;
  notas: string | null;
  creado_en: string;
  /** Lo que debe de cuotas de grado vigentes. */
  saldo_cuotas_centavos: number;
}

const COLUMNAS_CANDIDATO = `h.id, h.nombre_completo, h.estatus, h.candidato_para,
       h.fecha_programada::text, h.correo, h.telefono, h.notas, h.creado_en::text,
       coalesce((select sum(s.saldo_centavos) from v_cuota_grado_saldo s
                  where s.hermano_id = h.id and s.estatus = 'vigente'), 0)::int
         as saldo_cuotas_centavos`;

export const listarCandidatos = (): Promise<CandidatoFila[]> =>
  consulta<CandidatoFila>(
    `select ${COLUMNAS_CANDIDATO}
       from hermano h
      where h.estatus in ('candidato', 'desistio')
      order by h.estatus, h.fecha_programada nulls last, h.nombre_completo`,
  );

export const obtenerCandidato = (id: number): Promise<CandidatoFila | null> =>
  unaFila<CandidatoFila>(
    `select ${COLUMNAS_CANDIDATO}
       from hermano h
      where h.id = $1 and h.estatus in ('candidato', 'desistio')`,
    [id],
  );

/** Estatus de una persona del padrón, para decidir a qué ficha mandarla. */
export const estatusDe = async (id: number): Promise<HermanoFila['estatus'] | null> =>
  (await unaFila<{ estatus: HermanoFila['estatus'] }>('select estatus from hermano where id = $1', [id]))
    ?.estatus ?? null;

/**
 * Quienes pueden pagar o tener un trámite: los hermanos activos y los
 * candidatos, que pagan su cuota y por quienes se aparta fecha antes de la
 * ceremonia. El grupo distingue unos de otros en el selector.
 */
export const personasParaCobro = (): Promise<
  { id: number; nombre_completo: string; grado: Grado | null }[]
> =>
  consulta(
    `select id, nombre_completo, grado
       from hermano
      where estatus in ('activo', 'candidato')
      order by grado desc nulls last, nombre_completo`,
  );

export async function insertarCandidato(
  tx: Tx,
  datos: {
    nombre_completo: string;
    candidato_para: CandidatoPara;
    fecha_programada?: string | undefined;
    correo?: string | undefined;
    telefono?: string | undefined;
    notas?: string | undefined;
  },
  usuarioId: number,
): Promise<number> {
  const fila = await tx.laFila<{ id: number }>(
    `insert into hermano
       (nombre_completo, estatus, candidato_para, motivo_ingreso, fecha_programada,
        correo, telefono, notas, creado_por, actualizado_por)
     values ($1, 'candidato', $2, $2, $3, $4, $5, $6, $7, $7)
     returning id`,
    [
      datos.nombre_completo,
      datos.candidato_para,
      datos.fecha_programada ?? null,
      datos.correo ?? null,
      datos.telefono ?? null,
      datos.notas ?? null,
      usuarioId,
    ],
  );
  return fila.id;
}
