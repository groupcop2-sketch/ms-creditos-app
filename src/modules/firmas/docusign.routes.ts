import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/env.js';
import type { JwtUserPayload } from '../../types/auth.js';
import { assertAprobacionEmpresa } from '../creditos/visacion.js';
import { requirePermisoEtapa } from '../creditos/permisos-etapa.js';
import {
  crearSobreCredito,
  getCombinedSignedPdf,
  getDocumentoPdf,
  getSobreDetalle,
  sincronizarZapSign,
  listarSobres,
  procesarZapSignWebhook,
  cambiarEstadoSobre,
  cuentaZapSign,
  NOMBRE_TIPO,
  documentosParaFirma,
  vistaPreviaDocumento,
  type DocuSignEstado,
  type TipoDocumentoSobre
} from './docusign.service.js';

function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user as JwtUserPayload | undefined;
    if (!user?.permissions?.includes(permission)) {
      return reply.code(403).send({ message: 'No tienes permisos para realizar esta acción' });
    }
  };
}

const crearSobreSchema = z.object({
  creditoId: z.coerce.number().int().positive(),
  firmanteNombre: z.string().trim().min(2),
  firmanteCorreo: z.string().trim().email(),
  firmanteTelefono: z.string().trim().nullable().optional(),
  firmanteIdentificacion: z.string().trim().nullable().optional(),
  asunto: z.string().trim().optional(),
  mensaje: z.string().trim().optional(),
  documentosTipos: z.array(z.enum(Object.keys(NOMBRE_TIPO) as [TipoDocumentoSobre, ...TipoDocumentoSobre[]])).optional()
});

const transitionSchema = z.object({
  nuevoEstado: z.enum(['DRAFT', 'SENT', 'DELIVERED', 'COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED']),
  accion: z.string().optional(),
  actor: z.string().optional(),
  motivo: z.string().optional(),
  payload: z.record(z.string(), z.unknown()).optional()
});

