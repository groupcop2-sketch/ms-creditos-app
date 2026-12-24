// Read-only: legal deadlines (business days) and the published data policy.
delete process.env.SMTP_HOST;
import assert from 'node:assert/strict';
const { sumarDiasHabiles, plazoDias, politicaDatos, VERSION_POLITICA } = await import('../src/modules/datos-personales/datos-personales.service.js');
const { pool } = await import('../src/lib/db.js');

assert.equal(sumarDiasHabiles('2026-12-24', 1), '2026-12-25', 'Thu + 1 = Fri');
assert.equal(sumarDiasHabiles('2026-12-25', 1), '2026-12-28', 'Fri + 1 skips the weekend');
assert.equal(sumarDiasHabiles('2026-12-26', 10), '2027-01-08', 'from Saturday, 10 business days');
assert.equal(plazoDias('CONSULTA'), 10);
assert.equal(plazoDias('SUPRESION'), 15);

const p = await politicaDatos();
assert.equal(p.version, VERSION_POLITICA);
assert.ok(p.secciones.length >= 8);
assert.ok(!JSON.stringify(p).includes('undefined') && !JSON.stringify(p).includes('null'), 'no missing entity data leaks into the text');
await pool.end();
console.log('test-datos-personales OK ·', p.secciones[0].parrafos[0].slice(0, 70));
