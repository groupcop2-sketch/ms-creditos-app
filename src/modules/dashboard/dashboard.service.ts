import { enLineaSql, ensureLineasNegocio, inversionistaEnLineaSql } from '../lineas-negocio/lineas-negocio.js';
import { pool } from '../../lib/db.js';

type DashboardFilters = {
  fechaInicio?: string;
  fechaFin?: string;
};

type CarteraFilters = DashboardFilters & {
  idEmpresa?: number;
  idProducto?: number;
  idSocio?: number;
  estado?: string;
};

async function ensureCarteraReportColumns() {
  await pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_PAGOS" (
      id_credito_pago serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      fecha_pago date not null,
      valor_pago numeric(18,2) not null,
      saldo_favor numeric(18,2) not null default 0,
      medio_pago varchar(80) null,
      referencia_pago varchar(160) null,
      observacion text null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    )
  `);
  await pool.query(`
    alter table "Creditos"."TBL_CREDITO_PAGOS"
      add column if not exists saldo_favor numeric(18,2) not null default 0
  `);
}

async function ensureOperationalDashboardTables() {
  await pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_DECISIONES" (
      id_credito_decision serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      decision varchar(40) not null,
      monto_aprobado numeric(18,2) null,
      plazo_aprobado integer null,
      tasa_aprobada numeric(10,5) null,
      cuota_aprobada numeric(18,2) null,
      observacion text null,
      id_usuario integer null,
      requiere_comite boolean not null default false,
      votos_requeridos integer null,
      estado_comite varchar(30) null,
      fec_creacion timestamp without time zone not null default now()
    )
  `);
  await pool.query(`alter table "Creditos"."TBL_CREDITO_DECISIONES" add column if not exists requiere_comite boolean not null default false`);
  await pool.query(`alter table "Creditos"."TBL_CREDITO_DECISIONES" add column if not exists votos_requeridos integer null`);
  await pool.query(`alter table "Creditos"."TBL_CREDITO_DECISIONES" add column if not exists estado_comite varchar(30) null`);
  await pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_DESEMBOLSOS" (
      id_credito_desembolso serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      valor_desembolso numeric(18,2) not null,
      fecha_desembolso date not null,
      banco_destino varchar(120) null,
      tipo_cuenta varchar(40) null,
      numero_cuenta varchar(80) null,
      referencia_pago varchar(160) null,
      numero_orden varchar(80) null,
      estado_desembolso varchar(30) not null default 'EJECUTADO',
      fecha_orden date null,
      fecha_ejecucion date null,
      comprobante_pago varchar(180) null,
      observacion text null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    )
  `);
  await pool.query(`
    alter table "Creditos"."TBL_CREDITO_DESEMBOLSOS"
      add column if not exists numero_orden varchar(80) null,
      add column if not exists estado_desembolso varchar(30) not null default 'EJECUTADO',
      add column if not exists fecha_orden date null,
      add column if not exists fecha_ejecucion date null,
      add column if not exists comprobante_pago varchar(180) null
  `);
  await pool.query(`
    create table if not exists "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" (
      id_credito_liquidacion_final serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      numero_version integer not null,
      estado varchar(30) not null default 'VIGENTE',
      monto_solicitado numeric(18,2) not null,
      monto_aprobado numeric(18,2) null,
      plazo integer not null,
      tasa_mensual numeric(10,5) not null default 0,
      cuota numeric(18,2) not null,
      cargos_financiados numeric(18,2) not null default 0,
      descuentos_desembolso numeric(18,2) not null default 0,
      iva numeric(18,2) not null default 0,
      valor_desembolso numeric(18,2) not null,
      valor_credito numeric(18,2) not null,
      total_intereses numeric(18,2) not null default 0,
      total_pagar numeric(18,2) not null default 0,
      conceptos jsonb not null default '[]'::jsonb,
      plan_pagos jsonb not null default '[]'::jsonb,
      observacion text null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    )
  `);
}

/** Share a of b in %, two decimals; 0 when there is no base. */
export const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 100 : 0);

/** Traffic light against a target: BUENO within `bueno`, ALERTA within `alerta`, else CRITICO. */
export const nivel = (v: number, bueno: number, alerta: number, mayorEsMejor = false) =>
  (mayorEsMejor ? v >= bueno : v <= bueno) ? 'BUENO' : (mayorEsMejor ? v >= alerta : v <= alerta) ? 'ALERTA' : 'CRITICO';

// Targets for consumer/payroll lending, in %: ICV under 5, >90 days under 3, collect 95+ of what fell due, no employer over 30.
export const METAS = { icv: 5, icv90: 3, eficienciaRecaudo: 95, concentracion: 30 };

/**
 * Financial KPIs. Stocks (portfolio, mora) are as of today; flows (placement, collection,
 * approval) use the period, or all history when no dates are given (same as the cards above).
 * Portfolio = capital still owed on disbursed credits; mora buckets go by the credit's oldest overdue day.
 */
async function indicadoresFinancieros(params: (string | null)[], L: (col: string) => string, lineas: number[] | null) {
  const desde = `coalesce($1::date, '1900-01-01'::date)`;
  const hasta = `coalesce($2::date, current_date)`;
  const [cartera, colocacion, aprobacion, recaudo, concentracion, capital] = await Promise.all([
    pool.query(
      `with x as (
         select q.id_credito, max(q.dias_mora) mora, sum(greatest(q.capital - q.capital_pagado, 0)) cap
         from "Creditos"."TBL_CREDITO_CUOTAS" q
         inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
         where q.estado <> 'PAGADA' and c.v_estado_solicitud = 'DESEMBOLSADO' and ${L('q.id_credito')}
         group by q.id_credito)
       select coalesce(sum(cap), 0)::numeric cartera, count(*)::int creditos,
         coalesce(sum(cap) filter (where mora > 0), 0)::numeric mora1,
         coalesce(sum(cap) filter (where mora > 30), 0)::numeric mora30,
         coalesce(sum(cap) filter (where mora > 90), 0)::numeric mora90,
         count(*) filter (where mora > 30)::int creditos30
       from x`
    ),
    pool.query(
      `select count(*)::int n, coalesce(sum(d.valor_desembolso), 0)::numeric valor,
         coalesce(avg(c.num_plazo), 0)::numeric plazo,
         coalesce(sum(c.val_tasa * d.valor_desembolso) / nullif(sum(d.valor_desembolso), 0), 0)::numeric tasa,
         coalesce(avg(d.fecha_desembolso::date - c.fec_radicacion::date), 0)::numeric dias
       from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = d.id_credito
       where d.estado_desembolso <> 'ANULADO' and ${L('d.id_credito')}
         and d.fecha_desembolso between ${desde} and ${hasta}`,
      params
    ),
    pool.query(
      `select count(*) filter (where v_estado_solicitud in ('APROBADO', 'DESEMBOLSADO', 'PAGADO'))::int aprobados,
         count(*) filter (where v_estado_solicitud = 'RECHAZADO')::int rechazados
       from "Creditos"."TBL_CREDITOS" c
       where ${L('c.id_credito')} and c.fec_radicacion::date between ${desde} and ${hasta}`,
      params
    ),
    pool.query(
      `select coalesce(sum(q.valor_cuota), 0)::numeric esperado, coalesce(sum(least(q.valor_pagado, q.valor_cuota)), 0)::numeric pagado
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       where c.v_estado_solicitud in ('DESEMBOLSADO', 'PAGADO') and ${L('q.id_credito')}
         and q.fecha_vencimiento between ${desde} and least(${hasta}, current_date)`,
      params
    ),
    pool.query(
      `select coalesce(e.v_razon_social, 'Sin empresa') nombre, sum(greatest(q.capital - q.capital_pagado, 0))::numeric cap
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where q.estado <> 'PAGADA' and c.v_estado_solicitud = 'DESEMBOLSADO' and ${L('q.id_credito')}
       group by 1 order by 2 desc limit 1`
    ),
    pool.query(`select coalesce(sum(val_monto), 0)::numeric capital from "Creditos"."TBL_INVERSIONES" where ${inversionistaEnLineaSql(lineas, 'id_inversionista')}`)
  ]);
  const k = cartera.rows[0], col = colocacion.rows[0], ap = aprobacion.rows[0], rc = recaudo.rows[0];
  const total = Number(k.cartera);
  const top = concentracion.rows[0];
  return {
    carteraBruta: total,
    creditosActivos: k.creditos,
    carteraMora1: Number(k.mora1),
    carteraMora30: Number(k.mora30),
    carteraMora90: Number(k.mora90),
    creditosMora30: k.creditos30,
    indiceMora: pct(Number(k.mora1), total),
    icv: pct(Number(k.mora30), total),
    icv90: pct(Number(k.mora90), total),
    colocacion: { cantidad: col.n, valor: Number(col.valor), ticketPromedio: col.n ? Math.round(Number(col.valor) / col.n) : 0,
      plazoPromedio: Math.round(Number(col.plazo) * 10) / 10, tasaPromedio: Math.round(Number(col.tasa) * 100) / 100,
      diasRadicacionDesembolso: Math.round(Number(col.dias) * 10) / 10 },
    tasaAprobacion: pct(ap.aprobados, ap.aprobados + ap.rechazados),
    aprobados: ap.aprobados,
    rechazados: ap.rechazados,
    recaudoEsperado: Number(rc.esperado),
    recaudoCumplido: Number(rc.pagado),
    eficienciaRecaudo: pct(Number(rc.pagado), Number(rc.esperado)),
    concentracion: top ? { nombre: top.nombre, participacion: pct(Number(top.cap), total) } : null,
    // shortcut: capital is all investments ever registered (no withdrawals table), revisit if withdrawals get tracked.
    usoCapital: pct(total, Number(capital.rows[0].capital)),
    niveles: {
      icv: nivel(pct(Number(k.mora30), total), METAS.icv, 10),
      icv90: nivel(pct(Number(k.mora90), total), METAS.icv90, 6),
      eficienciaRecaudo: Number(rc.esperado) > 0 ? nivel(pct(Number(rc.pagado), Number(rc.esperado)), METAS.eficienciaRecaudo, 85, true) : null,
      concentracion: top ? nivel(pct(Number(top.cap), total), METAS.concentracion, 50) : null
    },
    metas: METAS
  };
}

export async function getDashboardGerencial(filters: DashboardFilters, lineas: number[] | null = null) {
  await ensureLineasNegocio();
  const L = (col: string) => enLineaSql(lineas, col);
  await ensureCarteraReportColumns();
  await ensureOperationalDashboardTables();
  const params = [filters.fechaInicio || null, filters.fechaFin || null];
  const creditFilter = `($1::date is null or c.fec_radicacion::date >= $1::date)
    and ($2::date is null or c.fec_radicacion::date <= $2::date)
    and ${L('c.id_credito')}`;
  const sinRechazados = `coalesce(c.v_estado_solicitud, '') not in ('RECHAZADO', 'CANCELADO')`;

  const [indicators, investors, states, monthly, companies, products, carteraResumen, vencida, proximos, recaudoMensual, carteraEmpresas, carteraProductos, carteraSocios, desembolsos, comitePendiente, liquidacionesPendientes, documentosPendientes, moraEdades, pendientesRol, recaudoPagaduria] = await Promise.all([
    pool.query<{
      solicitudes: string;
      monto_solicitado: string;
      saldo_cartera: string;
      recaudo: string;
      cuota_promedio: string;
    }>(
      // Rejected/cancelled requests are not placement; balance is capital still owed on disbursed credits; collection is real payments.
      `select count(*)::int as solicitudes,
        coalesce(sum(c.val_monto_solicitado) filter (where coalesce(c.v_estado_solicitud, '') not in ('RECHAZADO', 'CANCELADO')), 0)::numeric as monto_solicitado,
        (select coalesce(sum(greatest(q.capital - q.capital_pagado, 0)), 0) from "Creditos"."TBL_CREDITO_CUOTAS" q
          inner join "Creditos"."TBL_CREDITOS" cc on cc.id_credito = q.id_credito
          where q.estado <> 'PAGADA' and cc.v_estado_solicitud = 'DESEMBOLSADO' and ${L('q.id_credito')})::numeric as saldo_cartera,
        (select coalesce(sum(p.valor_pago - p.saldo_favor), 0) from "Creditos"."TBL_CREDITO_PAGOS" p
          where p.estado_pago <> 'REVERSADO' and ${L('p.id_credito')}
            and ($1::date is null or p.fecha_pago >= $1::date) and ($2::date is null or p.fecha_pago <= $2::date))::numeric as recaudo,
        coalesce(avg(c.val_cuota_estimada), 0)::numeric as cuota_promedio
       from "Creditos"."TBL_CREDITOS" c where ${creditFilter}`,
      params
    ),
    pool.query<{ capital: string }>(
      `select coalesce(sum(val_monto), 0)::numeric as capital
       from "Creditos"."TBL_INVERSIONES"
       where ${inversionistaEnLineaSql(lineas, 'id_inversionista')}
         and ($1::date is null or fec_inversion::date >= $1::date)
         and ($2::date is null or fec_inversion::date <= $2::date)`,
      params
    ),
    pool.query<{ estado: string; cantidad: string; monto: string }>(
      `select coalesce(c.v_estado_solicitud, 'SOLICITADO') as estado,
        count(*)::int as cantidad, coalesce(sum(c.val_monto_solicitado), 0)::numeric as monto
       from "Creditos"."TBL_CREDITOS" c where ${creditFilter}
       group by coalesce(c.v_estado_solicitud, 'SOLICITADO') order by cantidad desc`,
      params
    ),
    pool.query<{ periodo: string; cantidad: string; monto: string }>(
      // Placement = money actually disbursed per month, not requested amounts (those include rejections).
      `select to_char(date_trunc('month', d.fecha_desembolso), 'YYYY-MM') as periodo,
        count(*)::int as cantidad, coalesce(sum(d.valor_desembolso), 0)::numeric as monto
       from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d
       where d.estado_desembolso <> 'ANULADO' and ${L('d.id_credito')}
         and ($1::date is null or d.fecha_desembolso >= $1::date) and ($2::date is null or d.fecha_desembolso <= $2::date)
       group by date_trunc('month', d.fecha_desembolso)
       order by date_trunc('month', d.fecha_desembolso)`,
      params
    ),
    pool.query<{ empresa: string; cantidad: string; monto: string }>(
      `select coalesce(e.v_razon_social, 'Sin empresa') as empresa,
        count(*)::int as cantidad, coalesce(sum(c.val_monto_solicitado), 0)::numeric as monto
       from "Creditos"."TBL_CREDITOS" c
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where ${creditFilter} and ${sinRechazados}
       group by coalesce(e.v_razon_social, 'Sin empresa')
       order by monto desc limit 8`,
      params
    ),
    pool.query<{ producto: string; cantidad: string; monto: string }>(
      `select p.nombre as producto, count(*)::int as cantidad,
        coalesce(sum(c.val_monto_solicitado), 0)::numeric as monto
       from "Creditos"."TBL_CREDITOS" c
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
       where ${creditFilter} and ${sinRechazados}
       group by p.nombre order by monto desc limit 6`,
      params
    ),
    pool.query<{
      cartera_vencida: string;
      proximos_vencimientos: string;
      recaudo_hoy: string;
      recaudo_mes: string;
      saldo_favor: string;
    }>(
      `select
        coalesce((select sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0))
          from "Creditos"."TBL_CREDITO_CUOTAS" q
          where q.estado in ('VENCIDA', 'EN_MORA') and ${L('q.id_credito')}), 0)::numeric as cartera_vencida,
        coalesce((select sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0))
          from "Creditos"."TBL_CREDITO_CUOTAS" q
          where q.estado <> 'PAGADA' and ${L('q.id_credito')} and q.fecha_vencimiento between current_date and current_date + interval '15 days'), 0)::numeric as proximos_vencimientos,
        coalesce((select sum(p.valor_pago - p.saldo_favor)
          from "Creditos"."TBL_CREDITO_PAGOS" p
          where p.fecha_pago = current_date and p.estado_pago <> 'REVERSADO' and ${L('p.id_credito')}), 0)::numeric as recaudo_hoy,
        coalesce((select sum(p.valor_pago - p.saldo_favor)
          from "Creditos"."TBL_CREDITO_PAGOS" p
          where p.estado_pago <> 'REVERSADO' and ${L('p.id_credito')} and date_trunc('month', p.fecha_pago::timestamp) = date_trunc('month', current_date::timestamp)), 0)::numeric as recaudo_mes,
        coalesce((select sum(p.saldo_favor) from "Creditos"."TBL_CREDITO_PAGOS" p where ${L('p.id_credito')}), 0)::numeric as saldo_favor`
    ),
    pool.query<{ credito: string; cliente: string; empresa: string; fecha_vencimiento: string; dias_mora: number; saldo: string }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, coalesce(e.v_razon_social, 'Sin empresa') as empresa,
        min(q.fecha_vencimiento)::text as fecha_vencimiento, max(q.dias_mora)::int as dias_mora,
        sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0))::numeric as saldo
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where q.estado in ('VENCIDA', 'EN_MORA') and ${L('q.id_credito')}
       group by c.consecutivo, c.v_nombre_cliente, coalesce(e.v_razon_social, 'Sin empresa')
       order by saldo desc limit 10`
    ),
    pool.query<{ credito: string; cliente: string; producto: string; fecha_vencimiento: string; saldo: string }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, pc.nombre as producto,
        q.fecha_vencimiento::text as fecha_vencimiento,
        greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)::numeric as saldo
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" pc on pc.id_producto_credito = c.id_producto_credito
       where q.estado <> 'PAGADA' and ${L('q.id_credito')} and q.fecha_vencimiento between current_date and current_date + interval '15 days'
       order by q.fecha_vencimiento, saldo desc limit 10`
    ),
    pool.query<{ periodo: string; valor: string; saldo_favor: string }>(
      `select to_char(date_trunc('month', fecha_pago), 'YYYY-MM') as periodo,
        coalesce(sum(valor_pago - saldo_favor), 0)::numeric as valor,
        coalesce(sum(saldo_favor), 0)::numeric as saldo_favor
       from "Creditos"."TBL_CREDITO_PAGOS"
       where ${L('id_credito')} and ($1::date is null or fecha_pago >= $1::date)
         and ($2::date is null or fecha_pago <= $2::date)
       group by date_trunc('month', fecha_pago)
       order by date_trunc('month', fecha_pago)`,
      params
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string; vencido: string }>(
      `select coalesce(e.v_razon_social, 'Sin empresa') as nombre, count(distinct c.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo,
        coalesce(sum(case when q.estado in ('VENCIDA', 'EN_MORA') then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as vencido
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where q.estado <> 'PAGADA' and ${L('q.id_credito')}
       group by coalesce(e.v_razon_social, 'Sin empresa')
       order by saldo desc limit 10`
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string; vencido: string }>(
      `select pc.nombre, count(distinct c.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo,
        coalesce(sum(case when q.estado in ('VENCIDA', 'EN_MORA') then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as vencido
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" pc on pc.id_producto_credito = c.id_producto_credito
       where q.estado <> 'PAGADA' and ${L('q.id_credito')}
       group by pc.nombre
       order by saldo desc limit 10`
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string }>(
      `select i.v_nombre_completo as nombre, count(distinct f.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) * (f.valor_asignado / nullif(c.val_monto_solicitado, 0))), 0)::numeric as saldo
       from "Creditos"."TBL_CREDITO_FONDEO" f
       inner join "Creditos"."TBL_INVERSIONES" inv on inv.id_inversion = f.id_inversion
       inner join "Creditos"."TBL_INVERSIONISTAS" i on i.id_inversionista = inv.id_inversionista
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = f.id_credito
       inner join "Creditos"."TBL_CREDITO_CUOTAS" q on q.id_credito = c.id_credito
       where q.estado <> 'PAGADA' and ${L('q.id_credito')}
       group by i.v_nombre_completo
       order by saldo desc limit 10`
    ),
    pool.query<{ cantidad: string; valor: string; pendientes_comprobante: string }>(
      `select count(*)::int as cantidad,
        coalesce(sum(valor_desembolso), 0)::numeric as valor,
        count(*) filter (where comprobante_pago is null or comprobante_pago = '')::int as pendientes_comprobante
       from "Creditos"."TBL_CREDITO_DESEMBOLSOS"
       where estado_desembolso <> 'ANULADO' and ${L('id_credito')}
         and ($1::date is null or fecha_desembolso >= $1::date)
         and ($2::date is null or fecha_desembolso <= $2::date)`,
      params
    ),
    pool.query<{ cantidad: string; monto: string }>(
      `select count(distinct c.id_credito)::int as cantidad,
        coalesce(sum(c.val_monto_solicitado), 0)::numeric as monto
       from "Creditos"."TBL_CREDITOS" c
       where c.v_estado_solicitud = 'COMITE_PENDIENTE' and ${L('c.id_credito')}`
    ),
    pool.query<{ cantidad: string; valor_desembolso: string }>(
      `select count(*)::int as cantidad, coalesce(sum(l.valor_desembolso), 0)::numeric as valor_desembolso
       from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" l
       where l.estado = 'VIGENTE' and ${L('l.id_credito')}
         and not exists (
           select 1 from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d
           where d.id_credito = l.id_credito and d.estado_desembolso <> 'ANULADO'
         )`
    ),
    pool.query<{ cantidad: string }>(
      `select count(*)::int as cantidad
       from "Creditos"."TBL_CREDITO_DOCUMENTOS"
       where estado_documento not in ('APROBADO', 'VALIDADO') and ${L('id_credito')}
         and id_credito in (select id_credito from "Creditos"."TBL_CREDITOS" where coalesce(v_estado_solicitud, '') not in ('RECHAZADO', 'CANCELADO', 'PAGADO'))`
    ).catch(() => ({ rows: [{ cantidad: '0' }] })),
    pool.query<{ rango: string; cantidad: string; saldo: string }>(
      `select case
          when q.dias_mora between 1 and 30 then '1-30'
          when q.dias_mora between 31 and 60 then '31-60'
          when q.dias_mora between 61 and 90 then '61-90'
          when q.dias_mora > 90 then '+90'
          else 'Sin mora'
        end as rango,
        count(distinct q.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       where q.estado <> 'PAGADA' and ${L('q.id_credito')}
       group by 1
       order by min(q.dias_mora)`
    ),
    pool.query<{ rol: string; cantidad: string; valor: string }>(
      `select case
          when c.v_estado_solicitud in ('SOLICITADO', 'RADICADO', 'DOCUMENTOS') then 'Asesor'
          when c.v_estado_solicitud in ('EN_ESTUDIO', 'ESTUDIO', 'ANALISIS') then 'Analista'
          when c.v_estado_solicitud = 'COMITE_PENDIENTE' then 'Comite'
          when c.v_estado_solicitud in ('EN_APROBACION', 'APROBADO') then 'Tesoreria'
          when c.v_estado_solicitud in ('DESEMBOLSADO', 'EN_CARTERA') then 'Cartera'
          else 'Operacion'
        end as rol,
        count(*)::int as cantidad,
        coalesce(sum(c.val_monto_solicitado), 0)::numeric as valor
       from "Creditos"."TBL_CREDITOS" c
       where coalesce(c.v_estado_solicitud, '') not in ('RECHAZADO', 'CANCELADO', 'PAGADO') and ${L('c.id_credito')}
       group by 1
       order by cantidad desc`
    ),
    pool.query<{ nombre: string; valor: string; pagos: string }>(
      `select coalesce(e.v_razon_social, 'Sin empresa') as nombre,
        coalesce(sum(p.valor_pago - p.saldo_favor), 0)::numeric as valor,
        count(*)::int as pagos
       from "Creditos"."TBL_CREDITO_PAGOS" p
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = p.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where ${L('c.id_credito')} and ($1::date is null or p.fecha_pago >= $1::date)
         and ($2::date is null or p.fecha_pago <= $2::date)
       group by coalesce(e.v_razon_social, 'Sin empresa')
       order by valor desc limit 8`,
      params
    )
  ]);

  const row = indicators.rows[0];
  const desembolsoRow = desembolsos.rows[0];
  const comiteRow = comitePendiente.rows[0];
  const liquidacionRow = liquidacionesPendientes.rows[0];
  const documentosRow = documentosPendientes.rows[0];
  const alertas = [
    { tipo: 'COMITE', titulo: 'Aprobaciones de comite', cantidad: Number(comiteRow?.cantidad ?? 0), valor: Number(comiteRow?.monto ?? 0), severidad: Number(comiteRow?.cantidad ?? 0) > 0 ? 'ALTA' : 'INFO' },
    { tipo: 'LIQUIDACION', titulo: 'Liquidaciones sin desembolso', cantidad: Number(liquidacionRow?.cantidad ?? 0), valor: Number(liquidacionRow?.valor_desembolso ?? 0), severidad: Number(liquidacionRow?.cantidad ?? 0) > 0 ? 'MEDIA' : 'INFO' },
    { tipo: 'DESEMBOLSO', titulo: 'Desembolsos sin comprobante', cantidad: Number(desembolsoRow?.pendientes_comprobante ?? 0), valor: 0, severidad: Number(desembolsoRow?.pendientes_comprobante ?? 0) > 0 ? 'MEDIA' : 'INFO' },
    { tipo: 'DOCUMENTOS', titulo: 'Documentos pendientes', cantidad: Number(documentosRow?.cantidad ?? 0), valor: 0, severidad: Number(documentosRow?.cantidad ?? 0) > 0 ? 'MEDIA' : 'INFO' }
  ];
  return {
    indicadores: {
      solicitudes: Number(row.solicitudes),
      montoSolicitado: Number(row.monto_solicitado),
      capitalInversionistas: Number(investors.rows[0]?.capital ?? 0),
      saldoCartera: Number(row.saldo_cartera),
      recaudo: Number(row.recaudo),
      cuotaPromedio: Number(row.cuota_promedio),
      carteraVencida: Number(carteraResumen.rows[0]?.cartera_vencida ?? 0),
      proximosVencimientos: Number(carteraResumen.rows[0]?.proximos_vencimientos ?? 0),
      recaudoHoy: Number(carteraResumen.rows[0]?.recaudo_hoy ?? 0),
      recaudoMes: Number(carteraResumen.rows[0]?.recaudo_mes ?? 0),
      saldoFavor: Number(carteraResumen.rows[0]?.saldo_favor ?? 0),
      desembolsosPeriodo: Number(desembolsoRow?.valor ?? 0),
      cantidadDesembolsos: Number(desembolsoRow?.cantidad ?? 0),
      comitePendiente: Number(comiteRow?.cantidad ?? 0),
      valorComitePendiente: Number(comiteRow?.monto ?? 0),
      liquidacionesPendientes: Number(liquidacionRow?.cantidad ?? 0),
      valorLiquidacionesPendientes: Number(liquidacionRow?.valor_desembolso ?? 0),
      documentosPendientes: Number(documentosRow?.cantidad ?? 0)
    },
    estados: states.rows.map((item) => ({ estado: item.estado, cantidad: Number(item.cantidad), monto: Number(item.monto) })),
    mensual: monthly.rows.map((item) => ({ periodo: item.periodo, cantidad: Number(item.cantidad), monto: Number(item.monto) })),
    empresas: companies.rows.map((item) => ({ empresa: item.empresa, cantidad: Number(item.cantidad), monto: Number(item.monto) })),
    productos: products.rows.map((item) => ({ producto: item.producto, cantidad: Number(item.cantidad), monto: Number(item.monto) })),
    cartera: {
      vencida: vencida.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, empresa: item.empresa, fechaVencimiento: item.fecha_vencimiento, diasMora: item.dias_mora, saldo: Number(item.saldo) })),
      proximosVencimientos: proximos.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, producto: item.producto, fechaVencimiento: item.fecha_vencimiento, saldo: Number(item.saldo) })),
      recaudoMensual: recaudoMensual.rows.map((item) => ({ periodo: item.periodo, valor: Number(item.valor), saldoFavor: Number(item.saldo_favor) })),
      porEmpresa: carteraEmpresas.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo), vencido: Number(item.vencido) })),
      porProducto: carteraProductos.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo), vencido: Number(item.vencido) })),
      porSocio: carteraSocios.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo) }))
    },
    moraEdades: moraEdades.rows.map((item) => ({ rango: item.rango, cantidad: Number(item.cantidad), saldo: Number(item.saldo) })),
    pendientesRol: pendientesRol.rows.map((item) => ({ rol: item.rol, cantidad: Number(item.cantidad), valor: Number(item.valor) })),
    recaudoPagaduria: recaudoPagaduria.rows.map((item) => ({ nombre: item.nombre, valor: Number(item.valor), pagos: Number(item.pagos) })),
    alertas,
    financieros: await indicadoresFinancieros(params, L, lineas)
  };
}

export async function getReporteCartera(filters: CarteraFilters, lineas: number[] | null = null) {
  await ensureLineasNegocio();
  const L = (col: string) => enLineaSql(lineas, col);
  await ensureCarteraReportColumns();
  const params = [
    filters.fechaInicio || null,
    filters.fechaFin || null,
    filters.idEmpresa || null,
    filters.idProducto || null,
    filters.idSocio || null,
    filters.estado || null
  ];
  const cuotaFilter = `($1::date is null or q.fecha_vencimiento >= $1::date)
    and ($2::date is null or q.fecha_vencimiento <= $2::date)
    and ($3::int is null or c.id_empresa = $3::int)
    and ($4::int is null or c.id_producto_credito = $4::int)
    and ($5::int is null or exists (
      select 1 from "Creditos"."TBL_CREDITO_FONDEO" fx
      inner join "Creditos"."TBL_INVERSIONES" ix on ix.id_inversion = fx.id_inversion
      where fx.id_credito = c.id_credito and ix.id_inversionista = $5::int
    ))
    and ($6::varchar is null or q.estado = $6::varchar)
    and ${L('c.id_credito')}`;

  const [catalogos, resumen, cuotas, recaudos, empresas, productos, socios] = await Promise.all([
    Promise.all([
      pool.query<{ id: number; nombre: string }>('select id_empresa as id, v_razon_social as nombre from "Creditos"."TBL_EMPRESAS" order by v_razon_social'),
      pool.query<{ id: number; nombre: string }>(`select id_producto_credito as id, nombre from "Creditos"."TBL_PRODUCTOS_CREDITO" where ${lineas ? (lineas.length ? `id_linea_negocio in (${lineas.map(Number).join(',')})` : 'false') : 'true'} order by nombre`),
      pool.query<{ id: number; nombre: string }>(`select id_inversionista as id, v_nombre_completo as nombre from "Creditos"."TBL_INVERSIONISTAS" where ${inversionistaEnLineaSql(lineas, 'id_inversionista')} order by v_nombre_completo`)
    ]),
    pool.query<{
      saldo_total: string;
      saldo_vencido: string;
      saldo_proximo: string;
      cuotas_pendientes: string;
      saldo_favor: string;
    }>(
      `select
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo_total,
        coalesce(sum(case when q.estado in ('VENCIDA', 'EN_MORA') then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as saldo_vencido,
        coalesce(sum(case when q.estado <> 'PAGADA' and q.fecha_vencimiento between current_date and current_date + interval '15 days' then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as saldo_proximo,
        count(*) filter (where q.estado <> 'PAGADA')::int as cuotas_pendientes,
        coalesce((select sum(p.saldo_favor) from "Creditos"."TBL_CREDITO_PAGOS" p where ${L('p.id_credito')}), 0)::numeric as saldo_favor
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       where ${cuotaFilter}`,
      params
    ),
    pool.query<{
      credito: string;
      cliente: string;
      empresa: string;
      producto: string;
      numero_cuota: number;
      fecha_vencimiento: string;
      estado: string;
      dias_mora: number;
      valor_cuota: string;
      valor_mora: string;
      valor_pagado: string;
      saldo: string;
    }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente,
        coalesce(e.v_razon_social, 'Sin empresa') as empresa, pc.nombre as producto,
        q.numero_cuota, q.fecha_vencimiento::text as fecha_vencimiento, q.estado, q.dias_mora,
        q.valor_cuota, q.valor_mora, q.valor_pagado,
        greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)::numeric as saldo
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" pc on pc.id_producto_credito = c.id_producto_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where ${cuotaFilter}
       order by q.fecha_vencimiento, q.estado, saldo desc
       limit 300`,
      params
    ),
    pool.query<{ fecha_pago: string; credito: string; cliente: string; valor_pago: string; saldo_favor: string; medio_pago: string | null }>(
      `select p.fecha_pago::text as fecha_pago, c.consecutivo as credito, c.v_nombre_cliente as cliente,
        p.valor_pago, p.saldo_favor, p.medio_pago
       from "Creditos"."TBL_CREDITO_PAGOS" p
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = p.id_credito
       where ${L('c.id_credito')} and ($1::date is null or p.fecha_pago >= $1::date)
         and ($2::date is null or p.fecha_pago <= $2::date)
         and ($3::int is null or c.id_empresa = $3::int)
         and ($4::int is null or c.id_producto_credito = $4::int)
         and ($5::int is null or exists (
           select 1 from "Creditos"."TBL_CREDITO_FONDEO" fx
           inner join "Creditos"."TBL_INVERSIONES" ix on ix.id_inversion = fx.id_inversion
           where fx.id_credito = c.id_credito and ix.id_inversionista = $5::int
         ))
       order by p.fecha_pago desc, p.id_credito_pago desc
       limit 120`,
      params
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string; vencido: string }>(
      `select coalesce(e.v_razon_social, 'Sin empresa') as nombre, count(distinct c.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo,
        coalesce(sum(case when q.estado in ('VENCIDA', 'EN_MORA') then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as vencido
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where ${cuotaFilter}
       group by coalesce(e.v_razon_social, 'Sin empresa')
       order by saldo desc limit 50`,
      params
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string; vencido: string }>(
      `select pc.nombre, count(distinct c.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)), 0)::numeric as saldo,
        coalesce(sum(case when q.estado in ('VENCIDA', 'EN_MORA') then greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) else 0 end), 0)::numeric as vencido
       from "Creditos"."TBL_CREDITO_CUOTAS" q
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" pc on pc.id_producto_credito = c.id_producto_credito
       where ${cuotaFilter}
       group by pc.nombre
       order by saldo desc limit 50`,
      params
    ),
    pool.query<{ nombre: string; cantidad: string; saldo: string }>(
      `select i.v_nombre_completo as nombre, count(distinct f.id_credito)::int as cantidad,
        coalesce(sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0) * (f.valor_asignado / nullif(c.val_monto_solicitado, 0))), 0)::numeric as saldo
       from "Creditos"."TBL_CREDITO_FONDEO" f
       inner join "Creditos"."TBL_INVERSIONES" inv on inv.id_inversion = f.id_inversion
       inner join "Creditos"."TBL_INVERSIONISTAS" i on i.id_inversionista = inv.id_inversionista
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = f.id_credito
       inner join "Creditos"."TBL_CREDITO_CUOTAS" q on q.id_credito = c.id_credito
       where ${cuotaFilter}
       group by i.v_nombre_completo
       order by saldo desc limit 50`,
      params
    )
  ]);

  const row = resumen.rows[0];
  return {
    filtros: {
      empresas: catalogos[0].rows,
      productos: catalogos[1].rows,
      socios: catalogos[2].rows,
      estados: ['PENDIENTE', 'ABONO_PARCIAL', 'VENCIDA', 'EN_MORA', 'PAGADA']
    },
    resumen: {
      saldoTotal: Number(row?.saldo_total ?? 0),
      saldoVencido: Number(row?.saldo_vencido ?? 0),
      saldoProximo: Number(row?.saldo_proximo ?? 0),
      cuotasPendientes: Number(row?.cuotas_pendientes ?? 0),
      saldoFavor: Number(row?.saldo_favor ?? 0)
    },
    cuotas: cuotas.rows.map((item) => ({
      credito: item.credito,
      cliente: item.cliente,
      empresa: item.empresa,
      producto: item.producto,
      numeroCuota: item.numero_cuota,
      fechaVencimiento: item.fecha_vencimiento,
      estado: item.estado,
      diasMora: item.dias_mora,
      valorCuota: Number(item.valor_cuota),
      valorMora: Number(item.valor_mora),
      valorPagado: Number(item.valor_pagado),
      saldo: Number(item.saldo)
    })),
    recaudos: recaudos.rows.map((item) => ({
      fechaPago: item.fecha_pago,
      credito: item.credito,
      cliente: item.cliente,
      valorPago: Number(item.valor_pago),
      saldoFavor: Number(item.saldo_favor),
      medioPago: item.medio_pago
    })),
    porEmpresa: empresas.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo), vencido: Number(item.vencido) })),
    porProducto: productos.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo), vencido: Number(item.vencido) })),
    porSocio: socios.rows.map((item) => ({ nombre: item.nombre, cantidad: Number(item.cantidad), saldo: Number(item.saldo) }))
  };
}


