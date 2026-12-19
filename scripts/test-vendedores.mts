// Seller logins and what they can see, against the shared DB inside ONE rolled-back transaction. Mail is off.
// Run: npm run test:vendedores
import assert from 'node:assert/strict';
delete process.env.SMTP_HOST;

const { pool } = await import('../src/lib/db.ts');
const { conciliar, parseArchivo } = await import('../src/modules/recaudo/recaudo.logic.ts');

// Excel text (';') against a template configured with another separator.
const plantilla = { separador: ',', filaEncabezado: 2, novedades: {}, mapeo: { Cedula: 'identificacion', Valor: 'valor' } } as any;
assert.equal(parseArchivo('Reporte\nCedula;Valor\n123;1500.5', plantilla).filas[0].valor, 1500.5);
assert.equal(parseArchivo('Reporte\nCedula,Valor\n123,"1,500.50"', plantilla).filas[0].valor, 1500.5);
assert.ok(conciliar);

const tx = await pool.connect();
await tx.query('begin');
let sp = 0, cola: Promise<unknown> = Promise.resolve();
const uno = async (text: string, values?: unknown[]) => {
  const t = text.trim().toLowerCase();
  if (t === 'begin') { sp += 1; return tx.query(`savepoint s${sp}`); }
  if (t === 'commit') return tx.query(`release savepoint s${sp--}`);
  if (t === 'rollback') return tx.query(`rollback to savepoint s${sp--}`);
  return tx.query(text, values);
};
const run = (text: string, values?: unknown[]): Promise<any> => { const r = cola.then(() => uno(text, values)); cola = r.catch(() => undefined); return r; };
(pool as any).query = run;
(pool as any).connect = async () => ({ query: run, release() {} });

