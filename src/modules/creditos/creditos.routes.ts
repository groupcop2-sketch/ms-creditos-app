import { SecurityError } from '../security/security.service.js';
import { lineasDeRequest, lineasEfectivas, protegerPorLinea } from '../lineas-negocio/lineas-negocio.js';
import { getReporteCreditos } from './reporte-creditos.js';
import { catalogosSimulacion, contextoSimulacion } from './simulacion.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { JwtUserPayload } from '../../types/auth.js';
import { listCreditoEstudios, registrarEstudioCredito } from './estudio-credito.js';
import { getSoporteClienteArchivo, listSoportesCliente, revisarSoporteCliente } from './soportes-cliente.js';
import { anularDocumentoAdicional, getDocumentoAdicionalArchivo, listDocumentosAdicionales, subirDocumentoAdicional } from './documentos-adicionales.js';
import { ensurePermisosEtapa, requirePermisoEtapa } from './permisos-etapa.js';
import { TIPOS_CERTIFICADO } from './certificados.js';
import { listTraslados, MOTIVOS_TRASLADO, trasladarPagaduria } from './traslados.js';
import { planComprasCartera } from './compras-cartera-desembolso.js';
import { rechazarCredito } from './rechazo-credito.js';
import { guardarCuentaEgreso, listCuentasEgreso, siguienteNumeroEgreso } from './egresos.js';
import {
  enviarCartaVisacion, getAprobacionEmpresa, getAprobacionEmpresaArchivo, getDatosVisacion, getVisacionPdf, listVisaciones,
  previewCartaVisacion, registrarAprobacionEmpresa, requiereAprobacionEmpresa
} from './visacion.js';
import {
  createCredito,
  anularDesembolsoCredito,
  anularLiquidacionDefinitiva,
  causarCredito,
  causarCartera,
  listarCausaciones,
  decideCredito,
  asignarFondeoCredito,
  getCreditoDocumentoArchivo,
  getCreditoPagoSoporteArchivo,
  getCreditoExpediente,
  editarResumenCredito,
  getCertificadosCredito,
  getCondicionesCredito,
  simularPropuestaCredito,
  crearPropuestaCredito,
  anularPropuestaCredito,
  generarCertificadoCredito,
  listOpcionesFondeo,
  listCreditoDocumentos,
  listCreditoEtapas,
  listCreditos,
  listCreditosCatalogs,
  registrarDesembolso,
  registrarPagoCredito,
  registrarRecaudoMasivo,
  reversarPagoCredito,
  registrarEvaluacionCredito,
  registrarLiquidacionDefinitiva,
  simularCredito,
  uploadCreditoDocumento,
  uploadCreditoPagoSoporte,
  updateCreditoDocumento,
  updateCreditoEtapa,
  ensureEgresos,
  asignarAsesorCredito,
  recalcularMoraCartera
} from './creditos.service.js';
import { env } from '../../config/env.js';
import { ejecutarAvisos } from '../cobranza/cobranza.avisos.js';

const creditoSchema = z.object({
  idProductoCredito: z.coerce.number().int().positive(),
  idLibranzera: z.coerce.number().int().positive().nullable().optional(),
  idEmpresa: z.coerce.number().int().positive().nullable().optional(),
  idEmpleadoEmpresa: z.coerce.number().int().positive().nullable().optional(),
  idComercial: z.coerce.number().int().positive().nullable().optional(),
  identificacionCliente: z.string().trim().min(1),
  nombreCliente: z.string().trim().min(1),
  correoCliente: z.string().trim().nullable().optional(),
  telefonoCliente: z.string().trim().nullable().optional(),
  montoSolicitado: z.coerce.number().positive(),
  plazo: z.coerce.number().int().positive(),
  tasa: z.coerce.number().nonnegative().nullable().optional()
});

