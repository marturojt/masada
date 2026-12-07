/*
 * Lo que comparten la matriz de cápitas de /capitas y la de los reportes: el
 * símbolo de cada estado, su nombre en texto y la rejilla hermano por mes. Así
 * la pantalla, la hoja impresa y el CSV dicen siempre lo mismo.
 */
import type { AdeudoMes, EstadoCuenta } from './datos/capitas';
import { NOMBRE_GRADO_PLURAL, type Grado } from './tipos.ts';

/* Se distinguen por forma, no por color: se leen igual en blanco y negro. */
export const SIMBOLO_MES: Record<string, string> = {
  cubierto: '●',
  parcial: '◐',
  vencido_parcial: '◐',
  vencido: '✕',
  pendiente: '·',
};

/** Nombre del estado en texto, para el CSV y los lectores de pantalla. */
export const TEXTO_MES: Record<string, string> = {
  cubierto: 'cubierto',
  parcial: 'parcial',
  vencido_parcial: 'vencido, pago parcial',
  vencido: 'vencido',
  pendiente: 'pendiente',
};

export const SIN_CARGO = 'sin cargo';

export const LEYENDA_MATRIZ =
  '● cubierto · ◐ parcial · ✕ vencido · · pendiente · – sin cargo ese mes. ' +
  'La anualidad (promoción) abarca los meses que cubre; la de dos pagos se parte en sus dos mitades.';

/** Cómo se dice el estado de una anualidad, que abarca varios meses. */
export const TEXTO_ANUAL: Record<string, string> = {
  cubierto: 'Anualidad cubierta',
  parcial: 'Anualidad, pago parcial',
  vencido_parcial: 'Anualidad vencida, pago parcial',
  vencido: 'Anualidad vencida',
  pendiente: 'Anualidad por vencer',
};

/** Cada mitad de la anualidad de dos pagos, con su estado propio. */
const TEXTO_PAGO: Record<string, string> = {
  cubierto: 'pago cubierto',
  parcial: 'pago parcial',
  vencido_parcial: 'pago vencido, parcial',
  vencido: 'pago vencido',
  pendiente: 'pago por vencer',
};

/** Un tramo de la fila: un mes con su propio cargo, o los meses que cubre la anualidad. */
export type Tramo =
  | { tipo: 'mes'; mes: number; cargo: AdeudoMes | undefined }
  | {
      tipo: 'anual';
      desde: number;
      hasta: number;
      cargo: AdeudoMes;
      /** El estado de este tramo: en la de dos pagos, cada mitad tiene el suyo. */
      estado: string;
      texto: string;
    };

/*
 * El estado de una mitad de la anualidad de dos pagos. La primera mitad se
 * cubre con lo primero que se pague; la segunda, con lo que pase de la mitad.
 * Lo exento cuenta como cubierto, igual que en el resto de la matriz.
 */
function estadoDeMitad(cargo: AdeudoMes, mitad: 1 | 2): string {
  const medio = Math.floor(cargo.monto_esperado_centavos / 2);
  const cubierto = cargo.pagado_centavos + cargo.condonado_centavos;
  const deEsta = mitad === 1 ? Math.min(cubierto, medio) : Math.max(cubierto - medio, 0);
  const tope = mitad === 1 ? medio : cargo.monto_esperado_centavos - medio;
  if (deEsta >= tope) return 'cubierto';
  const vencido = cargo.estado_pago.startsWith('vencido');
  if (deEsta > 0) return vencido ? 'vencido_parcial' : 'parcial';
  return vencido ? 'vencido' : 'pendiente';
}

/*
 * La anualidad es un solo cargo, asentado en un solo mes. Dibujada así, la
 * fila muestra un círculo en ese mes y guiones en los demás, y se lee como si
 * el hermano hubiera pagado solo ese mes. Por eso la anualidad abarca todos los
 * meses de la fila que no tienen cargo propio: los que cubre. Si a mitad de año
 * pasó a mensual, la anualidad abarca el primer tramo y siguen sus meses.
 *
 * La de dos pagos (montoDosPagos, la tarifa del ejercicio) se paga en dos
 * mitades, una por semestre. Si abarca el año completo se parte en dos franjas,
 * enero a junio y julio a diciembre, para que se vea qué mitad falta.
 */
