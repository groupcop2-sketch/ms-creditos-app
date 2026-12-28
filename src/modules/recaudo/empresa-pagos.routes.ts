import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { JwtUserPayload } from '../../types/auth.js';
import { cartaDeEmpresa, cartasPendientesEmpresa, MOTIVOS_RECHAZO_EMPRESA, rechazarCreditoEmpresa, subirCartaFirmadaEmpresa, type MotivoRechazoEmpresa } from '../creditos/visacion.js';
import { enviarReporte, getPeriodoEmpresa, leerArchivoEmpresa, NOVEDADES } from './reportes-empresa.js';

const periodo = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Periodo AAAA-MM');
const lineaId = z.coerce.number().int().positive().nullish();

/** Portal of the payroll company. The company always comes from the token, never from the request. */
export async function empresaPagosRoutes(app: FastifyInstance) {
  const usuario = (request: FastifyRequest) => request.user as JwtUserPayload & { empresaId: number };
  const soloEmpresa = {
    preHandler: [app.authenticate, async (request: FastifyRequest, reply: FastifyReply) => {
      if (!usuario(request).empresaId) return reply.code(403).send({ message: 'Esta sección es solo para usuarios de una empresa' });
    }]
  };

  app.get('/periodos/:periodo', soloEmpresa, async (req) =>
    getPeriodoEmpresa(usuario(req).empresaId, z.object({ periodo }).parse(req.params).periodo, z.object({ lineaId }).parse(req.query).lineaId));

  app.post('/leer-archivo', soloEmpresa, async (req) => {
    const b = z.object({ periodo, lineaId, texto: z.string().min(1, 'El archivo está vacío').max(2_000_000) }).parse(req.body);
    return leerArchivoEmpresa(usuario(req).empresaId, b.periodo, b.texto, b.lineaId);
  });

  app.post('/reportes', soloEmpresa, async (req) => {
    const b = z.object({
      periodo, lineaId,
      fechaGiro: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD'),
      observacion: z.string().trim().max(1000).nullish(),
      pagos: z.array(z.object({
        idCredito: z.number().int().positive(),
        valor: z.number().min(0).max(1e10),
        novedad: z.string().refine((v) => v === '' || v in NOVEDADES, 'Novedad no válida').default('')
      })).min(1).max(5000)
    }).parse(req.body);
    return enviarReporte(usuario(req).empresaId, { ...b, usuarioId: Number(usuario(req).sub) });
  });

  app.get('/cartas-aprobacion', soloEmpresa, async (req) => cartasPendientesEmpresa(usuario(req).empresaId));

  app.get('/cartas-aprobacion/motivos-rechazo', soloEmpresa, async () =>
    Object.entries(MOTIVOS_RECHAZO_EMPRESA).map(([codigo, texto]) => ({ codigo, texto })));

  app.post('/cartas-aprobacion/:creditoId/rechazo', soloEmpresa, async (req) => {
    const { creditoId } = z.object({ creditoId: z.coerce.number().int().positive() }).parse(req.params);
    const b = z.object({
      motivo: z.enum(Object.keys(MOTIVOS_RECHAZO_EMPRESA) as [MotivoRechazoEmpresa, ...MotivoRechazoEmpresa[]]),
      justificacion: z.string().trim().min(10, 'Explica el motivo en al menos 10 caracteres').max(2000),
      rechazadoPor: z.string().trim().min(3, 'Escribe quién responde').max(200),
      cargo: z.string().trim().max(120).nullish()
    }).parse(req.body);
    return rechazarCreditoEmpresa(usuario(req).empresaId, creditoId, { ...b, usuarioId: Number(usuario(req).sub) });
  });

  app.get('/cartas-aprobacion/:id/pdf', soloEmpresa, async (req, reply) => {
    const carta = await cartaDeEmpresa(usuario(req).empresaId, z.object({ id: z.coerce.number().int().positive() }).parse(req.params).id);
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${encodeURIComponent(carta.nombre_archivo)}"`).send(carta.contenido_pdf);
  });

  app.post('/cartas-aprobacion/:creditoId/firmada', soloEmpresa, async (req) => {
    const { creditoId } = z.object({ creditoId: z.coerce.number().int().positive() }).parse(req.params);
    const b = z.object({
      aprobadoPor: z.string().trim().min(3, 'Escribe quién firma la aprobación').max(200),
      cargo: z.string().trim().max(120).nullish(),
      fechaAprobacion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD'),
      archivo: z.object({ nombre: z.string().min(1).max(240), mimeType: z.string().min(1).max(120), base64: z.string().min(1) })
    }).parse(req.body);
    return subirCartaFirmadaEmpresa(usuario(req).empresaId, creditoId, { ...b, usuarioId: Number(usuario(req).sub) });
  });
}
