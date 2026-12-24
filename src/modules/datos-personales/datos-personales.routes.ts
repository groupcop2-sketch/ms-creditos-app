import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { JwtUserPayload } from '../../types/auth.js';
import { requirePermission } from '../productos-creditos/productos-creditos.routes.js';
import { permisoMenu } from '../security/menu.js';
import { listSolicitudesDatos, responderSolicitudDatos } from './datos-personales.service.js';

/** Admin inbox for data-subject requests (Ley 1581); access with the "Datos personales" menu permission. */
export async function datosPersonalesRoutes(app: FastifyInstance) {
  const puede = { preHandler: [app.authenticate, requirePermission(permisoMenu('datos-personales'))] };

  app.get('/solicitudes', puede, async () => listSolicitudesDatos());

  app.post('/solicitudes/:id/respuesta', puede, async (request) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const { respuesta } = z.object({ respuesta: z.string().trim().min(10).max(5000) }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return responderSolicitudDatos(id, respuesta, user?.sub ? Number(user.sub) : null);
  });
}