export function tramosDeFila(fila: Map<number, AdeudoMes>, montoDosPagos?: number): Tramo[] {
  const anual = [...fila.values()].find((c) => c.clase === 'promocion');
  const tramos: Tramo[] = [];
  for (let mes = 1; mes <= 12; mes++) {
    const cargo = fila.get(mes);
    const deLaAnual = anual && (!cargo || cargo === anual);
    if (!deLaAnual) {
      tramos.push({ tipo: 'mes', mes, cargo });
      continue;
    }
    const ultimo = tramos.at(-1);
    if (ultimo?.tipo === 'anual' && ultimo.hasta === mes - 1) ultimo.hasta = mes;
    else
      tramos.push({
        tipo: 'anual',
        desde: mes,
        hasta: mes,
        cargo: anual,
        estado: anual.estado_pago,
        texto: TEXTO_ANUAL[anual.estado_pago] ?? anual.estado_pago,
      });
  }

  const unico = tramos.length === 1 ? tramos[0] : undefined;
  if (
    unico?.tipo === 'anual' &&
    montoDosPagos &&
    unico.cargo.monto_esperado_centavos === montoDosPagos
  ) {
    const [primero, segundo] = ([1, 2] as const).map((m) => estadoDeMitad(unico.cargo, m));
    return [
      { ...unico, desde: 1, hasta: 6, estado: primero!, texto: `Primer ${TEXTO_PAGO[primero!]}` },
      { ...unico, desde: 7, hasta: 12, estado: segundo!, texto: `Segundo ${TEXTO_PAGO[segundo!]}` },
    ];
  }
  return tramos;
}

/** El estado de cada mes en texto, con la anualidad repartida en los meses que cubre. */
export function textoDeMeses(
  fila: Map<number, AdeudoMes> | undefined,
  montoDosPagos?: number,
): string[] {
  const textos: string[] = Array.from({ length: 12 }, () => SIN_CARGO);
  if (!fila) return textos;
  for (const t of tramosDeFila(fila, montoDosPagos)) {
    if (t.tipo === 'mes') {
      if (t.cargo) textos[t.mes - 1] = TEXTO_MES[t.cargo.estado_pago] ?? t.cargo.estado_pago;
    } else {
      for (let m = t.desde; m <= t.hasta; m++) {
        textos[m - 1] = `${TEXTO_MES[t.estado] ?? t.estado} (${t.texto.toLowerCase()})`;
      }
    }
  }
  return textos;
}

/** hermano -> mes (1 a 12) -> cargo de ese mes. */
export function matrizPorHermano(adeudos: AdeudoMes[]): Map<number, Map<number, AdeudoMes>> {
  const porHermano = new Map<number, Map<number, AdeudoMes>>();
  for (const a of adeudos) {
    const mes = Number(a.periodo.slice(5, 7));
    const fila = porHermano.get(a.hermano_id) ?? new Map<number, AdeudoMes>();
    fila.set(mes, a);
    porHermano.set(a.hermano_id, fila);
  }
  return porHermano;
}

export interface GrupoGrado {
  grado: Grado;
  titulo: string;
  estados: EstadoCuenta[];
  alCorriente: number;
}

/** Los hermanos en grupos por grado: maestros, compañeros y aprendices. */
export function agruparPorGrado(estados: EstadoCuenta[]): GrupoGrado[] {
  return (['maestro', 'companero', 'aprendiz'] as const)
    .map((grado) => {
      const lista = estados.filter((e) => e.grado === grado);
      return {
        grado,
        titulo: NOMBRE_GRADO_PLURAL[grado],
        estados: lista,
        alCorriente: lista.filter((e) => e.al_corriente).length,
      };
    })
    .filter((g) => g.estados.length > 0);
}
