import { PDFDocument, StandardFonts, rgb, type PDFImage, type PDFPage } from 'pdf-lib';
import { wrapByWidth } from '../documentos/documentos.service.js';
import { pool } from '../../lib/db.js';
import { getConfigPlataforma, getLogo } from '../plataforma/plataforma.service.js';
import { AZUL, GRIS, LINEA, TEXTO, pesos, type Entidad } from './certificados.js';

export interface CuotaPlan { numero: number; vence: string; capital: number; interes: number; cargos: number; valorCuota: number; saldo: number }
export interface PlanPagos {
  entidad: Entidad;
  credito: {
    consecutivo: string; nombreCliente: string; identificacionCliente: string; correoCliente: string | null;
    producto: string; empresa: string | null; tasaMensual: number | null; fechaDesembolso: string | null; valorCredito: number;
  };
  cuotas: CuotaPlan[];
}

// pg returns DATE columns as local-midnight Date objects.
const dia = (v: string | Date) => typeof v === 'string' ? v.slice(0, 10) : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
export const fechaCorta = (v: string) => v.split('-').reverse().join('/');

/** The credit's installment plan as disbursed (the cuotas table), with the data the PDF needs. Null when the credit has no plan yet. */
export async function datosPlanPagos(creditoId: number): Promise<PlanPagos | null> {
  const c = await pool.query<{
    consecutivo: string; v_nombre_cliente: string; v_identificacion_cliente: string; v_correo_cliente: string | null;
    producto: string | null; empresa: string | null; tasa: string | null; fecha_desembolso: string | Date | null;
  }>(
    `select c.consecutivo, c.v_nombre_cliente, c.v_identificacion_cliente, c.v_correo_cliente, p.nombre as producto, e.v_razon_social as empresa,
       coalesce((select lf.tasa_mensual from "Creditos"."TBL_CREDITO_LIQUIDACIONES_FINALES" lf where lf.id_credito = c.id_credito and lf.estado = 'VIGENTE'
                 order by lf.numero_version desc limit 1), c.val_tasa) as tasa,
       (select max(d.fecha_desembolso) from "Creditos"."TBL_CREDITO_DESEMBOLSOS" d where d.id_credito = c.id_credito and coalesce(d.estado_desembolso, '') <> 'ANULADO') as fecha_desembolso
     from "Creditos"."TBL_CREDITOS" c
     left join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
     left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
     where c.id_credito = $1`, [creditoId]);
  const q = await pool.query<{ numero_cuota: number; fecha_vencimiento: string | Date; capital: string; interes: string; cargos: string; valor_cuota: string; saldo_inicial: string; saldo_final: string }>(
    `select numero_cuota, fecha_vencimiento, capital, interes, cargos, valor_cuota, saldo_inicial, saldo_final
     from "Creditos"."TBL_CREDITO_CUOTAS" where id_credito = $1 order by numero_cuota`, [creditoId]);
  const row = c.rows[0];
  if (!row || !q.rows.length) return null;
  const [config, logo] = await Promise.all([getConfigPlataforma(), getLogo()]);
  return {
    entidad: { nombre: config.razonSocial || config.nombreComercial, nit: config.nit, correo: config.correoSoporte, telefono: config.telefono, logo },
    credito: {
      consecutivo: row.consecutivo, nombreCliente: row.v_nombre_cliente, identificacionCliente: row.v_identificacion_cliente,
      correoCliente: row.v_correo_cliente?.trim() || null, producto: row.producto ?? '', empresa: row.empresa,
      tasaMensual: row.tasa === null ? null : Number(row.tasa), fechaDesembolso: row.fecha_desembolso ? dia(row.fecha_desembolso) : null,
      valorCredito: Number(q.rows[0].saldo_inicial)
    },
    cuotas: q.rows.map((r) => ({
      numero: r.numero_cuota, vence: dia(r.fecha_vencimiento), capital: Number(r.capital), interes: Number(r.interes),
      cargos: Number(r.cargos), valorCuota: Number(r.valor_cuota), saldo: Number(r.saldo_final)
    }))
  };
}

export const nombreArchivoPlanPagos = (consecutivo: string) => `plan-de-pagos_credito-${consecutivo.replace(/[^\w-]/g, '')}.pdf`;