export async function docusignRoutes(app: FastifyInstance) {
  // ZapSign webhook. Configure it in ZapSign with the header Authorization: Bearer <ZAPSIGN_WEBHOOK_SECRET>.
  app.post('/webhooks', async (request, reply) => {
    const secreto = env.ZAPSIGN_WEBHOOK_SECRET;
    // ZapSign's webhook form may not allow custom headers, so the secret can also come as ?clave= in the URL.
    const recibido = request.headers.authorization ?? request.headers['x-zapsign-secret'] ?? (request.query as { clave?: string } | undefined)?.clave;
    if (secreto && recibido !== `Bearer ${secreto}` && recibido !== secreto) {
      return reply.code(401).send({ message: 'Webhook de ZapSign no autorizado' });
    }
    const payload = z.record(z.string(), z.unknown()).parse(request.body ?? {});
    return { received: true, resultado: await procesarZapSignWebhook(payload) };
  });

  // Account of the default financiera (or the env token): what a credit without its own financiera would use.
  app.get('/config', async () => { const cuenta = await cuentaZapSign(); return {
    proveedor: 'ZAPSIGN',
    simulationMode: !cuenta,
    sandbox: Boolean(cuenta?.url.includes('sandbox')),
    authServer: cuenta?.url ?? null,
    basePath: cuenta?.url ?? null,
    webhookConfigured: Boolean(env.ZAPSIGN_WEBHOOK_SECRET),
    documentosSoportados: Object.keys(NOMBRE_TIPO),
    estadosMaquina: ['DRAFT', 'SENT', 'DELIVERED', 'COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED']
  }; });

  // List all envelopes (with filters)
  app.get(
    '/envelopes',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request) => {
      const query = z.object({
        creditoId: z.coerce.number().int().positive().optional(),
        estado: z.string().optional()
      }).parse(request.query);

      return listarSobres(query);
    }
  );

  // Get Envelope Detail with documents and State Machine event log
  app.get(
    '/envelopes/:envelopeId',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request) => {
      const params = z.object({ envelopeId: z.string() }).parse(request.params);
      await sincronizarZapSign(params.envelopeId);
      return getSobreDetalle(params.envelopeId);
    }
  );

  // Which documents the credit can send to signature, and which its product requires
  app.get(
    '/creditos/:creditoId/documentos',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request) => documentosParaFirma(z.object({ creditoId: z.coerce.number().int().positive() }).parse(request.params).creditoId)
  );

  // Preview of a document exactly as the client would receive it; nothing is sent or saved
  app.get(
    '/creditos/:creditoId/vista-previa',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request, reply) => {
      const { creditoId } = z.object({ creditoId: z.coerce.number().int().positive() }).parse(request.params);
      const { documento } = z.object({ documento: z.string().min(1).max(200) }).parse(request.query);
      const pdf = await vistaPreviaDocumento(creditoId, documento);
      return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${pdf.nombre}"`).send(pdf.contenido);
    }
  );

  // Create & Send new Envelope for a credit (Pagaré + Contrato)
  app.post(
    '/envelopes',
    { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-visacion')] },
    async (request) => {
      const body = crearSobreSchema.parse(request.body);
      await assertAprobacionEmpresa(body.creditoId, 'enviar documentos a firma del cliente');
      const user = request.user as JwtUserPayload | undefined;
      return crearSobreCredito({
        ...body,
        usuarioId: user?.sub ? Number(user.sub) : null
      });
    }
  );

  // Manual or Simulated State Machine Transition
  app.post(
    '/envelopes/:envelopeId/transition',
    { preHandler: [app.authenticate, requirePermission('creditos:create')] },
    async (request) => {
      const params = z.object({ envelopeId: z.string() }).parse(request.params);
      const body = transitionSchema.parse(request.body);
      const user = request.user as JwtUserPayload | undefined;

      return cambiarEstadoSobre({
        envelopeId: params.envelopeId,
        nuevoEstado: body.nuevoEstado as DocuSignEstado,
        accion: body.accion || `CAMBIO_ESTADO_${body.nuevoEstado}`,
        actor: body.actor || user?.username || 'USUARIO_PORTAL',
        motivo: body.motivo,
        payload: body.payload
      });
    }
  );

  // Simulation Action Helper (Convenient UI triggers)
  app.post(
    '/envelopes/:envelopeId/simulate-action',
    { preHandler: [app.authenticate, requirePermission('creditos:create')] },
    async (request) => {
      const params = z.object({ envelopeId: z.string() }).parse(request.params);
      const body = z.object({
        action: z.enum(['OPEN', 'SIGN', 'DECLINE', 'VOID']),
        motivo: z.string().optional()
      }).parse(request.body);

      const actionMap: Record<string, { estado: DocuSignEstado; accion: string; actor: string }> = {
        OPEN: { estado: 'DELIVERED', accion: 'SIMULAR_APERTURA_CLIENTE', actor: 'SIMULADOR_CLIENTE' },
        SIGN: { estado: 'COMPLETED', accion: 'SIMULAR_FIRMA_CLIENTE', actor: 'SIMULADOR_CLIENTE' },
        DECLINE: { estado: 'DECLINED', accion: 'SIMULAR_RECHAZO_CLIENTE', actor: 'SIMULADOR_CLIENTE' },
        VOID: { estado: 'VOIDED', accion: 'SIMULAR_ANULACION_ADMIN', actor: 'ADMINISTRADOR' }
      };

      const target = actionMap[body.action];
      return cambiarEstadoSobre({
        envelopeId: params.envelopeId,
        nuevoEstado: target.estado,
        accion: target.accion,
        actor: target.actor,
        motivo: body.motivo || (body.action === 'DECLINE' ? 'Rechazado por desacuerdo en condiciones' : undefined)
      });
    }
  );

  // View individual document PDF
  app.get(
    '/envelopes/:envelopeId/docs/:docId/pdf',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request, reply) => {
      const params = z.object({
        envelopeId: z.string(),
        docId: z.coerce.number().int().positive()
      }).parse(request.params);

      const file = await getDocumentoPdf(params.envelopeId, params.docId);
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', `inline; filename="${file.fileName}"`)
        .send(file.content);
    }
  );

  // Download combined signed PDF
  app.get(
    '/envelopes/:envelopeId/combined-pdf',
    { preHandler: [app.authenticate, requirePermission('creditos:read')] },
    async (request, reply) => {
      const params = z.object({ envelopeId: z.string() }).parse(request.params);
      const file = await getCombinedSignedPdf(params.envelopeId);
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Disposition', `attachment; filename="${file.fileName}"`)
        .send(file.content);
    }
  );
}
