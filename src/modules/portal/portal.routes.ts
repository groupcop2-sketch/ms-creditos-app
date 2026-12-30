import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SecurityError } from '../security/security.service.js';
import {
  changePortalPassword,
  confirmPortalEmail,
  completePortalLaborProfile,
  crearSolicitudPortalCredito,
  listSoportesPortal,
  listCuotasPortal,
  planPagosPortalPdf,
  responderPropuestaPortal,
  subirSoportePortal,
  getPortalClientById,
  listPortalCatalogs,
  listPortalCreditos,
  listPortalProductosCredito,
  loginPortalClient,
  requestPortalPasswordReset,
  registerPortalClient,
  resetPortalPassword,
  simularPortalCredito,
  simularPortalCreditoPublico
} from './portal.service.js';
import {
  autorizacionVigente, crearSolicitudDatos, listSolicitudesDatosCliente, politicaDatos, registrarAutorizacion, TIPOS_SOLICITUD
} from '../datos-personales/datos-personales.service.js';

// Vercel sets x-forwarded-for to the caller's IP; locally it falls back to the socket address.
const contexto = (request: FastifyRequest) => ({
  ip: String(request.headers['x-forwarded-for'] ?? request.ip).split(',')[0].trim(),
  userAgent: request.headers['user-agent'] ?? null
});

const registerSchema = z.object({
  identificacion: z.string().trim().min(4),
  primerNombre: z.string().trim().min(1),
  segundoNombre: z.string().trim().nullable().optional(),
  primerApellido: z.string().trim().nullable().optional(),
  segundoApellido: z.string().trim().nullable().optional(),
  correo: z.string().trim().email(),
  telefono: z.string().trim().nullable().optional(),
  password: z.string().min(8),
  idTipoIdentificacion: z.coerce.number().int().positive().nullable().optional(),
  codigoEmpresa: z.string().trim().nullable().optional(),
  cargo: z.string().trim().nullable().optional(),
  idTipoContrato: z.coerce.number().int().positive().nullable().optional(),
  fechaIngreso: z.string().trim().nullable().optional(),
  salario: z.coerce.number().positive().nullable().optional(),
  neto: z.coerce.number().nonnegative().nullable().optional(),
  tieneEmbargos: z.boolean().nullable().optional(),
  /** Data-treatment authorization ticked in the sign-up form; recorded as evidence. */
  autorizaTratamiento: z.boolean().optional()
});

const laborProfileSchema = z.object({
  codigoEmpresa: z.string().trim().min(1),
  cargo: z.string().trim().min(1),
  idTipoContrato: z.coerce.number().int().positive(),
  fechaIngreso: z.string().trim().min(1),
  salario: z.coerce.number().positive(),
  neto: z.coerce.number().nonnegative(),
  tieneEmbargos: z.boolean()
});

const loginSchema = z.object({
  identificacion: z.string().trim().min(1),
  password: z.string().min(1)
});

const forgotPasswordSchema = z.object({
  correo: z.string().trim().email()
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(20),
  password: z.string().min(8)
});

const confirmEmailSchema = z.object({
  token: z.string().trim().min(20)
});

const creditoPortalSchema = z.object({
  idProductoCredito: z.coerce.number().int().positive(),
  montoSolicitado: z.coerce.number().positive(),
  plazo: z.coerce.number().int().positive(),
  codigoVendedor: z.string().trim().nullable().optional()
});

const solicitudPortalSchema = creditoPortalSchema.extend({
  modalidad: z.enum(['EFECTIVO', 'COMPRA_CARTERA', 'MIXTO']).default('EFECTIVO'),
  comprasCartera: z
    .array(
      z.object({
        entidad: z.string().trim().min(2).max(160),
        valor: z.coerce.number().positive(),
        archivo: z.object({ nombre: z.string().min(1).max(240), mimeType: z.string().min(3).max(120), base64: z.string().min(10) })
      })
    )
    .max(5)
    .default([]),
  // Optional here: a request without it keeps the document as missing and Validación documental cannot close.
  certificadoBancario: z.object({ nombre: z.string().min(1).max(240), mimeType: z.string().min(3).max(120), base64: z.string().min(10) }).nullish()
});

const simulacionPublicaSchema = z.object({
  idProductoCredito: z.coerce.number().int().positive(),
  montoSolicitado: z.coerce.number().positive(),
  plazo: z.coerce.number().int().positive(),
  tasa: z.coerce.number().nonnegative().nullable().optional()
});

type PortalJwtPayload = {
  portal: true;
  clienteId: number;
};

async function authenticatePortal(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
    const user = request.user as unknown as PortalJwtPayload | undefined;
    if (!user?.portal || !user.clienteId) {
      return reply.code(401).send({ message: 'No autorizado' });
    }
  } catch {
    return reply.code(401).send({ message: 'No autorizado' });
  }
}

