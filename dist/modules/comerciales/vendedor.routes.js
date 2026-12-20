import { esVendedor } from '../../types/auth.js';
import { creditosDeVendedor } from './usuarios-vendedor.js';
/** Seller's own screen. The seller always comes from the logged-in user, never from the request. */
export async function vendedorRoutes(app) {
    app.get('/creditos', {
        preHandler: [app.authenticate, async (request, reply) => {
                if (!esVendedor(request.user))
                    return reply.code(403).send({ message: 'Esta sección es solo para vendedores' });
            }]
    }, async (request) => creditosDeVendedor(Number(request.user.sub)));
}
