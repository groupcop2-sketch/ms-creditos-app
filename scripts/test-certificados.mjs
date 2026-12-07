import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluarCertificados } from '../src/modules/creditos/certificados.ts';

const cuota = (fecha, extra = {}) => ({ fecha_vencimiento: fecha, estado: 'PENDIENTE', fecha_ultimo_pago: null, capital: 80, interes: 15, cargos: 5, valor_cuota: 100, valor_mora: 0, valor_pagado: 0, capital_pagado: 0, interes_pagado: 0, cargos_pagados: 0, mora_pagada: 0, ...extra });
const pagada = (fecha) => cuota(fecha, { estado: 'PAGADA', valor_pagado: 100, capital_pagado: 80, interes_pagado: 15, cargos_pagados: 5, fecha_ultimo_pago: fecha });
const disponible = (ev) => Object.fromEntries(ev.tipos.map((t) => [t.tipo, t.disponible]));
const HOY = '2026-12-07';

test('saldo pendiente sin mora: al día y deuda, no paz y salvo', () => {
  const ev = evaluarCertificados([pagada('2026-11-30'), cuota('2026-12-30'), cuota('2027-01-30')], HOY);
  assert.deepEqual(disponible(ev), { AL_DIA: true, PAZ_Y_SALVO: false, DEUDA: true });
  assert.deepEqual(ev.saldos, { capital: 160, interes: 30, mora: 0, cargos: 10, total: 200 });
  assert.match(ev.tipos[1].motivo, /saldo pendiente/);
});

test('cuota vencida con mora: no al día, deuda con mora', () => {
  const ev = evaluarCertificados([cuota('2026-11-30', { estado: 'EN_MORA', valor_mora: 7.5 }), cuota('2026-12-30')], HOY);
  assert.deepEqual(disponible(ev), { AL_DIA: false, PAZ_Y_SALVO: false, DEUDA: true });
  assert.equal(ev.saldos.mora, 7.5);
  assert.equal(ev.valorVencido, 107.5);
  assert.match(ev.tipos[0].motivo, /1 cuota vencida/);
});

test('totalmente pagado: paz y salvo y al día', () => {
  const ev = evaluarCertificados([pagada('2026-10-30'), pagada('2026-11-30')], HOY, 12);
  assert.deepEqual(disponible(ev), { AL_DIA: true, PAZ_Y_SALVO: true, DEUDA: true });
  assert.equal(ev.saldos.total, 0);
  assert.equal(ev.saldoFavor, 12);
  assert.equal(ev.ultimoPago, '2026-11-30');
});

test('abono parcial: descuenta por concepto (mora, cargos, interés, capital)', () => {
  const ev = evaluarCertificados([cuota('2026-11-30', { estado: 'EN_MORA', valor_mora: 10, valor_pagado: 30, mora_pagada: 10, cargos_pagados: 5, interes_pagado: 15 })], HOY);
  assert.deepEqual(ev.saldos, { capital: 80, interes: 0, mora: 0, cargos: 0, total: 80 });
  assert.equal(ev.valorVencido, 80);
  assert.equal(disponible(ev).AL_DIA, false);
});

test('vence hoy no cuenta como vencida', () => {
  assert.equal(disponible(evaluarCertificados([cuota(HOY)], HOY)).AL_DIA, true);
});

test('sin plan de pagos: ningún certificado', () => {
  const ev = evaluarCertificados([], HOY);
  assert.deepEqual(disponible(ev), { AL_DIA: false, PAZ_Y_SALVO: false, DEUDA: false });
  assert.match(ev.tipos[2].motivo, /no se ha desembolsado/);
});
