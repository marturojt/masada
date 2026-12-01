/*
 * Aportaciones extraordinarias.
 *
 * La monetaria es un ingreso normal: mueve la caja, genera movimiento y recibo.
 * La aportación en especie se registra para trazabilidad con su constancia
 * (APO-), pero JAMÁS toca el libro de caja: ni ingreso ficticio ni egreso
 * ficticio, y su valor estimado queda fuera de todo saldo.
 */
import { guardarComprobante } from '../archivos';
import { registrarEn } from '../bitacora';
import { consumirNonce } from '../csrf';
import { consulta, enTransaccion, unaFila } from '../db';
import { aplicarPagoACargos } from './capitas';
import { conceptoPorClave } from '../datos/conceptos';
import { insertarMovimiento } from '../datos/movimientos';
import { formatoMXN } from '../dinero';
import { ErrorDeNegocio } from '../errores';
import { anioActual, hoyISO } from '../fechas';
import { esVM } from '../sesion';
import type { Bolsa } from '../tipos';
import type { Sesion } from '../sesion';

interface Contexto {
  sesion: Sesion;
  nonce: string;
  idPeticion: string;
}

export interface AportacionFila {
  id: number;
  tipo: 'monetaria' | 'especie';
  folio: string | null;
  hermano_id: number | null;
  aportante_nombre: string;
  fecha: string;
  descripcion: string;
  destino: string | null;
  cantidad: string | null;
  unidad: string | null;
  valor_estimado_centavos: number | null;
  movimiento_id: number | null;
  documento_id: number | null;
  /** Monto del donativo (solo monetarias). */
  monto_centavos: number | null;
  /** Lo que ya se aplicó a cápitas de hermanos. */
  aplicado_centavos: number;
  /** Lo que se le restó al donativo con ajustes. */
  ajustado_centavos: number;
  /** A quién se aplicó, en una línea. */
  aplicado_a: string | null;
}

const COLUMNAS_APORTACION = `
  a.id, a.tipo, a.folio, a.hermano_id, a.aportante_nombre, a.fecha::text,
  a.descripcion, a.destino, a.cantidad::text, a.unidad,
  a.valor_estimado_centavos, a.movimiento_id, a.documento_id,
  m.monto_centavos,
  coalesce((select sum(s.monto_centavos) from donativo_aplicacion da
              join movimiento s on s.id = da.movimiento_salida_id
             where da.movimiento_donativo_id = a.movimiento_id), 0)::int as aplicado_centavos,
  coalesce((select sum(x.monto_centavos) from movimiento_ajuste ma
              join movimiento x on x.id = ma.movimiento_ajuste_id
             where ma.movimiento_origen_id = a.movimiento_id), 0)::int as ajustado_centavos,
  (select string_agg(h.nombre_completo, ', ' order by da.id)
     from donativo_aplicacion da join hermano h on h.id = da.hermano_id
    where da.movimiento_donativo_id = a.movimiento_id) as aplicado_a`;

export const listarAportaciones = (anio: number): Promise<AportacionFila[]> =>
  consulta<AportacionFila>(
    `select ${COLUMNAS_APORTACION}
       from aportacion a
       left join movimiento m on m.id = a.movimiento_id
      where extract(year from a.fecha)::int = $1
      order by a.fecha desc, a.id desc`,
    [anio],
  );

export const obtenerAportacion = (id: number): Promise<AportacionFila | null> =>
  unaFila<AportacionFila>(
    `select ${COLUMNAS_APORTACION}
       from aportacion a
       left join movimiento m on m.id = a.movimiento_id
      where a.id = $1`,
    [id],
  );

