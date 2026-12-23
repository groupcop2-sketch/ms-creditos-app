import { getLineasUsuario, listLineasNegocio, replaceLineasUsuario } from '../lineas-negocio/lineas-negocio.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  authenticateUser,
  changeUserPassword,
  createModule,
  createPermission,
  createRole,
  createSubmodule,
  createUser,
  deleteUser,
  hasUsers,
  getActiveStateId,
  getStateId,
  getCurrentUser,
  ensureSecurityCatalog,
  getRolePermissions,
  listIdentificationTypes,
  listPermissions,
  listRoles,
  listUsers,
  listSecurityCatalogTree,
  listUserModuleAccessTree,
  replaceRolePermissions,
  replaceUserRoles,
  SecurityError,
  updatePermission,
  updateRole,
  updateUser,
  cambiarContrasenaPropia
} from './security.service.js';
import { esVendedor, soloRolesVendedor, type JwtUserPayload } from '../../types/auth.js';
import { empresaDeUsuario } from '../pagadurias/usuarios-empresa.js';
import { asociarAsesor, listAsesoresParaUsuarios, permisosRolVendedor, vendedorDeUsuario } from '../comerciales/usuarios-vendedor.js';
import { assertGestionSuperAdmin, getEstadoLicencia, PERMISO_SUPERADMIN } from '../plataforma/plataforma.service.js';

const loginSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
  /** Only for users that are seller and something else: which profile to enter with. */
  perfil: z.enum(['interno', 'vendedor']).optional()
});

const userSchema = z.object({
  primerNombre: z.string().min(1),
  segundoNombre: z.string().trim().nullable().optional(),
  primerApellido: z.string().trim().nullable().optional(),
  segundoApellido: z.string().trim().nullable().optional(),
  nombreCompleto: z.string().trim().min(1).optional(),
  nombreUsuario: z.string().min(3),
  correo: z.string().email(),
  telefono: z.string().min(5),
  identificacion: z.string().min(4),
  contrasena: z.string().min(8),
  idTipoIdentificacion: z.coerce.number().int().positive(),
  idEstado: z.coerce.number().int().positive().optional(),
  roleIds: z.array(z.coerce.number().int().positive()).optional()
});

const updateUserSchema = userSchema.omit({ contrasena: true, roleIds: true }).extend({
  activo: z.boolean().optional()
});
/** The full name is built from its parts when the client does not send it. */
const conNombre = <T extends { nombreCompleto?: string; primerNombre: string; segundoNombre?: string | null; primerApellido?: string | null; segundoApellido?: string | null }>(b: T) =>
  ({ ...b, nombreCompleto: b.nombreCompleto || [b.primerNombre, b.segundoNombre, b.primerApellido, b.segundoApellido].filter(Boolean).join(' ') });

const passwordSchema = z.object({
  contrasena: z.string().min(8)
});

const roleSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().min(1)
});

const permissionSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().min(1)
});

const moduleSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().min(1)
});

const submoduleSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().min(1),
  link: z.string().min(1),
  idModulo: z.coerce.number().int().positive()
});

const permissionIdsSchema = z.object({
  permissionIds: z.array(z.coerce.number().int().positive()).min(1)
});

const roleIdsSchema = z.object({
  roleIds: z.array(z.coerce.number().int().positive()).min(1)
});

function parseBody<T>(schema: z.ZodType<T>, body: unknown) {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new SecurityError(result.error.issues[0]?.message ?? 'Datos invalidos', 400);
  }

  return result.data;
}

function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user as JwtUserPayload | undefined;
    if (!user?.permissions?.includes(permission)) {
      return reply.code(403).send({ message: 'No tienes permisos para realizar esta accion' });
    }
  };
}

/** Set when the login belongs to a seller, so the app opens the seller screen. */
const perfilVendedor = (user: { fullName: string; roles: string[] }, vendedor: { id: number; nombre: string } | null) =>
  vendedor ? { id: vendedor.id, nombre: vendedor.nombre } : esVendedor(user) ? { id: null, nombre: user.fullName } : null;