export async function construirPlanPagosPdf({ entidad: e, credito: c, cuotas }: PlanPagos, generado = new Date()) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Plan de pagos - ${c.consecutivo}`);
  pdf.setAuthor(e.nombre);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (e.logo?.mime === 'image/png') logo = await pdf.embedPng(e.logo.contenido).catch(() => null);
  else if (e.logo && /jpe?g/.test(e.logo.mime)) logo = await pdf.embedJpg(e.logo.contenido).catch(() => null);

  const W = 595, H = 842, M = 48, PIE = 64;
  const conCargos = cuotas.some((q) => q.cargos > 0);
  const columnas: Array<{ titulo: string; ancho: number; valor: (q: CuotaPlan) => string }> = [
    { titulo: 'Cuota', ancho: 40, valor: (q) => String(q.numero) },
    { titulo: 'Vence', ancho: 66, valor: (q) => fechaCorta(q.vence) },
    { titulo: 'Capital', ancho: 0, valor: (q) => pesos(q.capital) },
    { titulo: 'Interés', ancho: 0, valor: (q) => pesos(q.interes) },
    ...(conCargos ? [{ titulo: 'Otros cargos', ancho: 0, valor: (q: CuotaPlan) => pesos(q.cargos) }] : []),
    { titulo: 'Valor cuota', ancho: 0, valor: (q) => pesos(q.valorCuota) },
    { titulo: 'Saldo', ancho: 0, valor: (q) => pesos(q.saldo) }
  ];
  const libre = (W - 2 * M - 106) / (columnas.length - 2);
  columnas.forEach((col) => { if (!col.ancho) col.ancho = libre; });

  let page!: PDFPage, y = 0;
  const celdas = (valores: string[], f = font, size = 9) => {
    let x = M;
    valores.forEach((v, i) => {
      const ancho = columnas[i].ancho;
      // First two columns left-aligned, amounts right-aligned.
      const tx = i < 2 ? x + 4 : x + ancho - 4 - f.widthOfTextAtSize(v, size);
      page.drawText(v, { x: tx, y, size, font: f, color: TEXTO });
      x += ancho;
    });
  };
  const encabezadoTabla = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: AZUL });
    let x = M;
    columnas.forEach((col, i) => {
      const tx = i < 2 ? x + 4 : x + col.ancho - 4 - bold.widthOfTextAtSize(col.titulo, 9);
      page.drawText(col.titulo, { x: tx, y, size: 9, font: bold, color: rgb(1, 1, 1) });
      x += col.ancho;
    });
    y -= 22;
  };
  const nuevaPagina = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
    let x = M;
    if (logo) {
      const s = logo.scaleToFit(110, 44);
      page.drawImage(logo, { x, y: y - s.height, width: s.width, height: s.height });
      x += s.width + 14;
    }
    page.drawText(e.nombre, { x, y: y - 14, size: 13, font: bold, color: AZUL });
    const contacto = [e.nit && `NIT ${e.nit}`, e.correo, e.telefono].filter(Boolean).join('  ·  ');
    if (contacto) page.drawText(contacto, { x, y: y - 30, size: 9, font, color: GRIS });
    y -= logo ? Math.max(52, logo.scaleToFit(110, 44).height + 8) : 42;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: LINEA });
    y -= 24;
  };

  nuevaPagina();
  const titulo = 'PLAN DE PAGOS';
  page.drawText(titulo, { x: (W - bold.widthOfTextAtSize(titulo, 15)) / 2, y, size: 15, font: bold, color: AZUL });
  y -= 28;
  const datos: Array<[string, string]> = [
    ['Titular', c.nombreCliente], ['Identificación', c.identificacionCliente], ['Crédito', c.consecutivo], ['Línea', c.producto],
    ...(c.empresa ? [['Pagaduría', c.empresa] as [string, string]] : []),
    ...(c.fechaDesembolso ? [['Fecha de desembolso', fechaCorta(c.fechaDesembolso)] as [string, string]] : []),
    ['Valor del crédito', pesos(c.valorCredito)],
    ...(c.tasaMensual !== null ? [['Tasa de interés', `${c.tasaMensual.toLocaleString('es-CO', { maximumFractionDigits: 4 })}% mensual`] as [string, string]] : []),
    ['Número de cuotas', String(cuotas.length)]
  ];
  for (const [k, v] of datos) {
    page.drawText(k, { x: M, y, size: 9.5, font: bold, color: GRIS });
    page.drawText(v, { x: M + 130, y, size: 10, font, color: TEXTO });
    y -= 15;
  }
  y -= 14;

  encabezadoTabla();
  for (const q of cuotas) {
    if (y < PIE + 20) { nuevaPagina(); encabezadoTabla(); }
    celdas(columnas.map((col) => col.valor(q)));
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: LINEA });
    y -= 11;
  }
  if (y < PIE + 60) nuevaPagina();
  const suma = (k: 'capital' | 'interes' | 'cargos' | 'valorCuota') => cuotas.reduce((s, q) => s + q[k], 0);
  celdas(['Total', '', pesos(suma('capital')), pesos(suma('interes')), ...(conCargos ? [pesos(suma('cargos'))] : []), pesos(suma('valorCuota')), ''], bold);
  y -= 28;
  const nota = 'Pague cada cuota a más tardar en su fecha de vencimiento. Si una cuota no se paga a tiempo se cobran intereses de mora, que nunca superan la tasa máxima permitida por la ley.';
  for (const linea of wrapByWidth(nota, font, 9, W - 2 * M)) { page.drawText(linea, { x: M, y, size: 9, font, color: GRIS }); y -= 13; }

  const cuando = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }).format(generado);
  const paginas = pdf.getPages();
  paginas.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: 46 }, end: { x: W - M, y: 46 }, thickness: 0.5, color: LINEA });
    p.drawText(`Documento generado electrónicamente el ${cuando} con NOMIA  ·  Página ${i + 1} de ${paginas.length}`, { x: M, y: 32, size: 8, font, color: GRIS });
  });
  return Buffer.from(await pdf.save());
}

export interface CuotaCliente { numero: number; vence: string; valorCuota: number; mora: number; pagado: number; saldo: number; diasMora: number; estado: string }

/** What the client owes: open cuotas, overdue amount and the next cuota due. `hoy` is YYYY-MM-DD. */
export function resumirCuotas(cuotas: CuotaCliente[], hoy: string) {
  const cents = (n: number) => Math.round(n * 100) / 100;
  const abiertas = cuotas.filter((q) => q.estado !== 'PAGADA' && q.saldo > 0);
  const vencidas = abiertas.filter((q) => q.vence < hoy);
  return {
    totalPorPagar: cents(abiertas.reduce((s, q) => s + q.saldo, 0)),
    cuotasPendientes: abiertas.length,
    valorVencido: cents(vencidas.reduce((s, q) => s + q.saldo, 0)),
    cuotasVencidas: vencidas.length,
    proxima: abiertas.find((q) => q.vence >= hoy) ?? null
  };
}