export async function getReporteOperativo(filters: CarteraFilters) {
  await ensureCarteraReportColumns();
  await ensureOperationalDashboardTables();
  const params = [filters.fechaInicio || null, filters.fechaFin || null, filters.idEmpresa || null, filters.idProducto || null, filters.estado || null];
  const creditoFilter = `($1::date is null or c.fec_radicacion::date >= $1::date)
    and ($2::date is null or c.fec_radicacion::date <= $2::date)
    and ($3::int is null or c.id_empresa = $3::int)
    and ($4::int is null or c.id_producto_credito = $4::int)
    and ($5::varchar is null or c.v_estado_solicitud = $5::varchar)`;

  const [catalogos, resumen, solicitudes, desembolsos, liquidaciones, comite] = await Promise.all([
    Promise.all([
      pool.query<{ id: number; nombre: string }>('select id_empresa as id, v_razon_social as nombre from "Creditos"."TBL_EMPRESAS" order by v_razon_social'),
      pool.query<{ id: number; nombre: string }>('select id_producto_credito as id, nombre from "Creditos"."TBL_PRODUCTOS_CREDITO" order by nombre'),
      pool.query<{ estado: string }>(`select distinct coalesce(v_estado_solicitud, 'SOLICITADO') as estado from "Creditos"."TBL_CREDITOS" order by 1`)
    ]),
    pool.query<{ solicitudes: string; monto_solicitado: string; aprobadas: string; rechazadas: string; comite_pendiente: string; liquidaciones_pendientes: string; valor_liquidaciones_pendientes: string; desembolsos: string; valor_desembolsado: string }>(
      `select
        count(*)::int as solicitudes,
        coalesce(sum(c.val_monto_solicitado), 0)::numeric as monto_solicitado,
        count(*) filter (where c.v_estado_solicitud in ('APROBADO', 'EN_APROBACION', 'DESEMBOLSADO', 'EN_CARTERA'))::int as aprobadas,
        count(*) filter (where c.v_estado_solicitud = 'RECHAZADO')::int as rechazadas,
        count(*) filter (where c.v_estado_solicitud = 'COMITE_PENDIENTE')::int as comite_pendiente,
        coalesce((select count(*) from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" l where l.estado = 'VIGENTE' and not exists (select 1 from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.id_credito = l.id_credito and d.estado_desembolso <> 'ANULADO')), 0)::int as liquidaciones_pendientes,
        coalesce((select sum(l.valor_desembolso) from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" l where l.estado = 'VIGENTE' and not exists (select 1 from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.id_credito = l.id_credito and d.estado_desembolso <> 'ANULADO')), 0)::numeric as valor_liquidaciones_pendientes,
        coalesce((select count(*) from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.estado_desembolso <> 'ANULADO' and ($1::date is null or d.fecha_desembolso >= $1::date) and ($2::date is null or d.fecha_desembolso <= $2::date)), 0)::int as desembolsos,
        coalesce((select sum(d.valor_desembolso) from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.estado_desembolso <> 'ANULADO' and ($1::date is null or d.fecha_desembolso >= $1::date) and ($2::date is null or d.fecha_desembolso <= $2::date)), 0)::numeric as valor_desembolsado
       from "Creditos"."TBL_CREDITOS" c
       where ${creditoFilter}`,
      params
    ),
    pool.query<{ credito: string; cliente: string; empresa: string; producto: string; estado: string; fecha: string; monto: string; plazo: number | null; cuota: string | null }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, coalesce(e.v_razon_social, 'Sin empresa') as empresa, pc.nombre as producto,
        coalesce(c.v_estado_solicitud, 'SOLICITADO') as estado, c.fec_radicacion::text as fecha, c.val_monto_solicitado as monto, c.num_plazo as plazo, c.val_cuota_estimada as cuota
       from "Creditos"."TBL_CREDITOS" c
       inner join "Creditos"."TBL_PRODUCTOS_CREDITO" pc on pc.id_producto_credito = c.id_producto_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where ${creditoFilter}
       order by c.fec_radicacion desc, c.id_credito desc
       limit 300`,
      params
    ),
    pool.query<{ credito: string; cliente: string; empresa: string; fecha_desembolso: string; valor_desembolso: string; banco_destino: string | null; numero_orden: string | null; estado_desembolso: string; comprobante_pago: string | null }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, coalesce(e.v_razon_social, 'Sin empresa') as empresa, d.fecha_desembolso::text as fecha_desembolso,
        d.valor_desembolso, d.banco_destino, d.numero_orden, d.estado_desembolso, d.comprobante_pago
       from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = d.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where d.estado_desembolso <> 'ANULADO'
         and ($1::date is null or d.fecha_desembolso >= $1::date)
         and ($2::date is null or d.fecha_desembolso <= $2::date)
         and ($3::int is null or c.id_empresa = $3::int)
         and ($4::int is null or c.id_producto_credito = $4::int)
       order by d.fecha_desembolso desc, d.id_credito_desembolso desc
       limit 200`,
      params
    ),
    pool.query<{ credito: string; cliente: string; empresa: string; version: number; fecha: string; valor_desembolso: string; valor_credito: string; cuota: string }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, coalesce(e.v_razon_social, 'Sin empresa') as empresa, l.numero_version as version,
        l.fec_creacion::text as fecha, l.valor_desembolso, l.valor_credito, l.cuota
       from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" l
       inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = l.id_credito
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where l.estado = 'VIGENTE'
         and not exists (select 1 from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.id_credito = l.id_credito and d.estado_desembolso <> 'ANULADO')
         and ($3::int is null or c.id_empresa = $3::int)
         and ($4::int is null or c.id_producto_credito = $4::int)
       order by l.fec_creacion desc
       limit 200`,
      params
    ),
    pool.query<{ credito: string; cliente: string; empresa: string; monto: string; votos: string; votos_requeridos: number | null; fecha: string }>(
      `select c.consecutivo as credito, c.v_nombre_cliente as cliente, coalesce(e.v_razon_social, 'Sin empresa') as empresa, c.val_monto_solicitado as monto,
        count(distinct d.id_usuario)::int::text as votos, max(d.votos_requeridos) as votos_requeridos, max(d.fec_creacion)::text as fecha
       from "Creditos"."TBL_CREDITOS" c
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       left join "Creditos"."TBL_CREDITO_DECISIONES" d on d.id_credito = c.id_credito and d.requiere_comite = true and d.estado_comite in ('PENDIENTE', 'APROBADO')
       where c.v_estado_solicitud = 'COMITE_PENDIENTE'
         and ($3::int is null or c.id_empresa = $3::int)
         and ($4::int is null or c.id_producto_credito = $4::int)
       group by c.consecutivo, c.v_nombre_cliente, coalesce(e.v_razon_social, 'Sin empresa'), c.val_monto_solicitado
       order by fecha desc nulls last
       limit 200`,
      params
    )
  ]);

  const row = resumen.rows[0];
  return {
    filtros: { empresas: catalogos[0].rows, productos: catalogos[1].rows, estados: catalogos[2].rows.map((item) => item.estado) },
    resumen: {
      solicitudes: Number(row?.solicitudes ?? 0), montoSolicitado: Number(row?.monto_solicitado ?? 0), aprobadas: Number(row?.aprobadas ?? 0), rechazadas: Number(row?.rechazadas ?? 0),
      comitePendiente: Number(row?.comite_pendiente ?? 0), liquidacionesPendientes: Number(row?.liquidaciones_pendientes ?? 0), valorLiquidacionesPendientes: Number(row?.valor_liquidaciones_pendientes ?? 0),
      desembolsos: Number(row?.desembolsos ?? 0), valorDesembolsado: Number(row?.valor_desembolsado ?? 0)
    },
    solicitudes: solicitudes.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, empresa: item.empresa, producto: item.producto, estado: item.estado, fecha: item.fecha, monto: Number(item.monto), plazo: item.plazo, cuota: item.cuota ? Number(item.cuota) : null })),
    desembolsos: desembolsos.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, empresa: item.empresa, fechaDesembolso: item.fecha_desembolso, valorDesembolso: Number(item.valor_desembolso), bancoDestino: item.banco_destino, numeroOrden: item.numero_orden, estadoDesembolso: item.estado_desembolso, comprobantePago: item.comprobante_pago })),
    liquidacionesPendientes: liquidaciones.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, empresa: item.empresa, version: item.version, fecha: item.fecha, valorDesembolso: Number(item.valor_desembolso), valorCredito: Number(item.valor_credito), cuota: Number(item.cuota) })),
    comite: comite.rows.map((item) => ({ credito: item.credito, cliente: item.cliente, empresa: item.empresa, monto: Number(item.monto), votos: Number(item.votos), votosRequeridos: item.votos_requeridos, fecha: item.fecha }))
  };
}
