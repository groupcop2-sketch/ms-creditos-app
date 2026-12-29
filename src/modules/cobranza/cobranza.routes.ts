import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { JwtUserPayload } from '../../types/auth.js';
import { lineasDeRequest, recursoEnLineas } from '../lineas-negocio/lineas-negocio.js';
import { requirePermission } from '../productos-creditos/productos-creditos.routes.js';
import { permisoMenu } from '../security/menu.js';
import { SecurityError } from '../security/security.service.js';
import { avisosPendientes, cartaPrejuridicaPdf, ejecutarAvisos, enviarAvisoManual, marcarJuridico, quitarJuridico } from './cobranza.avisos.js';
import { getConfigCobranza, guardarConfigCobranza } from './cobranza.config.js';
import { agendaPromesas, CANALES, carteraVencida, fichaCobranza, registrarGestion, RESULTADOS } from './cobranza.service.js';

const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD');
const gestion = z.object({
  canal: z.enum(CANALES),
  resultado: z.enum(RESULTADOS),
  observacion: z.string().trim().min(5, 'Escribe qué pasó en la gestión').max(2000),
  proximoContacto: fecha.nullish(),
  promesa: z.object({ fecha, valor: z.coerce.number().positive().max(10_000_000_000) }).nullish()
});

const usuario = (request: FastifyRequest) => { const sub = (request.user as JwtUserPayload | undefined)?.sub; return sub ? Number(sub) : null; };
const idParam = z.object({ id: z.coerce.number().int().positive() });
const motivo = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo').max(1000) });

async function creditoPermitido(request: FastifyRequest, creditoId: number) {
  const lineas = await lineasDeRequest(request);
  if (lineas && !(await recursoEnLineas('credito', creditoId, lineas))) throw new SecurityError('El crédito no es de tus líneas de negocio', 403);
}

/** Collections: past-due portfolio, each credit's actions and payment promises. Access with the "Cobranza" menu permission. */
export async function cobranzaRoutes(app: FastifyInstance) {
  const puede = { preHandler: [app.authenticate, requirePermission(permisoMenu('cobranza'))] };

  app.get('/cartera', puede, async (request) => carteraVencida(await lineasDeRequest(request)));

  app.get('/promesas', puede, async (request) => agendaPromesas(await lineasDeRequest(request)));

  app.get('/creditos/:id', puede, async (request) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await creditoPermitido(request, id);
    return fichaCobranza(id);
  });

  app.post('/creditos/:id/gestiones', puede, async (request) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await creditoPermitido(request, id);
    const body = gestion.parse(request.body);
    return registrarGestion(id, { ...body, usuarioId: usuario(request) });
  });

  app.get('/config', puede, async () => getConfigCobranza());
  app.put('/config', puede, async (request) => guardarConfigCobranza(request.body, usuario(request)));

  // What today's run would send (the rules that are off show too, marked), and the manual run of the ones that are on.
  app.get('/avisos/pendientes', puede, async () => avisosPendientes());
  app.post('/avisos/ejecutar', puede, async (request) => ejecutarAvisos(usuario(request)));

  app.get('/creditos/:id/carta-prejuridica', puede, async (request, reply) => {
    const { id } = idParam.parse(request.params);
    await creditoPermitido(request, id);
    const f = await fichaCobranza(id);
    return reply.type('application/pdf').header('Content-Disposition', `inline; filename="cobro-prejuridico_${f.consecutivo.replace(/[^\w-]/g, '')}.pdf"`).send(await cartaPrejuridicaPdf(f));
  });

  app.post('/creditos/:id/carta-prejuridica', puede, async (request) => {
    const { id } = idParam.parse(request.params);
    await creditoPermitido(request, id);
    return enviarAvisoManual(id, 'CARTA_PREJURIDICA', usuario(request));
  });

  app.post('/creditos/:id/aviso-centrales', puede, async (request) => {
    const { id } = idParam.parse(request.params);
    await creditoPermitido(request, id);
    return enviarAvisoManual(id, 'AVISO_CENTRALES', usuario(request));
  });

  app.post('/creditos/:id/juridico', puede, async (request) => {
    const { id } = idParam.parse(request.params);
    await creditoPermitido(request, id);
    return marcarJuridico(id, motivo.parse(request.body).motivo, usuario(request));
  });

  app.delete('/creditos/:id/juridico', puede, async (request) => {
    const { id } = idParam.parse(request.params);
    await creditoPermitido(request, id);
    return quitarJuridico(id, motivo.parse(request.body).motivo, usuario(request));
  });
}