const simulacionSchema = z.object({
  idProductoCredito: z.coerce.number().int().positive(),
  idEmpleadoEmpresa: z.coerce.number().int().positive().nullable().optional(),
  montoSolicitado: z.coerce.number().positive().nullable().optional(),
  plazo: z.coerce.number().int().positive(),
  tasa: z.coerce.number().nonnegative().nullable().optional(),
  cuota: z.coerce.number().positive().max(1e12).nullable().optional(),
  idCalificacionFianza: z.coerce.number().int().positive().nullable().optional()
});

const etapaUpdateSchema = z.object({
  estado: z.enum(['EN_PROCESO', 'APROBADA', 'DEVUELTA', 'RECHAZADA']),
  observacion: z.string().trim().nullable().optional()
});

const documentoUpdateSchema = z.object({
  estado: z.enum(['PENDIENTE', 'CARGADO', 'APROBADO', 'RECHAZADO']),
  archivoUrl: z.string().trim().nullable().optional(),
  observacion: z.string().trim().nullable().optional()
});

const evaluacionSchema = z.object({
  observacion: z.string().trim().nullable().optional()
});

const liquidacionDefinitivaSchema = z.object({
  observacion: z.string().trim().nullable().optional()
});

const decisionSchema = z.object({
  decision: z.enum(['APROBADO', 'RECHAZADO', 'DEVUELTO']),
  montoAprobado: z.coerce.number().positive().nullable().optional(),
  plazoAprobado: z.coerce.number().int().positive().nullable().optional(),
  tasaAprobada: z.coerce.number().nonnegative().nullable().optional(),
  cuotaAprobada: z.coerce.number().positive().nullable().optional(),
  observacion: z.string().trim().nullable().optional()
});

const desembolsoSchema = z.object({
  valorDesembolso: z.coerce.number().positive(),
  fechaDesembolso: z.string().trim().min(1),
  fechaPrimeraCuota: z.string().trim().nullable().optional(),
  diaCorte: z.coerce.number().int().min(1).max(31).nullable().optional(),
  diaPagoOportuno: z.coerce.number().int().min(1).max(31).nullable().optional(),
  periodicidad: z.enum(['MENSUAL', 'QUINCENAL']).nullable().optional(),
  ajustarFinSemana: z.boolean().nullable().optional(),
  moraDespuesVencimiento: z.coerce.number().int().min(0).nullable().optional(),
  observacionCalendario: z.string().trim().nullable().optional(),
  idInversion: z.coerce.number().int().positive().nullable().optional(),
  valorFondeo: z.coerce.number().positive().nullable().optional(),
  bancoDestino: z.string().trim().nullable().optional(),
  tipoCuenta: z.string().trim().nullable().optional(),
  numeroCuenta: z.string().trim().nullable().optional(),
  referenciaPago: z.string().trim().nullable().optional(),
  numeroOrden: z.string().trim().nullable().optional(),
  comprobantePago: z.string().trim().nullable().optional(),
  idCuentaEgreso: z.coerce.number().int().positive().nullable().optional(),
  fechaConsignacion: z.string().trim().nullable().optional(),
  observacion: z.string().trim().nullable().optional(),
  compras: z.array(z.object({
    idCompraCartera: z.coerce.number().int().positive(),
    tipo: z.enum(['ENTIDAD', 'CRUCE']),
    banco: z.string().trim().max(120).nullable().optional(),
    tipoCuenta: z.string().trim().max(40).nullable().optional(),
    numeroCuenta: z.string().trim().max(60).nullable().optional(),
    idCreditoCruce: z.coerce.number().int().positive().nullable().optional()
  })).max(20).nullable().optional()
});

const cuentaEgresoSchema = z.object({
  banco: z.string().trim().min(2).max(180),
  tipoCuenta: z.enum(['AHORROS', 'CORRIENTE']),
  numeroCuenta: z.string().trim().regex(/^[0-9 -]{4,40}$/, 'Número de cuenta inválido'),
  titular: z.string().trim().max(200).nullable().optional(),
  activo: z.boolean().optional()
});

