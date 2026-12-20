// Users (edit, deactivate, delete) and menu permissions per role, against the shared DB inside ONE rolled-back transaction.
// Run: npx tsx --env-file=.env scripts/test-usuarios-menu.mts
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
  const Fastify = (await import('fastify')).default;
  const { registerAuthPlugin } = await import('../src/plugins/auth.ts');
  const { securityRoutes } = await import('../src/modules/security/security.routes.ts');
  const { configuracionFinancieraRoutes } = await import('../src/modules/productos-creditos/configuracion-financiera.routes.ts');
  const { financierasRoutes } = await import('../src/modules/financieras/financieras.routes.ts');
  const { contabilidadRoutes } = await import('../src/modules/contabilidad/contabilidad.routes.ts');
  const { libranzaWorkflowRoutes } = await import('../src/modules/libranza-workflow/libranza-workflow.routes.ts');
  const app = Fastify();
  app.setErrorHandler((e: any, _r, reply) => reply.code(e.statusCode ?? (e.issues ? 400 : 500)).send({ message: e.message }));
  await registerAuthPlugin(app);
  await app.register(securityRoutes, { prefix: '/api/v1/security' });
  await app.register(configuracionFinancieraRoutes, { prefix: '/api/v1/productos-creditos' });
  await app.register(configuracionFinancieraRoutes, { prefix: '/api/v1' });
  await app.register(financierasRoutes, { prefix: '/api/v1/financieras' });
  await app.register(contabilidadRoutes, { prefix: '/api/v1/contabilidad' });
  await app.register(libranzaWorkflowRoutes, { prefix: '/api/v1/libranza/workflow' });
  await app.ready();
  const call = async (token: string, method: any, url: string, payload?: any) => {
    const r = await app.inject({ method, url: '/api/v1' + url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.statusCode, body: r.json() as any };
  };
  const firmar = (sub: number, permissions: string[]) => app.jwt.sign({ sub: String(sub), username: 'x', roles: [], permissions } as any);
  const conHistorial = (await run('select id_usuario as id from "Creditos"."TBL_CREDITOS" where id_usuario is not null limit 1')).rows[0].id;
  const admin = firmar(0, ['usuarios:read', 'usuarios:create', 'usuarios:update', 'roles:create', 'roles:assign-permissions', 'superadmin:config']);

  // Without a session nothing of the configuration can be read or changed; with one, writing needs the permission.
  for (const [m, u] of [['POST', '/bancos'], ['DELETE', '/productos-creditos/plazos/1'], ['PUT', '/fianzas/1'], ['GET', '/financieras/1/integraciones'], ['POST', '/financieras'], ['GET', '/libranza/workflow/1/estado-cuenta'], ['POST', '/contabilidad/creditos/1/sincronizar-recaudo']] as const) {
    assert.equal((await call('', m, u, m === 'GET' ? undefined : {})).status, 401, `${m} ${u}`);
    if (m !== 'GET') assert.equal((await call(firmar(0, ['creditos:read']), m, u, {})).status, 403, `${m} ${u}`);
  }
  assert.equal((await call(firmar(0, []), 'GET', '/bancos')).status, 200);

  // Users: only who may read them; edit, deactivate, delete.
  assert.equal((await call(firmar(0, ['creditos:read']), 'GET', '/security/usuarios')).status, 403);
  const tipo = (await run('select id_tip_identificacion as id from "Creditos"."TBL_USUARIOS" where id_tip_identificacion is not null limit 1')).rows[0].id;
  const datos = { primerNombre: 'Prueba', nombreCompleto: 'Prueba Menu', nombreUsuario: 'prueba.menu.x', correo: 'prueba.menu.x@example.com', telefono: '3000000000', identificacion: '999000111333', idTipoIdentificacion: tipo };
  const nuevo = await call(admin, 'POST', '/security/usuarios', { ...datos, contrasena: 'ClavePrueba1' });
  assert.equal(nuevo.status, 200, nuevo.body.message);
  const id = nuevo.body.id;
  const inactivo = (await run(`select id_estado as id from "Creditos"."TBL_ESTADOS" where lower(v_descripcion) = 'inactivo'`)).rows[0].id;
  assert.equal((await call(admin, 'PUT', `/security/usuarios/${id}`, { ...datos, nombreCompleto: 'Otro Nombre' })).body.fullName, 'Otro Nombre');
  assert.equal((await call(firmar(id, ['usuarios:update', 'superadmin:config']), 'PUT', `/security/usuarios/${id}`, { ...datos, idEstado: inactivo })).status, 409, 'se inactivó a sí mismo');
  assert.equal((await call(admin, 'PUT', `/security/usuarios/${id}`, { ...datos, activo: false })).status, 200);
  // Editing without a state keeps it inactive, and the full name is built by the API.
  assert.equal((await call(admin, 'PUT', `/security/usuarios/${id}`, { ...datos, nombreCompleto: undefined })).status, 200);
  const fila = (await run('select id_estado, v_nom_completo from "Creditos"."TBL_USUARIOS" where id_usuario = $1', [id])).rows[0];
  assert.equal(fila.id_estado, inactivo, 'editar lo reactivó');
  assert.ok(String(fila.v_nom_completo).startsWith(datos.primerNombre));
  assert.equal((await call('', 'POST', '/security/auth/login', { username: datos.nombreUsuario, password: 'ClavePrueba1' })).status, 403);
  const historial = await call(admin, 'DELETE', `/security/usuarios/${conHistorial}`);
  assert.deepEqual([historial.status, /inactivarlo/.test(historial.body.message)], [409, true]);
  assert.equal((await run('select count(*)::int as n from "Creditos"."TBL_USUARIO_ROLES" where id_usuario = $1', [conHistorial])).rows[0].n > 0, true);

  // Menu: the admin role got every entry; a new role only sees what it was given, with the reads that screen needs.
  const { MENU } = await import('../src/modules/security/menu.ts');
  const permisos = (await call(admin, 'GET', '/security/permisos')).body as Array<{ id: number; nombre: string; menu: string | null }>;
  assert.equal(permisos.filter((p) => p.menu).length, MENU.length);
  const porRol = (await run(`select r.v_nom_rol as rol, array_agg(p.v_nom_permiso order by p.v_nom_permiso) as menu from "Creditos"."TBL_ROL_SUBMODULO_PERMISO" x
    inner join "Creditos"."TBL_ROLES" r on r.id_rol = x.id_rol inner join "Creditos"."TBL_PERMISOS" p on p.id_permiso = x.id_permiso where p.v_nom_permiso like 'menu:%' group by 1`)).rows;
  for (const r of porRol) console.log(`${r.rol}: ${r.menu.length === MENU.length ? 'todo el menú' : r.menu.map((m: string) => m.slice(5)).join(', ')}`);
  const idPermiso = (n: string) => permisos.find((p) => p.nombre === n)!.id;
  const rol = (await call(admin, 'POST', '/security/roles', { nombre: 'ROL PRUEBA MENU', descripcion: 'x' })).body.id;
  assert.equal((await call(admin, 'PUT', `/security/roles/${rol}/permisos`, { permissionIds: [idPermiso('menu:empresas')] })).status, 200);
  assert.deepEqual((await call(admin, 'GET', `/security/roles/${rol}/permisos`)).body.map((p: any) => p.nombre).sort(), ['empresas:employees:read', 'empresas:read', 'menu:empresas']);
  await run('insert into "Creditos"."TBL_USUARIO_ROLES" (id_usuario, id_rol) values ($1, $2)', [id, rol]);
  const yo = firmar(id, []);
  assert.deepEqual((await call(yo, 'GET', '/security/auth/me')).body.permissions, ['empresas:employees:read', 'empresas:read', 'menu:empresas']);
  assert.ok((await call(yo, 'GET', '/security/catalogo/mis-modulos')).body.some((m: any) => /empresa/i.test(m.nombre)));
  const rolAdmin = (await run(`select id_rol as id from "Creditos"."TBL_ROLES" where upper(v_nom_rol) = 'ADMINISTRADOR'`)).rows[0].id;
  assert.equal((await call(admin, 'PUT', `/security/roles/${rolAdmin}/permisos`, { permissionIds: [idPermiso('menu:empresas')] })).status, 409);

  assert.equal((await call(admin, 'DELETE', `/security/usuarios/${id}`)).status, 200);
  assert.equal((await run('select 1 from "Creditos"."TBL_USUARIOS" where id_usuario = $1', [id])).rowCount, 0);
  console.log('OK');
} finally {
  await tx.query('rollback');
  tx.release();
  await (await import('pg')).default.Pool.prototype.end.call(pool);
}
