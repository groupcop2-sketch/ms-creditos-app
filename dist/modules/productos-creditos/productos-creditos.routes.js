import { validarValorAtributo } from '../creditos/calculo-producto.js';
import { z } from 'zod';
import { eliminarVigencia, guardarVigencia, panelParametros, unificarParametro, vistaPreviaVigencia } from './parametros-financieros.js';
import { createProductoAtributo, createTipoCalculoCredito, updateTipoCalculoCredito, createProductoCredito, createProductoCreditoVersion, createProductoDocumento, saveProductoConvenio, createProductoEtapa, deleteProductoAtributo, deleteProductoCredito, deleteProductoConvenio, deleteProductoDocumento, deleteProductoEtapa, listParametrosFinancieros, listProductoAtributos, listProductoConvenios, listProductoDocumentos, listProductoEtapas, listProductosCredito, listProductosCreditoCatalogs, updateProductoAtributo, updateProductoCredito, updateProductoCreditoEstado, updateProductoDocumento, updateProductoEtapa, listTblAtributos, createTblAtributo, updateTblAtributo, updateTblAtributoEstado, deleteTblAtributo } from './productos-creditos.service.js';
const productoSchema = z.object({
    nombre: z.string().min(1),
    descripcion: z.string().trim().nullable().optional(),
    idTipoCredito: z.coerce.number().int().positive(),
    tipoTasa: z.enum(['FIJA', 'DIFERENCIAL', 'VARIABLE']).nullable().optional(),
    idLibranzera: z.coerce.number().int().positive().nullable().optional(),
    idLineaNegocio: z.coerce.number().int().positive().nullable().optional(),
    montoMinimo: z.coerce.number().nonnegative().nullable().optional(),
    montoMaximo: z.coerce.number().nonnegative().nullable().optional(),
    salarioMinimo: z.coerce.number().nonnegative().nullable().optional(),
    salarioMaximo: z.coerce.number().nonnegative().nullable().optional(),
    plazoMinimo: z.coerce.number().int().positive().nullable().optional(),
    plazoMaximo: z.coerce.number().int().positive().nullable().optional(),
    modeloPlazo: z.string().trim().nullable().optional(),
    permiteCreditoMultiple: z.boolean().nullable().optional(),
    interesAjustable: z.boolean().nullable().optional(),
    permiteRefinanciacion: z.boolean().nullable().optional(),
    permiteRetanqueo: z.boolean().nullable().optional(),
    requiereCodeudor: z.boolean().nullable().optional(),
    numeroCodeudores: z.coerce.number().int().nonnegative().nullable().optional(),
    formatoCredito: z.string().trim().nullable().optional(),
    formatoRequisitos: z.string().trim().nullable().optional(),
    formatoCodeudores: z.string().trim().nullable().optional(),
    proveedorFirma: z.string().trim().nullable().optional(),
    periodoGracia: z.coerce.number().int().nonnegative().nullable().optional(),
    periodicidad: z.enum(['MENSUAL', 'QUINCENAL']).nullable().optional(),
    diaCorte: z.coerce.number().int().min(1).max(31).nullable().optional(),
    diaPagoOportuno: z.coerce.number().int().min(1).max(31).nullable().optional(),
    ajustarFinSemana: z.boolean().nullable().optional(),
    moraDespuesVencimiento: z.coerce.number().int().min(0).nullable().optional(),
    tasaMoraMensual: z.coerce.number().min(0, 'La tasa de mora no puede ser negativa').max(100, 'La tasa de mora no puede pasar de 100 %').nullable().optional(),
    primeraCuotaMesSiguiente: z.boolean().nullable().optional(),
    observacionCalendario: z.string().trim().nullable().optional(),
    porcentajeEndeudamientoMaximo: z.coerce.number().min(0).max(100).nullable().optional(),
    antiguedadMinimaMeses: z.coerce.number().int().min(0).nullable().optional(),
    requiereEmpleadoActivo: z.boolean().nullable().optional(),
    bloqueaEmbargos: z.boolean().nullable().optional(),
    idEstado: z.coerce.number().int().positive().nullable().optional()
});
const parametroSchema = z.object({
    codigo: z.string().min(1),
    nombre: z.string().min(1),
    valor: z.coerce.number(),
    unidad: z.enum(['VALOR', 'PORCENTAJE']),
    vigenciaDesde: z.string().min(1),
    vigenciaHasta: z.string().nullable().optional(),
    activo: z.boolean().optional()
});
const estadoProductoSchema = z.object({
    activo: z.boolean()
});
const formulaSchema = z.object({
    nombre: z.string().min(1),
    codigo: z.string().trim().nullable().optional(),
    baseCalculo: z.enum(['VALOR_CREDITO', 'VALOR_DESEMBOLSO', 'SALDO', 'SMLMV', 'CUOTA', 'VALOR', 'PLAZO']).nullable().optional(),
    expresion: z.string().trim().max(512).nullable().optional(),
    multiplicaPorPlazo: z.boolean().nullable().optional(),
    operacion: z.enum(['VALOR_FIJO', 'PORCENTAJE', 'PORCENTAJE_POR_PLAZO', 'VALOR_POR_PLAZO', 'BASE_MUL_VALOR', 'BASE_MUL_VALOR_POR_PLAZO', 'BASE_DIV_VALOR', 'BASE_POR_VALOR_DIV_VALOR2', 'BASE_POR_VALOR_DIV_VALOR2_POR_PLAZO', 'BASE_DIV_VALOR_MUL_VALOR2', 'BASE_DIV_VALOR_MUL_VALOR2_POR_PLAZO', 'PERSONALIZADA']).nullable().optional(),
    requiereValor: z.boolean().nullable().optional(),
    requiereValor2: z.boolean().nullable().optional(),
    requierePorcentaje: z.boolean().nullable().optional(),
    aplicaMinimo: z.boolean().nullable().optional(),
    aplicaMaximo: z.boolean().nullable().optional()
});
const atributoSchema = z.object({
    modoCalculo: z.enum(['VALOR_FIJO', 'PORCENTAJE', 'FORMULA']).nullable().optional(),
    tipoLimite: z.enum(['MONTO', 'EDAD']).nullable().optional(),
    idTipoAtributo: z.coerce.number().int().positive(),
    idTipoCalculo: z.coerce.number().int().positive(),
    nombre: z.string().min(1),
    valor: z.preprocess(value => typeof value === 'string' && !value.trim() ? null : value, z.coerce.number().nonnegative().nullable().optional()),
    porcentaje: z.preprocess(value => typeof value === 'string' && !value.trim() ? null : value, z.coerce.number().nonnegative().nullable().optional()),
    valor2: z.coerce.number().nullable().optional(),
    minimo: z.coerce.number().nullable().optional(),
    maximo: z.coerce.number().nullable().optional(),
    aplicaIva: z.boolean().nullable().optional(),
    obligatorio: z.boolean().nullable().optional(),
    proveedor: z.string().trim().nullable().optional(),
    prioridad: z.coerce.number().int().positive().nullable().optional()
}).refine(input => {
    try {
        validarValorAtributo(input);
        return true;
    }
    catch {
        return false;
    }
}, { message: 'Revisa el valor, porcentaje o parametros de la formula; interes corriente requiere porcentaje mensual', path: ['valor'] })
    .transform(input => ({ ...input, ...validarValorAtributo(input) }));