const fondeoSchema = z.object({
  idInversion: z.coerce.number().int().positive(),
  valorAsignado: z.coerce.number().positive(),
  observacion: z.string().trim().nullable().optional()
});

const pagoSchema = z.object({
  fechaPago: z.string().trim().min(1),
  valorPago: z.coerce.number().positive(),
  medioPago: z.string().trim().nullable().optional(),
  referenciaPago: z.string().trim().nullable().optional(),
  tipoRecaudo: z.enum(['NOMINA', 'MANUAL']).nullable().optional(),
  periodoNomina: z.string().trim().nullable().optional(),
  observacion: z.string().trim().nullable().optional()
});

const causacionSchema = z.object({
  fechaCorte: z.string().trim().min(1),
  observacion: z.string().trim().nullable().optional()
});

const anulacionOperacionSchema = z.object({
  observacion: z.string().trim().nullable().optional()
});

const reversoPagoSchema = z.object({
  observacion: z.string().trim().nullable().optional()
});

const recaudoMasivoSchema = z.object({
  fechaPago: z.string().trim().min(1),
  periodoNomina: z.string().trim().min(1),
  referenciaLote: z.string().trim().nullable().optional(),
  observacion: z.string().trim().nullable().optional(),
  pagos: z.array(z.object({
    creditoId: z.coerce.number().int().positive().nullable().optional(),
    consecutivo: z.string().trim().nullable().optional(),
    identificacionCliente: z.string().trim().nullable().optional(),
    valorPago: z.coerce.number().positive(),
    referenciaPago: z.string().trim().nullable().optional(),
    observacion: z.string().trim().nullable().optional()
  })).min(1)
});

function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user as JwtUserPayload | undefined;
    if (!user?.permissions?.includes(permission)) {
      return reply.code(403).send({ message: 'No tienes permisos para realizar esta accion' });
    }
  };
}

