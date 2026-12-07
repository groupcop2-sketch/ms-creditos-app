import type { AtributoCalculo } from './calculo-producto.js';

export type FianzaElegida = { porcentaje: number; nombre: string };

const clave = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
export const esFianza = (nombre: string) => clave(nombre).includes('FIANZA') && !clave(nombre).includes('INTERES');

/**
 * The chosen fianza rating replaces the product's fianza charge with "% of the credit value", financed.
 * Same rule the admin simulator used (first FIANZA charge; added as a financed charge if the product has none).
 */
export function aplicarFianza(rows: AtributoCalculo[], fianza: FianzaElegida | null | undefined): AtributoCalculo[] {
  if (!fianza) return rows;
  const copia = rows.map((row) => ({ ...row }));
  const porcentaje: Partial<AtributoCalculo> = {
    porcentaje: fianza.porcentaje, valor: null, valor2: null, modo_calculo: 'PORCENTAJE', operacion: 'PORCENTAJE', expresion: null,
    formula_codigo: 'PORCENTAJE', tipo_calculo: 'PORCENTAJE', base_calculo: 'VALOR_CREDITO',
    requiere_porcentaje: true, requiere_valor: false, requiere_valor2: false, aplica_minimo: false, aplica_maximo: false, multiplica_por_plazo: false
  };
  const destino = copia.find((row) => esFianza(row.nombre));
  if (destino) Object.assign(destino, porcentaje);
  else copia.push({
    ...porcentaje, id_producto_atributo: -1, nombre: `Fianza ${fianza.nombre}`, tipo_atributo: 'CREDITO', minimo: null, maximo: null,
    aplica_iva: false, obligatorio: true, prioridad: 40, tipo_limite: 'MONTO'
  } as AtributoCalculo);
  return copia;
}

/**
 * Largest disbursement whose installment fits the maximum installment, within the product limits.
 * Installment grows with the amount, so a binary search over whole pesos is exact.
 * Returns null when not even the minimum amount fits.
 */
export function montoMaximoPrestamo(cuotaDe: (monto: number) => number, cuotaMaxima: number, plazo: number, limites: { minimo?: number | null; maximo?: number | null }) {
  if (!(cuotaMaxima > 0) || !(plazo > 0)) return null;
  const cabe = (monto: number) => { try { return cuotaDe(monto) <= cuotaMaxima; } catch { return false; } };
  const minimo = Math.max(1, Math.ceil(limites.minimo ?? 1));
  // cuota >= monto / plazo (charges and interest only add), so the answer is never above cuotaMaxima × plazo.
  let alto = Math.floor(Math.min(cuotaMaxima * plazo, limites.maximo ?? Infinity));
  if (alto < minimo || !cabe(minimo)) return null;
  if (cabe(alto)) return redondear(alto, minimo);
  let bajo = minimo;
  while (alto - bajo > 1) {
    const medio = Math.floor((bajo + alto) / 2);
    if (cabe(medio)) bajo = medio; else alto = medio;
  }
  return redondear(bajo, minimo);
}

// shortcut: rounds down to $1.000 so the offer is a clean figure; drop if exact pesos are needed.
const redondear = (monto: number, minimo: number) => (Math.floor(monto / 1000) * 1000 >= minimo ? Math.floor(monto / 1000) * 1000 : monto);
