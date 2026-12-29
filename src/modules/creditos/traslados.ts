import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { notificarTrasladoPagaduria } from './notificaciones-cliente.js';

export const MOTIVOS_TRASLADO = ['DESPIDO', 'RENUNCIA', 'CAMBIO_EMPLEADOR', 'OTRO'] as const;

export interface TrasladoInput {
  /** null = cobro directo: the credit leaves payroll collection until it is moved to a new employer. */
  idEmpresa: number | null;
  fechaEfectiva: string;
  motivo: (typeof MOTIVOS_TRASLADO)[number];
  observacion?: string | null;
}

let ready: Promise<void> | null = null;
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

const nombreEmpresa = (n: string | null) => n ?? 'Cobro directo';

/**
 * Moves a credit to another pagaduría (or to cobro directo). Payroll collection reads c.id_empresa, so from now on
 * pending installments go to the new company's cuentas de cobro; notices already issued stay with the old one.
 */
export async function trasladarPagaduria(creditoId: number, input: TrasladoInput, usuarioId: number | null) {
  await ensureTraslados();
  const client = await pool.connect();
  let resultado;
  try {
    await client.query('begin');
    const c = await client.query<{ id_empresa: number | null; empresa: string | null; saldo: string; id_empleado_empresa: number | null; identificacion: string }>(
      `select c.id_empresa, e.v_razon_social as empresa, c.id_empleado_empresa, c.v_identificacion_cliente as identificacion,
         coalesce((select sum(q.valor_cuota + q.valor_mora - q.valor_pagado) from "Creditos"."TBL_CREDITO_CUOTAS" q
                   where q.id_credito = c.id_credito and q.estado <> 'PAGADA'), 0) as saldo
       from "Creditos"."TBL_CREDITOS" c left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where c.id_credito = $1 for update of c`, [creditoId]);
    const actual = c.rows[0];
    if (!actual) throw new SecurityError('Solicitud de credito no encontrada', 404);
    if (actual.id_empresa === input.idEmpresa) throw new SecurityError('El crédito ya está en esa pagaduría', 400);
    let empresaNueva: string | null = null;
    if (input.idEmpresa !== null) {
      const e = await client.query<{ v_razon_social: string }>('select v_razon_social from "Creditos"."TBL_EMPRESAS" where id_empresa = $1', [input.idEmpresa]);
      if (!e.rowCount) throw new SecurityError('Empresa no encontrada', 404);
      empresaNueva = e.rows[0].v_razon_social;
    }
    // The employee must already be registered in the new pagaduría: that record carries salary, account and status.
    let empleadoNuevo = actual.id_empleado_empresa;
    if (input.idEmpresa !== null) {
      const emp = await client.query<{ id_empleado_empresa: number }>(
        `select id_empleado_empresa from "Creditos"."TBL_EMPLEADOS_EMPRESA"
         where id_empresa = $1 and regexp_replace(v_identificacion, '\\D', '', 'g') = regexp_replace($2, '\\D', '', 'g') limit 1`,
        [input.idEmpresa, actual.identificacion]);
      if (!emp.rowCount) throw new SecurityError(`Primero registra al empleado en ${empresaNueva} (Empresas → Empleados) y luego traslada el crédito.`, 400);
      empleadoNuevo = emp.rows[0].id_empleado_empresa;
    }
    // The client left the old employer (OTRO may not mean that): deactivate the old record, keeping its history.
    let empleadoInactivado = false;
    if (input.motivo !== 'OTRO' && actual.id_empleado_empresa && (input.idEmpresa === null || actual.id_empleado_empresa !== empleadoNuevo)) {
      const inact = await client.query(
        `update "Creditos"."TBL_EMPLEADOS_EMPRESA" set fec_actualizacion = now(), id_estado = (
           select id_estado from "Creditos"."TBL_ESTADOS" where lower(v_descripcion) in ('inactivo', 'inactiva') order by lower(v_descripcion) = 'inactivo' desc limit 1)
         where id_empleado_empresa = $1 and id_empresa is distinct from $2
           and exists (select 1 from "Creditos"."TBL_ESTADOS" where lower(v_descripcion) in ('inactivo', 'inactiva'))`,
        [actual.id_empleado_empresa, input.idEmpresa]);
      empleadoInactivado = Boolean(inact.rowCount);
    }
    await client.query('update "Creditos"."TBL_CREDITOS" set id_empresa = $1, id_empleado_empresa = $2 where id_credito = $3', [input.idEmpresa, empleadoNuevo, creditoId]);
    const t = await client.query<{ id_traslado: number }>(
      `insert into "Creditos"."TBL_CREDITO_TRASLADOS" (id_credito, id_empresa_anterior, id_empresa_nueva, fecha_efectiva, motivo, observacion, saldo_traslado, id_usuario)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id_traslado`,
      [creditoId, actual.id_empresa, input.idEmpresa, input.fechaEfectiva, input.motivo, input.observacion?.trim() || null, actual.saldo, usuarioId]);
    await client.query(
      `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, estado_anterior, estado_nuevo, observacion, id_usuario) values ($1, 'TRASLADO_PAGADURIA', $2, $3, $4, $5)`,
      [creditoId, nombreEmpresa(actual.empresa), nombreEmpresa(empresaNueva),
        `Motivo: ${input.motivo}. Fecha efectiva ${input.fechaEfectiva}.${input.observacion?.trim() ? ' ' + input.observacion.trim() : ''}`, usuarioId]);
    await client.query('commit');
    resultado = { id: t.rows[0].id_traslado, empresaAnterior: actual.empresa, empresaNueva, saldo: Number(actual.saldo), empleadoInactivado };
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  await notificarTrasladoPagaduria({ creditoId, empresaAnterior: resultado.empresaAnterior, fechaEfectiva: input.fechaEfectiva, usuarioId });
  return resultado;
}

export async function listTraslados(creditoId: number) {
  await ensureTraslados();
  const r = await pool.query(
    `select t.id_traslado as id, ea.v_razon_social as "empresaAnterior", en.v_razon_social as "empresaNueva",
       to_char(t.fecha_efectiva, 'YYYY-MM-DD') as "fechaEfectiva", t.motivo, t.observacion, t.saldo_traslado::float as saldo,
       u.v_nom_completo as usuario, t.fec_creacion as fecha
     from "Creditos"."TBL_CREDITO_TRASLADOS" t
     left join "Creditos"."TBL_EMPRESAS" ea on ea.id_empresa = t.id_empresa_anterior
     left join "Creditos"."TBL_EMPRESAS" en on en.id_empresa = t.id_empresa_nueva
     left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = t.id_usuario
     where t.id_credito = $1 order by t.id_traslado desc`, [creditoId]);
  return r.rows;
}
