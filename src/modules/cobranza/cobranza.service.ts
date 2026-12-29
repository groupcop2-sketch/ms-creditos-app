import { pool } from '../../lib/db.js';
import { condicionLinea } from '../lineas-negocio/lineas-negocio.js';
import { SecurityError } from '../security/security.service.js';
import { DIAS_AVISO_CENTRALES, gastosCobranza, getConfigCobranza } from './cobranza.config.js';

export const CANALES = ['LLAMADA', 'WHATSAPP', 'CORREO', 'VISITA', 'PAGADURIA'] as const;
export const RESULTADOS = ['PROMESA_PAGO', 'CONTACTADO', 'NO_CONTESTA', 'NUMERO_ERRADO', 'SE_NIEGA', 'REMITIDO_JURIDICO'] as const;
export type Canal = typeof CANALES[number];
export type Resultado = typeof RESULTADOS[number];

export type Tramo = 'PREVENTIVA' | 'ADMINISTRATIVA' | 'PREJURIDICA' | 'JURIDICA';
/** Stage of collection by days past due of the oldest unpaid installment; a credit sent to legal stays there. */
export function tramoMora(dias: number, limites = { diasPrejuridico: 60, diasJuridico: 90 }, juridico = false): Tramo {
  if (juridico || dias > limites.diasJuridico) return 'JURIDICA';
  if (dias > limites.diasPrejuridico) return 'PREJURIDICA';
  if (dias > 30) return 'ADMINISTRATIVA';
  return 'PREVENTIVA';
}

export type EstadoPromesa = 'PENDIENTE' | 'CUMPLIDA' | 'PARCIAL' | 'INCUMPLIDA';
/** A promise is kept when the payments made since it was given cover it; an expired one with nothing paid is broken. */
export function estadoPromesa(valor: number, pagado: number, fechaPromesa: string, hoy: string): EstadoPromesa {
  if (pagado >= valor) return 'CUMPLIDA';
  if (pagado > 0) return 'PARCIAL';
  return fechaPromesa < hoy ? 'INCUMPLIDA' : 'PENDIENTE';
}

/** Why the installment was not paid, from the latest payroll file that included the credit. */
export function causaMora(resultado: string | null): 'NOVEDAD' | 'NO_DESCONTO' | 'POR_IDENTIFICAR' {
  if (resultado === 'NOVEDAD') return 'NOVEDAD';
  if (resultado === 'CERO' || resultado === 'FALTANTE' || resultado === 'PARCIAL') return 'NO_DESCONTO';
  return 'POR_IDENTIFICAR';
}

let listo: Promise<void> | null = null;
export function ensureTablas() {
  listo ??= pool.query(`
    create table if not exists "Creditos"."TBL_COBRANZA_GESTIONES" (
      id_gestion serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      canal varchar(20) not null,
      resultado varchar(30) not null,
      observacion text not null,
      proximo_contacto date null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    );
    create index if not exists ix_cobranza_gestiones_credito on "Creditos"."TBL_COBRANZA_GESTIONES" (id_credito, fec_creacion desc);
    create table if not exists "Creditos"."TBL_COBRANZA_PROMESAS" (
      id_promesa serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      id_gestion integer not null references "Creditos"."TBL_COBRANZA_GESTIONES"(id_gestion) on delete cascade,
      fecha_promesa date not null,
      valor numeric(18,2) not null check (valor > 0),
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    );
    create index if not exists ix_cobranza_promesas_fecha on "Creditos"."TBL_COBRANZA_PROMESAS" (fecha_promesa);
    create table if not exists "Creditos"."TBL_COBRANZA_JURIDICO" (
      id_credito integer primary key references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      motivo text not null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now()
    );
    create table if not exists "Creditos"."TBL_COBRANZA_AVISOS" (
      id_aviso serial primary key,
      id_credito integer not null references "Creditos"."TBL_CREDITOS"(id_credito) on delete cascade,
      codigo varchar(30) not null,
      referencia varchar(40) not null,
      destino varchar(200) null,
      enviado boolean not null,
      detalle text null,
      id_usuario integer null,
      fec_creacion timestamp without time zone not null default now(),
      unique (id_credito, codigo, referencia)
    );`)
    .then(() => undefined).catch((err) => { listo = null; throw err; });
  return listo;
}

