import { z } from 'zod';
import { pool } from '../../lib/db.js';

const aviso = (dias: number) => z.object({ activo: z.boolean(), dias: z.number().int().min(0).max(365) }).default({ activo: false, dias });

/** Collection rules. Every notice starts off: nothing is emailed until someone turns it on. */
export const configSchema = z.object({
  diasPrejuridico: z.number().int().min(31).max(365).default(60),
  diasJuridico: z.number().int().min(32).max(720).default(90),
  gastos: z.object({
    activo: z.boolean(),
    porcentaje: z.number().min(0).max(20),
    desdeDias: z.number().int().min(1).max(720)
  }).default({ activo: false, porcentaje: 10, desdeDias: 60 }),
  avisos: z.object({
    recordatorio: aviso(3), // days BEFORE the due date
    moraCliente: aviso(5),
    pagaduria: aviso(5),
    cartaPrejuridica: z.object({ activo: z.boolean() }).default({ activo: false }),
    avisoCentrales: aviso(60)
  }).prefault({})
}).refine((c) => c.diasJuridico > c.diasPrejuridico, { message: 'Los días para jurídico deben ser más que los de prejurídico', path: ['diasJuridico'] });
export type ConfigCobranza = z.infer<typeof configSchema>;

/** Ley 1266 de 2008, art. 12: the negative report goes at least 20 calendar days after the notice. */
export const DIAS_AVISO_CENTRALES = 20;

let listo: Promise<void> | null = null;
export function ensureConfigTabla() {
  listo ??= pool.query(`
    create table if not exists "Creditos"."TBL_COBRANZA_CONFIG" (
      id smallint primary key default 1 check (id = 1),
      datos jsonb not null,
      id_usuario integer null,
      fec_actualizacion timestamp without time zone not null default now()
    )`).then(() => undefined).catch((err) => { listo = null; throw err; });
  return listo;
}

export async function getConfigCobranza(): Promise<ConfigCobranza> {
  await ensureConfigTabla();
  const r = await pool.query<{ datos: unknown }>('select datos from "Creditos"."TBL_COBRANZA_CONFIG" where id = 1');
  const leido = configSchema.safeParse(r.rows[0]?.datos ?? {});
  return leido.success ? leido.data : configSchema.parse({});
}

export async function guardarConfigCobranza(datos: unknown, usuarioId: number | null) {
  const config = configSchema.parse(datos);
  await ensureConfigTabla();
  await pool.query(
    `insert into "Creditos"."TBL_COBRANZA_CONFIG" (id, datos, id_usuario) values (1, $1, $2)
     on conflict (id) do update set datos = excluded.datos, id_usuario = excluded.id_usuario, fec_actualizacion = now()`,
    [JSON.stringify(config), usuarioId]);
  return config;
}

/** Collection fees on the past-due amount once the credit passes the configured days. */
export function gastosCobranza(vencido: number, dias: number, c: ConfigCobranza) {
  if (!c.gastos.activo || dias <= c.gastos.desdeDias || vencido <= 0) return 0;
  return Math.round(vencido * c.gastos.porcentaje / 100);
}
