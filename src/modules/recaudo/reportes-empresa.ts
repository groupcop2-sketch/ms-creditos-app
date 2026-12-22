import { pool } from '../../lib/db.js';
import { isMailConfigured, sendMail } from '../../lib/mailer.js';
import { getBranding } from '../plataforma/plataforma.service.js';
import { SecurityError } from '../security/security.service.js';
import { encabezados, type PlantillaArchivo } from './recaudo.logic.js';
import { ensureRecaudo } from './recaudo.schema.js';
import { aplicarLote, assertPeriodoAbierto, cuentaVigente, getCuentaCobro, getPlantilla, nombrePeriodo, prepararConciliacion, tx, vistaConciliacion } from './recaudo.service.js';

/**
 * Payment reports a company sends from its own login. The report is a proposal: balances change only when the
 * financiera reviews it and applies it as a normal batch (aplicarLote).
 */
export type PagoReportado = { idCredito: number; valor: number; novedad: string };

export const NOVEDADES: Record<string, string> = { RT: 'Retiro', IN: 'Incapacidad', LM: 'Licencia', VA: 'Vacaciones' };
const ENCABEZADO = 'Credito;Identificacion;Nombre;Valor;Novedad';
export const FORMATO_NOMIA: PlantillaArchivo = {
  separador: ';', filaEncabezado: 1, novedades: NOVEDADES,
  mapeo: { Credito: 'credito', Identificacion: 'identificacion', Nombre: 'nombre', Valor: 'valor', Novedad: 'novedad' }
};
const round = (n: number) => Math.round(n * 100) / 100;
const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

type Detalle = { idCredito: number; consecutivo: string; identificacion: string; nombre: string; total: number };

