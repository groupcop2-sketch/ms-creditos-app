import test from 'node:test';
import assert from 'node:assert/strict';
import { calcularProducto } from '../src/modules/creditos/calculo-producto.ts';
import { aplicarFianza, montoMaximoPrestamo } from '../src/modules/creditos/propuesta-condiciones.ts';

const base = { valor: null, valor2: null, minimo: null, maximo: null, aplica_iva: false, obligatorio: true, prioridad: 1, tipo_limite: 'MONTO' };
const producto = [
  { ...base, id_producto_atributo: 1, nombre: 'INTERES CORRIENTE', tipo_atributo: 'CUOTA', tipo_calculo: 'PORCENTAJE', porcentaje: '2', modo_calculo: 'PORCENTAJE' },
  { ...base, id_producto_atributo: 2, nombre: 'FIANZA DE CREDITOS', tipo_atributo: 'CREDITO', tipo_calculo: 'FIANZA', base_calculo: 'VALOR_CREDITO', operacion: 'PORCENTAJE', porcentaje: '38' }
];
const cuota = (rows, monto, plazo) => calcularProducto(monto, plazo, rows, 0, 19).resumen.cuotaEstimada;

test('la fianza elegida reemplaza el % del producto y baja el valor del crédito', () => {
  const r38 = calcularProducto(10_000_000, 24, producto, 0, 19).resumen;
  const r22 = calcularProducto(10_000_000, 24, aplicarFianza(producto, { porcentaje: 22, nombre: 'COOPHUMANA · CATEGORIA D' }), 0, 19).resumen;
  assert.equal(r38.valorCredito, 16_129_032.26); // 10M / (1 - 0.38)
  assert.equal(r22.valorCredito, 12_820_512.82); // 10M / (1 - 0.22)
  assert.equal(producto[1].porcentaje, '38', 'no modifica las filas originales');
});

test('sin fianza en el producto la agrega como cargo financiado', () => {
  const rows = aplicarFianza([producto[0]], { porcentaje: 10, nombre: 'FIANZA UNO' });
  assert.equal(rows.length, 2);
  assert.equal(calcularProducto(9_000_000, 12, rows, 0, 19).resumen.valorCredito, 10_000_000);
});

test('valor máximo: la cuota cabe y $1.000 más ya no (antes de redondear)', () => {
  const rows = aplicarFianza(producto, { porcentaje: 22, nombre: 'X' });
  const max = montoMaximoPrestamo((m) => cuota(rows, m, 24), 800_000, 24, {});
  assert.ok(max > 0 && max % 1000 === 0);
  assert.ok(cuota(rows, max, 24) <= 800_000);
  assert.ok(cuota(rows, max + 1000, 24) > 800_000);
});

test('valor máximo respeta los límites del producto', () => {
  assert.equal(montoMaximoPrestamo((m) => cuota(producto, m, 24), 10_000_000, 24, { maximo: 5_000_000 }), 5_000_000);
  assert.equal(montoMaximoPrestamo((m) => cuota(producto, m, 24), 50_000, 24, { minimo: 2_000_000 }), null);
  assert.equal(montoMaximoPrestamo((m) => cuota(producto, m, 24), 0, 24, {}), null);
});
