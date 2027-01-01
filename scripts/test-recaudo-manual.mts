// Run: npx tsx --env-file=.env scripts/test-recaudo-manual.mts  (pure logic, no DB writes)
// Several batches per collection notice: manual payments and how the month closing counts each credit.
import assert from 'node:assert/strict';
import { filasManuales, resumenPorCredito } from '../src/modules/recaudo/recaudo.service.ts';
import { conciliar } from '../src/modules/recaudo/recaudo.logic.ts';

const detalle = [
  { idCredito: 1, consecutivo: 'CR-1', identificacion: '111', nombre: 'Ana', total: 100000 },
  { idCredito: 2, consecutivo: 'CR-2', identificacion: '222', nombre: 'Luis', total: 50000 }
];
const falla = (fn: () => unknown, texto: RegExp) => assert.throws(fn, (e: Error) => texto.test(e.message));

// Manual rows reconcile against the notice: full pay, partial pay, and the person left out is not a "missing" row.
const filas = filasManuales(detalle, [{ idCredito: 1, valor: 100000 }]);
assert.deepEqual(filas.map((f) => [f.identificacion, f.valor, f.credito]), [['111', 100000, 'CR-1']]);
const items = conciliar(detalle, filas, {}).filter((i) => i.resultado !== 'FALTANTE');
assert.deepEqual(items.map((i) => [i.idCredito, i.resultado]), [[1, 'COMPLETO']]);
assert.equal(conciliar(detalle, filasManuales(detalle, [{ idCredito: 2, valor: 20000 }]), {}).find((i) => i.idCredito === 2)?.resultado, 'PARCIAL');
falla(() => filasManuales(detalle, []), /al menos un pago/);
falla(() => filasManuales(detalle, [{ idCredito: 1, valor: 1 }, { idCredito: 1, valor: 2 }]), /dos veces/);
falla(() => filasManuales(detalle, [{ idCredito: 9, valor: 1 }]), /ya tiene pago/);
falla(() => filasManuales(detalle, [{ idCredito: 1, valor: 0 }]), /mayor a cero/);

// Closing: lote 1 = company file where Luis was missing; lote 2 = manual payment for Luis. Luis counts as paid once.
const det = [{ id_credito: 1, total: '100000' }, { id_credito: 2, total: '50000' }];
const r = resumenPorCredito([
  { id_lote: 1, id_credito: 1, resultado: 'COMPLETO', valor: '100000', cobrado: '100000' },
  { id_lote: 1, id_credito: 2, resultado: 'FALTANTE', valor: '0', cobrado: '50000' },
  { id_lote: 2, id_credito: 2, resultado: 'COMPLETO', valor: '50000', cobrado: '50000' }
], det);
assert.deepEqual(r.map((f) => [f.id_credito, f.resultado]), [[1, 'COMPLETO'], [2, 'COMPLETO']]);
// Only a manual payment for Ana: Luis is still owed (counted as missing), without any row for him.
assert.deepEqual(resumenPorCredito([{ id_lote: 3, id_credito: 1, resultado: 'COMPLETO', valor: '100000', cobrado: '100000' }], det)
  .map((f) => [f.id_credito, f.resultado, f.cobrado]), [[1, 'COMPLETO', '100000'], [2, 'FALTANTE', '50000']]);
// A later "not in the file" row never hides an earlier novelty; unidentified rows (no credit) are kept.
assert.deepEqual(resumenPorCredito([
  { id_lote: 1, id_credito: 2, resultado: 'NOVEDAD', valor: '0', cobrado: '50000' },
  { id_lote: 2, id_credito: 2, resultado: 'FALTANTE', valor: '0', cobrado: '50000' },
  { id_lote: 2, id_credito: null, resultado: 'NO_ENCONTRADO', valor: '7000', cobrado: null }
], det.slice(1)).map((f) => f.resultado), ['NOVEDAD', 'NO_ENCONTRADO']);
console.log('recaudo manual: all assertions passed');
