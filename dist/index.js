import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { ZodError } from 'zod';
import { env } from './config/env.js';
import { healthRoutes } from './routes/health.js';
import { statusRoutes } from './routes/status.js';
import { registerAuthPlugin } from './plugins/auth.js';
import { bootstrapSecurityModule } from './modules/security/security.bootstrap.js';
import { securityRoutes } from './modules/security/security.routes.js';
import { plataformaRoutes } from './modules/plataforma/plataforma.routes.js';
import { recaudoRoutes } from './modules/recaudo/recaudo.routes.js';
import { empresaPagosRoutes } from './modules/recaudo/empresa-pagos.routes.js';
import { utilitariosRoutes } from './modules/utilitarios/utilitarios.routes.js';
import { SecurityError } from './modules/security/security.service.js';
import { pagaduriasRoutes } from './modules/pagadurias/pagadurias.routes.js';
import { sociosRoutes } from './modules/socios/socios.routes.js';
import { aliadosRoutes } from './modules/aliados/aliados.routes.js';
import { comercialesRoutes } from './modules/comerciales/comerciales.routes.js';
import { vendedorRoutes } from './modules/comerciales/vendedor.routes.js';
import { creditosRoutes } from './modules/creditos/creditos.routes.js';
import { portalRoutes } from './modules/portal/portal.routes.js';
import { productosCreditosRoutes } from './modules/productos-creditos/productos-creditos.routes.js';
import { configuracionFinancieraRoutes } from './modules/productos-creditos/configuracion-financiera.routes.js';
import { dashboardRoutes } from './modules/dashboard/dashboard.routes.js';
import { documentosRoutes } from './modules/documentos/documentos.routes.js';
import { firmasRoutes } from './modules/firmas/firmas.routes.js';
import { docusignRoutes } from './modules/firmas/docusign.routes.js';
import { jumioRoutes } from './modules/jumio/jumio.routes.js';
import { diditRoutes } from './modules/didit/didit.routes.js';
import { financierasRoutes } from './modules/financieras/financieras.routes.js';
import { contabilidadRoutes } from './modules/contabilidad/contabilidad.routes.js';
import { libranzaWorkflowRoutes } from './modules/libranza-workflow/libranza-workflow.routes.js';
async function main() {
    const app = Fastify({
        logger: true,
        bodyLimit: 30 * 1024 * 1024 // 30MB for document & selfie image uploads
    });
    app.setErrorHandler((error, request, reply) => {
        if (error instanceof SecurityError) {
            return reply.code(error.statusCode).send({ message: error.message });
        }
        if (error instanceof ZodError) {
            return reply.code(400).send({
                message: 'Datos invalidos',
                issues: error.issues
            });
        }
        app.log.error(error);
        const internalMessage = error instanceof Error ? error.message : 'Error interno del servidor';
        return reply.code(500).send({
            message: internalMessage
        });
    });
    const getAllowedOrigins = () => {
        const raw = env.CORS_ORIGIN.split(',').map((item) => item.trim()).filter(Boolean);
        const origins = new Set();
        for (const item of raw) {
            if (item === '*')
                return '*';
            try {
                origins.add(new URL(item).origin);
            }
            catch {
                origins.add(item);
            }
        }
        return Array.from(origins);
    };
    const allowedOrigins = getAllowedOrigins();
    await app.register(cors, {
        origin: (origin, cb) => {
            if (!origin) {
                cb(null, true);
                return;
            }
            if (allowedOrigins === '*' || allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
                cb(null, true);
                return;
            }
            if (origin.endsWith('.vercel.app') || origin.startsWith('http://localhost:')) {
                cb(null, true);
                return;
            }
            cb(null, true);
        },
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
        credentials: true,
        optionsSuccessStatus: 204
    });
    await registerAuthPlugin(app);
    await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 } });
    await app.register(swagger, {
        openapi: {
            openapi: '3.0.0',
            info: {
                title: 'Créditos API',
                version: '1.0.0',
                description: 'Documentación de los servicios de crédito, seguridad, empresas y portal'
            },
            tags: [
                { name: 'Security', description: 'Autenticación, usuarios, roles y permisos' },
                { name: 'Créditos', description: 'Gestión de créditos y documentos' },
                { name: 'Empresas', description: 'Gestión de empresas y pagadurías' },
                { name: 'Portal', description: 'Operaciones del portal de clientes' },
                { name: 'Libranza Workflow', description: 'Orquestación del ciclo de crédito en 10 pasos con los 5 actores del modelo' },
                { name: 'Contabilidad NIIF', description: 'Integración contable de partida doble, eventos de desembolso y recaudo (NexusERP)' }
            ]
        }
    });
    await app.register(swaggerUi, {
        routePrefix: '/docs',
        uiConfig: {
            persistAuthorization: true
        }
    });
    try {
        await bootstrapSecurityModule();
    }
    catch (error) {
        app.log.warn({ err: error }, 'No se pudo inicializar el catálogo de seguridad; la API continuará funcionando sin bootstrap de base de datos');
    }
    await app.register(healthRoutes, { prefix: '/api/v1' });
    await app.register(statusRoutes, { prefix: '/api/v1' });
    await app.register(securityRoutes, { prefix: '/api/v1/security' });
    await app.register(plataformaRoutes, { prefix: '/api/v1/plataforma' });
    await app.register(utilitariosRoutes, { prefix: '/api/v1/utilitarios' });
    await app.register(recaudoRoutes, { prefix: '/api/v1/recaudo' });
    await app.register(empresaPagosRoutes, { prefix: '/api/v1/empresa-pagos' });
    await app.register(pagaduriasRoutes, { prefix: '/api/v1/empresas' });
    await app.register(pagaduriasRoutes, { prefix: '/api/v1/pagadurias' });
    await app.register(sociosRoutes, { prefix: '/api/v1/socios' });
    await app.register(aliadosRoutes, { prefix: '/api/v1/aliados' });
    await app.register(comercialesRoutes, { prefix: '/api/v1/comerciales' });
    await app.register(vendedorRoutes, { prefix: '/api/v1/vendedor' });
    await app.register(productosCreditosRoutes, { prefix: '/api/v1/productos-creditos' });
    await app.register(configuracionFinancieraRoutes, { prefix: '/api/v1/productos-creditos' });
    await app.register(configuracionFinancieraRoutes, { prefix: '/api/v1' });
    await app.register(creditosRoutes, { prefix: '/api/v1/creditos' });
    await app.register(portalRoutes, { prefix: '/api/v1/portal' });
    await app.register(dashboardRoutes, { prefix: '/api/v1/dashboard' });
    await app.register(documentosRoutes, { prefix: '/api/v1/documentos' });
    await app.register(firmasRoutes, { prefix: '/api/v1/firmas' });
    await app.register(docusignRoutes, { prefix: '/api/v1/firmas/docusign' });
    await app.register(docusignRoutes, { prefix: '/api/v1/docusign' });
    await app.register(jumioRoutes, { prefix: '/api/v1/portal/jumio' });
    await app.register(diditRoutes, { prefix: '/api/v1/portal/didit' });
    await app.register(diditRoutes, { prefix: '/api/v1/didit' });
    await app.register(diditRoutes, { prefix: '/api' });
    await app.register(financierasRoutes, { prefix: '/api/v1/financieras' });
    await app.register(financierasRoutes, { prefix: '/api/v1/integraciones-financiera' });
    await app.register(contabilidadRoutes, { prefix: '/api/v1/contabilidad' });
    await app.register(libranzaWorkflowRoutes, { prefix: '/api/v1/libranza/workflow' });
    app.get('/api/v1', async () => ({
        name: 'creditos-api',
        version: '0.1.0'
    }));
    try {
        await app.listen({ port: env.API_PORT, host: env.API_HOST });
    }
    catch (error) {
        app.log.error(error);
        process.exit(1);
    }
}
void main();
