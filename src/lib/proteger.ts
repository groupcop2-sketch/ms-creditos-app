import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import type { JwtUserPayload } from '../types/auth.js';

/**
 * Every route registered after this call needs a staff session, and the ones that write also need `permisoEscritura`.
 * `publicas`: paths (relative to the plugin prefix) that stay open.
 */
export function protegerRutas(app: FastifyInstance, permisoEscritura: string, publicas: string[] = []) {
  app.addHook('onRoute', (route: RouteOptions) => {
    const relativa = route.url.slice(((route as RouteOptions & { prefix?: string }).prefix ?? '').length);
    if (publicas.includes(relativa)) return;
    const escribe = [route.method].flat().some((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m));
    const puede = async (request: FastifyRequest, reply: FastifyReply) => {
      if (!(request.user as JwtUserPayload | undefined)?.permissions?.includes(permisoEscritura)) {
        return reply.code(403).send({ message: 'Tu rol no tiene permiso para hacer este cambio' });
      }
    };
    const previos = route.preHandler ? [route.preHandler].flat() : [];
    route.preHandler = [app.authenticate, ...(escribe ? [puede] : []), ...previos];
  });
}
