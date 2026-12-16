import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pendienteCapitalInteres, totales } from '../src/modules/creditos/reporte-creditos.ts';

const credito = (o) => ({ montoSolicitado: 0, desembolsado: 0, recaudado: 0, saldoPendiente: 0, saldoVencido: 0, diasMora: 0,
  estadoTexto: 'Desembolsado', pagaduria: 'EMPRESA A', lineaCredito: 'LIBRANZA', lineaNegocio: 'P&S', ...o });

test('totales suma montos, cuenta mora y agrupa por pagaduría y línea', () => {
  const r = totales([
    credito({ montoSolicitado: 1000.1, desembolsado: 1000.1, saldoPendiente: 500.05, saldoVencido: 100, diasMora: 12 }),
    credito({ montoSolicitado: 2000.2, pagaduria: null, lineaNegocio: null, estadoTexto: 'Rechazado' }),
    credito({ montoSolicitado: 0.1, desembolsado: 0.2, recaudado: 0.3 })
  ]);
  assert.equal(r.cantidad, 3);
  assert.equal(r.montoSolicitado, 3000.4);
  assert.equal(r.desembolsado, 1000.3);
  assert.equal(r.recaudado, 0.3);
  assert.equal(r.enMora, 1);
  assert.deepEqual(r.porPagaduria.map((g) => [g.nombre, g.cantidad]), [['Sin pagaduría', 1], ['EMPRESA A', 2]]);
  assert.deepEqual(r.porEstado.map((g) => [g.nombre, g.cantidad]), [['Rechazado', 1], ['Desembolsado', 2]]);
  assert.deepEqual(r.porLineaNegocio.map((g) => g.nombre), ['Sin línea de negocio', 'P&S']);
});

test('sin créditos devuelve ceros y grupos vacíos', () => {
  const r = totales([]);
  assert.equal(r.cantidad, 0);
  assert.equal(r.montoSolicitado, 0);
  assert.deepEqual(r.porLineaCredito, []);
});

test('pendiente capital e interés con método francés', () => {
  // 1.000.000 a 12 cuotas al 2 %: cuota 94.559,60; sin pagos el capital pendiente es todo el crédito.
  const saldo = 94559.6 * 12;
  const r = pendienteCapitalInteres(1000000, 12, 2, 0, saldo);
  assert.equal(r.pendienteCapital, 1000000);
  assert.equal(r.pendienteInteres, Math.round((saldo - 1000000) * 100) / 100);
  // Solo queda la última cuota: su capital es cuota / 1,02.
  const ultima = pendienteCapitalInteres(1000000, 12, 2, 11, 94559.6);
  assert.equal(ultima.pendienteCapital, Math.round((94559.6 / 1.02) * 100) / 100);
  // Tope en el saldo, todas pagadas, y tasa 0.
  assert.equal(pendienteCapitalInteres(1000000, 12, 2, 0, 500).pendienteCapital, 500);
  assert.deepEqual(pendienteCapitalInteres(1000000, 12, 2, 12, 0), { pendienteCapital: 0, pendienteInteres: 0 });
  assert.equal(pendienteCapitalInteres(1200, 12, 0, 6, 600).pendienteCapital, 600);
  assert.equal(pendienteCapitalInteres(null, 12, 2, 0, 100).pendienteCapital, null);
});