export async function registrarAportacionMonetaria(
  ctx: Contexto,
  datos: {
    fecha: string;
    monto: number;
    bolsa: Bolsa;
    hermano_id: number | null;
    aportante_nombre: string;
    descripcion: string;
    destino?: string | undefined;
  },
  comprobante: File | undefined,
): Promise<{ id: number; movimientoId: number }> {
  const usuarioId = ctx.sesion.usuario.id;

  const concepto = await conceptoPorClave('donativo');
  if (!concepto) throw new Error('Falta el concepto donativo en el catálogo.');

  let archivoId: number | null = null;
  if (comprobante) {
    const guardado = await guardarComprobante(comprobante, usuarioId, datos.fecha);
    archivoId = guardado.id;
  }

  return enTransaccion(async (tx) => {
    await consumirNonce(tx, ctx.nonce, ctx.sesion.idHash, 'aportacion_monetaria');

    const movimientoId = await insertarMovimiento(
      tx,
      {
        fecha: datos.fecha,
        tipo: 'ingreso',
        bolsa: datos.bolsa,
        conceptoId: concepto.id,
        montoCentavos: datos.monto,
        descripcion: `Aportación de ${datos.aportante_nombre}: ${datos.descripcion}`,
        hermanoId: datos.hermano_id,
        archivoId,
      },
      usuarioId,
    );

    const fila = await tx.laFila<{ id: number }>(
      `insert into aportacion
         (tipo, hermano_id, aportante_nombre, fecha, descripcion, destino,
          movimiento_id, documento_id, creado_por)
       values ('monetaria', $1, $2, $3, $4, $5, $6, $7, $8)
       returning id`,
      [
        datos.hermano_id,
        datos.aportante_nombre,
        datos.fecha,
        datos.descripcion,
        datos.destino ?? null,
        movimientoId,
        archivoId,
        usuarioId,
      ],
    );

    await registrarEn(tx, {
      usuarioId,
      idPeticion: ctx.idPeticion,
      accion: 'aportacion_monetaria',
      entidad: 'aportacion',
      entidadId: fila.id,
      detalle: {
        aportante: datos.aportante_nombre,
        monto: formatoMXN(datos.monto),
        destino: datos.destino ?? null,
      },
    });

    return { id: fila.id, movimientoId };
  }, usuarioId);
}

export async function registrarAportacionEspecie(
  ctx: Contexto,
  datos: {
    fecha: string;
    hermano_id: number | null;
    aportante_nombre: string;
    descripcion: string;
    destino?: string | undefined;
    cantidad: number;
    unidad?: string | undefined;
    valor_estimado?: number | null;
  },
  evidencia: File | undefined,
): Promise<{ id: number; folio: string }> {
  const usuarioId = ctx.sesion.usuario.id;

  let archivoId: number | null = null;
  if (evidencia) {
    const guardado = await guardarComprobante(evidencia, usuarioId, datos.fecha);
    archivoId = guardado.id;
  }

  return enTransaccion(async (tx) => {
    await consumirNonce(tx, ctx.nonce, ctx.sesion.idHash, 'aportacion_especie');

    const anio = Number(datos.fecha.slice(0, 4));
    const folio = await tx.laFila<{ folio: string }>(
      'select fn_folio_aportacion($1) as folio',
      [anio],
    );

    const fila = await tx.laFila<{ id: number }>(
      `insert into aportacion
         (tipo, folio, hermano_id, aportante_nombre, fecha, descripcion, destino,
          cantidad, unidad, valor_estimado_centavos, documento_id, creado_por)
       values ('especie', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       returning id`,
      [
        folio.folio,
        datos.hermano_id,
        datos.aportante_nombre,
        datos.fecha,
        datos.descripcion,
        datos.destino ?? null,
        datos.cantidad,
        datos.unidad ?? null,
        datos.valor_estimado ?? null,
        archivoId,
        usuarioId,
      ],
    );

    await registrarEn(tx, {
      usuarioId,
      idPeticion: ctx.idPeticion,
      accion: 'aportacion_especie',
      entidad: 'aportacion',
      entidadId: fila.id,
      detalle: {
        folio: folio.folio,
        aportante: datos.aportante_nombre,
        cantidad: datos.cantidad,
        unidad: datos.unidad ?? null,
        valor_estimado:
          datos.valor_estimado != null ? formatoMXN(datos.valor_estimado) : null,
      },
    });

    return { id: fila.id, folio: folio.folio };
  }, usuarioId);
}

/** Lo que todavía se puede aplicar de un donativo. */
export const disponibleDeDonativo = (a: AportacionFila): number =>
  a.tipo === 'monetaria' && a.monto_centavos != null
    ? Math.max(a.monto_centavos - a.aplicado_centavos - a.ajustado_centavos, 0)
    : 0;

/**
 * Aplica un donativo, por decisión del donante, a las cápitas de un hermano.
 * El dinero ya está en la caja: sale del donativo y entra como cápita en la
 * misma bolsa, así el saldo no se mueve. El pago se aplica del mes más antiguo
 * hacia adelante y lo que sobre queda como saldo a favor. La base valida que
 * todo cuadre y que no se aplique más de lo donado. Lo autoriza el Venerable
 * Maestro porque cambia el destino de un dinero.
 */
