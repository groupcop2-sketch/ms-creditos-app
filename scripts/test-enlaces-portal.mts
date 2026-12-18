// Activation and password links of the client portal, inside ONE transaction that is rolled back. Run: npm run test:enlaces-portal
import assert from 'node:assert/strict';

delete process.env.SMTP_HOST; // no real email goes out
const { pool } = await import('../src/lib/db.ts');
const tx = await pool.connect();
await tx.query('begin');
let sp = 0;
const run = async (text: string, values?: unknown[]) => {
  const t = text.trim().toLowerCase();
  if (t === 'begin') { sp += 1; return tx.query(`savepoint s${sp}`); }
  if (t === 'commit') return tx.query(`release savepoint s${sp--}`);
  if (t === 'rollback') return tx.query(`rollback to savepoint s${sp--}`);
  return tx.query(text, values);
};
(pool as any).query = run;
(pool as any).connect = async () => ({ query: run, release() {} });

try {
  const { env } = await import('../src/config/env.ts');
  (env as any).SMTP_HOST = undefined;
  const { baseEnlacesPortal, ensurePlataforma } = await import('../src/modules/plataforma/plataforma.service.ts');
  const portal = await import('../src/modules/portal/portal.service.ts');

  await ensurePlataforma();
  await run(`update "Creditos"."TBL_CONFIG_PLATAFORMA" set url_portal = 'https://clientes.example.com/'`);
  assert.equal(await baseEnlacesPortal(), 'https://clientes.example.com');

  const tip = (await portal.listPortalCatalogs()).tiposIdentificacion[0].id;
  const alta = await portal.registerPortalClient({
    idTipoIdentificacion: tip, identificacion: '99887766551', primerNombre: 'Prueba', primerApellido: 'Enlaces',
    correo: 'prueba.enlaces@example.com', telefono: '3000000000', password: 'ClaveVieja1'
  } as any);
  const entrar = (password: string) => portal.loginPortalClient({ identificacion: '99887766551', password });
  await assert.rejects(entrar('ClaveVieja1'), /activar tu cuenta/);

  // Activation link: works, and opening it twice is fine. An expired or made-up one does not.
  const token = alta.confirmationToken!;
  await assert.rejects(portal.confirmPortalEmail({ token: 'x'.repeat(64) }), /no es válido/);
  await portal.confirmPortalEmail({ token });
  await portal.confirmPortalEmail({ token });
  await entrar('ClaveVieja1');
  await run(`update "Creditos"."TBL_CLIENTE_TOKENS" set fec_expira = now() - interval '1 minute' where token = $1`, [token]);
  await assert.rejects(portal.confirmPortalEmail({ token }), /no es válido/);

  // Password link: also activates an account whose activation link expired; single use; never returned to the browser.
  await run('update "Creditos"."TBL_CLIENTES_PORTAL" set ind_correo_confirmado = false where id_cliente_portal = $1', [alta.cliente.id]);
  const pedido = await portal.requestPortalPasswordReset({ correo: 'prueba.enlaces@example.com' });
  assert.equal('resetUrl' in pedido, false);
  const reset = (await run(`select token from "Creditos"."TBL_CLIENTE_TOKENS" where id_cliente_portal = $1 and tipo_token = 'RECUPERAR_PASSWORD'`, [alta.cliente.id])).rows[0].token;
  await portal.resetPortalPassword({ token: reset, password: 'ClaveNueva1' });
  await entrar('ClaveNueva1');
  await assert.rejects(portal.resetPortalPassword({ token: reset, password: 'OtraClave1' }), /no es válido/);
  console.log('OK enlaces del portal');
} finally {
  await tx.query('rollback');
  tx.release();
  process.exit(process.exitCode ?? 0);
}
