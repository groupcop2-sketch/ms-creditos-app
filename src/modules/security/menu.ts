import { pool } from '../../lib/db.js';

/**
 * Everything the side menu can show, one permission each ("menu:<codigo>"), assigned to roles in Seguridad → Roles.
 * `requiere`: the read permissions that screen needs; they are granted together with the menu entry.
 * `semilla`: on the first run, roles that already had this permission get the entry, so nobody loses their screens.
 */
export type ItemMenu = { codigo: string; nombre: string; grupo: string; requiere: string[]; semilla: string };
const CONFIG = { requiere: ['productos-creditos:read'], semilla: 'productos-creditos:read' };
const credito = (codigo: string, nombre: string) => ({ codigo, nombre, grupo: 'Créditos', ...CONFIG });
// Submódulos de Contabilidad; semilla: los roles que ya tenían contabilidad:read (lo siembra ms-contable-app)
const contable = (submodulo: string, nombre: string) => ({ codigo: `contabilidad-${submodulo}`, nombre, grupo: 'Contabilidad', requiere: ['contabilidad:read'], semilla: 'contabilidad:read' });
const financiera = (codigo: string, nombre: string) => ({ codigo, nombre, grupo: 'Configuración financiera', ...CONFIG });

export const MENU: ItemMenu[] = [
  { codigo: 'dashboard', nombre: 'Dashboard', grupo: 'General', requiere: [], semilla: 'empresas:read' },
  { codigo: 'aliados', nombre: 'Aliados', grupo: 'General', requiere: ['aliados:read'], semilla: 'aliados:read' },
  { codigo: 'comerciales', nombre: 'Comerciales', grupo: 'General', requiere: ['comerciales:read', 'libranzeras:read'], semilla: 'comerciales:read' },
  { codigo: 'empresas', nombre: 'Pagadurías', grupo: 'General', requiere: ['empresas:read', 'empresas:employees:read'], semilla: 'empresas:read' },
  { codigo: 'socios', nombre: 'Socios', grupo: 'General', requiere: ['socios:read', 'socios:investments:read'], semilla: 'socios:read' },
  { codigo: 'recaudo', nombre: 'Pagos y facturación', grupo: 'General', requiere: ['recaudo:read'], semilla: 'recaudo:read' },
  contable('comprobantes', 'Comprobantes'),
  contable('tesoreria', 'Tesorería'),
  contable('diario', 'Libro diario'),
  contable('mayor', 'Libro mayor'),
  contable('balance', 'Balance de comprobación'),
  contable('cierre', 'Cierre y estados financieros'),
  contable('plan', 'Plan de cuentas'),
  contable('integracion', 'Integración con Créditos'),
  contable('parametros', 'Parámetros contables'),
  { codigo: 'cobranza', nombre: 'Cobranza', grupo: 'General', requiere: ['creditos:read'], semilla: 'recaudo:read' },
  { codigo: 'reportes', nombre: 'Reporte de créditos', grupo: 'General', requiere: ['creditos:read'], semilla: 'empresas:read' },
  { codigo: 'solicitudes', nombre: 'Solicitudes', grupo: 'Créditos', requiere: ['creditos:read'], semilla: 'creditos:read' },
  { codigo: 'simulacion', nombre: 'Simulación', grupo: 'Créditos', requiere: ['creditos:read'], semilla: 'creditos:read' },
  credito('productos', 'Productos'),
  credito('condiciones', 'Condiciones y cargos'),
  credito('atributos', 'Catálogo de atributos'),
  credito('etapas', 'Flujo del crédito'),
  credito('documentos', 'Documentación'),
  credito('convenios', 'Convenios'),
  financiera('parametros', 'Salario mínimo, IVA y parámetros'),
  financiera('tasas', 'Tasas de interés'),
  financiera('fianzas', 'Tipos de fianzas'),
  financiera('formatos', 'Formatos de créditos'),
  financiera('plazos', 'Plazos de pago'),
  financiera('bancos', 'Entidades bancarias'),
  financiera('financieras', 'Financieras e integraciones'),
  financiera('firmas', 'Firmas y pagarés'),
  { codigo: 'usuarios', nombre: 'Usuarios', grupo: 'Seguridad', requiere: ['usuarios:read'], semilla: 'usuarios:read' },
  { codigo: 'roles', nombre: 'Roles y permisos', grupo: 'Seguridad', requiere: ['roles:read', 'permisos:read', 'modulos:read'], semilla: 'roles:read' },
  { codigo: 'configuracion', nombre: 'Configuración', grupo: 'Seguridad', requiere: [], semilla: 'roles:read' },
  { codigo: 'datos-personales', nombre: 'Datos personales (titulares)', grupo: 'Seguridad', requiere: [], semilla: 'roles:read' },
  { codigo: 'utilitarios', nombre: 'Utilitarios', grupo: 'Seguridad', requiere: ['utilitarios:read'], semilla: 'utilitarios:read' }
];
export const permisoMenu = (codigo: string) => `menu:${codigo}`;

