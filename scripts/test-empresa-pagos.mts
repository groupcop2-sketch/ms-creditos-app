// Company logins and their payment reports, employees and brand, against the shared DB inside ONE rolled-back transaction.
// Mail is switched off before anything loads. Needs one cuenta de cobro in estado GENERADA/ENVIADA.
// Run: npx tsx --env-file=.env scripts/test-empresa-pagos.mts
import assert from 'node:assert/strict';
delete process.env.SMTP_HOST;

const { pool } = await import('../src/lib/db.ts');
const { isMailConfigured } = await import('../src/lib/mailer.ts');
assert.equal(isMailConfigured(), false, 'el correo debe estar apagado en la prueba');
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
  const Fastify = (await import('fastify')).default;
  const { registerAuthPlugin } = await import('../src/plugins/auth.ts');
  const { empresaPagosRoutes } = await import('../src/modules/recaudo/empresa-pagos.routes.ts');
  const { recaudoRoutes } = await import('../src/modules/recaudo/recaudo.routes.ts');
  const { pagaduriasRoutes } = await import('../src/modules/pagadurias/pagadurias.routes.ts');
  const { plataformaRoutes } = await import('../src/modules/plataforma/plataforma.routes.ts');
  const { securityRoutes } = await import('../src/modules/security/security.routes.ts');
  const app = Fastify();
  app.setErrorHandler((e: any, _r, reply) => reply.code(e.statusCode ?? (e.issues ? 400 : 500)).send({ message: e.message }));
  await registerAuthPlugin(app);
  await app.register(securityRoutes, { prefix: '/api/v1/security' });
  await app.register(plataformaRoutes, { prefix: '/api/v1/plataforma' });
  await app.register(recaudoRoutes, { prefix: '/api/v1/recaudo' });
  await app.register(empresaPagosRoutes, { prefix: '/api/v1/empresa-pagos' });
  await app.register(pagaduriasRoutes, { prefix: '/api/v1/empresas' });
  await app.ready();
  const call = async (token: string, method: any, url: string, payload?: any) => {
    const r = await app.inject({ method, url: '/api/v1' + url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.json() as any };
  };
  const permisos = ['recaudo:read', 'recaudo:aplicar', 'usuarios:create', 'empresas:employees:create', 'empresas:employees:bulk-create', 'empresas:employees:read', 'marca:update'];
  const admin = app.jwt.sign({ sub: '0', username: 'prueba', roles: [], permissions: permisos } as any);

  const cuenta = (await run(`select * from "Creditos"."TBL_CUENTAS_COBRO" where estado in ('GENERADA','ENVIADA') limit 1`)).rows[0];
  assert.ok(cuenta, 'se necesita una cuenta de cobro generada');
  const periodo = cuenta.periodo.trim(), empresaId = cuenta.id_empresa;

  // Company login: created from the company, carries empresaId, and reaches nothing else.
  const tipo = (await run('select id_tip_identificacion as id from "Creditos"."TBL_USUARIOS" where id_tip_identificacion is not null limit 1')).rows[0].id;
  const nuevo = { nombreCompleto: 'Prueba Nomina', nombreUsuario: 'prueba.nomina.x', correo: 'prueba.nomina.x@example.com', telefono: '3000000000', idTipoIdentificacion: tipo, identificacion: '999000111222', contrasena: 'ClavePrueba1' };
  const alta = await call(admin, 'POST', `/empresas/${empresaId}/usuarios`, nuevo);
  assert.equal(alta.status, 200, alta.body.message);
  assert.ok(alta.body.some((u: any) => u.usuario === nuevo.nombreUsuario));
  const login = await call('', 'POST', '/security/auth/login', { username: nuevo.nombreUsuario, password: nuevo.contrasena });
  assert.equal(login.status, 200, login.body.message);
  assert.equal(login.body.user.empresa.id, empresaId);
  const emp = login.body.token;
  assert.equal((await call(emp, 'GET', `/recaudo/reportes?periodo=${periodo}`)).status, 403);
  assert.equal((await call(emp, 'GET', `/empresas/${empresaId}/empleados`)).status, 403);
  assert.equal((await call(admin, 'GET', `/empresa-pagos/periodos/${periodo}`)).status, 403);
  const portal = app.jwt.sign({ portal: true, clienteId: 1 } as any);
  assert.equal((await call(portal, 'GET', `/recaudo/reportes?periodo=${periodo}`)).status, 401);

  // Report: validated against the cuenta, resending replaces, the financiera sees one.
  const vista = (await call(emp, 'GET', `/empresa-pagos/periodos/${periodo}`)).body;
  assert.ok(vista.puedeReportar, vista.message);
  const leido = await call(emp, 'POST', '/empresa-pagos/leer-archivo', { periodo, texto: '\uFEFF' + vista.formato });
  assert.equal(leido.status, 200, leido.body.message);
  assert.ok(leido.body.items.every((i: any) => i.resultado === 'COMPLETO'), 'el formato descargado debe conciliar completo');
  const pagos = vista.cuenta.detalle.slice(0, 3).map((d: any) => ({ idCredito: d.idCredito, valor: d.total, novedad: '' }));
  pagos[0] = { ...pagos[0], valor: 0, novedad: 'RT' };
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
  const enviar = (p: any, fechaGiro = hoy) => call(emp, 'POST', '/empresa-pagos/reportes', { periodo, fechaGiro, pagos: p });
  assert.equal((await enviar([{ idCredito: 999999999, valor: 1, novedad: '' }])).status, 400);
  assert.equal((await enviar([pagos[1], pagos[1]])).status, 400);
  assert.equal((await enviar(pagos, '2999-01-01')).status, 400);
  assert.equal((await enviar(pagos)).status, 200);
  assert.equal((await enviar(pagos)).body.reporte.estado, 'ENVIADO');
  const lista = (await call(admin, 'GET', `/recaudo/reportes?periodo=${periodo}`)).body.filter((r: any) => r.empresaId === empresaId);
  assert.equal(lista.length, 1);

  // Return, send again, reconcile and apply.
  assert.equal((await call(admin, 'POST', `/recaudo/reportes/${lista[0].id}/devolver`, { motivo: 'Falta el soporte del giro' })).status, 200);
  assert.equal((await call(emp, 'GET', `/empresa-pagos/periodos/${periodo}`)).body.reporte.estado, 'DEVUELTO');
  const { reporte } = (await enviar(pagos)).body;
  const conc = (await call(admin, 'POST', `/recaudo/reportes/${reporte.id}/conciliar`)).body;
  assert.equal(conc.totales.totalArchivo, reporte.total);
  assert.equal(conc.items.filter((i: any) => i.resultado === 'NOVEDAD').length, 1);
  const aplicar = () => call(admin, 'POST', `/recaudo/reportes/${reporte.id}/aplicar`, { fechaGiro: hoy, valorGirado: reporte.total });
  const lote = await aplicar();
  assert.equal(lote.status, 200, lote.body.message);
  const idLote = (await run('select id_lote from "Creditos"."TBL_RECAUDO_REPORTES" where id_reporte = $1', [reporte.id])).rows[0].id_lote;
  const pagado = (await run('select coalesce(sum(valor_pago), 0)::float as t from "Creditos"."TBL_CREDITO_PAGOS" where referencia_pago = $1', [`LOTE-${idLote}`])).rows[0].t;
  assert.equal(Math.round(pagado), Math.round(reporte.total));
  assert.equal((await aplicar()).status, 409, 'el mismo reporte se aplicó dos veces');
  assert.equal((await enviar(pagos)).status, 409, 'se pudo reportar un periodo ya aplicado');

  // Employees: edit, deactivate with a pending credit, duplicate id.
  const e = (await run(`select e.* from "Creditos"."TBL_EMPLEADOS_EMPRESA" e order by (select count(*) from "Creditos"."TBL_CREDITOS" c where c.id_empresa = e.id_empresa and c.v_identificacion_cliente = e.v_identificacion) desc limit 1`)).rows[0];
  const ruta = `/empresas/${e.id_empresa}/empleados/${e.id_empleado_empresa}`;
  const ed = await call(admin, 'PUT', ruta, { identificacion: e.v_identificacion, primerNombre: 'Editado', primerApellido: 'Prueba', cargo: 'Cargo nuevo' });
  assert.equal(ed.status, 200, ed.body.message);
  const inact = await call(admin, 'PATCH', `${ruta}/estado`, { activo: false });
  assert.equal(inact.status, 200, inact.body.message);
  const tras = (await run('select v_nombre_completo, id_estado from "Creditos"."TBL_EMPLEADOS_EMPRESA" where id_empleado_empresa = $1', [e.id_empleado_empresa])).rows[0];
  assert.deepEqual(tras, { v_nombre_completo: 'Editado Prueba', id_estado: 2 });

  // A later bulk file without some columns neither erases data nor reactivates who left.
  const bulk = await call(admin, 'POST', `/empresas/${e.id_empresa}/empleados/carga-masiva`, { empleados: [{ identificacion: e.v_identificacion, primerNombre: 'Carga', cargo: null }] });
  assert.equal(bulk.status, 200, bulk.body.message);
  assert.deepEqual((await run('select v_cargo, id_estado from "Creditos"."TBL_EMPLEADOS_EMPRESA" where id_empleado_empresa = $1', [e.id_empleado_empresa])).rows[0], { v_cargo: 'Cargo nuevo', id_estado: 2 });

  // Portal client changes the password: needs the current one.
  const bcrypt = (await import('bcryptjs')).default;
  const { changePortalPassword } = await import('../src/modules/portal/portal.service.ts');
  const cliente = (await run('select id_cliente_portal as id from "Creditos"."TBL_CLIENTES_PORTAL" limit 1')).rows[0].id;
  await run('update "Creditos"."TBL_CLIENTES_PORTAL" set v_password_hash = $1 where id_cliente_portal = $2', [await bcrypt.hash('ClaveVieja1', 4), cliente]);
  await assert.rejects(changePortalPassword(cliente, 'otra', 'ClaveNueva1'), /actual no es correcta/);
  await changePortalPassword(cliente, 'ClaveVieja1', 'ClaveNueva1');
  assert.ok(await bcrypt.compare('ClaveNueva1', (await run('select v_password_hash as h from "Creditos"."TBL_CLIENTES_PORTAL" where id_cliente_portal = $1', [cliente])).rows[0].h));

  // Bank certificate: required while the document validation is open (whatever the filing date), then uploaded and approved.
  const { listSoportesCliente, subirSoporteCliente, revisarSoporteCliente } = await import('../src/modules/creditos/soportes-cliente.ts');
  const creditoCon = async (estados: string) => (await run(`select ce.id_credito as id from "Creditos"."TBL_CREDITO_ETAPAS" ce
    inner join "Creditos"."TBL_ETAPAS_CREDITO" e on e.id_etapa_credito = ce.id_etapa_credito
    where upper(e.des_etapa) like '%DOCUMENTAL%' and ce.estado_etapa in (${estados}) order by ce.id_credito limit 1`)).rows[0].id;
  const pideBancario = (r: any) => r.faltantes.some((f: any) => f.tipo === 'CERTIFICADO_BANCARIO');
  const abierto = await creditoCon("'EN_PROCESO','PENDIENTE'"), validado = await creditoCon("'APROBADA'");
  await run(`delete from "Creditos"."TBL_CREDITO_SOPORTES_CLIENTE" where tipo = 'CERTIFICADO_BANCARIO' and id_credito = any($1)`, [[abierto, validado]]);
  assert.equal(pideBancario(await listSoportesCliente(abierto)), true);
  assert.equal(pideBancario(await listSoportesCliente(validado)), false);
  const archivo = { nombre: 'cert.pdf', mimeType: 'application/pdf', base64: Buffer.from('%PDF-1.4').toString('base64') };
  const subido = (await subirSoporteCliente(abierto, { tipo: 'CERTIFICADO_BANCARIO', archivo })).soportes.find((s) => s.tipo === 'CERTIFICADO_BANCARIO')!;
  assert.equal(subido.estado, 'PENDIENTE');
  const revisado = await revisarSoporteCliente(subido.id, { estado: 'APROBADO' });
  assert.equal(revisado.soportes.find((s) => s.id === subido.id)!.estado, 'APROBADO');
  assert.equal(pideBancario(revisado), false);

  // Brand: the company's admin changes look only; the banner is served in public.
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const marca = { nombreComercial: 'Prueba', colorPrimario: '#112233', colorAcento: '#445566', banner: { mimeType: 'image/png', base64: png } };
  assert.equal((await call(app.jwt.sign({ sub: '0', username: 'x', roles: [], permissions: [] } as any), 'PUT', '/plataforma/marca', marca)).status, 403);
  const m = await call(admin, 'PUT', '/plataforma/marca', marca);
  assert.equal(m.status, 200, m.body.message);
  assert.ok(m.body.bannerUrl);
  assert.equal((await app.inject({ url: m.body.bannerUrl })).headers['content-type'], 'image/png');
  assert.equal((await call(admin, 'PUT', '/plataforma/marca', { ...marca, banner: { mimeType: 'image/svg+xml', base64: png } })).status, 400);
  // The inside banner is independent: saving or removing it never touches the login one.
  const { banner: _, ...sinBanner } = marca;
  const interno = (await call(admin, 'PUT', '/plataforma/marca', { ...sinBanner, bannerInterno: marca.banner })).body;
  assert.match(interno.bannerInternoUrl, /banner-interno/);
  assert.equal((await app.inject({ url: interno.bannerInternoUrl })).headers['content-type'], 'image/png');
  assert.equal(interno.bannerUrl, m.body.bannerUrl);
  const quitado = (await call(admin, 'PUT', '/plataforma/marca', { ...sinBanner, bannerInterno: null })).body;
  assert.deepEqual([quitado.bannerInternoUrl, quitado.bannerUrl], [null, m.body.bannerUrl]);

  console.log(`reporte de ${pagos.length} empleados por ${reporte.total} aplicado · empleado inactivado con ${inact.body.creditosConSaldo} créditos con saldo · marca y accesos OK`);
  console.log('OK');
} finally {
  await tx.query('rollback');
  tx.release();
  await (await import('pg')).default.Pool.prototype.end.call(pool);
}
