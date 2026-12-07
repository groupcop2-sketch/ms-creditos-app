// npm run test:parametros
import test from 'node:test';
import assert from 'node:assert/strict';
import { armarPanel, evaluarVigencia } from '../src/modules/productos-creditos/parametros-financieros.ts';

// Production data on 2026-12-07.
const r = (id, codigo, valor, desde, hasta = null, unidad = 'VALOR') => ({ id, codigo, nombre: codigo, valor, unidad, vigenciaDesde: desde, vigenciaHasta: hasta, activo: true });
const datos = [r(1, 'SMMLV', 1750905, '2024-01-01'), r(2, 'IVA', 19, '2024-01-01', null, 'PORCENTAJE'), r(3, 'SMLV', 1725000, '2026-07-16', '2026-12-31'),
  r(4, 'IVA19', 19, '2026-10-02', null, 'PORCENTAJE'), r(5, 'SMLMV', 1300000, '2024-01-01'), r(6, 'SMLMV', 1750905, '2026-12-07', '2026-12-31')];
const hoy = '2026-12-07';

test('groups aliases, flags the open old period and the missing 2027 value', () => {
  const p = armarPanel(datos, hoy);
  assert.deepEqual(p.grupos.map((g) => [g.codigo, g.estado]), [['IVA', 'CONFLICTO'], ['SMLMV', 'CONFLICTO']]);
  const sm = p.grupos[1];
  assert.equal(sm.vigente.id, 6);
  assert.deepEqual(sm.vigencias.map((v) => [v.id, v.estado]), [[6, 'POR_VENCER'], [5, 'SOLAPADA'], [3, 'DUPLICADA'], [1, 'DUPLICADA']]);
  assert.equal(sm.proximoCambio.dias, 24);
  assert.match(sm.proximoCambio.texto, /01\/01\/2027.*1\.300\.000/);
  assert.equal(p.conteos.conflictos, 2);
  assert.equal(p.conteos.por_vencer, 1);
  assert.deepEqual(armarPanel(datos, hoy, 'todos', 'iva19').grupos.map((g) => g.codigo), ['IVA']);
});

test('closing the old period fixes the overlap; a 2027 value closes the current one', () => {
  const cerrar = evaluarVigencia(datos, { codigo: 'SMLMV', nombre: 'SMLMV', valor: 1300000, unidad: 'VALOR', vigenciaDesde: '2024-01-01', vigenciaHasta: '2026-12-06' }, hoy, 5);
  assert.equal(cerrar.valido, true, cerrar.errores.join());
  const sinSolape = datos.map((d) => d.id === 5 ? { ...d, vigenciaHasta: '2026-12-06' } : d);
  const nueva = evaluarVigencia(sinSolape, { codigo: 'smlmv', nombre: 'Salario mínimo', valor: 1900000, unidad: 'VALOR', vigenciaDesde: '2027-01-01' }, hoy);
  assert.equal(nueva.valido, true, nueva.errores.join());
  assert.deepEqual(nueva.cierres, []); // 6 already ends 31/12
  const temprana = evaluarVigencia(sinSolape, { codigo: 'SMLMV', nombre: 'x', valor: 1900000, unidad: 'VALOR', vigenciaDesde: '2026-12-20' }, hoy);
  assert.deepEqual(temprana.cierres, [{ id: 6, vigenciaHasta: '2026-12-19' }]);
});

test('rejects aliases, clashes, bad ranges and switching off the value in use', () => {
  const base = { nombre: 'x', valor: 1, unidad: 'VALOR', vigenciaDesde: '2027-01-01' };
  assert.match(evaluarVigencia(datos, { ...base, codigo: 'SMMLV' }, hoy).errores.join(), /Usa el código SMLMV/);
  assert.match(evaluarVigencia(datos, { ...base, codigo: 'SMLMV', vigenciaDesde: '2026-12-10', vigenciaHasta: '2026-12-15' }, hoy).errores.join(), /Se cruza/);
  assert.match(evaluarVigencia(datos, { ...base, codigo: 'NUEVO', vigenciaHasta: '2026-01-01' }, hoy).errores.join(), /anterior a la de inicio/);
  assert.match(evaluarVigencia(datos, { ...base, codigo: 'IVA', unidad: 'PORCENTAJE', valor: 120 }, hoy).errores.join(), /mayor a 100/);
  assert.match(evaluarVigencia(datos, { codigo: 'IVA', nombre: 'IVA', valor: 19, unidad: 'PORCENTAJE', vigenciaDesde: '2024-01-01', activo: false }, hoy, 2).errores.join(), /usan hoy/);
});
