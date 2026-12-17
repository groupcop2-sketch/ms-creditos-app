import type { FastifyInstance } from 'fastify';
import { pool } from '../lib/db.js';

export async function statusRoutes(app: FastifyInstance) {
  app.get('/status', async () => {
    const ok = await pool.query('select 1').then(() => true, () => false);

    return {
      status: ok ? 'ok' : 'degraded',
      database: 'supabase',
      timestamp: new Date().toISOString()
    };
  });
}