export async function aplicarDonativoACapitas(
  ctx: Contexto,
  datos: { aportacion_id: number; hermano_id: number; monto: number; motivo: string },
): Promise<{ aplicado: number; restante: number; meses: string[] }> {
  const usuarioId = ctx.sesion.usuario.id;

  if (!esVM(ctx.sesion)) {
    throw new ErrorDeNegocio('Aplicar un donativo a cápitas lo autoriza el Venerable Maestro.');
  }

  const aportacion = await obtenerAportacion(datos.aportacion_id);
  if (!aportacion || aportacion.tipo !== 'monetaria' || !aportacion.movimiento_id) {
    throw new ErrorDeNegocio('Solo se puede aplicar un donativo en dinero.');
  }
  const disponible = disponibleDeDonativo(aportacion);
  if (datos.monto > disponible) {
    throw new ErrorDeNegocio(
      disponible > 0
        ? `De este donativo quedan ${formatoMXN(disponible)} por aplicar; no alcanza para ` +
          `${formatoMXN(datos.monto)}.`
        : 'Este donativo ya se aplicó completo.',
      'monto',
    );
  }

  const hermano = await unaFila<{ nombre_completo: string }>(
    'select nombre_completo from hermano where id = $1',
    [datos.hermano_id],
  );
  if (!hermano) throw new ErrorDeNegocio('Ese hermano no está en el padrón.', 'hermano_id');

  const anio = anioActual();
  const plan = await unaFila<{ id: number }>(
    'select id from capita_plan where hermano_id = $1 and ejercicio_anio = $2 and vigente',
    [datos.hermano_id, anio],
  );
  if (!plan) {
    throw new ErrorDeNegocio(
      `${hermano.nombre_completo} no tiene modalidad de cápita asignada para ${anio}. ` +
        'Asígnasela antes de aplicarle el donativo.',
      'hermano_id',
    );
  }

  const origen = await unaFila<{ bolsa: Bolsa }>(
    'select bolsa from movimiento where id = $1',
    [aportacion.movimiento_id],
  );
  const salida = await conceptoPorClave('donativo_a_capita');
  const capita = await conceptoPorClave('capita');
  if (!origen || !salida || !capita) {
    throw new Error('Faltan conceptos del catálogo (donativo_a_capita, capita).');
  }

  const fecha = hoyISO();
  const donante = aportacion.aportante_nombre;

  return enTransaccion(async (tx) => {
    await consumirNonce(tx, ctx.nonce, ctx.sesion.idHash, 'donativo_aplicar');

    const salidaId = await insertarMovimiento(
      tx,
      {
        fecha,
        tipo: 'egreso',
        bolsa: origen.bolsa,
        conceptoId: salida.id,
        montoCentavos: datos.monto,
        descripcion: `Donativo de ${donante} aplicado a las cápitas de ${hermano.nombre_completo}`,
        hermanoId: datos.hermano_id,
        archivoId: null,
      },
      usuarioId,
    );

    const capitaId = await insertarMovimiento(
      tx,
      {
        fecha,
        tipo: 'ingreso',
        bolsa: origen.bolsa,
        conceptoId: capita.id,
        montoCentavos: datos.monto,
        descripcion: `Cápita de ${hermano.nombre_completo}, cubierta con el donativo de ${donante}`,
        hermanoId: datos.hermano_id,
        archivoId: null,
      },
      usuarioId,
    );

    await tx.consulta(
      `insert into donativo_aplicacion
         (movimiento_donativo_id, movimiento_salida_id, movimiento_capita_id, hermano_id,
          motivo, autorizado_por, creado_por)
       values ($1, $2, $3, $4, $5, $6, $6)`,
      [aportacion.movimiento_id, salidaId, capitaId, datos.hermano_id, datos.motivo, usuarioId],
    );

    const resultado = await aplicarPagoACargos(
      tx,
      capitaId,
      datos.hermano_id,
      anio,
      datos.monto,
      usuarioId,
    );

    await registrarEn(tx, {
      usuarioId,
      idPeticion: ctx.idPeticion,
      accion: 'donativo_aplicado_a_capita',
      entidad: 'aportacion',
      entidadId: datos.aportacion_id,
      detalle: {
        donante,
        hermano: hermano.nombre_completo,
        monto: formatoMXN(datos.monto),
        meses: resultado.meses,
        saldo_a_favor: formatoMXN(resultado.restante),
        motivo: datos.motivo,
      },
    });

    return resultado;
  }, usuarioId);
}
