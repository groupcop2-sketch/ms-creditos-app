import { pool } from '../../lib/db.js';
import { createUser, SecurityError } from '../security/security.service.js';

/** Logins that belong to a payroll company (pagaduría). Being linked here limits the user to /empresa-pagos, whatever roles they have. */
let lista: Promise<void> | null = null;
function ensureUsuariosEmpresa() {
  lista ??= pool.query(`
    create table if not exists "Creditos"."TBL_USUARIO_EMPRESA" (
      id_usuario integer primary key references "Creditos"."TBL_USUARIOS"(id_usuario) on delete cascade,
      id_empresa integer not null references "Creditos"."TBL_EMPRESAS"(id_empresa) on delete cascade,
      fec_creacion timestamp without time zone not null default now()
    )`).then(() => undefined).catch((err) => { lista = null; throw err; });
  return lista;
}

export async function empresaDeUsuario(usuarioId: number) {
  await ensureUsuariosEmpresa();
  const r = await pool.query<{ id: number; nombre: string }>(
    `select e.id_empresa as id, e.v_razon_social as nombre from "Creditos"."TBL_USUARIO_EMPRESA" ue
     inner join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = ue.id_empresa where ue.id_usuario = $1`, [usuarioId]);
  return r.rows[0] ?? null;
}

export async function listUsuariosEmpresa(empresaId: number) {
  await ensureUsuariosEmpresa();
  const r = await pool.query<{ id: number; nombre: string; usuario: string; correo: string; estado: string | null }>(
    `select u.id_usuario as id, u.v_nom_completo as nombre, u.v_nom_usuario as usuario, u.v_correo as correo, s.v_descripcion as estado
     from "Creditos"."TBL_USUARIO_EMPRESA" ue
     inner join "Creditos"."TBL_USUARIOS" u on u.id_usuario = ue.id_usuario
     left join "Creditos"."TBL_ESTADOS" s on s.id_estado = u.id_estado
     where ue.id_empresa = $1 order by u.v_nom_completo`, [empresaId]);
  return r.rows;
}

export async function crearUsuarioEmpresa(empresaId: number, input: {
  nombreCompleto: string; nombreUsuario: string; correo: string; telefono: string; idTipoIdentificacion: number; identificacion: string; contrasena: string;
}) {
  await ensureUsuariosEmpresa();
  const empresa = await pool.query('select 1 from "Creditos"."TBL_EMPRESAS" where id_empresa = $1', [empresaId]);
  if (!empresa.rowCount) throw new SecurityError('Empresa no encontrada', 404);
  const [primerNombre, ...apellidos] = input.nombreCompleto.split(/\s+/);
  const user = await createUser({ ...input, primerNombre, primerApellido: apellidos.join(' ') || null });
  try {
    await pool.query('insert into "Creditos"."TBL_USUARIO_EMPRESA" (id_usuario, id_empresa) values ($1, $2)', [user.id, empresaId]);
  } catch (err) {
    // Without the link it would be an internal user: never leave it behind.
    await pool.query('delete from "Creditos"."TBL_USUARIOS" where id_usuario = $1', [user.id]);
    throw err;
  }
  return listUsuariosEmpresa(empresaId);
}
