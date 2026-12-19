import jwt from '@fastify/jwt';
import { env } from '../config/env.js';
export async function registerAuthPlugin(app) {
    await app.register(jwt, {
        secret: env.JWT_SECRET,
        sign: {
            expiresIn: env.JWT_EXPIRES_IN
        }
    });
    app.decorate('authenticate', async (request, reply) => {
        try {
            await request.jwtVerify();
        }
        catch {
            return reply.code(401).send({ message: 'No autorizado' });
        }
        // Client-portal tokens, payroll-company and seller logins are signed with the same key: keep them out of the admin API.
        const user = request.user;
        if (user.portal)
            return reply.code(401).send({ message: 'No autorizado' });
        if (user.empresaId && !request.routeOptions.url?.startsWith('/api/v1/empresa-pagos/')) {
            return reply.code(403).send({ message: 'Tu usuario solo tiene acceso al reporte de pagos de tu empresa' });
        }
        if (user.comercialId && !request.routeOptions.url?.startsWith('/api/v1/vendedor/')) {
            return reply.code(403).send({ message: 'Tu usuario solo tiene acceso al estado de tus créditos' });
        }
    });
}
