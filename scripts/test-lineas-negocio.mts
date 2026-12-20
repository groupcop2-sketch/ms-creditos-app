// Business-line isolation, end to end against the shared DB inside ONE transaction that is rolled back at the end
// (schema changes included: Postgres DDL is transactional). Nothing is left behind.
// Run: npx tsx --env-file=.env scripts/test-lineas-negocio.mts
import assert from 'node:assert/strict';
import Fastify from 'fastify';

const { pool } = await import('../src/lib/db.ts');
const tx = await pool.connect();
await tx.query('begin');
let sp = 0;
// Every pool query and pool.connect() goes through the same transaction; nested begin/commit/rollback become savepoints.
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
  const { registerAuthPlugin } = await import('../src/plugins/auth.ts');
  const { creditosRoutes } = await import('../src/modules/creditos/creditos.routes.ts');
  const { SecurityError } = await import('../src/modules/security/security.service.ts');
  const { ensureLineasNegocio, replaceLineasUsuario } = await import('../src/modules/lineas-negocio/lineas-negocio.ts');
  const { recaudoRoutes } = await import('../src/modules/recaudo/recaudo.routes.ts');
  const { sociosRoutes } = await import('../src/modules/socios/socios.routes.ts');
  const { getDashboardGerencial } = await import('../src/modules/dashboard/dashboard.service.ts');
  const { listSocios, listInversiones } = await import('../src/modules/socios/socios.service.ts');
  const { listOpcionesFondeo, asignarFondeoCredito } = await import('../src/modules/creditos/creditos.service.ts');
  const { createProductoCreditoVersion, listProductosCredito } = await import('../src/modules/productos-creditos/productos-creditos.service.ts');

  await ensureLineasNegocio();
  const mtb = (await run(`insert into "Creditos"."TBL_LINEAS_NEGOCIO" (v_nombre) values ('MTB TEST') returning id_linea_negocio as id`)).rows[0].id;
  await run('update "Creditos"."TBL_PRODUCTOS_CREDITO" set id_linea_negocio = $1 where id_producto_credito = 11', [mtb]);
  const creditoMtb = (await run('select id_credito from "Creditos"."TBL_CREDITOS" where id_producto_credito = 11 limit 1')).rows[0]?.id_credito;
  const otro = (await run('select c.id_credito, (select id_credito_etapa from "Creditos"."TBL_CREDITO_ETAPAS" e where e.id_credito = c.id_credito limit 1) as etapa from "Creditos"."TBL_CREDITOS" c where c.id_producto_credito <> 11 and exists (select 1 from "Creditos"."TBL_CREDITO_ETAPAS" e where e.id_credito = c.id_credito) limit 1')).rows[0];
  const usuarioTodo = (await run('select id_usuario from "Creditos"."TBL_USUARIOS" order by id_usuario limit 1')).rows[0]?.id_usuario;
  await replaceLineasUsuario(usuarioTodo, []);
  const usuarioMtb = (await run('select id_usuario from "Creditos"."TBL_USUARIOS" where id_usuario <> $1 order by id_usuario limit 1', [usuarioTodo ?? 0])).rows[0]?.id_usuario;
  assert.ok(creditoMtb && otro?.id_credito && otro.etapa && usuarioMtb && usuarioTodo, 'faltan datos de prueba: ' + JSON.stringify({ creditoMtb, otro, usuarioMtb, usuarioTodo }));
  await replaceLineasUsuario(usuarioMtb, [mtb]);

  const app = Fastify();
  app.setErrorHandler((e, _req, reply) => reply.code(e instanceof SecurityError ? e.statusCode : (e as any).statusCode ?? 500).send({ message: e.message }));
  await registerAuthPlugin(app);
  await app.register(creditosRoutes, { prefix: '/api/v1/creditos' });
  await app.register(recaudoRoutes, { prefix: '/api/v1/recaudo' });
  await app.register(sociosRoutes, { prefix: '/api/v1/socios' });
  await app.ready();
  const perms = ['creditos:read', 'creditos:create', 'creditos:update', 'recaudo:read', 'recaudo:cobro', 'recaudo:cierre', 'socios:read', 'socios:create'];
  const token = (id: number) => app.jwt.sign({ sub: String(id), username: 't', roles: [], permissions: perms });
  const pedirEn = (base: string) => (id: number, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url: base + url, headers: { authorization: `Bearer ${token(id)}` }, payload });
  const pedir = pedirEn('/api/v1/creditos');

  // List: the MTB user only gets credits of product 11; the unrestricted user gets both lines.
  const listaMtb = (await pedir(usuarioMtb, 'GET', '/')).json();
  assert.ok(listaMtb.length > 0 && listaMtb.every((c: any) => c.idProductoCredito === 11), 'el usuario MTB ve créditos de otra línea');
  const listaTodo = (await pedir(usuarioTodo, 'GET', '/')).json();
  assert.ok(listaTodo.some((c: any) => c.idProductoCredito !== 11) && listaTodo.some((c: any) => c.idProductoCredito === 11));
  console.log(`listado: MTB ${listaMtb.length} créditos · sin restricción ${listaTodo.length}`);

  // Direct access by id, sub-resources and body ids.
  assert.equal((await pedir(usuarioMtb, 'GET', `/${creditoMtb}/expediente`)).statusCode, 200);
  assert.equal((await pedir(usuarioMtb, 'GET', `/${otro.id_credito}/expediente`)).statusCode, 404);
  assert.equal((await pedir(usuarioMtb, 'GET', `/${otro.id_credito}/documentos`)).statusCode, 404);
  assert.equal((await pedir(usuarioMtb, 'PATCH', `/etapas/${otro.etapa}`, { estado: 'EN_PROCESO' })).statusCode, 404);
  assert.equal((await pedir(usuarioTodo, 'GET', `/${otro.id_credito}/expediente`)).statusCode, 200);
  const otroProducto = (await run('select id_producto_credito from "Creditos"."TBL_PRODUCTOS_CREDITO" where id_producto_credito <> 11 limit 1')).rows[0].id_producto_credito;
  assert.equal((await pedir(usuarioMtb, 'POST', '/simular', { idProductoCredito: otroProducto, montoSolicitado: 1000000, plazo: 12 })).statusCode, 404);
  const masivo = await pedir(usuarioMtb, 'POST', '/recaudos/masivo', { fechaPago: '2026-12-01', periodoNomina: '2026-12', pagos: [{ creditoId: creditoMtb, valorPago: 1 }] });
  assert.equal(masivo.statusCode, 403);
  console.log('acceso por id: propio 200 · otra línea 404 (expediente, documentos, etapa, simular) · recaudo masivo 403');

  // Other modules: recaudo per line, dashboard and socios filtered, socio writes closed, cross-line funding rejected.
  // Recaudo: the same company gets one notice per line; the MTB user only reaches the MTB one and cannot close the month.
  const rec = pedirEn('/api/v1/recaudo');
  const deuda = (await run(`select q.id_credito, c.id_empresa from "Creditos"."TBL_CREDITO_CUOTAS" q inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
    inner join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
    where p.id_linea_negocio <> $1 and q.estado <> 'PAGADA' and c.id_empresa is not null
    group by 1, 2 having (select count(distinct q2.id_credito) from "Creditos"."TBL_CREDITO_CUOTAS" q2 inner join "Creditos"."TBL_CREDITOS" c2 on c2.id_credito = q2.id_credito where c2.id_empresa = c.id_empresa and q2.estado <> 'PAGADA') > 1 limit 1`, [mtb])).rows[0];
  await run('update "Creditos"."TBL_CREDITOS" set id_producto_credito = 11 where id_credito = $1', [deuda.id_credito]);
  const periodo = '2028-01';
  const filas = (r: any) => r.json().empresas.filter((e: any) => e.id === deuda.id_empresa);
  const soloMtb = (await rec(usuarioMtb, 'GET', `/periodos/${periodo}`)).json().empresas;
  assert.deepEqual(soloMtb.map((e: any) => [e.id, e.lineaId, e.creditos]), [[deuda.id_empresa, mtb, 1]]);
  const ambas = filas(await rec(usuarioTodo, 'GET', `/periodos/${periodo}`));
  assert.equal(ambas.length, 2);
  const generar = (u: number, lineaId?: number) => rec(u, 'POST', '/cuentas-cobro', { empresaId: deuda.id_empresa, periodo, lineaId });
  assert.equal((await generar(usuarioMtb)).statusCode, 404, 'sin línea es la principal: no es suya');
  const ccMtb = await generar(usuarioMtb, mtb);
  assert.equal(ccMtb.statusCode, 200, ccMtb.body);
  assert.deepEqual(ccMtb.json().detalle.map((d: any) => d.idCredito), [deuda.id_credito]);
  const ccOtra = await generar(usuarioTodo);
  assert.equal(ccOtra.statusCode, 200, ccOtra.body);
  assert.ok(ccOtra.json().detalle.every((d: any) => d.idCredito !== deuda.id_credito));
  assert.equal((await generar(usuarioTodo, mtb)).statusCode, 409);
  assert.equal((await rec(usuarioMtb, 'GET', `/cuentas-cobro/${ccMtb.json().id}`)).statusCode, 200);
  assert.equal((await rec(usuarioMtb, 'GET', `/cuentas-cobro/${ccOtra.json().id}/excel`)).statusCode, 404);
  assert.equal((await rec(usuarioMtb, 'GET', `/cierres/${periodo}`)).json().cuentas.length, 1);
  assert.equal((await rec(usuarioMtb, 'POST', `/cierres/${periodo}`)).statusCode, 403);
  const { getPeriodoEmpresa } = await import('../src/modules/recaudo/reportes-empresa.ts');
  const vistaEmpresa = await getPeriodoEmpresa(deuda.id_empresa, periodo, mtb);
  assert.equal(vistaEmpresa.cuentas.length, 2);
  assert.equal(vistaEmpresa.cuenta?.consecutivo, ccMtb.json().consecutivo);
  // All the lines assigned is the same as no restriction.
  await replaceLineasUsuario(usuarioMtb, (await run('select id_linea_negocio as id from "Creditos"."TBL_LINEAS_NEGOCIO" where activo')).rows.map((x: any) => x.id));
  assert.equal(filas(await rec(usuarioMtb, 'GET', `/periodos/${periodo}`)).length, 2);
  await replaceLineasUsuario(usuarioMtb, [mtb]);
  const nombre11 = (await run('select nombre from "Creditos"."TBL_PRODUCTOS_CREDITO" where id_producto_credito = 11')).rows[0].nombre;
  const dashMtb = await getDashboardGerencial({}, [mtb]);
  const dashTodo = await getDashboardGerencial({}, null);
  assert.ok(dashMtb.indicadores.solicitudes > 0 && dashMtb.indicadores.solicitudes < dashTodo.indicadores.solicitudes, 'dashboard no filtra');
  assert.ok(dashMtb.productos.every((p: any) => p.producto === nombre11), 'dashboard MTB muestra otros productos');
  const inv = (await run('select inv.id_inversion, inv.id_inversionista from "Creditos"."TBL_INVERSIONES" inv limit 1')).rows[0];
  const invOtra = (await run('select id_inversion from "Creditos"."TBL_INVERSIONES" where id_inversionista <> $1 limit 1', [inv.id_inversionista])).rows[0];
  assert.ok(inv && invOtra, 'faltan inversiones de prueba');
  await run('update "Creditos"."TBL_INVERSIONISTAS" set id_linea_negocio = $1 where id_inversionista = $2', [mtb, inv.id_inversionista]);
  const sociosMtb = await listSocios([mtb]);
  assert.ok(sociosMtb.length === 1 && sociosMtb[0].idLineaNegocio === mtb, 'socios MTB mal filtrados');
  assert.ok((await listSocios(null)).length > 1);
  assert.ok((await listInversiones(undefined, [mtb])).length < (await listInversiones(undefined, null)).length);
  assert.ok((await listOpcionesFondeo([mtb])).length < (await listOpcionesFondeo(null)).length);
  assert.equal((await pedirEn('/api/v1/socios')(usuarioMtb, 'PATCH', `/${inv.id_inversionista}/estado`, { activo: true })).statusCode, 403);
  assert.equal((await pedirEn('/api/v1/socios')(usuarioMtb, 'GET', '/')).json().length, 1);
  await assert.rejects(asignarFondeoCredito(creditoMtb, { idInversion: invOtra.id_inversion, valorAsignado: 1 }), /otra linea/);
  await asignarFondeoCredito(creditoMtb, { idInversion: inv.id_inversion, valorAsignado: 1 }); // same line works (was broken: FOR UPDATE + GROUP BY)
  console.log(`recaudo por línea · dashboard MTB ${dashMtb.indicadores.solicitudes}/${dashTodo.indicadores.solicitudes} solicitudes · socios filtrados y sin escritura · fondeo cruzado rechazado`);

  // A new product version keeps its line.
  const version = await createProductoCreditoVersion(11);
  assert.equal(version.idLineaNegocio, mtb);
  assert.ok((await listProductosCredito()).every((p: any) => p.idLineaNegocio != null), 'hay productos sin línea');
  console.log('versión de producto conserva la línea; todos los productos tienen línea');
  await app.close();
  console.log('OK');
} finally {
  await tx.query('rollback');
  tx.release();
  const pg = (await import('pg')).default;
  const check = new pg.Client(); await check.connect();
  const queda = await check.query(`select to_regclass('"Creditos"."TBL_LINEAS_NEGOCIO"') as t`);
  console.log('después del rollback, tabla de líneas:', queda.rows[0].t ?? '(no existe)');
  await check.end();
  await pg.Pool.prototype.end.call(pool);
}