// shortcut: SQL uses the DB's current_date (UTC); between 7 p.m. and midnight in Bogotá it is already tomorrow. Set the session time zone if it matters.
export const hoyBogota = () => new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10);
export const num = (v: unknown) => Number(v ?? 0);

// Unpaid, past-due installments of disbursed credits. Days counted from the due date (grace days only affect the mora charge).
export const VENCIDAS = `
  select q.id_credito,
         min(q.numero_cuota)::int as cuota_mas_antigua,
         max(current_date - q.fecha_vencimiento)::int as dias,
         count(*)::int as cuotas,
         sum(greatest(q.valor_cuota + q.valor_mora - q.valor_pagado, 0)) as vencido,
         sum(q.valor_mora - q.mora_pagada) as mora
  from "Creditos"."TBL_CREDITO_CUOTAS" q
  where q.estado <> 'PAGADA' and q.fecha_vencimiento < current_date
  group by q.id_credito`;

const PROMESA_PAGADO = `(select coalesce(sum(p.valor_pago), 0) from "Creditos"."TBL_CREDITO_PAGOS" p
   where p.id_credito = pr.id_credito and p.estado_pago = 'APLICADO'
     and p.fecha_pago >= pr.fec_creacion::date and p.fecha_pago <= pr.fecha_promesa)`;

/** Every disbursed credit with past-due installments, with its stage, cause and latest collection action. */
export async function carteraVencida(lineas: number[] | null) {
  await ensureTablas();
  const cfg = await getConfigCobranza();
  const params: unknown[] = [];
  const r = await pool.query(`
    with v as (${VENCIDAS})
    select c.id_credito, c.consecutivo, c.v_nombre_cliente, c.v_identificacion_cliente, em.v_razon_social as empresa,
           v.dias, v.cuotas, v.vencido, v.mora,
           f.resultado as resultado_archivo, f.detalle as detalle_archivo,
           g.canal, g.resultado, g.fec_creacion as fecha_gestion, to_char(g.proximo_contacto, 'YYYY-MM-DD') as proximo_contacto,
           u.v_nom_completo as gestor, to_char(pr.fecha_promesa, 'YYYY-MM-DD') as fecha_promesa, pr.valor as valor_promesa, (j.id_credito is not null) as juridico
    from v
    inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = v.id_credito and c.v_estado_solicitud = 'DESEMBOLSADO'
    left join "Creditos"."TBL_EMPRESAS" em on em.id_empresa = c.id_empresa
    left join lateral (
      select lf.resultado, lf.detalle from "Creditos"."TBL_RECAUDO_LOTE_FILAS" lf
      inner join "Creditos"."TBL_RECAUDO_LOTES" l on l.id_lote = lf.id_lote and l.estado = 'APLICADO'
      where lf.id_credito = c.id_credito order by l.periodo desc, l.id_lote desc limit 1) f on true
    left join lateral (
      select * from "Creditos"."TBL_COBRANZA_GESTIONES" g where g.id_credito = c.id_credito
      order by g.fec_creacion desc limit 1) g on true
    left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = g.id_usuario
    left join "Creditos"."TBL_COBRANZA_JURIDICO" j on j.id_credito = c.id_credito
    left join lateral (
      select * from "Creditos"."TBL_COBRANZA_PROMESAS" pr where pr.id_credito = c.id_credito and pr.fecha_promesa >= current_date
      order by pr.fecha_promesa limit 1) pr on true
    where ${condicionLinea(lineas, params)}
    order by v.dias desc`, params);

  const params2: unknown[] = [];
  const saldos = await pool.query<{ total: string; en_mora: string }>(`
    with v as (${VENCIDAS})
    select coalesce(sum(q.capital - q.capital_pagado), 0) as total,
           coalesce(sum(q.capital - q.capital_pagado) filter (where v.id_credito is not null), 0) as en_mora
    from "Creditos"."TBL_CREDITO_CUOTAS" q
    inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = q.id_credito and c.v_estado_solicitud = 'DESEMBOLSADO'
    left join v on v.id_credito = q.id_credito
    where q.estado <> 'PAGADA' and ${condicionLinea(lineas, params2)}`, params2);

  const hoy = hoyBogota();
  const creditos = r.rows.map((x) => ({
    creditoId: x.id_credito, consecutivo: x.consecutivo, cliente: x.v_nombre_cliente, identificacion: x.v_identificacion_cliente,
    empresa: x.empresa, dias: x.dias, tramo: tramoMora(x.dias, cfg, x.juridico), cuotas: x.cuotas, vencido: num(x.vencido), mora: num(x.mora),
    causa: causaMora(x.resultado_archivo), detalleCausa: x.resultado_archivo === 'NOVEDAD' ? x.detalle_archivo : null,
    ultimaGestion: x.fecha_gestion ? { canal: x.canal, resultado: x.resultado, fecha: x.fecha_gestion, gestor: x.gestor } : null,
    proximoContacto: x.proximo_contacto, gestionHoy: !x.fecha_gestion || (x.proximo_contacto !== null && x.proximo_contacto <= hoy),
    promesa: x.fecha_promesa ? { fecha: x.fecha_promesa, valor: num(x.valor_promesa) } : null
  }));
  const tramos = (['PREVENTIVA', 'ADMINISTRATIVA', 'PREJURIDICA', 'JURIDICA'] as Tramo[]).map((t) => {
    const de = creditos.filter((c) => c.tramo === t);
    return { tramo: t, creditos: de.length, vencido: de.reduce((s, c) => s + c.vencido, 0) };
  });
  const total = num(saldos.rows[0]?.total);
  return {
    resumen: {
      creditos: creditos.length, vencido: tramos.reduce((s, t) => s + t.vencido, 0), tramos,
      // Portfolio at risk: principal of credits with any past-due installment over all outstanding principal.
      indiceMora: total ? Math.round(num(saldos.rows[0].en_mora) / total * 1000) / 10 : 0
    },
    creditos
  };
}

