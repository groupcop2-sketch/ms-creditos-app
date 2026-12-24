// Dashboard KPIs against the shared DB, read only. Run: npm run test:dashboard
import assert from 'node:assert/strict';
const { getDashboardGerencial, pct, nivel } = await import('../src/modules/dashboard/dashboard.service.ts');
const { pool } = await import('../src/lib/db.ts');
assert.equal(pct(1, 3), 33.33);
assert.equal(pct(5, 0), 0);
assert.equal(nivel(4, 5, 10), 'BUENO'); assert.equal(nivel(7, 5, 10), 'ALERTA'); assert.equal(nivel(11, 5, 10), 'CRITICO');
assert.equal(nivel(96, 95, 85, true), 'BUENO'); assert.equal(nivel(80, 95, 85, true), 'CRITICO');
const d = await getDashboardGerencial({});
const f = d.financieros, i = d.indicadores;
// Mora buckets are nested: everything >90 days is also >30 and >0.
assert.ok(f.carteraBruta >= f.carteraMora1 && f.carteraMora1 >= f.carteraMora30 && f.carteraMora30 >= f.carteraMora90, JSON.stringify(f));
for (const v of [f.indiceMora, f.icv, f.icv90, f.tasaAprobacion, f.eficienciaRecaudo]) assert.ok(v >= 0 && v <= 100, String(v));
assert.equal(i.saldoCartera, f.carteraBruta);
// Collection is real payments, so it can never exceed what was disbursed plus nothing silly.
const real = Number((await pool.query(`select coalesce(sum(valor_pago - saldo_favor),0) v from "Creditos"."TBL_CREDITO_PAGOS" where estado_pago <> 'REVERSADO'`)).rows[0].v);
assert.equal(Math.round(i.recaudo), Math.round(real));
assert.equal(d.mensual.reduce((s, m) => s + m.monto, 0), i.desembolsosPeriodo);
console.log('test-dashboard OK', JSON.stringify({ ...f, colocacion: f.colocacion }, null, 1));
await pool.end();
