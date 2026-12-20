import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { JwtUserPayload } from '../../types/auth.js';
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
}
