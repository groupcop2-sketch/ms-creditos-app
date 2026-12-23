import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import jwt from '@fastify/jwt';
import { env } from '../config/env.js';
import { esVendedor, type JwtUserPayload } from '../types/auth.js';

/** What a seller reaches besides /vendedor: their profile and, when their role has it in the menu, the simulator. */
const rutaDeVendedor = (url = '', permisos: string[] = []) => url.startsWith('/api/v1/vendedor/') || url === '/api/v1/security/auth/me'
  || (permisos.includes('menu:simulacion') && (url === '/api/v1/creditos/simular' || url.startsWith('/api/v1/creditos/simulacion/')));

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
    // Client-portal tokens, payroll-company and seller logins are signed with the same key: keep them out of the admin API.
    const user = request.user as JwtUserPayload & { portal?: boolean };
    if (user.portal) return reply.code(401).send({ message: 'No autorizado' });
    // Every internal login, payroll company and seller included, must be able to replace its temporary password.
    if (request.routeOptions.url === '/api/v1/security/auth/cambiar-contrasena') return;
    if (user.empresaId && !request.routeOptions.url?.startsWith('/api/v1/empresa-pagos/')) {
      return reply.code(403).send({ message: 'Tu usuario solo tiene acceso al reporte de pagos de tu empresa' });
    }
    if (esVendedor(user) && !rutaDeVendedor(request.routeOptions.url, user.permissions)) {
      return reply.code(403).send({ message: 'Tu usuario solo tiene acceso al estado de tus créditos' });
    }
  });
}

declare module 'fastify' {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
