// Transfer of a credit to another pagaduría / cobro directo, against the shared DB inside ONE rolled-back transaction.
// Mail is switched off before anything loads, so no real company or client gets an email.
// Run: npx tsx --env-file=.env scripts/test-traslados.mts
import assert from 'node:assert/strict';
delete process.env.SMTP_HOST;

const { pool } = await import('../src/lib/db.ts');
const tx = await pool.connect();
await tx.query('begin');
let sp = 0;
const run = async (text: string, values?: unknown[]) => {
  const t = text.trim().toLowerCase();
  if (t === 'begin') { sp += 1; return tx.query(`savepoint s${sp}`); }
  if (t === 'commit') { return tx.query(`release savepoint s${sp--}`); }
  if (t === 'rollback') { return tx.query(`rollback to savepoint s${sp--}`); }
  return tx.query(text, values);
};
(pool as any).query = run;
(pool as any).connect = async () => ({ query: run, release() {} });

try {
  const { isMailConfigured } = await import('../src/lib/mailer.ts');
  assert.equal(isMailConfigured(), false, 'el correo debe estar apagado en la prueba');
  const { trasladarPagaduria, listTraslados } = await import('../src/modules/creditos/traslados.ts');
  const c = (await run(`select c.id_credito, c.id_empresa from "Creditos"."TBL_CREDITOS" c
    where c.id_empresa is not null and exists (select 1 from "Creditos"."TBL_CREDITO_CUOTAS" q where q.id_credito = c.id_credito and q.estado <> 'PAGADA') limit 1`)).rows[0];
  const nueva = (await run('select id_empresa from "Creditos"."TBL_EMPRESAS" where id_empresa <> $1 limit 1', [c.id_empresa])).rows[0].id_empresa;
  const pendientesEn = async (empresa: number) => Number((await run(`select count(*) from "Creditos"."TBL_CREDITO_CUOTAS" q inner join "Creditos"."TBL_CREDITOS" cr on cr.id_credito = q.id_credito
    where cr.id_empresa = $1 and q.estado <> 'PAGADA' and q.id_credito = $2`, [empresa, c.id_credito])).rows[0].count);
  const antes = await pendientesEn(c.id_empresa);

  const r1 = await trasladarPagaduria(c.id_credito, { idEmpresa: nueva, fechaEfectiva: '2026-12-10', motivo: 'DESPIDO', observacion: 'prueba' }, null);
  assert.ok(r1.saldo > 0);
  assert.equal(await pendientesEn(c.id_empresa), 0, 'la empresa anterior aún cobra cuotas');
  assert.equal(await pendientesEn(nueva), antes, 'la nueva empresa no recibió las cuotas');
  await assert.rejects(trasladarPagaduria(c.id_credito, { idEmpresa: nueva, fechaEfectiva: '2026-12-10', motivo: 'OTRO' }, null), /ya está en esa pagaduría/);

  const r2 = await trasladarPagaduria(c.id_credito, { idEmpresa: null, fechaEfectiva: '2026-12-11', motivo: 'RENUNCIA' }, null);
  assert.equal(r2.empresaNueva, null);
  assert.equal((await run('select id_empresa from "Creditos"."TBL_CREDITOS" where id_credito = $1', [c.id_credito])).rows[0].id_empresa, null);
  await assert.rejects(trasladarPagaduria(c.id_credito, { idEmpresa: 999999999, fechaEfectiva: '2026-12-11', motivo: 'OTRO' }, null), /Empresa no encontrada/);

  const hist = await listTraslados(c.id_credito);
  assert.equal(hist.length, 2);
  assert.equal(hist[0].empresaNueva, null);
  const acciones = (await run(`select accion from "Creditos"."TBL_CREDITO_HISTORIAL" where id_credito = $1 and accion in ('TRASLADO_PAGADURIA','CORREO_PAGADURIA_NO_ENVIADO','CORREO_CLIENTE_NO_ENVIADO') and fec_creacion >= now() - interval '1 minute'`, [c.id_credito])).rows.map((x: any) => x.accion);
  assert.equal(acciones.filter((a: string) => a === 'TRASLADO_PAGADURIA').length, 2);
  assert.ok(acciones.includes('CORREO_PAGADURIA_NO_ENVIADO') && acciones.includes('CORREO_CLIENTE_NO_ENVIADO'), 'no quedaron registrados los avisos: ' + acciones);
  console.log(`traslado a otra pagaduría: ${antes} cuotas pendientes pasan a la nueva · cobro directo deja el crédito sin pagaduría · historial y avisos registrados`);
  console.log('OK');
} finally {
  await tx.query('rollback');
  tx.release();
  const pg = (await import('pg')).default;
  const check = new pg.Client(); await check.connect();
  console.log('después del rollback, tabla de traslados:', (await check.query(`select to_regclass('"Creditos"."TBL_CREDITO_TRASLADOS"') as t`)).rows[0].t ?? '(no existe)');
  await check.end();
  await pg.Pool.prototype.end.call(pool);
}
