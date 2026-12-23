import { pool } from '../../lib/db.js';
import { estadoSolicitudDe, type EstadoGrupo } from '../creditos/creditos.service.js';
import { createUser, listRoles, SecurityError } from '../security/security.service.js';
import { ROLES_VENDEDOR } from '../../types/auth.js';

/** Logins that belong to a seller. Being linked here limits the user to /vendedor, whatever roles they have. */
let lista: Promise<void> | null = null;
export function ensureUsuariosVendedor() {
  lista ??= pool.query(`
    create table if not exists "Creditos"."TBL_USUARIO_COMERCIAL" (
      id_usuario integer primary key references "Creditos"."TBL_USUARIOS"(id_usuario) on delete cascade,
      id_comercial integer not null unique references "Creditos"."TBL_COMERCIALES"(id_comercial) on delete cascade,
      fec_creacion timestamp without time zone not null default now()
    )`).then(() => undefined).catch((err) => { lista = null; throw err; });
  return lista;
}

export async function vendedorDeUsuario(usuarioId: number) {
  await ensureUsuariosVendedor();
  const r = await pool.query<{ id: number; nombre: string; activo: boolean }>(
    `select co.id_comercial as id, co.v_nombre_completo as nombre, lower(coalesce(e.v_descripcion, 'activo')) = 'activo' as activo
     from "Creditos"."TBL_USUARIO_COMERCIAL" uc
     inner join "Creditos"."TBL_COMERCIALES" co on co.id_comercial = uc.id_comercial
     left join "Creditos"."TBL_ESTADOS" e on e.id_estado = co.id_estado
     where uc.id_usuario = $1`, [usuarioId]);
  return r.rows[0] ?? null;
}

/** Sellers a user can be linked to, and which user each one already has. */
export async function listAsesoresParaUsuarios() {
  await ensureUsuariosVendedor();
  return (await pool.query<{ id: number; nombre: string; codigo: string | null; idUsuario: number | null }>(
    `select co.id_comercial as id, co.v_nombre_completo as nombre, co.v_codigo_vendedor as codigo, uc.id_usuario as "idUsuario"
     from "Creditos"."TBL_COMERCIALES" co left join "Creditos"."TBL_USUARIO_COMERCIAL" uc on uc.id_comercial = co.id_comercial
     order by co.v_nombre_completo`)).rows;
}

/** Links an existing user to a seller, or unlinks it with null. */
export async function asociarAsesor(usuarioId: number, comercialId: number | null) {
  await ensureUsuariosVendedor();
  if (!comercialId) {
    await pool.query('delete from "Creditos"."TBL_USUARIO_COMERCIAL" where id_usuario = $1', [usuarioId]);
    return { updated: true };
  }
  const r = await pool.query<{ existe: boolean; ocupado: boolean }>(
    `select exists (select 1 from "Creditos"."TBL_COMERCIALES" where id_comercial = $2) as existe,
       exists (select 1 from "Creditos"."TBL_USUARIO_COMERCIAL" where id_comercial = $2 and id_usuario <> $1) as ocupado`, [usuarioId, comercialId]);
  const { existe, ocupado } = r.rows[0];
  if (!existe) throw new SecurityError('Asesor no encontrado', 404);
  // A user with other roles too chooses the profile at login (see /auth/login), so the link no longer locks them out.
  if (ocupado) throw new SecurityError('Ese asesor ya está asociado a otro usuario', 409);
  await pool.query(`insert into "Creditos"."TBL_USUARIO_COMERCIAL" (id_usuario, id_comercial) values ($1, $2)
    on conflict (id_usuario) do update set id_comercial = excluded.id_comercial`, [usuarioId, comercialId]);
  return { updated: true };
}

/** Login for an existing seller; personal data comes from the seller record. */
export async function crearUsuarioVendedor(comercialId: number, input: { nombreUsuario: string; contrasena: string }) {
  await ensureUsuariosVendedor();
  const r = await pool.query<{
    v_primer_nombre: string; v_seg_nombre: string | null; v_primer_apell: string; v_seg_apell: string | null; v_nombre_completo: string;
    v_correo: string; v_telefono: string; v_identificacion: string; id_tip_identificacion: number; usuario: number | null;
  }>(
    `select co.*, uc.id_usuario as usuario from "Creditos"."TBL_COMERCIALES" co
     left join "Creditos"."TBL_USUARIO_COMERCIAL" uc on uc.id_comercial = co.id_comercial where co.id_comercial = $1`, [comercialId]);
  const c = r.rows[0];
  if (!c) throw new SecurityError('Vendedor no encontrado', 404);
  if (c.usuario) throw new SecurityError('Este vendedor ya tiene usuario', 409);
  // The role decides the menu (the simulator).
  const rol = (await listRoles()).find((x) => x.nombre.trim().toUpperCase() === 'VENDEDOR');
  const user = await createUser({
    ...input, roleIds: rol ? [rol.id] : [], primerNombre: c.v_primer_nombre, segundoNombre: c.v_seg_nombre, primerApellido: c.v_primer_apell, segundoApellido: c.v_seg_apell,
    nombreCompleto: c.v_nombre_completo, correo: c.v_correo, telefono: c.v_telefono, identificacion: c.v_identificacion, idTipoIdentificacion: c.id_tip_identificacion
  }).catch((err) => {
    if (err instanceof SecurityError && err.statusCode === 409) {
      throw new SecurityError('Ya existe un usuario con ese nombre, correo o identificación. Si esta persona ya tiene usuario (por ejemplo, administrador), asócielo a este asesor en Seguridad → Usuarios → Asesor comercial: al ingresar elegirá con qué perfil entrar.', 409);
    }
    throw err;
  });
  try {
    await pool.query('insert into "Creditos"."TBL_USUARIO_COMERCIAL" (id_usuario, id_comercial) values ($1, $2)', [user.id, comercialId]);
  } catch (err) {
    // Without the link it would be an internal user: never leave it behind.
    await pool.query('delete from "Creditos"."TBL_USUARIOS" where id_usuario = $1', [user.id]);
    throw err;
  }
  return { id: user.id, usuario: user.username };
}

