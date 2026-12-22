// Simulation by installment: against the shared DB, read only. Run: npm run test:simular-cuota
import assert from 'node:assert/strict';
const { simularCredito } = await import('../src/modules/creditos/creditos.service.ts');
const { pool } = await import('../src/lib/db.ts');
const p = (await pool.query(`select id_producto_credito id, monto_minimo, monto_maximo, coalesce(plazo_maximo, 12) plazo from "Creditos"."TBL_PRODUCTOS_CREDITO"
  where monto_minimo > 0 and monto_maximo > monto_minimo order by id_producto_credito limit 1`)).rows[0];
const plazo = Math.min(12, p.plazo);
const fianza = (await pool.query(`select id_calificacion id from "Creditos"."TBL_FIANZA_CALIFICACIONES" order by 1 limit 1`)).rows[0]?.id ?? null;
const monto = Math.round((Number(p.monto_minimo) + Number(p.monto_maximo)) / 2);
const ida = await simularCredito({ idProductoCredito: p.id, montoSolicitado: monto, plazo, idCalificacionFianza: fianza });
// The installment of that amount gives back (about) that amount: the largest that fits, rounded down to $1.000.
const vuelta = await simularCredito({ idProductoCredito: p.id, cuota: ida.resumen.cuotaEstimada, plazo, idCalificacionFianza: fianza });
assert.ok(vuelta.resumen.montoSolicitado <= monto && monto - vuelta.resumen.montoSolicitado < 1000, `${monto} -> ${vuelta.resumen.montoSolicitado}`);
assert.ok(vuelta.resumen.cuotaEstimada <= ida.resumen.cuotaEstimada);
assert.equal(vuelta.fianzaAplicada?.id ?? null, fianza);
await assert.rejects(simularCredito({ idProductoCredito: p.id, cuota: 1, plazo }), /no alcanza el valor mínimo/);
await pool.end();
console.log('simular por cuota: OK', { producto: p.id, monto, cuota: ida.resumen.cuotaEstimada, vuelta: vuelta.resumen.montoSolicitado });
