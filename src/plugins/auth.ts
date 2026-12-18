import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import jwt from '@fastify/jwt';
import { env } from '../config/env.js';

export async function registerAuthPlugin(app: FastifyInstance) {
  await app.register(jwt, {
    secret: env.JWT_SECRET,
    sign: {
      expiresIn: env.JWT_EXPIRES_IN
    }
  });

  app.decorate('authenticate', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.code(401).send({ message: 'No autorizado' });
    }
    // Client-portal tokens and payroll-company logins are signed with the same key: keep both out of the admin API.
    const user = request.user as { portal?: boolean; empresaId?: number };
    if (user.portal) return reply.code(401).send({ message: 'No autorizado' });
    if (user.empresaId && !request.routeOptions.url?.startsWith('/api/v1/empresa-pagos/')) {
      return reply.code(403).send({ message: 'Tu usuario solo tiene acceso al reporte de pagos de tu empresa' });
    }
  });
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