export async function creditosRoutes(app: FastifyInstance) {
  protegerPorLinea(app, {
    '': 'credito', liquidaciones: 'liquidacion', desembolsos: 'desembolso', pagos: 'pago', etapas: 'etapa', documentos: 'documento',
    'aprobaciones-empresa': 'aprobacionEmpresa', visaciones: 'visacion', 'documentos-adicionales': 'documentoAdicional', 'soportes-cliente': 'soporteCliente'
  });
  // await: Vercel congela la función tras responder; una transacción a medias deja la conexión del pooler tomada.
  await ensurePermisosEtapa().catch((err) => app.log.error(err, 'No se pudieron crear los permisos por etapa'));

  app.get('/catalogos', { preHandler: [app.authenticate] }, async () => listCreditosCatalogs());

  // Daily job: Vercel calls it (vercel.json > crons) with CRON_SECRET as the bearer token; no user session.
  app.get('/mora/actualizacion-diaria', async (request, reply) => {
    if (!env.CRON_SECRET || request.headers.authorization !== `Bearer ${env.CRON_SECRET}`) return reply.code(401).send({ message: 'No autorizado' });
    const resultado = await recalcularMoraCartera();
    request.log.info(resultado, 'Mora diaria recalculada');
    // Collection notices go after the mora is fresh; a failure there must not hide the mora result.
    const avisos = await ejecutarAvisos(null).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    request.log.info(avisos, 'Avisos de cobranza');
    return { ...resultado, avisos };
  });

  app.get('/', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => listCreditos(await lineasDeRequest(request)));

  app.get('/reporte', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const filtros = z.object({
      fechaInicio: z.string().date().optional(),
      fechaFin: z.string().date().optional(),
      estado: z.string().trim().max(40).optional(),
      idEmpresa: z.coerce.number().int().positive().optional(),
      idProducto: z.coerce.number().int().positive().optional(),
      idLineaNegocio: z.coerce.number().int().positive().optional(),
      // Cédulas separadas por coma; vacío = todos los clientes.
      clientes: z.string().max(4000).optional().transform((v) => v?.split(',').map((x) => x.trim()).filter(Boolean)),
      q: z.string().trim().max(120).optional()
    }).parse(request.query);
    return getReporteCreditos(filtros, lineasEfectivas(await lineasDeRequest(request), filtros.idLineaNegocio));
  });

  app.get('/fondeo/opciones', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const query = z.object({ creditoId: z.coerce.number().int().positive().optional() }).parse(request.query);
    return listOpcionesFondeo(await lineasDeRequest(request), query.creditoId);
  });

  app.get('/simulacion/catalogos', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => catalogosSimulacion(await lineasDeRequest(request)));

  app.get('/simulacion/productos/:productoId', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ productoId: z.coerce.number().int().positive() }).parse(request.params);
    return contextoSimulacion(params.productoId, await lineasDeRequest(request));
  });

  app.post('/simular', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const body = simulacionSchema.parse(request.body);
    return simularCredito(body);
  });

  app.post('/', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const body = creditoSchema.parse(request.body);
    return createCredito(body);
  });

  app.get('/:id/documentos', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listCreditoDocumentos(params.id);
  });

  app.get('/:id/etapas', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listCreditoEtapas(params.id);
  });

  app.get('/:id/traslados', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listTraslados(params.id);
  });

  app.put('/:id/asesor', { preHandler: [app.authenticate, requirePermission('creditos:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({ comercialId: z.coerce.number().int().positive().nullable() }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return asignarAsesorCredito(params.id, body.comercialId, user?.sub ? Number(user.sub) : null);
  });

  app.post('/:id/traslado-pagaduria', { preHandler: [app.authenticate, requirePermission('creditos:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      idEmpresa: z.coerce.number().int().positive().nullable(),
      fechaEfectiva: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      motivo: z.enum(MOTIVOS_TRASLADO),
      observacion: z.string().max(1000).nullable().optional()
    }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return trasladarPagaduria(params.id, body, user?.sub ? Number(user.sub) : null);
  });

  app.get('/:id/expediente', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return getCreditoExpediente(params.id);
  });

  app.get('/:id/condiciones', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return getCondicionesCredito(params.id);
  });

  const condicionesSchema = z.object({
    monto: z.number().positive().max(1e12).optional(),
    cuota: z.number().positive().max(1e12).optional(),
    plazo: z.number().int().positive().max(600),
    idFianzaCalificacion: z.number().int().positive().nullable().optional()
  });

  app.post('/:id/condiciones/simular', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return simularPropuestaCredito(params.id, condicionesSchema.parse(request.body));
  });

  app.post('/:id/propuestas', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-estudio')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = condicionesSchema.extend({ observacion: z.string().max(1000).nullable().optional() }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return crearPropuestaCredito(params.id, body, user?.sub ? Number(user.sub) : null);
  });

  app.post('/:id/propuestas/:propuestaId/anular', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-estudio')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive(), propuestaId: z.coerce.number().int().positive() }).parse(request.params);
    const user = request.user as JwtUserPayload | undefined;
    return anularPropuestaCredito(params.id, params.propuestaId, user?.sub ? Number(user.sub) : null);
  });

  app.get('/:id/certificados', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return getCertificadosCredito(params.id);
  });

  app.post('/:id/certificados/:tipo', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive(), tipo: z.enum(TIPOS_CERTIFICADO) }).parse(request.params);
    const user = request.user as JwtUserPayload | undefined;
    const file = await generarCertificadoCredito(params.id, params.tipo, user?.sub ? Number(user.sub) : null);
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file.nombreArchivo}"`).send(file.pdf);
  });

  app.get('/:id/estudios', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listCreditoEstudios(params.id);
  });

  app.post('/:id/estudios', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-estudio')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const monto = z.number().min(0).max(1e12).optional();
    const body = z.object({
      tipo: z.enum(['LIBRANZA', 'LIBRE_INVERSION']),
      variables: z.object({
        salario: monto,
        aportesLey: monto,
        deduccionesNomina: monto,
        deduccionesItems: z.array(z.object({ concepto: z.string().trim().min(1, 'Escribe el concepto de cada deducción').max(80), valor: z.number().min(0).max(1e12) })).max(30).optional(),
        ingresosDemostrables: monto,
        obligacionesCentrales: monto
      }),
      porcentaje: z.number().gt(0).max(100).optional(),
      observacion: z.string().max(1000).nullish()
    }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return registrarEstudioCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/evaluacion', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = evaluacionSchema.parse(request.body ?? {});
    const user = request.user as JwtUserPayload | undefined;
    return registrarEvaluacionCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/liquidacion-definitiva', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = liquidacionDefinitivaSchema.parse(request.body ?? {});
    const user = request.user as JwtUserPayload | undefined;
    return registrarLiquidacionDefinitiva(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/liquidaciones/:id/anulacion', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = anulacionOperacionSchema.parse(request.body ?? {});
    const user = request.user as JwtUserPayload | undefined;
    return anularLiquidacionDefinitiva(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/desembolsos/:id/anulacion', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-desembolso')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = anulacionOperacionSchema.parse(request.body ?? {});
    const user = request.user as JwtUserPayload | undefined;
    return anularDesembolsoCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  // Causación de fin de mes de toda la cartera; se opera desde Contabilidad. Simular solo exige lectura.
  app.get('/causacion-cartera', { preHandler: [app.authenticate, requirePermission('contabilidad:read')] }, async () => listarCausaciones());
  app.post('/causacion-cartera', { preHandler: [app.authenticate] }, async (request, reply) => {
    const body = causacionSchema.extend({ fechaCorte: z.iso.date(), simular: z.boolean().default(false) }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    const permiso = body.simular ? 'contabilidad:read' : 'contabilidad:configuracion';
    if (!user?.permissions?.includes(permiso)) return reply.code(403).send({ message: 'No tienes permisos para realizar esta accion' });
    return causarCartera({ ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/causacion', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = causacionSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return causarCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/decision', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-visacion')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = decisionSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return decideCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  // Staff edit of product, amount and term; the API recalculates rate and installment.
  app.put('/:id/resumen', { preHandler: [app.authenticate, requirePermission('creditos:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      idProductoCredito: z.coerce.number().int().positive(),
      monto: z.coerce.number().positive().max(1e12),
      plazo: z.coerce.number().int().positive().max(600),
      observacion: z.string().trim().max(1000).nullable().optional()
    }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    await editarResumenCredito(params.id, body, user?.sub ? Number(user.sub) : null);
    return getCreditoExpediente(params.id);
  });

  // Rejects the whole credit from any stage, with the reason that goes to the client.
  app.post('/:id/rechazo', { preHandler: [app.authenticate, requirePermission('creditos:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({ motivo: z.string().trim().min(5).max(1000) }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    await rechazarCredito(params.id, { motivo: body.motivo, usuarioId: user?.sub ? Number(user.sub) : null });
    return getCreditoExpediente(params.id);
  });

  app.get('/:id/desembolso/compras-cartera', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return planComprasCartera(params.id);
  });

  app.post('/:id/desembolso', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-desembolso')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = desembolsoSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return registrarDesembolso(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.get('/cuentas-egreso', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const query = z.object({ activas: z.coerce.boolean().optional() }).parse(request.query);
    await ensureEgresos();
    return listCuentasEgreso(query.activas);
  });

  app.post('/cuentas-egreso', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    await ensureEgresos();
    return guardarCuentaEgreso(cuentaEgresoSchema.parse(request.body));
  });

  app.put('/cuentas-egreso/:id', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    await ensureEgresos();
    return guardarCuentaEgreso(cuentaEgresoSchema.parse(request.body), params.id);
  });

  app.get('/egresos/siguiente', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async () => {
    await ensureEgresos();
    return siguienteNumeroEgreso();
  });

  app.post('/:id/fondeo', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-desembolso')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = fondeoSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return asignarFondeoCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/recaudos/masivo', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    // shortcut: mass payments mix credits of several lines; until recaudo is split by line (phase B) only all-lines users may run it.
    if (await lineasDeRequest(request)) throw new SecurityError('El recaudo masivo solo lo pueden registrar usuarios con acceso a todas las líneas de negocio', 403);
    const body = recaudoMasivoSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return registrarRecaudoMasivo({ ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/pagos', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = pagoSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return registrarPagoCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/pagos/:id/reverso', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = reversoPagoSchema.parse(request.body ?? {});
    const user = request.user as JwtUserPayload | undefined;
    return reversarPagoCredito(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/pagos/:id/soporte', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await request.file();
    if (!file) throw new Error('Debes seleccionar un soporte');
    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedTypes.includes(file.mimetype)) throw new Error('Solo se permiten PDF, JPG o PNG');
    const user = request.user as JwtUserPayload | undefined;
    return uploadCreditoPagoSoporte(params.id, {
      fileName: file.filename,
      mimeType: file.mimetype,
      content: await file.toBuffer(),
      usuarioId: user?.sub ? Number(user.sub) : null
    });
  });

  app.get('/pagos/:id/soporte', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getCreditoPagoSoporteArchivo(params.id);
    return reply
      .header('Content-Type', file.mime_type)
      .header('Content-Disposition', `inline; filename="${file.nombre_archivo}"`)
      .send(file.contenido);
  });

  app.patch('/etapas/:id', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = etapaUpdateSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return updateCreditoEtapa(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null, permisos: user?.permissions ?? [] });
  });

  app.patch('/documentos/:id', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = documentoUpdateSchema.parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return updateCreditoDocumento(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/documentos/:id/archivo', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await request.file();
    if (!file) throw new Error('Debes seleccionar un archivo');
    const allowedTypes = ['application/pdf', 'image/jpeg', 'image/png'];
    if (!allowedTypes.includes(file.mimetype)) throw new Error('Solo se permiten PDF, JPG o PNG');
    const user = request.user as JwtUserPayload | undefined;
    return uploadCreditoDocumento(params.id, {
      fileName: file.filename,
      mimeType: file.mimetype,
      content: await file.toBuffer(),
      usuarioId: user?.sub ? Number(user.sub) : null
    });
  });

  app.get('/documentos/:id/archivo', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getCreditoDocumentoArchivo(params.id);
    return reply
      .header('Content-Type', file.mime_type)
      .header('Content-Disposition', `inline; filename="${file.nombre_archivo}"`)
      .send(file.contenido);
  });

  const extrasVisacionSchema = z.object({
    ciudad: z.string().trim().max(120),
    entidadFinanciera: z.string().trim().max(200),
    entidadOperadora: z.string().trim().max(200),
    firmanteNombre: z.string().trim().max(200),
    firmanteCargo: z.string().trim().max(120)
  });

  app.get('/:id/visacion', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const [info, visaciones, aprobacionEmpresa, requiereAprobacion] = await Promise.all([
      getDatosVisacion(params.id), listVisaciones(params.id), getAprobacionEmpresa(params.id), requiereAprobacionEmpresa(params.id)
    ]);
    return { ...info, visaciones, aprobacionEmpresa, requiereAprobacionEmpresa: requiereAprobacion };
  });

  app.post('/:id/visacion/preview', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await previewCartaVisacion(params.id, extrasVisacionSchema.parse(request.body));
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file.nombreArchivo}"`).send(file.pdf);
  });

  app.post('/:id/visacion/enviar', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-visacion')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      para: z.string().trim().email(),
      // Several CC addresses separated by "," or ";"; stored and sent as "a@x.com, b@y.com".
      copia: z.string().nullish()
        .transform((v) => (v ?? '').split(/[,;]/).map((s) => s.trim()).filter(Boolean))
        .refine((list) => list.every((e) => z.string().email().safeParse(e).success), 'Uno de los correos de copia no es válido')
        .transform((list) => list.join(', ') || null)
        .refine((v) => !v || v.length <= 320, 'Demasiados correos en copia (máximo 320 caracteres)'),
      mensaje: z.string().max(2000).nullish(),
      extras: extrasVisacionSchema
    }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return enviarCartaVisacion(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.post('/:id/visacion/aprobacion-empresa', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-visacion')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({
      fechaAprobacion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      aprobadoPor: z.string().trim().min(3).max(200),
      cargo: z.string().trim().max(120).nullish(),
      observacion: z.string().trim().max(1000).nullish(),
      archivo: z.object({ nombre: z.string().min(1).max(240), mimeType: z.string().min(3), base64: z.string().min(10) }).nullish()
    }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return registrarAprobacionEmpresa(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });

  app.get('/aprobaciones-empresa/:id/archivo', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getAprobacionEmpresaArchivo(params.id);
    return reply.header('Content-Type', file.mimeType).header('Content-Disposition', `inline; filename="${encodeURIComponent(file.nombre)}"`).send(file.contenido);
  });

  app.get('/visaciones/:id/pdf', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getVisacionPdf(params.id);
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `inline; filename="${file.nombre_archivo}"`).send(file.contenido_pdf);
  });

  app.get('/:id/documentos-adicionales', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listDocumentosAdicionales(params.id);
  });

  app.post('/:id/documentos-adicionales', { preHandler: [app.authenticate, requirePermission('creditos:create')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await request.file();
    if (!file) throw new Error('Debes seleccionar un archivo');
    const descripcion = (file.fields.descripcion as { value?: string } | undefined)?.value ?? '';
    const user = request.user as JwtUserPayload | undefined;
    return subirDocumentoAdicional(params.id, {
      descripcion: String(descripcion),
      fileName: file.filename,
      mimeType: file.mimetype,
      content: await file.toBuffer(),
      usuarioId: user?.sub ? Number(user.sub) : null
    });
  });

  app.post('/documentos-adicionales/:id/anular', { preHandler: [app.authenticate, requirePermission('creditos:update')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({ motivo: z.string().trim().min(5, 'Escribe el motivo de la anulación').max(300) }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return anularDocumentoAdicional(params.id, body.motivo, user?.sub ? Number(user.sub) : null);
  });

  app.get('/documentos-adicionales/:id/archivo', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getDocumentoAdicionalArchivo(params.id);
    return reply
      .header('Content-Type', file.mime_type)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(file.nombre_archivo)}"`)
      .send(file.contenido);
  });

  app.get('/:id/soportes-cliente', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    return listSoportesCliente(params.id);
  });

  app.get('/soportes-cliente/:id/archivo', { preHandler: [app.authenticate, requirePermission('creditos:read')] }, async (request, reply) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const file = await getSoporteClienteArchivo(params.id);
    return reply
      .header('Content-Type', file.mime_type)
      .header('Content-Disposition', `inline; filename="${encodeURIComponent(file.nombre_archivo)}"`)
      .send(file.contenido);
  });

  app.patch('/soportes-cliente/:id', { preHandler: [app.authenticate, requirePermission('creditos:create'), requirePermisoEtapa('creditos:etapa-validacion')] }, async (request) => {
    const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
    const body = z.object({ estado: z.enum(['APROBADO', 'RECHAZADO']), observacion: z.string().max(1000).nullish() }).parse(request.body);
    const user = request.user as JwtUserPayload | undefined;
    return revisarSoporteCliente(params.id, { ...body, usuarioId: user?.sub ? Number(user.sub) : null });
  });
}