/** One credit's collection file: past-due installments, actions and promises. */
export async function fichaCobranza(creditoId: number) {
  await ensureTablas();
  const cfg = await getConfigCobranza();
  const c = await pool.query(`
    select c.id_credito, c.consecutivo, c.v_nombre_cliente, c.v_identificacion_cliente, c.v_correo_cliente, c.v_telefono_cliente,
           c.num_plazo, c.v_estado_solicitud, em.v_razon_social as empresa, em.v_contacto_correo as correo_empresa,
           emp.v_telefono as telefono_empleado, emp.v_correo as correo_empleado
    from "Creditos"."TBL_CREDITOS" c
    left join "Creditos"."TBL_EMPRESAS" em on em.id_empresa = c.id_empresa
    left join "Creditos"."TBL_EMPLEADOS_EMPRESA" emp on emp.id_empleado_empresa = c.id_empleado_empresa
    where c.id_credito = $1`, [creditoId]);
  const cr = c.rows[0];
  if (!cr) throw new SecurityError('Crédito no encontrado', 404);

  const [cuotas, saldo, gestiones, promesas, archivo, juridico, avisos] = await Promise.all([
    pool.query(`select numero_cuota, to_char(fecha_vencimiento, 'YYYY-MM-DD') as fecha_vencimiento, (current_date - fecha_vencimiento)::int as dias, valor_cuota, valor_mora,
                       valor_pagado, greatest(valor_cuota + valor_mora - valor_pagado, 0) as pendiente
                from "Creditos"."TBL_CREDITO_CUOTAS" where id_credito = $1 and estado <> 'PAGADA' and fecha_vencimiento < current_date
                order by numero_cuota`, [creditoId]),
    pool.query(`select coalesce(sum(capital - capital_pagado), 0) as capital, count(*)::int as pendientes, max(numero_cuota)::int as total
                from "Creditos"."TBL_CREDITO_CUOTAS" where id_credito = $1 and estado <> 'PAGADA'`, [creditoId]),
    pool.query(`select g.id_gestion, g.canal, g.resultado, g.observacion, to_char(g.proximo_contacto, 'YYYY-MM-DD') as proximo_contacto, g.fec_creacion, u.v_nom_completo as gestor
                from "Creditos"."TBL_COBRANZA_GESTIONES" g left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = g.id_usuario
                where g.id_credito = $1 order by g.fec_creacion desc`, [creditoId]),
    pool.query(`select pr.id_promesa, to_char(pr.fecha_promesa, 'YYYY-MM-DD') as fecha_promesa, pr.valor, ${PROMESA_PAGADO} as pagado
                from "Creditos"."TBL_COBRANZA_PROMESAS" pr where pr.id_credito = $1 order by pr.fecha_promesa desc`, [creditoId]),
    pool.query(`select lf.resultado, lf.detalle, l.periodo from "Creditos"."TBL_RECAUDO_LOTE_FILAS" lf
                inner join "Creditos"."TBL_RECAUDO_LOTES" l on l.id_lote = lf.id_lote and l.estado = 'APLICADO'
                where lf.id_credito = $1 order by l.periodo desc, l.id_lote desc limit 1`, [creditoId]),
    pool.query(`select j.motivo, j.fec_creacion, u.v_nom_completo as usuario from "Creditos"."TBL_COBRANZA_JURIDICO" j
                left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = j.id_usuario where j.id_credito = $1`, [creditoId]),
    pool.query(`select id_aviso, codigo, referencia, destino, enviado, detalle, fec_creacion from "Creditos"."TBL_COBRANZA_AVISOS"
                where id_credito = $1 order by fec_creacion desc`, [creditoId])
  ]);
  const hoy = hoyBogota();
  const vencidas = cuotas.rows.map((q) => ({
    numero: q.numero_cuota, vencimiento: q.fecha_vencimiento, dias: q.dias, valorCuota: num(q.valor_cuota),
    mora: num(q.valor_mora), pagado: num(q.valor_pagado), pendiente: num(q.pendiente)
  }));
  const dias = vencidas.reduce((m, q) => Math.max(m, q.dias), 0);
  const f = archivo.rows[0];
  const totalVencido = vencidas.reduce((s, q) => s + q.pendiente, 0);
  const gastos = gastosCobranza(totalVencido, dias, cfg);
  const centrales = avisos.rows.find((a) => a.codigo === 'AVISO_CENTRALES' && a.enviado);
  return {
    creditoId: cr.id_credito, consecutivo: cr.consecutivo, cliente: cr.v_nombre_cliente, identificacion: cr.v_identificacion_cliente,
    estadoCredito: cr.v_estado_solicitud, empresa: cr.empresa, correoEmpresa: cr.correo_empresa ?? null,
    contacto: { telefono: cr.v_telefono_cliente || cr.telefono_empleado, correo: cr.v_correo_cliente || cr.correo_empleado },
    dias, tramo: vencidas.length || juridico.rowCount ? tramoMora(dias, cfg, !!juridico.rowCount) : null,
    totalVencido,
    gastosCobranza: gastos, totalConGastos: totalVencido + gastos,
    juridico: juridico.rows[0] ? { motivo: juridico.rows[0].motivo, fecha: juridico.rows[0].fec_creacion, usuario: juridico.rows[0].usuario } : null,
    reportableCentralesDesde: centrales ? new Date(new Date(centrales.fec_creacion).getTime() + DIAS_AVISO_CENTRALES * 86400_000).toISOString().slice(0, 10) : null,
    avisos: avisos.rows.map((a) => ({ id: a.id_aviso, codigo: a.codigo, referencia: a.referencia, destino: a.destino, enviado: a.enviado, detalle: a.detalle, fecha: a.fec_creacion })),
    saldoCapital: num(saldo.rows[0]?.capital), cuotasPendientes: saldo.rows[0]?.pendientes ?? 0, plazo: cr.num_plazo,
    causa: causaMora(f?.resultado ?? null), detalleCausa: f ? `${f.detalle ?? f.resultado} (archivo ${f.periodo})` : null,
    cuotas: vencidas,
    gestiones: gestiones.rows.map((g) => ({ id: g.id_gestion, canal: g.canal, resultado: g.resultado, observacion: g.observacion,
      proximoContacto: g.proximo_contacto, fecha: g.fec_creacion, gestor: g.gestor })),
    promesas: promesas.rows.map((p) => ({ id: p.id_promesa, fecha: p.fecha_promesa, valor: num(p.valor), pagado: num(p.pagado),
      estado: estadoPromesa(num(p.valor), num(p.pagado), p.fecha_promesa, hoy) }))
  };
}

