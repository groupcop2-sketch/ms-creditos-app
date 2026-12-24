// Read-only: payment plan PDF, client cuota summary and the usury cap used by the daily mora job.
delete process.env.SMTP_HOST;
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PDFDocument } from 'pdf-lib';
const { resumirCuotas, construirPlanPagosPdf, datosPlanPagos } = await import('../src/modules/creditos/plan-pagos.js');
const { usuraMensualVigente } = await import('../src/modules/productos-creditos/configuracion-financiera.service.js');
const { pool } = await import('../src/lib/db.js');

const q = (numero: number, vence: string, saldo: number, estado = 'PENDIENTE') => ({ numero, vence, valorCuota: 100, mora: 0, pagado: 100 - saldo, saldo, diasMora: 0, estado });
const r = resumirCuotas([q(1, '2026-10-01', 0, 'PAGADA'), q(2, '2026-11-01', 100, 'EN_MORA'), q(3, '2026-12-01', 40.5, 'ABONO_PARCIAL'), q(4, '2027-01-01', 100)], '2026-12-15');
assert.deepEqual([r.totalPorPagar, r.cuotasPendientes, r.valorVencido, r.cuotasVencidas, r.proxima?.numero], [240.5, 3, 140.5, 2, 4]);
assert.equal(resumirCuotas([q(1, '2026-12-15', 100)], '2026-12-15').proxima?.numero, 1, 'a cuota due today is the next one, not overdue');

// Usury: the latest loaded month not after today; null before any is loaded.
const usura = await usuraMensualVigente();
assert.ok(usura !== null && usura > 1 && usura < 4, `usura vigente razonable: ${usura}`);
assert.equal(await usuraMensualVigente('1990-01-15'), null);

// PDF from a long synthetic plan spans pages.
const cuotas = Array.from({ length: 72 }, (_, i) => ({ numero: i + 1, vence: '2027-01-30', capital: 100000, interes: 20000, cargos: 0, valorCuota: 120000, saldo: 7200000 - (i + 1) * 100000 }));
const entidad = { nombre: 'Entidad de prueba', nit: '900', correo: null, telefono: null, logo: null };
const credito = { consecutivo: 'T-1', nombreCliente: 'Cliente Prueba', identificacionCliente: '1', correoCliente: null, producto: 'Libranza', empresa: null, tasaMensual: 1.9, fechaDesembolso: '2026-12-01', valorCredito: 7200000 };
const largo = await construirPlanPagosPdf({ entidad, credito, cuotas });
assert.equal(largo.subarray(0, 4).toString(), '%PDF');
assert.ok((await PDFDocument.load(largo)).getPageCount() >= 2, '72 cuotas need more than one page');

// Real disbursed credit (read-only).
const real = await pool.query<{ id_credito: number }>(`select id_credito from "Creditos"."TBL_CREDITOS" where v_estado_solicitud = 'DESEMBOLSADO' order by id_credito desc limit 1`);
const plan = await datosPlanPagos(real.rows[0].id_credito);
assert.ok(plan && plan.cuotas.length > 0);
assert.ok(Math.abs(plan.cuotas.reduce((s, c) => s + c.capital, 0) - plan.credito.valorCredito) < 1, 'capital adds up to the credit value');
if (process.argv[2]) fs.writeFileSync(process.argv[2], await construirPlanPagosPdf(plan));
await pool.end();
console.log('test-plan-mora OK · usura', usura, '· cuotas reales', plan.cuotas.length);
