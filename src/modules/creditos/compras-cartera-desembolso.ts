import type { ClientLike } from '../../lib/db.js';
import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { ensureSoportesClienteTables, type ModalidadDesembolso } from './soportes-cliente.js';

/** How each debt to buy is paid at disbursement: a transfer to the other entity, or a cruce that cancels a credit of ours. */
export type DestinoCompra = {
  idCompraCartera: number;
  tipo: 'ENTIDAD' | 'CRUCE';
  banco?: string | null;
  tipoCuenta?: string | null;
  numeroCuenta?: string | null;
  idCreditoCruce?: number | null;
};
export type CompraCartera = { id: number; entidad: string; valor: number };
export type CreditoPropio = { id: number; consecutivo: string; saldo: number };

const cents = (n: number) => Math.round(n * 100) / 100;

let ready: Promise<void> | null = null;
export function ensureGiros() {
  ready ??= pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_DESEMBOLSO_GIROS" (
      id_giro serial primary key,
      id_credito_desembolso integer not null,
      id_compra_cartera integer,
      tipo varchar(20) not null,
      beneficiario varchar(160) not null,
      banco varchar(120),
      tipo_cuenta varchar(40),
      numero_cuenta varchar(60),
      valor numeric(18,2) not null,
      numero_egreso varchar(30),
      id_credito_cruce integer,
      id_credito_pago integer,
      estado varchar(20) not null default 'EJECUTADO',
      fec_creacion timestamp not null default now()
    );
    create index if not exists idx_desembolso_giros_desembolso on "Creditos"."TBL_CREDITO_DESEMBOLSO_GIROS" (id_credito_desembolso);
  `).then(() => undefined).catch((err) => { ready = null; throw err; });
  return ready;
}

/**
 * Pure: every debt gets exactly one destination. A cruce cancels our credit for its real balance (not what the client
 * declared); a transfer pays the certified value. What is left goes to the client.
 */
export function repartirDesembolso(valorDesembolso: number, compras: CompraCartera[], destinos: DestinoCompra[], propios: CreditoPropio[]) {
  const giros = compras.map((compra) => {
    const d = destinos.find((x) => x.idCompraCartera === compra.id);
    if (!d) throw new SecurityError(`Indica cómo se paga la deuda con ${compra.entidad}`, 400);
    if (d.tipo === 'CRUCE') {
      const credito = propios.find((x) => x.id === d.idCreditoCruce);
      if (!credito) throw new SecurityError(`Elige el crédito propio que cancela la deuda con ${compra.entidad}`, 400);
      return { tipo: 'CRUCE' as const, compra, credito, valor: credito.saldo, beneficiario: credito.consecutivo };
    }
    const banco = d.banco?.trim(), tipoCuenta = d.tipoCuenta?.trim(), numeroCuenta = d.numeroCuenta?.trim();
    if (!banco || !tipoCuenta || !numeroCuenta) throw new SecurityError(`Falta el banco, tipo o número de cuenta de ${compra.entidad}`, 400);
    return { tipo: 'ENTIDAD' as const, compra, valor: compra.valor, beneficiario: compra.entidad, banco, tipoCuenta, numeroCuenta };
  });
  const cruces = giros.flatMap((g) => (g.tipo === 'CRUCE' ? [g.credito.id] : []));
  if (new Set(cruces).size !== cruces.length) throw new SecurityError('Un crédito propio solo se puede cancelar una vez', 400);
  const totalCompras = cents(giros.reduce((s, g) => s + g.valor, 0));
  const efectivo = cents(valorDesembolso - totalCompras);
  if (efectivo < 0) throw new SecurityError(`El desembolso no alcanza para pagar las deudas: faltan ${-efectivo}`, 400);
  return { giros, totalCompras, efectivo };
}

async function datosCompras(db: Pick<ClientLike, 'query'>, creditoId: number) {
  await ensureSoportesClienteTables();
  const c = await db.query<{ modalidad: ModalidadDesembolso; identificacion: string }>(
    `select modalidad_desembolso as modalidad, v_identificacion_cliente as identificacion from "Creditos"."TBL_CREDITOS" where id_credito = $1`, [creditoId]);
  if (!c.rowCount) throw new SecurityError('Solicitud de credito no encontrada', 404);
  const compras = await db.query<CompraCartera>(
    `select id_compra_cartera as id, entidad, valor::float as valor from "Creditos"."TBL_CREDITO_COMPRAS_CARTERA" where id_credito = $1 order by id_compra_cartera`, [creditoId]);
  // Other credits of the same client that still owe something: candidates for a cruce.
  const propios = await db.query<CreditoPropio>(
    `select o.id_credito as id, o.consecutivo, sum(q.valor_cuota + q.valor_mora - q.valor_pagado)::float as saldo
     from "Creditos"."TBL_CREDITOS" o
     join "Creditos"."TBL_CREDITO_CUOTAS" q on q.id_credito = o.id_credito and q.estado <> 'PAGADA'
     where o.id_credito <> $1 and regexp_replace(o.v_identificacion_cliente, '\\D', '', 'g') = regexp_replace($2, '\\D', '', 'g')
     group by o.id_credito, o.consecutivo having sum(q.valor_cuota + q.valor_mora - q.valor_pagado) > 0
     order by o.id_credito`, [creditoId, c.rows[0].identificacion]);
  return { modalidad: c.rows[0].modalidad, compras: compras.rows, propios: propios.rows.map((p) => ({ ...p, saldo: cents(p.saldo) })) };
}

/** Inside the disbursement transaction; the caller recalculates mora of the cruce credits first so balances are current. */
export async function prepararGirosTx(client: ClientLike, creditoId: number, valorDesembolso: number, destinos: DestinoCompra[]) {
  const { modalidad, compras, propios } = await datosCompras(client, creditoId);
  if (modalidad === 'EFECTIVO' || !compras.length) return { modalidad, giros: [], totalCompras: 0, efectivo: valorDesembolso };
  return { modalidad, ...repartirDesembolso(valorDesembolso, compras, destinos, propios) };
}

/** For the disbursement panel: debts to buy, the client's own credits with balance and the giros already made. */
export async function planComprasCartera(creditoId: number) {
  await ensureGiros();
  const datos = await datosCompras(pool, creditoId);
  const giros = await pool.query(
    `select g.id_giro as id, g.tipo, g.beneficiario, g.banco, g.tipo_cuenta as "tipoCuenta", g.numero_cuenta as "numeroCuenta",
       g.valor::float as valor, g.numero_egreso as "numeroEgreso", g.estado
     from "Creditos"."TBL_CREDITO_DESEMBOLSO_GIROS" g
     join "Creditos"."TBL_CREDITO_DESEMBOLSOS" d on d.id_credito_desembolso = g.id_credito_desembolso
     where d.id_credito = $1 and d.estado_desembolso <> 'ANULADO' order by g.id_giro`, [creditoId]);
  return { ...datos, giros: giros.rows };
}
