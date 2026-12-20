import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { esVendedor, type JwtUserPayload } from '../../types/auth.js';
import { creditosDeVendedor } from './usuarios-vendedor.js';

/** Seller's own screen. The seller always comes from the logged-in user, never from the request. */
export async function vendedorRoutes(app: FastifyInstance) {
  app.get('/creditos', {
    preHandler: [app.authenticate, async (request: FastifyRequest, reply: FastifyReply) => {
      if (!esVendedor(request.user as JwtUserPayload)) return reply.code(403).send({ message: 'Esta sección es solo para vendedores' });
    }]
  }, async (request) => creditosDeVendedor(Number((request.user as JwtUserPayload).sub)));
}
