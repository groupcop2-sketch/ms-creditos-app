// Collections: pure rules, then a read of the real portfolio (creates the two new tables if missing; writes no actions).
delete process.env.SMTP_HOST;
import assert from 'node:assert/strict';
const { pool } = await import('../src/lib/db.js');
const s = await import('../src/modules/cobranza/cobranza.service.js');
const cfgMod = await import('../src/modules/cobranza/cobranza.config.js');
const av = await import('../src/modules/cobranza/cobranza.avisos.js');
const { PDFDocument } = await import('pdf-lib');

// Configurable rules: defaults are all off, stages follow the days, legal mark overrides.
const base = cfgMod.configSchema.parse({});
assert.equal(base.diasPrejuridico, 60);
assert.equal(base.avisos.moraCliente.activo, false);
assert.equal(base.avisos.cartaPrejuridica.activo, false);
assert.throws(() => cfgMod.configSchema.parse({ diasPrejuridico: 90, diasJuridico: 60 }));
assert.throws(() => cfgMod.configSchema.parse({ gastos: { activo: true, porcentaje: 25, desdeDias: 60 } }));
const lim = { diasPrejuridico: 45, diasJuridico: 120 };
assert.equal(s.tramoMora(46, lim), 'PREJURIDICA');
assert.equal(s.tramoMora(100, lim), 'PREJURIDICA');
assert.equal(s.tramoMora(121, lim), 'JURIDICA');
assert.equal(s.tramoMora(5, lim, true), 'JURIDICA');
const conGastos = cfgMod.configSchema.parse({ gastos: { activo: true, porcentaje: 10, desdeDias: 60 } });
assert.equal(cfgMod.gastosCobranza(1_000_000, 60, conGastos), 0);
assert.equal(cfgMod.gastosCobranza(1_000_000, 61, conGastos), 100_000);
assert.equal(cfgMod.gastosCobranza(1_000_000, 61, base), 0);

const on = cfgMod.configSchema.parse({ avisos: { recordatorio: { activo: true, dias: 3 }, moraCliente: { activo: true, dias: 5 }, pagaduria: { activo: false, dias: 5 }, cartaPrejuridica: { activo: true }, avisoCentrales: { activo: true, dias: 60 } } });
const lista = [
  { creditoId: 1, dias: null, cuotaMasAntigua: null, proxima: { numero: 4, diasParaVencer: 2 }, juridico: false },
  { creditoId: 2, dias: 70, cuotaMasAntigua: 3, proxima: null, juridico: false },
  { creditoId: 3, dias: 200, cuotaMasAntigua: 1, proxima: null, juridico: true },
  { creditoId: 4, dias: 4, cuotaMasAntigua: 6, proxima: { numero: 7, diasParaVencer: 26 }, juridico: false }
];
const hoyAv = av.avisosDelDia(lista, on, new Set(['2|AVISO_CENTRALES|centrales']));
const claves = hoyAv.map((a) => `${a.creditoId}|${a.codigo}|${a.activo}`).sort();
assert.deepEqual(claves, ['1|RECORDATORIO|true', '2|CARTA_PREJURIDICA|true', '2|MORA_CLIENTE|true', '2|PAGADURIA|false']);
console.log('reglas de fase 2 ok');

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
if (c.creditos[0]) {
  const f = await s.fichaCobranza(c.creditos[0].creditoId);
  const doc = await PDFDocument.load(await av.cartaPrejuridicaPdf(f));
  assert.equal(doc.getPageCount(), 1);
  assert.equal(f.totalConGastos, f.totalVencido + f.gastosCobranza);
  const r = await av.enviarAviso(f.creditoId, 'MORA_CLIENTE', 'prueba', null);
  assert.equal(r.registrado, false); // no SMTP in the test: nothing sent or recorded
}
const pend = await av.avisosPendientes();
const porCodigo: Record<string, number> = {};
for (const p of pend) porCodigo[p.codigo] = (porCodigo[p.codigo] ?? 0) + 1;
console.log('avisos que saldrían hoy si se activan', porCodigo, 'activos', pend.filter((p) => p.activo).length);
const a = await s.agendaPromesas(null);
console.log('agenda', a.indicadores, a.promesas.length);
await pool.end();
console.log('test-cobranza ok');
