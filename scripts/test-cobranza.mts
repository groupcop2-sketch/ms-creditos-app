// Collections: pure rules, then a read of the real portfolio (creates the two new tables if missing; writes no actions).
delete process.env.SMTP_HOST;
import assert from 'node:assert/strict';
const { pool } = await import('../src/lib/db.js');
const s = await import('../src/modules/cobranza/cobranza.service.js');

assert.equal(s.tramoMora(1), 'PREVENTIVA');
assert.equal(s.tramoMora(30), 'PREVENTIVA');
assert.equal(s.tramoMora(31), 'ADMINISTRATIVA');
assert.equal(s.tramoMora(61), 'PREJURIDICA');
assert.equal(s.tramoMora(91), 'JURIDICA');
assert.equal(s.estadoPromesa(100, 100, '2027-01-05', '2027-01-01'), 'CUMPLIDA');
assert.equal(s.estadoPromesa(100, 40, '2026-12-01', '2027-01-01'), 'PARCIAL');
assert.equal(s.estadoPromesa(100, 0, '2027-01-05', '2027-01-01'), 'PENDIENTE');
assert.equal(s.estadoPromesa(100, 0, '2026-12-31', '2027-01-01'), 'INCUMPLIDA');
assert.equal(s.causaMora('NOVEDAD'), 'NOVEDAD');
assert.equal(s.causaMora('FALTANTE'), 'NO_DESCONTO');
assert.equal(s.causaMora(null), 'POR_IDENTIFICAR');

const c = await s.carteraVencida(null);
assert.equal(c.resumen.creditos, c.creditos.length);
assert.equal(c.resumen.tramos.reduce((n, t) => n + t.creditos, 0), c.creditos.length);
assert.ok(c.creditos.every((x) => x.dias > 0 && x.vencido >= 0));
console.log('cartera', { creditos: c.resumen.creditos, vencido: Math.round(c.resumen.vencido), indiceMora: c.resumen.indiceMora,
  tramos: c.resumen.tramos.map((t) => `${t.tramo}:${t.creditos}`).join(' '), causas: [...new Set(c.creditos.map((x) => x.causa))].join(',') });

if (c.creditos[0]) {
  const f = await s.fichaCobranza(c.creditos[0].creditoId);
  assert.equal(f.dias, c.creditos[0].dias);
  assert.ok(Math.abs(f.totalVencido - c.creditos[0].vencido) < 1);
  console.log('ficha', { dias: f.dias, tramo: f.tramo, cuotas: f.cuotas.length, gestiones: f.gestiones.length });
  await assert.rejects(s.registrarGestion(f.creditoId, { canal: 'LLAMADA', resultado: 'PROMESA_PAGO', observacion: 'prueba', usuarioId: null }), /promesa/);
  await assert.rejects(s.registrarGestion(f.creditoId, { canal: 'LLAMADA', resultado: 'CONTACTADO', observacion: 'prueba', promesa: { fecha: '2020-01-01', valor: 1 }, usuarioId: null }), /anterior a hoy/);
}
const a = await s.agendaPromesas(null);
console.log('agenda', a.indicadores, a.promesas.length);
await pool.end();
console.log('test-cobranza ok');