export type GestionInput = {
  canal: Canal; resultado: Resultado; observacion: string; proximoContacto?: string | null;
  promesa?: { fecha: string; valor: number } | null; usuarioId: number | null;
};

/** Records a collection action; a payment promise goes with its action and needs a future date. */
export async function registrarGestion(creditoId: number, input: GestionInput) {
  await ensureTablas();
  const hoy = hoyBogota();
  if (input.resultado === 'PROMESA_PAGO' && !input.promesa) throw new SecurityError('Indica la fecha y el valor de la promesa de pago', 400);
  if (input.promesa && input.promesa.fecha < hoy) throw new SecurityError('La fecha de la promesa no puede ser anterior a hoy', 400);
  if (input.proximoContacto && input.proximoContacto < hoy) throw new SecurityError('El próximo contacto no puede ser anterior a hoy', 400);
  const existe = await pool.query(`select 1 from "Creditos"."TBL_CREDITOS" where id_credito = $1 and v_estado_solicitud = 'DESEMBOLSADO'`, [creditoId]);
  if (!existe.rowCount) throw new SecurityError('Solo se gestionan créditos desembolsados', 409);

  const client = await pool.connect();
  try {
    await client.query('begin');
    const g = await client.query<{ id_gestion: number }>(
      `insert into "Creditos"."TBL_COBRANZA_GESTIONES" (id_credito, canal, resultado, observacion, proximo_contacto, id_usuario)
       values ($1, $2, $3, $4, $5, $6) returning id_gestion`,
      [creditoId, input.canal, input.resultado, input.observacion, input.proximoContacto || input.promesa?.fecha || null, input.usuarioId]);
    if (input.promesa) {
      await client.query(
        `insert into "Creditos"."TBL_COBRANZA_PROMESAS" (id_credito, id_gestion, fecha_promesa, valor, id_usuario) values ($1, $2, $3, $4, $5)`,
        [creditoId, g.rows[0].id_gestion, input.promesa.fecha, input.promesa.valor, input.usuarioId]);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return fichaCobranza(creditoId);
}

/** Promises from the start of last month on, with their state, plus this month's results. */
export async function agendaPromesas(lineas: number[] | null) {
  await ensureTablas();
  const params: unknown[] = [];
  const r = await pool.query(`
    select pr.id_promesa, pr.id_credito, to_char(pr.fecha_promesa, 'YYYY-MM-DD') as fecha_promesa, pr.valor, pr.fec_creacion, ${PROMESA_PAGADO} as pagado,
           c.consecutivo, c.v_nombre_cliente, u.v_nom_completo as gestor, g.canal
    from "Creditos"."TBL_COBRANZA_PROMESAS" pr
    inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = pr.id_credito
    inner join "Creditos"."TBL_COBRANZA_GESTIONES" g on g.id_gestion = pr.id_gestion
    left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = pr.id_usuario
    where pr.fecha_promesa >= date_trunc('month', current_date) - interval '1 month' and ${condicionLinea(lineas, params)}
    order by pr.fecha_promesa`, params);
  const recuperado = await pool.query<{ total: string }>(`
    select coalesce(sum(p.valor_pago), 0) as total from "Creditos"."TBL_CREDITO_PAGOS" p
    where p.estado_pago = 'APLICADO' and p.fecha_pago >= date_trunc('month', current_date)
      and exists (select 1 from "Creditos"."TBL_COBRANZA_GESTIONES" g where g.id_credito = p.id_credito and g.fec_creacion::date <= p.fecha_pago)`);

  const hoy = hoyBogota();
  const mes = hoy.slice(0, 7);
  const promesas = r.rows.map((p) => {
    const fecha: string = p.fecha_promesa;
    return {
      id: p.id_promesa, creditoId: p.id_credito, consecutivo: p.consecutivo, cliente: p.v_nombre_cliente, gestor: p.gestor, canal: p.canal,
      fecha, valor: num(p.valor), pagado: num(p.pagado), estado: estadoPromesa(num(p.valor), num(p.pagado), fecha, hoy)
    };
  });
  const delMes = promesas.filter((p) => p.fecha.startsWith(mes) && p.fecha <= hoy);
  return {
    indicadores: {
      promesasMes: promesas.filter((p) => p.fecha.startsWith(mes)).length,
      // Kept share among this month's promises already due.
      cumplidasPct: delMes.length ? Math.round(delMes.filter((p) => p.estado === 'CUMPLIDA').length / delMes.length * 100) : null,
      recuperadoMes: num(recuperado.rows[0]?.total)
    },
    promesas
  };
}
