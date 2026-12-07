/*
 * Lo que comparten la matriz de cápitas de /capitas y la de los reportes: el
 * símbolo de cada estado, su nombre en texto y la rejilla hermano por mes. Así
 * la pantalla, la hoja impresa y el CSV dicen siempre lo mismo.
 */
import type { AdeudoMes, EstadoCuenta } from './datos/capitas';
import { NOMBRE_GRADO_PLURAL, type Grado } from './tipos';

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
  'La anualidad (promoción) es un solo pago y abarca todos los meses que cubre.';

/** Cómo se dice el estado de una anualidad, que abarca varios meses. */
export const TEXTO_ANUAL: Record<string, string> = {
  cubierto: 'Anualidad cubierta',
  parcial: 'Anualidad, pago parcial',
  vencido_parcial: 'Anualidad vencida, pago parcial',
  vencido: 'Anualidad vencida',
  pendiente: 'Anualidad por vencer',
};

/** Un tramo de la fila: un mes con su propio cargo, o los meses que cubre la anualidad. */
export type Tramo =
  | { tipo: 'mes'; mes: number; cargo: AdeudoMes | undefined }
  | { tipo: 'anual'; desde: number; hasta: number; cargo: AdeudoMes };

/*
 * La anualidad es un solo cargo, asentado en un solo mes. Dibujada así, la
 * fila muestra un círculo en ese mes y guiones en los demás, y se lee como si
 * el hermano hubiera pagado solo ese mes. Por eso la anualidad abarca todos los
 * meses de la fila que no tienen cargo propio: los que cubre. Si a mitad de año
 * pasó a mensual, la anualidad abarca el primer tramo y siguen sus meses.
 */
export function tramosDeFila(fila: Map<number, AdeudoMes>): Tramo[] {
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
    else tramos.push({ tipo: 'anual', desde: mes, hasta: mes, cargo: anual });
  }
  return tramos;
}

/** El estado de cada mes en texto, con la anualidad repartida en los meses que cubre. */
export function textoDeMeses(fila: Map<number, AdeudoMes> | undefined): string[] {
  const textos: string[] = Array.from({ length: 12 }, () => SIN_CARGO);
  if (!fila) return textos;
  for (const t of tramosDeFila(fila)) {
    if (t.tipo === 'mes') {
      if (t.cargo) textos[t.mes - 1] = TEXTO_MES[t.cargo.estado_pago] ?? t.cargo.estado_pago;
    } else {
      for (let m = t.desde; m <= t.hasta; m++) {
        textos[m - 1] = `${TEXTO_MES[t.cargo.estado_pago] ?? t.cargo.estado_pago} (anualidad)`;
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