try {
  const Fastify = (await import('fastify')).default;
  const { registerAuthPlugin } = await import('../src/plugins/auth.ts');
  const { comercialesRoutes } = await import('../src/modules/comerciales/comerciales.routes.ts');
  const { vendedorRoutes } = await import('../src/modules/comerciales/vendedor.routes.ts');
  const { creditosRoutes } = await import('../src/modules/creditos/creditos.routes.ts');
  const { securityRoutes } = await import('../src/modules/security/security.routes.ts');
  const app = Fastify();
  app.setErrorHandler((e: any, _r, reply) => reply.code(e.statusCode ?? (e.issues ? 400 : 500)).send({ message: e.message }));
  await registerAuthPlugin(app);
  await app.register(securityRoutes, { prefix: '/api/v1/security' });
  await app.register(comercialesRoutes, { prefix: '/api/v1/comerciales' });
  await app.register(vendedorRoutes, { prefix: '/api/v1/vendedor' });
  await app.register(creditosRoutes, { prefix: '/api/v1/creditos' });
  await app.ready();
  const call = async (token: string, method: any, url: string, payload?: any) => {
    const r = await app.inject({ method, url: '/api/v1' + url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.json() as any };
  };
  const firmar = (permissions: string[]) => app.jwt.sign({ sub: '0', username: 'prueba', roles: [], permissions } as any);
  const admin = firmar(['comerciales:read', 'comerciales:create', 'usuarios:create']);

  // One seller table: every seller is listed once, old ones can be edited and new ones can hold credits.
  const lista = (await call(admin, 'GET', '/comerciales/vendedores')).body;
  assert.equal(new Set(lista.map((v: any) => v.id)).size, lista.length);
  const asesores = (await run('select v_identificacion as i from "Creditos"."TBL_ASESORES"')).rows;
  assert.ok(asesores.every((a: any) => lista.filter((v: any) => v.identificacion === a.i).length === 1), 'los asesores quedan en la tabla de vendedores');
  const tipo = (await run('select id_tip_identificacion as id from "Creditos"."TBL_COMERCIALES" limit 1')).rows[0].id;
  const base = { identificacion: '999000111333', primerNombre: 'Prueba', primerApellido: 'Vendedor', telefono: '3000000000', correo: 'prueba.vendedor.x@example.com', codigoVendedor: 'PRUEBA-X1', idTipoIdentificacion: tipo };
  const nuevo = await call(admin, 'POST', '/comerciales/vendedores', base);
  assert.equal(nuevo.status, 200, nuevo.body.message);
  assert.equal((await call(admin, 'POST', '/comerciales/vendedores', { ...base, identificacion: '1', codigoVendedor: 'prueba-x1' })).status, 409);
  const editado = await call(admin, 'PATCH', `/comerciales/vendedores/${nuevo.body.id}`, { ...base, telefono: '3111111111' });
  assert.equal(editado.body.telefono, '3111111111', editado.body.message);

  // Login: needs usuarios:create, one per seller.
  const clave = { nombreUsuario: 'prueba.vendedor.x', contrasena: 'ClavePrueba1' };
  const url = `/comerciales/vendedores/${nuevo.body.id}/usuario`;
  assert.equal((await call(firmar(['comerciales:create']), 'POST', url, clave)).status, 403);
  const alta = await call(admin, 'POST', url, clave);
  assert.equal(alta.status, 200, alta.body.message);
  assert.equal((await call(admin, 'POST', url, { ...clave, nombreUsuario: 'otro.x' })).status, 409);
  assert.equal((await call(admin, 'GET', '/comerciales/vendedores')).body.find((v: any) => v.id === nuevo.body.id).usuario, clave.nombreUsuario);
  const entrar = () => call('', 'POST', '/security/auth/login', { username: clave.nombreUsuario, password: clave.contrasena });
  const login = await entrar();
  assert.equal(login.status, 200, login.body.message);
  assert.equal(login.body.user.vendedor.id, nuevo.body.id);
  const ven = login.body.token;

  // Reaches nothing but their own credits.
  for (const u of ['/creditos', '/comerciales/vendedores', '/comerciales/catalogos', '/security/usuarios']) assert.equal((await call(ven, 'GET', u)).status, 403, u);
  assert.equal((await call(admin, 'GET', '/vendedor/creditos')).status, 403);
  assert.deepEqual((await call(ven, 'GET', '/vendedor/creditos')).body.creditos, []);
  const otro = (await run('select id_comercial as id, count(*)::int as n from "Creditos"."TBL_CREDITOS" where id_comercial is not null group by 1 order by 2 desc limit 1')).rows[0];
  await run('update "Creditos"."TBL_CREDITOS" set id_comercial = $1 where id_comercial = $2', [nuevo.body.id, otro.id]);
  const vista = (await call(ven, 'GET', '/vendedor/creditos')).body;
  assert.equal(vista.creditos.length, otro.n);
  assert.equal(vista.grupos.reduce((s: number, g: any) => s + g.total, 0), otro.n);
  assert.ok(vista.creditos.every((c: any) => c.etapa === null || (c.estadoGrupo === 'PROCESO' && c.etapa.nombre && c.etapa.aprobadas <= c.etapa.total)));
  assert.deepEqual(Object.keys(vista.creditos[0]).sort(), ['cliente', 'consecutivo', 'empresa', 'estadoGrupo', 'estadoTexto', 'etapa', 'fecha', 'id', 'identificacion', 'monto', 'plazo', 'producto'], 'no debe salir ningún otro dato');
  console.log('ejemplo:', vista.grupos.map((g: any) => `${g.nombre} ${g.total}`).join(', '), '| etapas:', [...new Set(vista.creditos.map((c: any) => c.etapa?.nombre).filter(Boolean))].join(', '));

  // Deactivating the seller cuts access at once, also with a token already issued.
  assert.equal((await call(admin, 'PATCH', `/comerciales/vendedores/${nuevo.body.id}/estado`, { activo: false })).status, 200);
  assert.equal((await call(ven, 'GET', '/vendedor/creditos')).status, 403);
  assert.equal((await entrar()).status, 403);
  console.log('OK vendedores');
} finally {
  await cola; await tx.query('rollback'); tx.release(); await pool.end();
}
