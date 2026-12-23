// Monthly rate -> INTERES CORRIENTE of the products, against the shared DB inside ONE transaction that is rolled back.
// Run: npm run test:tasas
import assert from 'node:assert/strict';
import Fastify from 'fastify';

process.env.CRON_SECRET = 'secreto-de-prueba';
const { pool } = await import('../src/lib/db.ts');
const tx = await pool.connect();
await tx.query('begin');
const run = (text: string, values?: unknown[]) => tx.query(text, values);
(pool as any).query = run;
(pool as any).connect = async () => ({ query: run, release() {} });

// IBC 19.51% -> usury 29.27% -> 2.16249% monthly (December 2026, certified by the SFC).
let filas: object[] = [];
globalThis.fetch = (async () => new Response(JSON.stringify(filas))) as typeof fetch;

try {
  const { registerAuthPlugin } = await import('../src/plugins/auth.ts');
  const { configuracionFinancieraRoutes } = await import('../src/modules/productos-creditos/configuracion-financiera.routes.ts');
  const { aplicarInteresCorrienteAProductos, sincronizarTasasDesdeDatosGovCo } = await import('../src/modules/productos-creditos/configuracion-financiera.service.ts');

  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  filas = [{ interes_bancario_corriente: '19.51%', modalidad: 'CONSUMO Y ORDINARIO', vigencia_desde: `${hoy.slice(0, 7)}-01T00:00:00.000` }];
  const atributos = async () => (await run(`select id_producto_credito as p, nombre, porcentaje::float as v from "Creditos"."TBL_PRODUCTO_CREDITO_ATRIBUTOS" order by id_producto_atributo`)).rows;
  await run(`update "Creditos"."TBL_PRODUCTO_CREDITO_ATRIBUTOS" set porcentaje = 1 where id_producto_credito = 2 and nombre = 'INTERES CORRIENTE'`);
  const antes = await atributos();

  const app = Fastify();
  await registerAuthPlugin(app);
  await app.register(configuracionFinancieraRoutes, { prefix: '/api/v1' });
  const cron = (authorization?: string) => app.inject({ url: '/api/v1/tasas/actualizacion-mensual', headers: authorization ? { authorization } : {} });
  assert.equal((await cron()).statusCode, 401);
  assert.equal((await cron('Bearer otro')).statusCode, 401);
  for (const [method, url] of [['POST', '/api/v1/tasas/sincronizar'], ['POST', '/api/v1/tasas'], ['DELETE', '/api/v1/tasas/1']] as const) {
    assert.equal((await app.inject({ method, url, payload: {} })).statusCode, 401, `${method} ${url} sin sesión`);
  }
  assert.deepEqual(await atributos(), antes, 'una llamada sin permiso cambió tasas');

  const res = await cron('Bearer secreto-de-prueba');
  assert.equal(res.statusCode, 200, res.body);
  // Usury 2.16249% is above 2%: products take 2%.
  assert.equal(res.json().interesCorriente.tasaMensual, 2);
  const interesEs = async (tasa: number) => (await atributos()).forEach((d: any, i: number) => {
    const esInteres = /inter[eé]s corriente/i.test(d.nombre) && d.p !== 11;
    assert.equal(d.v, esInteres ? tasa : (antes[i] as any).v, `producto ${d.p}: ${d.nombre}`);
  });
  await interesEs(2);
  assert.equal((await aplicarInteresCorrienteAProductos()).productos.length, 0, 'repetir no cambia nada');

  // Usury below 2%: products take the usury rate.
  const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
  const filaUsura = `tipo_tasa = 'USURA' and base = 360 and ano = ${Number(hoy.slice(0, 4))} and upper(mes) = '${MESES[Number(hoy.slice(5, 7)) - 1]}'`;
  await run(`update "Creditos"."TBL_TASAS_REFERENCIA" set tasa_mensual = 1.8 where ${filaUsura}`);
  assert.equal((await aplicarInteresCorrienteAProductos()).tasaMensual, 1.8);
  await interesEs(1.8);

  // The simulator and the approval use this month's rate even if the product still has an old one.
  const { simularCredito } = await import('../src/modules/creditos/creditos.service.ts');
  await run(`update "Creditos"."TBL_PRODUCTO_CREDITO_ATRIBUTOS" set porcentaje = 5 where id_producto_credito = 2 and nombre = 'INTERES CORRIENTE'`);
  const p2 = (await run(`select coalesce(monto_minimo, 1000000)::float as monto, coalesce(plazo_minimo, 12) as plazo from "Creditos"."TBL_PRODUCTOS_CREDITO" where id_producto_credito = 2`)).rows[0];
  const sim = await simularCredito({ idProductoCredito: 2, montoSolicitado: p2.monto, plazo: p2.plazo });
  assert.equal(sim.resumen.tasaMensual, 1.8, 'el simulador usa el interés del mes');
  // MTB (flat total interest) keeps its own setup: same result with or without this month's rate.
  const p11 = (await run(`select coalesce(monto_minimo, 1000000)::float as monto, coalesce(plazo_minimo, 12) as plazo from "Creditos"."TBL_PRODUCTOS_CREDITO" where id_producto_credito = 11`)).rows[0];
  const simMtb = () => simularCredito({ idProductoCredito: 11, montoSolicitado: p11.monto, plazo: p11.plazo });
  const mtb = await simMtb();
  await run(`update "Creditos"."TBL_TASAS_REFERENCIA" set tasa_mensual = 2.16249 where ${filaUsura}`);
  assert.deepEqual((await simMtb()).resumen, mtb.resumen, 'MTB no depende del interés del mes');
  await run(`update "Creditos"."TBL_TASAS_REFERENCIA" set tasa_mensual = 1.8 where ${filaUsura}`);
  await aplicarInteresCorrienteAProductos();
  await run(`update "Creditos"."TBL_TASAS_REFERENCIA" set tasa_mensual = 2.16249 where ${filaUsura}`);
  await aplicarInteresCorrienteAProductos();
  const despues = await atributos();

  // The credit tables keep the 5 decimals.
  const escala = await run(`select distinct numeric_scale as s from information_schema.columns where table_schema = 'Creditos' and (table_name, column_name) in
    (('TBL_CREDITOS','val_tasa'),('TBL_CREDITO_DECISIONES','tasa_aprobada'),('TBL_CREDITO_PROPUESTAS','tasa_mensual'),('TBL_CREDITO_LIQUIDACIONES_FINALES','tasa_mensual'))`);
  assert.deepEqual(escala.rows.map((r: any) => r.s), [5]);

  // Month not published yet: products keep their rate.
  assert.equal((await aplicarInteresCorrienteAProductos('2099-01-01')).tasaMensual, null);
  assert.deepEqual(await atributos(), despues);

  await assert.rejects(sincronizarTasasDesdeDatosGovCo('https://otro-sitio.com/tasas.json'), /datos\.gov\.co/);
  await app.close();
  console.log('OK tasas -> productos');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await tx.query('rollback');
  tx.release();
  process.exit(process.exitCode ?? 0);
}
