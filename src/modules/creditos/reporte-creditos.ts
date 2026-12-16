import { pool } from '../../lib/db.js';
import { enLineaSql } from '../lineas-negocio/lineas-negocio.js';
import { estadoSolicitudDe } from './creditos.service.js';

export type ReporteCreditosFiltros = {
  fechaInicio?: string;
  fechaFin?: string;
  estado?: string;
  idEmpresa?: number;
  idProducto?: number;
  clientes?: string[];
  q?: string;
};

type Fila = {
  id_credito: number; consecutivo: string; estado: string | null; fec_radicacion: string;
  identificacion: string; cliente: string; correo: string | null; telefono: string | null;
  id_empresa: number | null; pagaduria: string | null; id_producto_credito: number; linea_credito: string; tipo_credito: string;
  linea_negocio: string | null; libranzera: string | null; comercial: string | null;
  monto_solicitado: string; plazo: number; tasa: string | null; tipo_tasa: string | null; cuota: string | null;
  monto_aprobado: string | null; valor_credito: string | null; desembolsado: string; fecha_desembolso: string | null;
  recaudado: string; saldo_pendiente: string; saldo_vencido: string; cuotas_total: number; cuotas_pagadas: number; dias_mora: number;
};

const n = (v: string | null) => (v === null ? null : Number(v));

/** One row per credit with everything relevant: state, amounts, payroll company, credit line, collection and arrears. */
export async function getReporteCreditos(f: ReporteCreditosFiltros, lineas: number[] | null) {
  const params = [f.fechaInicio || null, f.fechaFin || null, f.estado?.trim().toUpperCase() || null, f.idEmpresa || null, f.idProducto || null,
    f.q?.trim() ? `%${f.q.trim()}%` : null, f.clientes?.length ? f.clientes : null];
  const filas = await pool.query<Fila>(
    `select c.id_credito, c.consecutivo, coalesce(c.v_estado_solicitud, 'SOLICITADO') as estado, c.fec_radicacion::date::text as fec_radicacion,
       c.v_identificacion_cliente as identificacion, c.v_nombre_cliente as cliente, c.v_correo_cliente as correo, c.v_telefono_cliente as telefono,
       c.id_empresa, em.v_razon_social as pagaduria, c.id_producto_credito, p.nombre as linea_credito, tc.des_tipo_credito as tipo_credito,
       ln.v_nombre as linea_negocio, l.v_razon_social as libranzera, nullif(concat_ws(' ', co.v_primer_nombre, co.v_primer_apell), '') as comercial,
       c.val_monto_solicitado as monto_solicitado, c.num_plazo as plazo, coalesce(lq.tasa_mensual, c.val_tasa) as tasa, c.tipo_tasa,
       coalesce(lq.cuota, c.val_cuota_estimada) as cuota, lq.monto_aprobado, coalesce(lq.valor_credito, c.v_valor_credito) as valor_credito,
       coalesce(d.total, 0) as desembolsado, d.fecha::text as fecha_desembolso, coalesce(pg.total, 0) as recaudado,
       coalesce(q.saldo, 0) as saldo_pendiente, coalesce(q.vencido, 0) as saldo_vencido,
       coalesce(q.total, 0)::int as cuotas_total, coalesce(q.pagadas, 0)::int as cuotas_pagadas, coalesce(q.dias_mora, 0)::int as dias_mora
     from "Creditos"."TBL_CREDITOS" c
     inner join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
     inner join "Creditos"."TBL_TIPOS_CREDITO" tc on tc.id_tipo_credito = p.id_tipo_credito
     left join "Creditos"."TBL_LINEAS_NEGOCIO" ln on ln.id_linea_negocio = p.id_linea_negocio
     left join "Creditos"."TBL_EMPRESAS" em on em.id_empresa = c.id_empresa
     left join "Creditos"."TBL_LIBRANZERAS" l on l.id_libranzera = c.id_libranzera
     left join "Creditos"."TBL_COMERCIALES" co on co.id_comercial = c.id_comercial
     left join lateral (select monto_aprobado, tasa_mensual, cuota, valor_credito from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES"
       where id_credito = c.id_credito and estado = 'VIGENTE' order by numero_version desc limit 1) lq on true
     left join lateral (select sum(valor_desembolso) as total, max(fecha_desembolso) as fecha from "Creditos"."TBL_CREDITO_DESEMBOLSOS"
       where id_credito = c.id_credito and estado_desembolso <> 'ANULADO') d on true
     left join lateral (select sum(valor_pago - saldo_favor) as total from "Creditos"."TBL_CREDITO_PAGOS"
       where id_credito = c.id_credito and estado_pago <> 'REVERSADO') pg on true
     left join lateral (select count(*) as total, count(*) filter (where estado = 'PAGADA') as pagadas, max(dias_mora) as dias_mora,
         sum(greatest(valor_cuota + valor_mora - valor_pagado, 0)) as saldo,
         sum(case when estado in ('VENCIDA', 'EN_MORA') then greatest(valor_cuota + valor_mora - valor_pagado, 0) else 0 end) as vencido
       from "Creditos"."TBL_CREDITO_CUOTAS" where id_credito = c.id_credito) q on true
     where ($1::date is null or c.fec_radicacion::date >= $1::date)
       and ($2::date is null or c.fec_radicacion::date <= $2::date)
       and ($3::varchar is null or coalesce(c.v_estado_solicitud, 'SOLICITADO') = $3::varchar)
       and ($4::int is null or c.id_empresa = $4::int)
       and ($5::int is null or c.id_producto_credito = $5::int)
       and ($6::varchar is null or c.consecutivo ilike $6 or c.v_nombre_cliente ilike $6 or c.v_identificacion_cliente ilike $6)
       and ($7::varchar[] is null or c.v_identificacion_cliente = any($7::varchar[]))
       and ${enLineaSql(lineas, 'c.id_credito')}
     order by c.fec_radicacion desc, c.id_credito desc`,
    params
  );

  const creditos = filas.rows.map(mapFila);
  return { resumen: totales(creditos), creditos };
}