const convenioSchema = z.object({
    idEmpresa: z.coerce.number().int().positive(),
    cupoTotal: z.coerce.number().nonnegative().nullable().optional(),
    cupoUsado: z.coerce.number().nonnegative().nullable().optional(),
    porcentajeEndeudamientoMaximo: z.coerce.number().min(0).max(100).nullable().optional(),
    requiereValidacionPagaduria: z.boolean().nullable().optional(),
    vigenciaDesde: z.string().trim().nullable().optional(),
    vigenciaHasta: z.string().trim().nullable().optional(),
    activo: z.boolean().nullable().optional(),
    observacion: z.string().trim().nullable().optional()
});
const documentoSchema = z.object({
    idDocumentoCredito: z.coerce.number().int().positive(),
    obligatorio: z.boolean().nullable().optional(),
    grupo: z.string().trim().nullable().optional(),
    prioridad: z.coerce.number().int().positive().nullable().optional(),
    aplicaA: z.string().trim().nullable().optional(),
    requiereFirma: z.boolean().nullable().optional(),
    requiereValidacion: z.boolean().nullable().optional()
});
const etapaSchema = z.object({
    idEtapaCredito: z.coerce.number().int().positive(),
    orden: z.coerce.number().int().positive(),
    obligatoria: z.boolean().nullable().optional(),
    permiteDevolucion: z.boolean().nullable().optional(),
    responsable: z.string().trim().nullable().optional(),
    slaHoras: z.coerce.number().int().positive().nullable().optional()
});
const tblAtributoSchema = z.object({
    nombre: z.string().min(1, 'El nombre del atributo es obligatorio'),
    descripcion: z.string().trim().nullable().optional(),
    aplicaA: z.string().trim().nullable().optional(),
    tipoFormula: z.string().trim().nullable().optional(),
    valorDefault: z.coerce.number().nullable().optional(),
    valor2Default: z.coerce.number().nullable().optional(),
    porcentajeDefault: z.coerce.number().nullable().optional(),
    minimoDefault: z.coerce.number().nullable().optional(),
    maximoDefault: z.coerce.number().nullable().optional(),
    proveedorDefault: z.string().trim().nullable().optional(),
    prioridadDefault: z.coerce.number().int().nullable().optional(),
    aplicaIvaDefault: z.boolean().nullable().optional(),
    obligatorioDefault: z.boolean().nullable().optional(),
    activo: z.boolean().nullable().optional()
});
export function requirePermission(permission) {
    return async (request, reply) => {
        const user = request.user;
        if (!user?.permissions?.includes(permission)) {
            return reply.code(403).send({ message: 'No tienes permisos para realizar esta accion' });
        }
    };
}
export async function productosCreditosRoutes(app) {
    app.get('/catalogos', { preHandler: [app.authenticate] }, async () => listProductosCreditoCatalogs());
    app.get('/atributos-catalogo', { preHandler: [app.authenticate] }, async () => {
        return listTblAtributos();
    });
    app.post('/atributos-catalogo', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const body = tblAtributoSchema.parse(request.body);
        return createTblAtributo(body);
    });
    app.put('/atributos-catalogo/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = tblAtributoSchema.parse(request.body);
        return updateTblAtributo(params.id, body);
    });
    app.patch('/atributos-catalogo/:id/estado', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = z.object({ activo: z.boolean() }).parse(request.body);
        return updateTblAtributoEstado(params.id, body.activo);
    });
    app.delete('/atributos-catalogo/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return deleteTblAtributo(params.id);
    });
    app.get('/parametros', { preHandler: [app.authenticate] }, async () => listParametrosFinancieros());
    app.get('/parametros/panel', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async (request) => {
        const q = z.object({ filtro: z.enum(['todos', 'por_vencer', 'conflictos']).default('todos'), search: z.string().max(80).optional() }).parse(request.query);
        return panelParametros(q.filtro, q.search);
    });
    app.post('/parametros/vista-previa', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const body = parametroSchema.extend({ id: z.coerce.number().int().positive().optional() }).parse(request.body);
        return vistaPreviaVigencia(body, body.id);
    });
    app.post('/parametros', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        return guardarVigencia(parametroSchema.parse(request.body));
    });
    app.put('/parametros/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return guardarVigencia(parametroSchema.parse(request.body), id);
    });
    app.delete('/parametros/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return eliminarVigencia(id);
    });
    app.post('/parametros/:codigo/unificar', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const { codigo } = z.object({ codigo: z.string().min(2).max(40) }).parse(request.params);
        return unificarParametro(codigo);
    });
    app.post('/formulas', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const body = formulaSchema.parse(request.body);
        return createTipoCalculoCredito(body);
    });
    app.put('/formulas/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return updateTipoCalculoCredito(id, formulaSchema.parse(request.body));
    });
    app.get('/', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async () => listProductosCredito());
    app.post('/', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const body = productoSchema.parse(request.body);
        return createProductoCredito(body);
    });
    app.put('/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = productoSchema.parse(request.body);
        return updateProductoCredito(params.id, body);
    });
    app.patch('/:id/estado', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = estadoProductoSchema.parse(request.body);
        return updateProductoCreditoEstado(params.id, body.activo);
    });
    app.post('/:id/versiones', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return createProductoCreditoVersion(params.id);
    });
    app.delete('/:id', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return deleteProductoCredito(params.id);
    });
    app.get('/:id/atributos', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return listProductoAtributos(params.id);
    });
    app.post('/:id/atributos', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = atributoSchema.parse(request.body);
        return createProductoAtributo(params.id, body);
    });
    app.put('/:id/atributos/:atributoId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            atributoId: z.coerce.number().int().positive()
        }).parse(request.params);
        const body = atributoSchema.parse(request.body);
        return updateProductoAtributo(params.id, params.atributoId, body);
    });
    app.delete('/:id/atributos/:atributoId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            atributoId: z.coerce.number().int().positive()
        }).parse(request.params);
        return deleteProductoAtributo(params.id, params.atributoId);
    });
    app.get('/:id/convenios', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return listProductoConvenios(params.id);
    });
    app.post('/:id/convenios', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = convenioSchema.parse(request.body);
        return saveProductoConvenio(params.id, body);
    });
    app.delete('/:id/convenios/:convenioId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive(), convenioId: z.coerce.number().int().positive() }).parse(request.params);
        return deleteProductoConvenio(params.id, params.convenioId);
    });
    app.get('/:id/documentos', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return listProductoDocumentos(params.id);
    });
    app.post('/:id/documentos', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = documentoSchema.parse(request.body);
        return createProductoDocumento(params.id, body);
    });
    app.put('/:id/documentos/:documentoId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            documentoId: z.coerce.number().int().positive()
        }).parse(request.params);
        const body = documentoSchema.parse(request.body);
        return updateProductoDocumento(params.id, params.documentoId, body);
    });
    app.delete('/:id/documentos/:documentoId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            documentoId: z.coerce.number().int().positive()
        }).parse(request.params);
        return deleteProductoDocumento(params.id, params.documentoId);
    });
    app.get('/:id/etapas', { preHandler: [app.authenticate, requirePermission('productos-creditos:read')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        return listProductoEtapas(params.id);
    });
    app.post('/:id/etapas', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({ id: z.coerce.number().int().positive() }).parse(request.params);
        const body = etapaSchema.parse(request.body);
        return createProductoEtapa(params.id, body);
    });
    app.put('/:id/etapas/:etapaId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            etapaId: z.coerce.number().int().positive()
        }).parse(request.params);
        const body = etapaSchema.parse(request.body);
        return updateProductoEtapa(params.id, params.etapaId, body);
    });
    app.delete('/:id/etapas/:etapaId', { preHandler: [app.authenticate, requirePermission('productos-creditos:create')] }, async (request) => {
        const params = z.object({
            id: z.coerce.number().int().positive(),
            etapaId: z.coerce.number().int().positive()
        }).parse(request.params);
        return deleteProductoEtapa(params.id, params.etapaId);
    });
}
