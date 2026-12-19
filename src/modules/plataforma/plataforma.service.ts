import { env } from '../../config/env.js';
import { pool } from '../../lib/db.js';
import { sembrarPermisos } from '../creditos/permisos-etapa.js';
import { ensureModule, ensureSubmodule, getActiveStateId, SecurityError } from '../security/security.service.js';

/**
 * Platform settings for this installation (one installation per client company): brand (name, logo,
 * colors), URLs and the license we sell. Only users with superadmin:config (our team) can change it.
 */
export const PERMISO_SUPERADMIN = 'superadmin:config';
/** The client company's own admins can change its look (logo, banner, colors), never URLs or license. */
export const PERMISO_MARCA = 'marca:update';
const ROL_SUPERADMIN = 'SUPER ADMIN';
const LOGO_MIME = ['image/png', 'image/jpeg', 'image/webp']; // no SVG: it could carry scripts
const LOGO_MAX_BYTES = 1024 * 1024;
const BANNER_MAX_BYTES = 2 * 1024 * 1024;
const HEX = /^#[0-9a-f]{6}$/i;

type ConfigRow = {
  nombre_comercial: string; razon_social: string | null; nit: string | null; correo_soporte: string | null; telefono: string | null;
  color_primario: string; color_acento: string; logo_mime: string | null; logo_actualizado: Date | null; banner_mime: string | null; banner_actualizado: Date | null;
  banner_interno_mime: string | null; banner_interno_actualizado: Date | null;
  url_admin: string | null; url_portal: string | null;
  licencia_plan: string | null; licencia_inicio: string | null; licencia_vencimiento: string | null;
  licencia_max_usuarios: number | null; licencia_estado: 'ACTIVA' | 'SUSPENDIDA'; fec_actualizacion: Date | null;
};

let lista: Promise<void> | null = null;
export function ensurePlataforma() {
  lista ??= (async () => {
    await pool.query(`
      create table if not exists "Creditos"."TBL_CONFIG_PLATAFORMA" (
        id smallint primary key default 1 check (id = 1),
        nombre_comercial varchar(120) not null default 'NOMIA',
        razon_social varchar(200) null,
        nit varchar(30) null,
        correo_soporte varchar(200) null,
        telefono varchar(40) null,
        color_primario char(7) not null default '#12284D',
        color_acento char(7) not null default '#0FB37E',
        logo bytea null,
        logo_mime varchar(60) null,
        logo_actualizado timestamp without time zone null,
        url_admin text null,
        url_portal text null,
        licencia_plan varchar(60) null,
        licencia_inicio date null,
        licencia_vencimiento date null,
        licencia_max_usuarios integer null check (licencia_max_usuarios is null or licencia_max_usuarios > 0),
        licencia_estado varchar(20) not null default 'ACTIVA' check (licencia_estado in ('ACTIVA', 'SUSPENDIDA')),
        fec_actualizacion timestamp without time zone null,
        id_usuario_actualiza integer null
      )
    `);
    await pool.query('insert into "Creditos"."TBL_CONFIG_PLATAFORMA" (id) values (1) on conflict (id) do nothing');
    // The software is now NOMIA: an installation still on the old factory values (never customized) moves to the NOMIA defaults.
    await pool.query(`
      alter table "Creditos"."TBL_CONFIG_PLATAFORMA" alter column nombre_comercial set default 'NOMIA',
        alter column color_primario set default '#12284D', alter column color_acento set default '#0FB37E';
      update "Creditos"."TBL_CONFIG_PLATAFORMA" set nombre_comercial = 'NOMIA', color_primario = '#12284D', color_acento = '#0FB37E'
      where id = 1 and nombre_comercial = 'Creditos App' and color_primario = '#14325c' and color_acento = '#c49a45';`);
    await pool.query(`alter table "Creditos"."TBL_CONFIG_PLATAFORMA" add column if not exists banner bytea null,
      add column if not exists banner_mime varchar(60) null, add column if not exists banner_actualizado timestamp without time zone null,
      add column if not exists banner_interno bytea null, add column if not exists banner_interno_mime varchar(60) null,
      add column if not exists banner_interno_actualizado timestamp without time zone null`);
    await seedSuperAdmin();
    await sembrarPermisos([{ code: PERMISO_MARCA, descripcion: 'Cambiar logo, banner y colores de la empresa' }], 'usuarios:create');
  })().catch((err) => { lista = null; throw err; });
  return lista;
}