/** The report in the NOMIA file format, so it goes through the same reconciliation as an uploaded file. */
export function textoReporte(detalle: Detalle[], pagos: PagoReportado[]) {
  const porCredito = new Map(pagos.map((p) => [p.idCredito, p]));
  const q = (v: string) => `"${v.replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;
  return [ENCABEZADO, ...detalle.filter((d) => porCredito.has(d.idCredito)).map((d) => {
    const p = porCredito.get(d.idCredito)!;
    return [q(d.consecutivo), d.identificacion, q(d.nombre), p.valor.toFixed(2), p.novedad].join(';');
  })].join('\n');
}

type ReporteRow = {
  id_reporte: number; id_empresa: number; empresa: string; id_cuenta_cobro: number; id_linea_negocio: number; consecutivo: string; periodo: string; pagos: PagoReportado[]; total: string; fecha_giro: string;
  observacion: string | null; estado: 'ENVIADO' | 'APLICADO' | 'DEVUELTO' | 'REEMPLAZADO'; motivo_devolucion: string | null; fec_creacion: string; usuario: string | null;
};
const SELECT = `select r.id_reporte, r.id_empresa, e.v_razon_social as empresa, r.id_cuenta_cobro, cc.id_linea_negocio, cc.consecutivo, r.periodo, r.pagos, r.total, to_char(r.fecha_giro, 'YYYY-MM-DD') as fecha_giro,
    r.observacion, r.estado, r.motivo_devolucion, r.fec_creacion, coalesce(u.v_nom_completo, u.v_nom_usuario) as usuario
  from "Creditos"."TBL_RECAUDO_REPORTES" r
  inner join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = r.id_empresa
  inner join "Creditos"."TBL_CUENTAS_COBRO" cc on cc.id_cuenta_cobro = r.id_cuenta_cobro
  left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = r.id_usuario`;
const mapReporte = (r: ReporteRow) => ({
  id: r.id_reporte, empresaId: r.id_empresa, lineaId: r.id_linea_negocio, empresa: r.empresa, consecutivo: r.consecutivo, total: Number(r.total), empleados: r.pagos.length, fechaGiro: r.fecha_giro,
  observacion: r.observacion, estado: r.estado, motivo: r.motivo_devolucion, fecha: r.fec_creacion, usuario: r.usuario
});

/* ---------- Company side ---------- */

/** Notices of the period, one per business line. Everything is scoped to `empresaId`, which comes from the token. */
async function cuentasEmpresa(empresaId: number, periodo: string) {
  await ensureRecaudo();
  return (await pool.query<{ id: number; lineaId: number; linea: string; consecutivo: string }>(
    `select cc.id_cuenta_cobro as id, cc.id_linea_negocio as "lineaId", ln.v_nombre as linea, cc.consecutivo
     from "Creditos"."TBL_CUENTAS_COBRO" cc inner join "Creditos"."TBL_LINEAS_NEGOCIO" ln on ln.id_linea_negocio = cc.id_linea_negocio
     where cc.id_empresa = $1 and cc.periodo = $2 and cc.estado <> 'ANULADA' order by cc.id_linea_negocio`, [empresaId, periodo])).rows;
}
/** The line the company chose, or its first notice of the month. */
async function lineaReportada(empresaId: number, periodo: string, lineaId?: number | null) {
  const linea = lineaId ?? (await cuentasEmpresa(empresaId, periodo))[0]?.lineaId;
  if (!linea) throw new SecurityError(`Todavía no hay cuenta de cobro de ${nombrePeriodo(periodo)}`, 409);
  return linea;
}

/** One notice of the period (the chosen line, or the first one) and the last report sent for it. */
export async function getPeriodoEmpresa(empresaId: number, periodo: string, lineaId?: number | null) {
  const cuentas = await cuentasEmpresa(empresaId, periodo);
  const elegida = cuentas.find((c) => c.lineaId === lineaId) ?? cuentas[0];
  const cuenta = elegida ? await getCuentaCobro(elegida.id) : null;
  const r = cuenta ? await pool.query<ReporteRow>(`${SELECT} where r.id_cuenta_cobro = $1 and r.estado <> 'REEMPLAZADO' order by r.id_reporte desc limit 1`, [cuenta.id]) : null;
  const cierre = await pool.query(`select 1 from "Creditos"."TBL_RECAUDO_CIERRES" where periodo = $1 and estado = 'CERRADO'`, [periodo]);
  const reporte = r?.rows[0];
  return {
    periodo, nombre: nombrePeriodo(periodo), novedades: NOVEDADES, lineaId: elegida?.lineaId ?? null,
    cuentas: cuentas.map((c) => ({ lineaId: c.lineaId, linea: c.linea, consecutivo: c.consecutivo })),
    // Only what the company needs: no internal data of the credit.
    cuenta: cuenta && {
      consecutivo: cuenta.consecutivo, estado: cuenta.estado, total: cuenta.total,
      detalle: cuenta.detalle.map((d) => ({ idCredito: d.idCredito, consecutivo: d.consecutivo, identificacion: d.identificacion, nombre: d.nombre, total: d.total,
        numeroCuota: d.numeroCuota, totalCuotas: d.totalCuotas, cuotasPendientes: d.cuotasPendientes }))
    },
    reporte: reporte ? { ...mapReporte(reporte), pagos: reporte.pagos } : null,
    puedeReportar: Boolean(cuenta && ['GENERADA', 'ENVIADA'].includes(cuenta.estado) && !cierre.rowCount),
    formato: cuenta ? textoReporte(cuenta.detalle, cuenta.detalle.map((d) => ({ idCredito: d.idCredito, valor: d.total, novedad: '' }))) : null
  };
}

/** Reads the company's file (NOMIA format or its configured template) without saving anything. */
export async function leerArchivoEmpresa(empresaId: number, periodo: string, texto: string, lineaId?: number | null) {
  const linea = await lineaReportada(empresaId, periodo, lineaId);
  const esNomia = encabezados(texto, FORMATO_NOMIA).join(';').toLowerCase() === ENCABEZADO.toLowerCase();
  const plantilla = esNomia ? FORMATO_NOMIA : await getPlantilla(empresaId);
  if (!plantilla) throw new SecurityError('El archivo no tiene el formato esperado. Descarga el formato, llénalo y súbelo de nuevo.', 400);
  const vista = vistaConciliacion(await prepararConciliacion(pool, empresaId, periodo, linea, esNomia ? texto.replace(/^[^\r\n]*/, ENCABEZADO) : texto, plantilla));
  // The company's own codes (01 = Retiro) become the NOMIA ones, by name.
  const codigo = (n: string | null) => !n ? '' : n in NOVEDADES ? n
    : Object.keys(NOVEDADES).find((k) => NOVEDADES[k].toLowerCase() === plantilla.novedades[n]?.trim().toLowerCase()) ?? '';
  return { ...vista, items: vista.items.map((i) => ({ ...i, novedad: codigo(i.novedad) })) };
}

export async function enviarReporte(empresaId: number, input: { periodo: string; lineaId?: number | null; pagos: PagoReportado[]; fechaGiro: string; observacion?: string | null; usuarioId: number }) {
  await ensureRecaudo();
  if (input.fechaGiro > hoy()) throw new SecurityError('La fecha del giro no puede ser futura', 400);
  const linea = await lineaReportada(empresaId, input.periodo, input.lineaId);
  const total = round(input.pagos.reduce((s, p) => s + p.valor, 0));
  const id = await tx(async (client) => {
    await assertPeriodoAbierto(input.periodo, client);
    // Same lock as aplicarLote: a report cannot be replaced while the financiera is applying it.
    await client.query('select id_empresa from "Creditos"."TBL_EMPRESAS" where id_empresa = $1 for update', [empresaId]);
    const cuenta = await cuentaVigente(client, empresaId, input.periodo, linea);
    if (!['GENERADA', 'ENVIADA'].includes(cuenta.estado)) throw new SecurityError('Los pagos de este periodo ya fueron registrados por la financiera', 409);
    const det = await client.query<{ id_credito: number }>('select id_credito from "Creditos"."TBL_CUENTA_COBRO_DETALLE" where id_cuenta_cobro = $1', [cuenta.id_cuenta_cobro]);
    const propios = new Set(det.rows.map((d) => d.id_credito));
    if (input.pagos.some((p) => !propios.has(p.idCredito)) || new Set(input.pagos.map((p) => p.idCredito)).size !== input.pagos.length) {
      throw new SecurityError('El reporte tiene créditos repetidos o que no están en la cuenta de cobro', 400);
    }
    await client.query(`update "Creditos"."TBL_RECAUDO_REPORTES" set estado = 'REEMPLAZADO' where id_cuenta_cobro = $1 and estado = 'ENVIADO'`, [cuenta.id_cuenta_cobro]);
    const r = await client.query<{ id_reporte: number }>(
      `insert into "Creditos"."TBL_RECAUDO_REPORTES" (id_empresa, id_cuenta_cobro, periodo, pagos, total, fecha_giro, observacion, id_usuario)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id_reporte`,
      [empresaId, cuenta.id_cuenta_cobro, input.periodo, JSON.stringify(input.pagos), total, input.fechaGiro, input.observacion?.trim() || null, input.usuarioId]);
    return r.rows[0].id_reporte;
  });
  await avisarFinanciera(id);
  return getPeriodoEmpresa(empresaId, input.periodo, linea);
}

/** Courtesy email; the report is already saved and visible in Pagos y facturación. Never throws. */
async function avisarFinanciera(reporteId: number) {
  try {
    const para = (await getBranding()).correoSoporte;
    if (!para || !isMailConfigured()) return;
    const r = (await pool.query<ReporteRow>(`${SELECT} where r.id_reporte = $1`, [reporteId])).rows[0];
    const text = `${r.empresa} reportó los pagos de ${nombrePeriodo(r.periodo)} (${r.consecutivo}): ${r.pagos.length} empleados por $${Number(r.total).toLocaleString('es-CO')}, giro del ${r.fecha_giro}.\n\nRevísalo y aplícalo en Pagos y facturación, pestaña de carga de pagos.`;
    await sendMail({
      to: para, subject: `${r.empresa}: reporte de pagos de ${nombrePeriodo(r.periodo)}`, text,
      html: `<p>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n\n/g, '</p><p>')}</p>`
    });
  } catch (err) {
    console.warn('No se pudo avisar a la financiera del reporte de pagos:', err instanceof Error ? err.message : err);
  }
}

/* ---------- Financiera side ---------- */

export async function listarReportes(periodo: string, lineas: number[] | null = null) {
  await ensureRecaudo();
  return (await pool.query<ReporteRow>(`${SELECT} where r.periodo = $1 and r.estado <> 'REEMPLAZADO' order by (r.estado = 'ENVIADO') desc, r.id_reporte desc`, [periodo])).rows
    .filter((r) => !lineas || lineas.includes(r.id_linea_negocio)).map(mapReporte);
}

async function reportePendiente(id: number) {
  await ensureRecaudo();
  const r = (await pool.query<ReporteRow>(`${SELECT} where r.id_reporte = $1`, [id])).rows[0];
  if (!r) throw new SecurityError('Reporte no encontrado', 404);
  if (r.estado !== 'ENVIADO') throw new SecurityError('La empresa reemplazó este reporte o ya fue gestionado. Actualiza la pantalla.', 409);
  if ((await cuentaVigente(pool, r.id_empresa, r.periodo, r.id_linea_negocio)).id_cuenta_cobro !== r.id_cuenta_cobro) {
    throw new SecurityError('La cuenta de cobro cambió después de este reporte. Devuélvelo para que la empresa lo envíe de nuevo.', 409);
  }
  return { ...r, texto: textoReporte((await getCuentaCobro(r.id_cuenta_cobro)).detalle, r.pagos) };
}

export async function conciliarReporte(id: number) {
  const r = await reportePendiente(id);
  return { ...vistaConciliacion(await prepararConciliacion(pool, r.id_empresa, r.periodo, r.id_linea_negocio, r.texto, FORMATO_NOMIA)), loteExistente: null };
}

export async function aplicarReporte(id: number, input: { fechaGiro: string; valorGirado: number; usuarioId: number | null }) {
  const r = await reportePendiente(id);
  return aplicarLote({
    ...input, empresaId: r.id_empresa, periodo: r.periodo, lineaId: r.id_linea_negocio, texto: r.texto, nombreArchivo: `Reporte de la empresa #${id}`, reporte: { id, formato: FORMATO_NOMIA }
  });
}

export async function devolverReporte(id: number, motivo: string) {
  await ensureRecaudo();
  const r = await pool.query(`update "Creditos"."TBL_RECAUDO_REPORTES" set estado = 'DEVUELTO', motivo_devolucion = $2 where id_reporte = $1 and estado = 'ENVIADO'`, [id, motivo]);
  if (!r.rowCount) throw new SecurityError('El reporte ya fue gestionado', 409);
  return { updated: true };
}