export async function securityRoutes(app: FastifyInstance) {
  app.post('/auth/login', async (request, reply) => {
    const body = parseBody(loginSchema, request.body);
    const user = await authenticateUser(body.username, body.password);
    // The vendor (super admin) can always log in to renew a license.
    const licencia = await getEstadoLicencia();
    if (!licencia.vigente && !user.permissions.includes(PERMISO_SUPERADMIN)) {
      return reply.code(403).send({ message: `${licencia.motivo}. Contacta al proveedor del software.` });
    }
    const [empresa, vendedor] = await Promise.all([empresaDeUsuario(user.id), vendedorDeUsuario(user.id)]);
    // Seller and also another role (e.g. administrator): they choose which profile to enter with.
    const mixto = Boolean(vendedor && !soloRolesVendedor(user.roles));
    if (mixto && !body.perfil) {
      return { elegirPerfil: true, perfiles: [
        { codigo: 'interno', nombre: user.roles.join(', '), detalle: 'Acceso completo según tus roles' },
        { codigo: 'vendedor', nombre: 'Vendedor', detalle: `Estado de los créditos de ${vendedor!.nombre}` }
      ] };
    }
    const comoVendedor = vendedor && (!mixto || body.perfil === 'vendedor') ? vendedor : null;
    if (comoVendedor && !comoVendedor.activo) return reply.code(403).send({ message: 'Tu acceso de vendedor está inactivo. Comunícate con la financiera.' });
    const perfil = comoVendedor && mixto ? { roles: ['VENDEDOR'], permissions: await permisosRolVendedor() } : { roles: user.roles, permissions: user.permissions };
    const token = await reply.jwtSign({
      sub: String(user.id),
      username: user.username,
      ...perfil,
      ...(empresa ? { empresaId: empresa.id } : {}),
      ...(comoVendedor ? { comercialId: comoVendedor.id } : {})
    });

    return {
      token,
      user: { ...user, ...perfil, empresa, vendedor: perfilVendedor({ ...user, ...perfil }, comoVendedor) }
    };
  });

  app.post('/auth/bootstrap', async (request, reply) => {
    const body = parseBody(userSchema, request.body);
    const usersExist = await hasUsers();

    if (usersExist) {
      throw new SecurityError('El sistema ya tiene usuarios creados', 409);
    }

    const catalog = await ensureSecurityCatalog();
    // The first admin types their own password: no temporary password, no welcome email.
    const user = await createUser({
      ...conNombre(body),
      roleIds: [catalog.adminRoleId]
    }, { temporal: false });

    const token = await reply.jwtSign({
      sub: String(user.id),
      username: user.username,
      roles: user.roles,
      permissions: user.permissions
    });

    return {
      token,
      user
    };
  });

  app.get('/auth/me', { preHandler: [app.authenticate] }, async (request) => {
    const token = request.user as JwtUserPayload;
    const id = Number(token.sub);
    const [user, vendedor] = await Promise.all([getCurrentUser(id), vendedorDeUsuario(id)]);
    // A user with both profiles keeps the one chosen at login (the token says which).
    if (vendedor && !soloRolesVendedor(user.roles)) {
      if (!token.comercialId) return { ...user, vendedor: null };
      return { ...user, roles: ['VENDEDOR'], permissions: await permisosRolVendedor(), vendedor: perfilVendedor(user, vendedor) };
    }
    return { ...user, vendedor: perfilVendedor(user, vendedor) };
  });

  app.get('/usuarios', { preHandler: [app.authenticate, requirePermission('usuarios:read')] }, async () => listUsers());

  app.post('/usuarios', { preHandler: [app.authenticate, requirePermission('usuarios:create')] }, async (request, reply) => {
    const body = parseBody(userSchema, request.body);
    const licencia = await getEstadoLicencia();
    if (licencia.cupoLleno) {
      return reply.code(409).send({ message: `La licencia permite ${licencia.maxUsuarios} usuarios activos y ya hay ${licencia.usuariosActivos}.` });
    }
    return createUser(conNombre(body));
  });

  app.put('/usuarios/:id', { preHandler: [app.authenticate, requirePermission('usuarios:update')] }, async (request) => {
    const body = parseBody(updateUserSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const user = request.user as JwtUserPayload;
    await assertGestionSuperAdmin(user.permissions, { userId: params.id });
    const activo = await getActiveStateId();
    const actual = (await listUsers()).find((u) => u.id === params.id);
    // Without a new state the user keeps the one it has.
    const idEstado = body.activo === undefined ? body.idEstado ?? actual?.idEstado : body.activo ? activo : await getStateId('inactivo');
    if (idEstado !== activo && Number(user.sub) === params.id) throw new SecurityError('No puedes inactivar tu propio usuario', 409);
    if (actual && idEstado === activo && actual.idEstado !== activo) {
      const licencia = await getEstadoLicencia();
      if (licencia.cupoLleno) throw new SecurityError(`La licencia permite ${licencia.maxUsuarios} usuarios activos y ya hay ${licencia.usuariosActivos}.`, 409);
    }
    return updateUser(params.id, { ...conNombre(body), idEstado });
  });

  app.delete('/usuarios/:id', { preHandler: [app.authenticate, requirePermission('usuarios:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const user = request.user as JwtUserPayload;
    await assertGestionSuperAdmin(user.permissions, { userId: params.id });
    if (Number(user.sub) === params.id) throw new SecurityError('No puedes eliminar tu propio usuario', 409);
    return deleteUser(params.id);
  });

  app.patch('/usuarios/:id/contrasena', { preHandler: [app.authenticate, requirePermission('usuarios:change-password')] }, async (request) => {
    const body = parseBody(passwordSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const user = request.user as JwtUserPayload;
    await assertGestionSuperAdmin(user.permissions, { userId: params.id });
    return changeUserPassword(params.id, body.contrasena, params.id !== Number(user.sub));
  });

  app.post('/auth/cambiar-contrasena', { preHandler: [app.authenticate] }, async (request) => {
    const body = parseBody(z.object({ actual: z.string().min(1), nueva: z.string().min(8, 'La nueva contraseña debe tener mínimo 8 caracteres') }), request.body);
    return cambiarContrasenaPropia(Number((request.user as JwtUserPayload).sub), body.actual, body.nueva);
  });

  app.put('/usuarios/:id/roles', { preHandler: [app.authenticate, requirePermission('usuarios:assign-roles')] }, async (request) => {
    const body = parseBody(roleIdsSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await assertGestionSuperAdmin((request.user as JwtUserPayload | undefined)?.permissions, { userId: params.id, roleIds: body.roleIds.map(Number) });
    return replaceUserRoles(params.id, body.roleIds);
  });

  app.get('/usuarios/asesores', { preHandler: [app.authenticate, requirePermission('usuarios:assign-roles')] }, async () => listAsesoresParaUsuarios());

  app.put('/usuarios/:id/asesor', { preHandler: [app.authenticate, requirePermission('usuarios:assign-roles')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = parseBody(z.object({ comercialId: z.coerce.number().int().positive().nullable() }), request.body);
    await assertGestionSuperAdmin((request.user as JwtUserPayload).permissions, { userId: params.id });
    return asociarAsesor(params.id, body.comercialId);
  });

  app.get('/lineas-negocio', { preHandler: [app.authenticate] }, async () => listLineasNegocio());

  app.get('/usuarios/:id/lineas-negocio', { preHandler: [app.authenticate, requirePermission('usuarios:assign-roles')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return getLineasUsuario(params.id);
  });

  // No lines = the user sees every line.
  app.put('/usuarios/:id/lineas-negocio', { preHandler: [app.authenticate, requirePermission('usuarios:assign-roles')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = parseBody(z.object({ lineaIds: z.array(z.coerce.number().int().positive()).max(50) }), request.body);
    return replaceLineasUsuario(params.id, body.lineaIds);
  });

  app.get('/roles', { preHandler: [app.authenticate] }, async () => listRoles());

  app.post('/roles', { preHandler: [app.authenticate, requirePermission('roles:create')] }, async (request) => {
    const body = parseBody(roleSchema, request.body);
    return createRole(body);
  });

  app.put('/roles/:id', { preHandler: [app.authenticate, requirePermission('roles:update')] }, async (request) => {
    const body = parseBody(roleSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await assertGestionSuperAdmin((request.user as JwtUserPayload | undefined)?.permissions, { roleId: params.id });
    return updateRole(params.id, body);
  });

  app.get('/roles/:id/permisos', { preHandler: [app.authenticate] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return getRolePermissions(params.id);
  });

  app.put('/roles/:id/permisos', { preHandler: [app.authenticate, requirePermission('roles:assign-permissions')] }, async (request) => {
    const body = parseBody(permissionIdsSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await assertGestionSuperAdmin((request.user as JwtUserPayload | undefined)?.permissions, { roleId: params.id, permissionIds: body.permissionIds.map(Number) });
    return replaceRolePermissions(params.id, body.permissionIds);
  });

  app.get('/permisos', { preHandler: [app.authenticate] }, async () => listPermissions());

  app.get('/catalogo/tipos-identificacion', { preHandler: [app.authenticate] }, async () =>
    listIdentificationTypes()
  );

  app.post('/permisos', { preHandler: [app.authenticate, requirePermission('permisos:create')] }, async (request) => {
    const body = parseBody(permissionSchema, request.body);
    return createPermission(body);
  });

  app.put('/permisos/:id', { preHandler: [app.authenticate, requirePermission('permisos:update')] }, async (request) => {
    const body = parseBody(permissionSchema, request.body);
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return updatePermission(params.id, body);
  });

  app.get('/catalogo/modulos', { preHandler: [app.authenticate] }, async () =>
    listSecurityCatalogTree()
  );

  app.get('/catalogo/mis-modulos', { preHandler: [app.authenticate] }, async (request) => {
    const user = request.user as JwtUserPayload;
    return listUserModuleAccessTree(Number(user.sub));
  });

  app.post('/modulos', { preHandler: [app.authenticate, requirePermission('modulos:create')] }, async (request) => {
    const body = parseBody(moduleSchema, request.body);
    return createModule(body);
  });

  app.post('/submodulos', { preHandler: [app.authenticate, requirePermission('submodulos:create')] }, async (request) => {
    const body = parseBody(submoduleSchema, request.body);
    return createSubmodule(body);
  });
}