export async function portalRoutes(app: FastifyInstance) {
  app.get('/catalogos', async () => listPortalCatalogs());

  app.post('/registro', async (request) => {
    const { autorizaTratamiento, ...body } = registerSchema.parse(request.body);
    const response = await registerPortalClient(body);
    if (autorizaTratamiento) await registrarAutorizacion(response.cliente, 'REGISTRO', contexto(request));
    const token = app.jwt.sign({ portal: true, clienteId: response.cliente.id } as never);
    return {
      token,
      cliente: response.cliente,
      confirmationToken: response.confirmationToken
    };
  });

  app.post('/login', async (request) => {
    const body = loginSchema.parse(request.body);
    const cliente = await loginPortalClient(body);
    const token = app.jwt.sign({ portal: true, clienteId: cliente.id } as never);
    return { token, cliente };
  });

  app.post('/forgot-password', async (request) => {
    const body = forgotPasswordSchema.parse(request.body);
    return requestPortalPasswordReset(body);
  });

  app.post('/reset-password', async (request) => {
    const body = resetPasswordSchema.parse(request.body);
    return resetPortalPassword(body);
  });

  app.post('/confirm-email', async (request) => {
    const body = confirmEmailSchema.parse(request.body);
    return confirmPortalEmail(body);
  });

  app.get('/politica-datos', async () => politicaDatos());

  app.get('/autorizacion-datos', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    return autorizacionVigente(user.clienteId);
  });

  app.post('/autorizacion-datos', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    z.object({ acepta: z.literal(true) }).parse(request.body);
    await registrarAutorizacion(await getPortalClientById(user.clienteId), 'PORTAL', contexto(request));
    return autorizacionVigente(user.clienteId);
  });

  app.get('/solicitudes-datos', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    return listSolicitudesDatosCliente(user.clienteId);
  });

  app.post('/solicitudes-datos', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const body = z.object({ tipo: z.enum(TIPOS_SOLICITUD), detalle: z.string().trim().min(10).max(3000) }).parse(request.body);
    return crearSolicitudDatos(await getPortalClientById(user.clienteId), body);
  });

  app.get('/me', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    return getPortalClientById(user.clienteId);
  });

  app.post('/cambiar-password', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const body = z.object({ actual: z.string().min(1), nueva: z.string().min(8, 'La nueva contraseña debe tener mínimo 8 caracteres') }).parse(request.body);
    return changePortalPassword(user.clienteId, body.actual, body.nueva);
  });

  app.put('/perfil-laboral', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const body = laborProfileSchema.parse(request.body);
    return completePortalLaborProfile(user.clienteId, body);
  });

  /** Simulación pública (landing / onboarding): incluye plan de amortización */
  app.post('/simulacion', async (request) => {
    const body = simulacionPublicaSchema.parse(request.body);
    return simularPortalCreditoPublico(body);
  });

  app.get('/productos', async () => {
    return listPortalProductosCredito();
  });

  app.get('/creditos', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    return listPortalCreditos(user.clienteId);
  });

  app.post('/creditos/:id/propuestas/:propuestaId/respuesta', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const params = z.object({ id: z.coerce.number().int().positive(), propuestaId: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({ acepta: z.boolean(), comentario: z.string().max(1000).nullable().optional() }).parse(request.body);
    return responderPropuestaPortal(user.clienteId, params.id, params.propuestaId, body.acepta, body.comentario ?? null);
  });

  app.get('/creditos/:id/cuotas', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listCuotasPortal(user.clienteId, params.id);
  });

  app.get('/creditos/:id/plan-pagos', { preHandler: [authenticatePortal] }, async (request, reply) => {
    const user = request.user as unknown as PortalJwtPayload;
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await planPagosPortalPdf(user.clienteId, params.id);
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="${file.nombreArchivo}"`).send(file.pdf);
  });

  app.get('/creditos/:id/soportes', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listSoportesPortal(user.clienteId, params.id);
  });

  app.post('/creditos/:id/soportes', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      tipo: z.enum(['CEDULA_FRENTE', 'CEDULA_REVERSO', 'FOTO_ROSTRO', 'CERTIFICADO_COMPRA_CARTERA', 'CERTIFICADO_BANCARIO', 'VOLANTE_PAGO']),
      idCompraCartera: z.coerce.number().int().positive().nullish(),
      archivo: z.object({ nombre: z.string().min(1).max(240), mimeType: z.string().min(3).max(120), base64: z.string().min(10) })
    }).parse(request.body);
    return subirSoportePortal(user.clienteId, params.id, body);
  });

  app.post('/simular', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const cliente = await getPortalClientById(user.clienteId);
    if (!cliente.perfilCompleto) return replyProfileRequired();
    const body = creditoPortalSchema.parse(request.body);
    return simularPortalCredito(user.clienteId, body);
  });

  app.post('/solicitudes', { preHandler: [authenticatePortal] }, async (request) => {
    const user = request.user as unknown as PortalJwtPayload;
    const cliente = await getPortalClientById(user.clienteId);
    if (!cliente.perfilCompleto) return replyProfileRequired();
    const { aceptaTratamientoDatos, ...body } = solicitudPortalSchema.extend({ aceptaTratamientoDatos: z.boolean().optional() }).parse(request.body);
    // No credit request without a recorded data-treatment authorization (Ley 1581, art. 9).
    if (!(await autorizacionVigente(user.clienteId)).vigente) {
      if (!aceptaTratamientoDatos) throw new SecurityError('Debes autorizar el tratamiento de tus datos personales para enviar la solicitud', 409);
      await registrarAutorizacion(cliente, 'SOLICITUD', contexto(request));
    }
    return crearSolicitudPortalCredito(user.clienteId, body);
  });
}

function replyProfileRequired() {
  throw new SecurityError('Completa tu informacion laboral antes de continuar', 409);
}