/** Permission + role SUPER ADMIN, granted to the usernames listed in SUPERADMIN_USUARIOS. Never to other roles. */
async function seedSuperAdmin() {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const estado = await getActiveStateId(client);
    const moduloId = await ensureModule(client, 'Super Admin', 'Plataforma y licencia');
    const subId = await ensureSubmodule(client, moduloId, 'Plataforma', 'Marca, URLs y licencia', '/superadmin/plataforma');
    const perm = await client.query<{ id_permiso: number }>('select id_permiso from "Creditos"."TBL_PERMISOS" where lower(v_nom_permiso) = $1', [PERMISO_SUPERADMIN]);
    const permisoId = perm.rows[0]?.id_permiso ?? (await client.query<{ id_permiso: number }>(
      'insert into "Creditos"."TBL_PERMISOS" (v_nom_permiso, v_desc_rol, fec_creacion) values ($1, $2, now()) returning id_permiso',
      [PERMISO_SUPERADMIN, 'Super Admin: marca, URLs y licencia']
    )).rows[0].id_permiso;
    const rol = await client.query<{ id_rol: number }>('select id_rol from "Creditos"."TBL_ROLES" where upper(v_nom_rol) = $1', [ROL_SUPERADMIN]);
    const rolId = rol.rows[0]?.id_rol ?? (await client.query<{ id_rol: number }>(
      'insert into "Creditos"."TBL_ROLES" (v_nom_rol, v_desc_perfil, fec_creacion) values ($1, $2, now()) returning id_rol',
      [ROL_SUPERADMIN, 'Proveedor del software (plataforma y licencia)']
    )).rows[0].id_rol;
    await client.query(
      `insert into "Creditos"."TBL_ROL_SUBMODULO_PERMISO" (v_nom_submodulo, id_rol, id_sub_modulo, id_estado, id_permiso)
       select 'Plataforma', $1, $2, $3, $4
       where not exists (select 1 from "Creditos"."TBL_ROL_SUBMODULO_PERMISO" where id_rol = $1 and id_permiso = $4)`,
      [rolId, subId, estado, permisoId]
    );
    const usuarios = (env.SUPERADMIN_USUARIOS ?? '').split(',').map((u) => u.trim().toLowerCase()).filter(Boolean);
    if (usuarios.length) {
      await client.query(
        `insert into "Creditos"."TBL_USUARIO_ROLES" (id_usuario, id_rol)
         select u.id_usuario, $1 from "Creditos"."TBL_USUARIOS" u
         where lower(u.v_nom_usuario) = any($2::text[])
           and not exists (select 1 from "Creditos"."TBL_USUARIO_ROLES" ur where ur.id_usuario = u.id_usuario and ur.id_rol = $1)`,
        [rolId, usuarios]
      );
    }
    await client.query('commit');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

async function leerConfig() {
  await ensurePlataforma();
  const r = await pool.query<ConfigRow>(
    `select nombre_comercial, razon_social, nit, correo_soporte, telefono, color_primario, color_acento, logo_mime, logo_actualizado, banner_mime, banner_actualizado,
       banner_interno_mime, banner_interno_actualizado,
       url_admin, url_portal, licencia_plan, licencia_inicio::text, licencia_vencimiento::text, licencia_max_usuarios, licencia_estado, fec_actualizacion
     from "Creditos"."TBL_CONFIG_PLATAFORMA" where id = 1`
  );
  return r.rows[0];
}

async function usuariosActivos() {
  const r = await pool.query<{ total: number }>(
    `select count(*)::int as total from "Creditos"."TBL_USUARIOS" u
     inner join "Creditos"."TBL_ESTADOS" e on e.id_estado = u.id_estado where lower(e.v_descripcion) = 'activo'`
  );
  return r.rows[0].total;
}

/** License check shared by login and user creation. No end date and no limit means unrestricted. */
export function evaluarLicencia(c: Pick<ConfigRow, 'licencia_estado' | 'licencia_vencimiento' | 'licencia_max_usuarios'>, activos: number, fecha = hoy()) {
  const diasRestantes = c.licencia_vencimiento
    ? Math.round((Date.parse(`${c.licencia_vencimiento}T00:00:00Z`) - Date.parse(`${fecha}T00:00:00Z`)) / 86400000)
    : null;
  const motivo = c.licencia_estado === 'SUSPENDIDA' ? 'La licencia está suspendida'
    : diasRestantes !== null && diasRestantes < 0 ? `La licencia venció el ${c.licencia_vencimiento}`
    : null;
  return {
    vigente: motivo === null,
    motivo,
    diasRestantes,
    usuariosActivos: activos,
    maxUsuarios: c.licencia_max_usuarios,
    cupoLleno: c.licencia_max_usuarios !== null && activos >= c.licencia_max_usuarios
  };
}

export async function getEstadoLicencia() {
  const c = await leerConfig();
  return evaluarLicencia(c, await usuariosActivos());
}

const logoUrl = (c: ConfigRow) => (c.logo_mime ? `/api/v1/plataforma/logo?v=${c.logo_actualizado?.getTime() ?? 0}` : null);

const bannerUrl = (c: ConfigRow) => (c.banner_mime ? `/api/v1/plataforma/banner?v=${c.banner_actualizado?.getTime() ?? 0}` : null);

const bannerInternoUrl = (c: ConfigRow) => (c.banner_interno_mime ? `/api/v1/plataforma/banner-interno?v=${c.banner_interno_actualizado?.getTime() ?? 0}` : null);

/** Public: what the login screens and the portal need. No license details. */
export async function getBranding() {
  const c = await leerConfig();
  const lic = evaluarLicencia(c, 0);
  return {
    nombreComercial: c.nombre_comercial,
    colorPrimario: c.color_primario,
    colorAcento: c.color_acento,
    logoUrl: logoUrl(c),
    bannerUrl: bannerUrl(c),
    bannerInternoUrl: bannerInternoUrl(c),
    urlPortal: c.url_portal,
    urlAdmin: c.url_admin,
    correoSoporte: c.correo_soporte,
    licenciaVigente: lic.vigente
  };
}

export async function getConfigPlataforma() {
  const c = await leerConfig();
  return {
    nombreComercial: c.nombre_comercial,
    razonSocial: c.razon_social,
    nit: c.nit,
    correoSoporte: c.correo_soporte,
    telefono: c.telefono,
    colorPrimario: c.color_primario,
    colorAcento: c.color_acento,
    logoUrl: logoUrl(c),
    urlAdmin: c.url_admin,
    urlPortal: c.url_portal,
    licencia: {
      plan: c.licencia_plan,
      inicio: c.licencia_inicio,
      vencimiento: c.licencia_vencimiento,
      estado: c.licencia_estado,
      ...evaluarLicencia(c, await usuariosActivos())
    },
    fechaActualizacion: c.fec_actualizacion
  };
}

export type ConfigPlataformaInput = {
  nombreComercial: string; razonSocial?: string | null; nit?: string | null; correoSoporte?: string | null; telefono?: string | null;
  colorPrimario: string; colorAcento: string; urlAdmin?: string | null; urlPortal?: string | null;
  licencia: { plan?: string | null; inicio?: string | null; vencimiento?: string | null; maxUsuarios?: number | null; estado: 'ACTIVA' | 'SUSPENDIDA' };
};

export async function guardarConfigPlataforma(input: ConfigPlataformaInput, usuarioId: number | null) {
  await ensurePlataforma();
  if (!HEX.test(input.colorPrimario) || !HEX.test(input.colorAcento)) throw new SecurityError('Los colores deben tener formato #RRGGBB', 400);
  const { inicio, vencimiento } = input.licencia;
  if (inicio && vencimiento && vencimiento < inicio) throw new SecurityError('El vencimiento de la licencia no puede ser anterior al inicio', 400);
  await pool.query(
    `update "Creditos"."TBL_CONFIG_PLATAFORMA" set
       nombre_comercial = $1, razon_social = $2, nit = $3, correo_soporte = $4, telefono = $5,
       color_primario = $6, color_acento = $7, url_admin = $8, url_portal = $9,
       licencia_plan = $10, licencia_inicio = $11, licencia_vencimiento = $12, licencia_max_usuarios = $13, licencia_estado = $14,
       fec_actualizacion = now(), id_usuario_actualiza = $15
     where id = 1`,
    [
      input.nombreComercial.trim(), input.razonSocial?.trim() || null, input.nit?.trim() || null, input.correoSoporte?.trim() || null,
      input.telefono?.trim() || null, input.colorPrimario.toLowerCase(), input.colorAcento.toLowerCase(),
      input.urlAdmin?.trim() || null, input.urlPortal?.trim() || null,
      input.licencia.plan?.trim() || null, inicio || null, vencimiento || null, input.licencia.maxUsuarios ?? null, input.licencia.estado, usuarioId
    ]
  );
  return getConfigPlataforma();
}

type ArchivoImagen = { mimeType: string; base64: string };
/** `banner` = login screens; `banner_interno` = header inside the app and the portal. */
type ColumnaImagen = 'logo' | 'banner' | 'banner_interno';

/** Saves (or removes, with null) one brand image. `columna` is fixed by the caller, never from the request. */
async function guardarImagen(columna: ColumnaImagen, archivo: ArchivoImagen | null, usuarioId: number | null) {
  await ensurePlataforma();
  const max = columna === 'logo' ? LOGO_MAX_BYTES : BANNER_MAX_BYTES;
  const nombre = columna.replace('_', ' ');
  const buffer = archivo ? Buffer.from(archivo.base64.replace(/^data:[^;]+;base64,/, ''), 'base64') : null;
  if (archivo && !LOGO_MIME.includes(archivo.mimeType)) throw new SecurityError(`El ${nombre} debe ser PNG, JPG o WEBP`, 400);
  if (buffer && (!buffer.length || buffer.length > max)) throw new SecurityError(`El ${nombre} debe pesar menos de ${max / 1024 / 1024} MB`, 400);
  await pool.query(
    `update "Creditos"."TBL_CONFIG_PLATAFORMA" set ${columna} = $1, ${columna}_mime = $2, ${columna}_actualizado = now(), id_usuario_actualiza = $3 where id = 1`,
    [buffer, archivo?.mimeType ?? null, usuarioId]
  );
}

export async function guardarLogo(archivo: ArchivoImagen | null, usuarioId: number | null) {
  await guardarImagen('logo', archivo, usuarioId);
  return getConfigPlataforma();
}

/** Look of the client company, edited by its own admins. Images: undefined = keep, null = remove. Returns the public brand (no license data). */
export async function guardarMarca(
  input: { nombreComercial: string; colorPrimario: string; colorAcento: string; logo?: ArchivoImagen | null; banner?: ArchivoImagen | null; bannerInterno?: ArchivoImagen | null },
  usuarioId: number | null
) {
  if (input.logo !== undefined) await guardarImagen('logo', input.logo, usuarioId);
  if (input.banner !== undefined) await guardarImagen('banner', input.banner, usuarioId);
  if (input.bannerInterno !== undefined) await guardarImagen('banner_interno', input.bannerInterno, usuarioId);
  await ensurePlataforma();
  await pool.query(
    'update "Creditos"."TBL_CONFIG_PLATAFORMA" set nombre_comercial = $1, color_primario = $2, color_acento = $3, id_usuario_actualiza = $4 where id = 1',
    [input.nombreComercial, input.colorPrimario.toLowerCase(), input.colorAcento.toLowerCase(), usuarioId]
  );
  return getBranding();
}

async function getImagen(columna: ColumnaImagen) {
  await ensurePlataforma();
  const r = await pool.query<{ contenido: Buffer | null; mime: string | null }>(`select ${columna} as contenido, ${columna}_mime as mime from "Creditos"."TBL_CONFIG_PLATAFORMA" where id = 1`);
  return r.rows[0]?.contenido ? { contenido: r.rows[0].contenido, mime: r.rows[0].mime ?? 'image/png' } : null;
}
export const getLogo = () => getImagen('logo');
export const getBanner = () => getImagen('banner');
export const getBannerInterno = () => getImagen('banner_interno');

/** Portal URL for client emails: platform setting first, then env. */
export async function getUrlPortal() {
  try {
    return (await leerConfig()).url_portal || env.PORTAL_PUBLIC_URL || null;
  } catch {
    return env.PORTAL_PUBLIC_URL || null;
  }
}

/** Base (no trailing slash) for links a client opens: activation, password, signature and identity. */
export async function baseEnlacesPortal() {
  return ((await getUrlPortal()) ?? env.APP_PUBLIC_URL).replace(/\/$/, '');
}

/**
 * Tenant admins can manage users and roles, but not the vendor's SUPER ADMIN access:
 * only a super admin can grant/revoke superadmin:config or edit a role/user that has it.
 */
export async function assertGestionSuperAdmin(callerPermisos: string[] | undefined, target: { roleId?: number; permissionIds?: number[]; userId?: number; roleIds?: number[] }) {
  if (callerPermisos?.includes(PERMISO_SUPERADMIN)) return;
  await ensurePlataforma();
  const r = await pool.query<{ toca: boolean }>(
    `with sp as (select id_permiso from "Creditos"."TBL_PERMISOS" where lower(v_nom_permiso) = $1),
          sr as (select distinct rsp.id_rol from "Creditos"."TBL_ROL_SUBMODULO_PERMISO" rsp where rsp.id_permiso in (select id_permiso from sp))
     select (
       ($2::int is not null and $2 in (select id_rol from sr))
       or exists (select 1 from sp where id_permiso = any($3::int[]))
       or exists (select 1 from sr where id_rol = any($4::int[]))
       or ($5::int is not null and exists (select 1 from "Creditos"."TBL_USUARIO_ROLES" ur where ur.id_usuario = $5 and ur.id_rol in (select id_rol from sr)))
     ) as toca`,
    [PERMISO_SUPERADMIN, target.roleId ?? null, target.permissionIds ?? [], target.roleIds ?? [], target.userId ?? null]
  );
  if (r.rows[0]?.toca) throw new SecurityError('Solo el Super Admin puede gestionar el acceso de Super Admin', 403);
}