/** Read permissions implied by the menu entries of the list. */
export const permisosDelMenu = (permisos: string[]) => [...new Set(MENU.filter((m) => permisos.includes(permisoMenu(m.codigo))).flatMap((m) => m.requiere))];

let listo: Promise<number> | null = null;
/** Creates the missing menu permissions once and gives each to the roles that had its `semilla`. Returns their submodule. */
export function ensureMenu() {
  listo ??= (async () => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(`select pg_advisory_xact_lock(hashtext('menu-permisos'))`);
      const uno = async (sql: string, values: unknown[]) => Number((await client.query<{ id: number }>(sql, values)).rows[0]?.id ?? 0);
      const modulo = await uno('select id_modulo as id from "Creditos"."TBL_MODULOS" where v_nom_modulo = $1', ['MENU'])
        || await uno('insert into "Creditos"."TBL_MODULOS" (v_nom_modulo, v_desc_modulo, fec_creacion) values ($1, $2, now()) returning id_modulo as id', ['MENU', 'Opciones visibles del menú']);
      const sub = await uno('select id_sub_modulo as id from "Creditos"."TBL_SUB_MODULOS" where id_modulo = $1 limit 1', [modulo])
        || await uno('insert into "Creditos"."TBL_SUB_MODULOS" (v_nom_sub_modulo, v_desc_modulo, v_link_submodulo, fec_creacion, id_modulo) values ($1, $2, $3, now(), $4) returning id_sub_modulo as id', ['Menu', 'Opciones visibles del menú', '/menu', modulo]);
      const ya = new Set((await client.query<{ p: string }>(`select v_nom_permiso as p from "Creditos"."TBL_PERMISOS" where v_nom_permiso like 'menu:%'`)).rows.map((r) => r.p));
      for (const m of MENU.filter((x) => !ya.has(permisoMenu(x.codigo)))) {
        const permiso = await uno('insert into "Creditos"."TBL_PERMISOS" (v_nom_permiso, v_desc_rol, fec_creacion) values ($1, $2, now()) returning id_permiso as id', [permisoMenu(m.codigo), m.nombre]);
        await client.query(
          `insert into "Creditos"."TBL_ROL_SUBMODULO_PERMISO" (v_nom_submodulo, id_rol, id_sub_modulo, id_estado, id_permiso)
           select distinct 'menu', rsp.id_rol, $1::int, rsp.id_estado, $2::int
           from "Creditos"."TBL_ROL_SUBMODULO_PERMISO" rsp inner join "Creditos"."TBL_PERMISOS" p on p.id_permiso = rsp.id_permiso
           where p.v_nom_permiso = $3`, [sub, permiso, m.semilla]);
      }
      await client.query('commit');
      return sub;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  })().catch((error) => { listo = null; throw error; });
  return listo;
}