/** Permissions of the seller roles: what a user with other roles too gets when entering as seller. */
export async function permisosRolVendedor() {
  const r = await pool.query<{ permiso: string }>(
    `select distinct p.v_nom_permiso as permiso
     from "Creditos"."TBL_ROL_SUBMODULO_PERMISO" rsp
     inner join "Creditos"."TBL_PERMISOS" p on p.id_permiso = rsp.id_permiso
     inner join "Creditos"."TBL_ROLES" r on r.id_rol = rsp.id_rol
     where upper(trim(r.v_nom_rol)) = any($1::text[]) order by 1`, [ROLES_VENDEDOR]);
  return r.rows.map((x) => x.permiso);
}

/** Seller's earning on a credit: the configured % of the total credit value, or a fixed amount per credit. */
export const gananciaVendedor = (c: { tipo: string; valor: number }, valorCredito: number) =>
  Math.round((c.tipo === 'PORCENTAJE' ? valorCredito * c.valor / 100 : c.valor) * 100) / 100;

const GRUPOS: Array<[EstadoGrupo, string]> = [
  ['PROCESO', 'En proceso'], ['APROBADA', 'Aprobados'], ['DESEMBOLSADA', 'Desembolsados'], ['PAGADA', 'Pagados'], ['RECHAZADA', 'Rechazados']
];

/** What a seller sees of their own credits: progress only, no documents, study or bank data. */
export async function creditosDeVendedor(usuarioId: number) {
  // Read from the DB on every request, so deactivating the seller cuts access at once.
  const vendedor = await vendedorDeUsuario(usuarioId);
  if (!vendedor) throw new SecurityError('Tu usuario todavía no está asociado a un asesor. Pide al administrador que lo asocie en Seguridad → Usuarios.', 409);
  if (!vendedor.activo) throw new SecurityError('Tu acceso de vendedor está inactivo. Comunícate con la financiera.', 403);
  const r = await pool.query<{
    id_credito: number; consecutivo: string; cliente: string; identificacion: string; empresa: string | null; producto: string; monto: string; plazo: number;
    fecha: Date; estado: string | null; etapa: string | null; aprobadas: number; total: number; valor_credito: string | null;
  }>(
    `select c.v_valor_credito as valor_credito, c.id_credito, c.consecutivo, c.v_nombre_cliente as cliente, c.v_identificacion_cliente as identificacion, em.v_razon_social as empresa, p.nombre as producto,
       c.val_monto_solicitado as monto, c.num_plazo as plazo, c.fec_radicacion as fecha, c.v_estado_solicitud as estado, et.etapa, et.aprobadas, et.total
     from "Creditos"."TBL_CREDITOS" c
     inner join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
     left join "Creditos"."TBL_EMPRESAS" em on em.id_empresa = c.id_empresa
     cross join lateral (
       select count(*)::int as total, (count(*) filter (where ce.estado_etapa = 'APROBADA'))::int as aprobadas,
         (array_agg(e.des_etapa order by ce.orden) filter (where ce.estado_etapa not in ('APROBADA', 'RECHAZADA')))[1] as etapa
       from "Creditos"."TBL_CREDITO_ETAPAS" ce
       inner join "Creditos"."TBL_ETAPAS_CREDITO" e on e.id_etapa_credito = ce.id_etapa_credito
       where ce.id_credito = c.id_credito
     ) et
     where c.id_comercial = $1
     order by c.fec_radicacion desc, c.id_credito desc`, [vendedor.id]);
  const com = (await pool.query<{ tipo: string | null; valor: string | null }>(
    'select tipo_comision as tipo, valor_comision as valor from "Creditos"."TBL_COMERCIALES" where id_comercial = $1', [vendedor.id])).rows[0];
  const comision = { tipo: com?.tipo ?? 'PORCENTAJE', valor: Number(com?.valor ?? 0) };
  const creditos = r.rows.map((c) => {
    const estado = estadoSolicitudDe(c.estado);
    const valorCredito = Number(c.valor_credito ?? c.monto);
    return {
      id: c.id_credito, consecutivo: c.consecutivo, cliente: c.cliente, identificacion: c.identificacion, empresa: c.empresa, producto: c.producto,
      monto: Number(c.monto), plazo: c.plazo, fecha: c.fecha, ...estado, valorCredito, ganancia: gananciaVendedor(comision, valorCredito),
      // Stages only matter while the credit is still moving.
      etapa: estado.estadoGrupo === 'PROCESO' && c.etapa ? { nombre: c.etapa, aprobadas: c.aprobadas, total: c.total } : null
    };
  });
  const suma = (grupos: EstadoGrupo[]) => Math.round(creditos.filter((c) => grupos.includes(c.estadoGrupo)).reduce((s, c) => s + c.ganancia, 0) * 100) / 100;
  return {
    vendedor: vendedor.nombre, creditos,
    // Earned once the money is out; in process and approved are still to be earned; rejected earn nothing.
    ganancias: { ...comision, ganada: suma(['DESEMBOLSADA', 'PAGADA']), porGanar: suma(['PROCESO', 'APROBADA']) },
    grupos: GRUPOS.map(([grupo, nombre]) => ({ grupo, nombre, total: creditos.filter((c) => c.estadoGrupo === grupo).length }))
  };
}