function mapFila(r: Fila) {
  return {
    id: r.id_credito, consecutivo: r.consecutivo, estado: r.estado, ...estadoSolicitudDe(r.estado), fechaRadicacion: r.fec_radicacion,
    identificacion: r.identificacion, cliente: r.cliente, correo: r.correo, telefono: r.telefono,
    idEmpresa: r.id_empresa, pagaduria: r.pagaduria, idProducto: r.id_producto_credito, lineaCredito: r.linea_credito, tipoCredito: r.tipo_credito,
    lineaNegocio: r.linea_negocio, libranzera: r.libranzera, comercial: r.comercial,
    montoSolicitado: Number(r.monto_solicitado), plazo: r.plazo, tasa: n(r.tasa), tipoTasa: r.tipo_tasa, cuota: n(r.cuota),
    montoAprobado: n(r.monto_aprobado), valorCredito: n(r.valor_credito), desembolsado: Number(r.desembolsado), fechaDesembolso: r.fecha_desembolso,
    recaudado: Number(r.recaudado), saldoPendiente: Number(r.saldo_pendiente), saldoVencido: Number(r.saldo_vencido),
    cuotasTotal: r.cuotas_total, cuotasPagadas: r.cuotas_pagadas, diasMora: r.dias_mora,
    ...pendienteCapitalInteres(n(r.valor_credito), r.plazo, n(r.tasa), r.cuotas_pagadas, Number(r.saldo_pendiente))
  };
}

const redondear = (v: number) => Math.round(v * 100) / 100;

/**
 * Splits the pending balance into capital and interest with the French (fixed-installment) schedule:
 * capital of installments (pagadas + 1)..plazo, capped at the balance; interest is the rest. tasaPct is monthly % (2 = 2 %).
 */
export function pendienteCapitalInteres(valor: number | null, plazo: number, tasaPct: number | null, pagadas: number, saldo: number) {
  if (!valor || !plazo || plazo <= 0) return { pendienteCapital: null, pendienteInteres: null };
  const tasa = (tasaPct ?? 0) / 100;
  const cuota = tasa ? (valor * tasa) / (1 - (1 + tasa) ** -plazo) : valor / plazo;
  let restante = valor;
  let capital = 0;
  for (let i = 1; i <= plazo; i++) {
    const abono = cuota - restante * tasa;
    restante -= abono;
    if (i > pagadas) capital += abono;
  }
  const pendienteCapital = redondear(Math.min(capital, saldo));
  return { pendienteCapital, pendienteInteres: redondear(saldo - pendienteCapital) };
}

type Credito = ReturnType<typeof mapFila>;

const suma = (lista: Credito[], campo: 'montoSolicitado' | 'desembolsado' | 'recaudado' | 'saldoPendiente' | 'saldoVencido') =>
  Math.round(lista.reduce((t, c) => t + c[campo], 0) * 100) / 100;

function agrupar(lista: Credito[], clave: (c: Credito) => string) {
  const grupos = new Map<string, Credito[]>();
  for (const c of lista) {
    const grupo = grupos.get(clave(c)) ?? [];
    grupo.push(c);
    grupos.set(clave(c), grupo);
  }
  return [...grupos].map(([nombre, items]) => ({ nombre, cantidad: items.length, montoSolicitado: suma(items, 'montoSolicitado'),
    desembolsado: suma(items, 'desembolsado'), saldoPendiente: suma(items, 'saldoPendiente') }))
    .sort((a, b) => b.montoSolicitado - a.montoSolicitado);
}

/** Totals and breakdowns of the filtered credits; exported for the test. */
export function totales(lista: Credito[]) {
  return {
    cantidad: lista.length,
    montoSolicitado: suma(lista, 'montoSolicitado'),
    desembolsado: suma(lista, 'desembolsado'),
    recaudado: suma(lista, 'recaudado'),
    saldoPendiente: suma(lista, 'saldoPendiente'),
    saldoVencido: suma(lista, 'saldoVencido'),
    enMora: lista.filter((c) => c.diasMora > 0).length,
    porEstado: agrupar(lista, (c) => c.estadoTexto),
    porPagaduria: agrupar(lista, (c) => c.pagaduria ?? 'Sin pagaduría'),
    porLineaCredito: agrupar(lista, (c) => c.lineaCredito),
    porLineaNegocio: agrupar(lista, (c) => c.lineaNegocio ?? 'Sin línea de negocio')
  };
}
