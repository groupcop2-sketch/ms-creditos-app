/**
 * Every route registered after this call needs a staff session, and the ones that write also need `permisoEscritura`.
 * `publicas`: paths (relative to the plugin prefix) that stay open.
 */
export function protegerRutas(app, permisoEscritura, publicas = []) {
    app.addHook('onRoute', (route) => {
        const relativa = route.url.slice((route.prefix ?? '').length);
        if (publicas.includes(relativa))
            return;
        const escribe = [route.method].flat().some((m) => !['GET', 'HEAD', 'OPTIONS'].includes(m));
        const puede = async (request, reply) => {
            if (!request.user?.permissions?.includes(permisoEscritura)) {
                return reply.code(403).send({ message: 'Tu rol no tiene permiso para hacer este cambio' });
            }
        };
        const previos = route.preHandler ? [route.preHandler].flat() : [];
        route.preHandler = [app.authenticate, ...(escribe ? [puede] : []), ...previos];
    });
}
