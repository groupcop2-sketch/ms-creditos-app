import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
function loadEnvFile() {
    const candidates = [
        resolve(process.cwd(), '.env'),
        resolve(process.cwd(), '..', '.env'),
        resolve(process.cwd(), '..', '..', '.env')
    ];
    const envPath = candidates.find((candidate) => existsSync(candidate));
    if (!envPath) {
        return;
    }
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) {
            continue;
        }
        const separatorIndex = trimmed.indexOf('=');
        if (separatorIndex === -1) {
            continue;
        }
        const key = trimmed.slice(0, separatorIndex).trim();
        const rawValue = trimmed.slice(separatorIndex + 1).trim();
        const value = rawValue.replace(/^['"]|['"]$/g, '');
        if (!process.env[key]) {
            process.env[key] = value;
        }
    }
}
loadEnvFile();
const envSchema = z.object({
    API_PORT: z.coerce.number().int().positive().default(4000),
    API_HOST: z.string().default('0.0.0.0'),
    CORS_ORIGIN: z.string().default('http://localhost:5173,https://creditos-app-psi.vercel.app'),
    PGHOST: z.string().default('127.0.0.1'),
    PGPORT: z.coerce.number().int().positive().default(5432),
    PGUSER: z.string().default('postgres'),
    PGPASSWORD: z.string().default(''),
    PGDATABASE: z.string().default('P&S'),
    JWT_SECRET: z.string().min(1).default('dev-secret-change-me'),
    JWT_EXPIRES_IN: z.string().default('8h'),
    DATABASE_URL: z.string().optional(),
    APP_PUBLIC_URL: z.string().default('http://localhost:5173'),
    PORTAL_PUBLIC_URL: z.string().optional(),
    /** Vercel sends it as the bearer token when it runs the scheduled jobs. */
    CRON_SECRET: z.string().optional(),
    /** Comma-separated usernames that get the SUPER ADMIN role (the software vendor). */
    SUPERADMIN_USUARIOS: z.string().optional(),
    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    // z.coerce.boolean() turns the text 'false' into true; only 'true' or '1' enable direct SSL (port 465).
    SMTP_SECURE: z.string().optional().transform((v) => ['true', '1'].includes((v ?? '').trim().toLowerCase())),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().optional(),
    ZAPSIGN_API_URL: z.string().default('https://api.zapsign.com.br/api/v1'),
    ZAPSIGN_API_TOKEN: z.string().optional(),
    ZAPSIGN_WEBHOOK_SECRET: z.string().optional(),
    DOCUSIGN_ACCOUNT_ID: z.string().optional(),
    DOCUSIGN_CLIENT_ID: z.string().optional(),
    DOCUSIGN_USER_ID: z.string().optional(),
    DOCUSIGN_AUTH_SERVER: z.string().default('account-d.docusign.com'),
    DOCUSIGN_BASE_PATH: z.string().default('https://demo.docusign.net/restapi'),
    DOCUSIGN_RSA_PRIVATE_KEY: z.string().optional(),
    DOCUSIGN_ACCESS_TOKEN: z.string().optional(),
    DOCUSIGN_WEBHOOK_SECRET: z.string().optional(),
    DOCUSIGN_SIMULATION_MODE: z.coerce.boolean().default(true),
    JUMIO_DATACENTER: z.string().default('us'),
    JUMIO_CLIENT_ID: z.string().optional(),
    JUMIO_CLIENT_SECRET: z.string().optional(),
    JUMIO_WEBHOOK_SECRET: z.string().optional(),
    JUMIO_SIMULATION_MODE: z.coerce.boolean().default(true),
    JUMIO_SUCCESS_URL: z.string().default('http://localhost:5174/?jumio=success'),
    JUMIO_ERROR_URL: z.string().default('http://localhost:5174/?jumio=error'),
    AWS_S3_REGION: z.string().default('us-east-2'),
    AWS_REGION: z.string().default('us-east-2'),
    AWS_S3_BUCKET: z.string().default('s3-demo-financiera-009040764532-us-east-2-an'),
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
    AWS_SESSION_TOKEN: z.string().optional(),
    DIDIT_API_KEY: z.string().optional(),
    DIDIT_WEBHOOK_SECRET: z.string().optional(),
    ACCOUNTING_API_URL: z.string().default('http://localhost:3000/api/v1'),
    ACCOUNTING_COMPANY_ID: z.string().default('11111111-1111-1111-1111-111111111111')
});
export const env = envSchema.parse(process.env);
