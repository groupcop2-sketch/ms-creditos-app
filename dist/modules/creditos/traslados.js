import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { notificarTrasladoPagaduria } from './notificaciones-cliente.js';
export const MOTIVOS_TRASLADO = ['DESPIDO', 'RENUNCIA', 'CAMBIO_EMPLEADOR', 'OTRO'];
let ready = null;
function ensureTraslados() {
    ready ??= pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_TRASLADOS" (
      id_traslado serial primary key,
      id_credito integer not null,
      id_empresa_anterior integer,
      id_empresa_nueva integer,
      fecha_efectiva date not null,
      motivo varchar(30) not null,
      observacion text,
      saldo_traslado numeric(18,2) not null default 0,
      id_usuario integer,
      fec_creacion timestamp not null default now()
    );
    create index if not exists idx_credito_traslados_credito on "Creditos"."TBL_CREDITO_TRASLADOS" (id_credito);
  `).then(() => undefined).catch((err) => { ready = null; throw err; });
    return ready;
}
const nombreEmpresa = (n) => n ?? 'Cobro directo';
/**
 * Moves a credit to another pagaduría (or to cobro directo). Payroll collection reads c.id_empresa, so from now on
 * pending installments go to the new company's cuentas de cobro; notices already issued stay with the old one.
 */
export async function trasladarPagaduria(creditoId, input, usuarioId) {
    await ensureTraslados();
    const client = await pool.connect();
    let resultado;
    try {
        await client.query('begin');
        const c = await client.query(`select c.id_empresa, e.v_razon_social as empresa,
         coalesce((select sum(q.valor_cuota + q.valor_mora - q.valor_pagado) from "Creditos"."TBL_CREDITO_CUOTAS" q
                   where q.id_credito = c.id_credito and q.estado <> 'PAGADA'), 0) as saldo
       from "Creditos"."TBL_CREDITOS" c left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where c.id_credito = $1 for update of c`, [creditoId]);
        const actual = c.rows[0];
        if (!actual)
            throw new SecurityError('Solicitud de credito no encontrada', 404);
        if (actual.id_empresa === input.idEmpresa)
            throw new SecurityError('El crédito ya está en esa pagaduría', 400);
        let empresaNueva = null;
        if (input.idEmpresa !== null) {
            const e = await client.query('select v_razon_social from "Creditos"."TBL_EMPRESAS" where id_empresa = $1', [input.idEmpresa]);
            if (!e.rowCount)
                throw new SecurityError('Empresa no encontrada', 404);
            empresaNueva = e.rows[0].v_razon_social;
        }
        await client.query('update "Creditos"."TBL_CREDITOS" set id_empresa = $1 where id_credito = $2', [input.idEmpresa, creditoId]);
        const t = await client.query(`insert into "Creditos"."TBL_CREDITO_TRASLADOS" (id_credito, id_empresa_anterior, id_empresa_nueva, fecha_efectiva, motivo, observacion, saldo_traslado, id_usuario)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id_traslado`, [creditoId, actual.id_empresa, input.idEmpresa, input.fechaEfectiva, input.motivo, input.observacion?.trim() || null, actual.saldo, usuarioId]);
        await client.query(`insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, estado_anterior, estado_nuevo, observacion, id_usuario) values ($1, 'TRASLADO_PAGADURIA', $2, $3, $4, $5)`, [creditoId, nombreEmpresa(actual.empresa), nombreEmpresa(empresaNueva),
            `Motivo: ${input.motivo}. Fecha efectiva ${input.fechaEfectiva}.${input.observacion?.trim() ? ' ' + input.observacion.trim() : ''}`, usuarioId]);
        await client.query('commit');
        resultado = { id: t.rows[0].id_traslado, empresaAnterior: actual.empresa, empresaNueva, saldo: Number(actual.saldo) };
    }
    catch (err) {
        await client.query('rollback');
        throw err;
    }
    finally {
        client.release();
    }
    await notificarTrasladoPagaduria({ creditoId, empresaAnterior: resultado.empresaAnterior, fechaEfectiva: input.fechaEfectiva, usuarioId });
    return resultado;
}
export async function listTraslados(creditoId) {
    await ensureTraslados();
    const r = await pool.query(`select t.id_traslado as id, ea.v_razon_social as "empresaAnterior", en.v_razon_social as "empresaNueva",
       to_char(t.fecha_efectiva, 'YYYY-MM-DD') as "fechaEfectiva", t.motivo, t.observacion, t.saldo_traslado::float as saldo,
       u.v_nom_completo as usuario, t.fec_creacion as fecha
     from "Creditos"."TBL_CREDITO_TRASLADOS" t
     left join "Creditos"."TBL_EMPRESAS" ea on ea.id_empresa = t.id_empresa_anterior
     left join "Creditos"."TBL_EMPRESAS" en on en.id_empresa = t.id_empresa_nueva
     left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = t.id_usuario
     where t.id_credito = $1 order by t.id_traslado desc`, [creditoId]);
    return r.rows;
}
