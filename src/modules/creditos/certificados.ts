import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { wrapByWidth } from '../documentos/documentos.service.js';

export const TIPOS_CERTIFICADO = ['AL_DIA', 'PAZ_Y_SALVO', 'DEUDA'] as const;
export type TipoCertificado = typeof TIPOS_CERTIFICADO[number];

const INFO: Record<TipoCertificado, { titulo: string; descripcion: string; archivo: string }> = {
  AL_DIA: { titulo: 'Certificado de estar al día', descripcion: 'Acredita que el crédito no tiene obligaciones vencidas a la fecha. Puede tener saldo por pagar.', archivo: 'certificado-al-dia' },
  PAZ_Y_SALVO: { titulo: 'Paz y salvo', descripcion: 'Acredita que el crédito está totalmente pagado y no tiene obligaciones pendientes.', archivo: 'paz-y-salvo' },
  DEUDA: { titulo: 'Certificado de deuda', descripcion: 'Informa el estado de la deuda a la fecha de corte, discriminada por concepto.', archivo: 'certificado-deuda' }
};

export interface CuotaCertificado {
  fecha_vencimiento: string | Date; estado: string; fecha_ultimo_pago: string | Date | null;
  capital: string | number; interes: string | number; cargos: string | number; valor_cuota: string | number;
  valor_mora: string | number; valor_pagado: string | number;
  capital_pagado: string | number; interes_pagado: string | number; cargos_pagados: string | number; mora_pagada: string | number;
}

export interface Entidad { nombre: string; nit: string | null; correo: string | null; telefono: string | null; logo: { contenido: Buffer; mime: string } | null }
export interface DatosCredito { consecutivo: string; producto: string; empresa: string | null; nombreCliente: string; identificacionCliente: string; estadoTexto: string }

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const pendiente = (total: string | number, pagado: string | number) => Math.max(0, cents(Number(total) - Number(pagado)));
// pg returns DATE columns as local-midnight Date objects.
const dia = (v: string | Date) => typeof v === 'string' ? v.slice(0, 10) : `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
const fechaCorta = (v: string | Date) => dia(v).split('-').reverse().join('/');
export const pesos = (n: number) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(n);

/** Balances and which certificates apply, from the stored installment plan (payments and reversals already applied to it). */
export function evaluarCertificados(cuotas: CuotaCertificado[], hoy: string, saldoFavor = 0) {
  const abiertas = cuotas.filter((c) => c.estado !== 'PAGADA');
  const sumar = (f: (c: CuotaCertificado) => number) => cents(abiertas.reduce((s, c) => s + f(c), 0));
  const saldos = {
    capital: sumar((c) => pendiente(c.capital, c.capital_pagado)),
    interes: sumar((c) => pendiente(c.interes, c.interes_pagado)),
    mora: sumar((c) => pendiente(c.valor_mora, c.mora_pagada)),
    cargos: sumar((c) => pendiente(c.cargos, c.cargos_pagados)),
    total: 0
  };
  saldos.total = cents(saldos.capital + saldos.interes + saldos.mora + saldos.cargos);
  // Overdue = past its due date with something still unpaid (pago oportuno equals vencimiento in every plan).
  const vencidas = abiertas.filter((c) => dia(c.fecha_vencimiento) < hoy && pendiente(Number(c.valor_cuota) + Number(c.valor_mora), c.valor_pagado) > 0);
  const valorVencido = cents(vencidas.reduce((s, c) => s + pendiente(Number(c.valor_cuota) + Number(c.valor_mora), c.valor_pagado), 0));
  const ultimoPago = cuotas.map((c) => c.fecha_ultimo_pago && dia(c.fecha_ultimo_pago)).filter(Boolean).sort().at(-1) ?? null;

  const sinPlan = 'El crédito no tiene plan de pagos: todavía no se ha desembolsado.';
  const motivo: Record<TipoCertificado, string | null> = !cuotas.length
    ? { AL_DIA: sinPlan, PAZ_Y_SALVO: sinPlan, DEUDA: sinPlan }
    : {
      AL_DIA: vencidas.length ? `Tiene ${vencidas.length} ${vencidas.length === 1 ? 'cuota vencida' : 'cuotas vencidas'} por ${pesos(valorVencido)} (la más antigua venció el ${fechaCorta(vencidas[0].fecha_vencimiento)}).` : null,
      PAZ_Y_SALVO: saldos.total > 0 ? `Aún tiene un saldo pendiente de ${pesos(saldos.total)}.` : null,
      DEUDA: null
    };
  return {
    saldos, saldoFavor: cents(saldoFavor), cuotasVencidas: vencidas.length, valorVencido, ultimoPago,
    tipos: TIPOS_CERTIFICADO.map((tipo) => ({ tipo, ...INFO[tipo], disponible: motivo[tipo] === null, motivo: motivo[tipo] }))
  };
}

export const nombreArchivoCertificado = (tipo: TipoCertificado, consecutivo: string, hoy: string) =>
  `${INFO[tipo].archivo}_credito-${consecutivo.replace(/[^\w-]/g, '')}_${hoy}.pdf`;

function textoCertificado(tipo: TipoCertificado, e: Entidad, c: DatosCredito, ev: ReturnType<typeof evaluarCertificados>, corte: string) {
  const quien = `${e.nombre}${e.nit ? `, identificada con NIT ${e.nit},` : ''} certifica que ${c.nombreCliente}, identificado(a) con documento número ${c.identificacionCliente}, titular del crédito ${c.consecutivo} (${c.producto})`;
  if (tipo === 'PAZ_Y_SALVO') return [
    `${quien}, se encuentra a paz y salvo por todo concepto respecto de dicho crédito, el cual fue pagado en su totalidad.`,
    `Con corte al ${fechaCorta(corte)} no registra saldo de capital, intereses corrientes, intereses de mora ni otros cargos pendientes${ev.ultimoPago ? `. El último pago registrado es del ${fechaCorta(ev.ultimoPago)}` : ''}.`
  ];
  if (tipo === 'AL_DIA') return [
    `${quien}, se encuentra al día en el pago de sus obligaciones: con corte al ${fechaCorta(corte)} no registra cuotas vencidas pendientes de pago.`,
    ev.saldos.total > 0
      ? `A la fecha de corte el crédito presenta un saldo pendiente por pagar de ${pesos(ev.saldos.total)}, correspondiente a cuotas que aún no han vencido, discriminado así:`
      : 'A la fecha de corte el crédito no presenta saldo pendiente por pagar.'
  ];
  return [
    `${quien}, registra con corte al ${fechaCorta(corte)} las siguientes obligaciones pendientes por dicho crédito:`
  ];
}

export const AZUL = rgb(0.08, 0.2, 0.36), TEXTO = rgb(0.08, 0.1, 0.13), GRIS = rgb(0.35, 0.39, 0.45), LINEA = rgb(0.85, 0.87, 0.9);

/** Formal A4 certificate. Only data stored in the system is printed: no signature or entity data is made up. */
export async function construirCertificadoPdf(tipo: TipoCertificado, e: Entidad, c: DatosCredito, ev: ReturnType<typeof evaluarCertificados>, corte: string, expedido: Date) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${INFO[tipo].titulo} - ${c.consecutivo}`);
  pdf.setAuthor(e.nombre);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (e.logo?.mime === 'image/png') logo = await pdf.embedPng(e.logo.contenido).catch(() => null);
  else if (e.logo && /jpe?g/.test(e.logo.mime)) logo = await pdf.embedJpg(e.logo.contenido).catch(() => null);

  const W = 595, H = 842, M = 56, ancho = W - 2 * M, PIE = 70;
  let page!: PDFPage, y = 0;
  const nuevaPagina = () => {
    page = pdf.addPage([W, H]);
    y = H - M;
    let x = M;
    if (logo) {
      const s = logo.scaleToFit(110, 48);
      page.drawImage(logo, { x, y: y - s.height, width: s.width, height: s.height });
      x += s.width + 14;
    }
    page.drawText(e.nombre, { x, y: y - 14, size: 13, font: bold, color: AZUL });
    const contacto = [e.nit && `NIT ${e.nit}`, e.correo, e.telefono].filter(Boolean).join('  ·  ');
    if (contacto) page.drawText(contacto, { x, y: y - 30, size: 9, font, color: GRIS });
    y -= logo ? Math.max(56, logo.scaleToFit(110, 48).height + 8) : 44;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: LINEA });
    y -= 28;
  };
  const espacio = (alto: number) => { if (y - alto < PIE) nuevaPagina(); };
  const parrafo = (texto: string, size = 10.5, f: PDFFont = font) => {
    const lineas = wrapByWidth(texto, f, size, ancho);
    for (const linea of lineas) { espacio(size * 1.6); page.drawText(linea, { x: M, y, size, font: f, color: TEXTO }); y -= size * 1.6; }
    y -= 8;
  };
  const fila = (etiqueta: string, valor: string, destacar = false) => {
    espacio(20);
    const f = destacar ? bold : font;
    page.drawText(etiqueta, { x: M + 8, y, size: 10.5, font: f, color: TEXTO });
    page.drawText(valor, { x: W - M - 8 - f.widthOfTextAtSize(valor, 10.5), y, size: 10.5, font: f, color: TEXTO });
    y -= 8;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: destacar ? 1 : 0.5, color: destacar ? GRIS : LINEA });
    y -= 13;
  };

  nuevaPagina();
  const titulo = INFO[tipo].titulo.toUpperCase();
  page.drawText(titulo, { x: (W - bold.widthOfTextAtSize(titulo, 15)) / 2, y, size: 15, font: bold, color: AZUL });
  y -= 30;

  const datos: Array<[string, string]> = [
    ['Titular', c.nombreCliente], ['Identificación', c.identificacionCliente], ['Crédito', c.consecutivo], ['Línea', c.producto],
    ...(c.empresa ? [['Pagaduría', c.empresa] as [string, string]] : []),
    ['Estado del crédito', c.estadoTexto], ['Fecha de expedición', fechaCorta(corte)], ['Fecha de corte', fechaCorta(corte)]
  ];
  for (const [k, v] of datos) {
    espacio(16);
    page.drawText(k, { x: M, y, size: 9.5, font: bold, color: GRIS });
    const lineas = wrapByWidth(v, font, 10, ancho - 130);
    lineas.forEach((l, i) => page.drawText(l, { x: M + 130, y: y - i * 13, size: 10, font, color: TEXTO }));
    y -= 13 * lineas.length + 3;
  }
  y -= 14;

  for (const p of textoCertificado(tipo, e, c, ev, corte)) parrafo(p);

  if (tipo === 'DEUDA' || (tipo === 'AL_DIA' && ev.saldos.total > 0)) {
    espacio(6 * 21 + 10);
    fila('Saldo de capital', pesos(ev.saldos.capital));
    fila('Intereses corrientes', pesos(ev.saldos.interes));
    fila('Intereses de mora', pesos(ev.saldos.mora));
    fila('Otros cargos', pesos(ev.saldos.cargos));
    fila('Total adeudado', pesos(ev.saldos.total), true);
    y -= 6;
    if (tipo === 'DEUDA') {
      if (ev.cuotasVencidas) parrafo(`Del total, ${pesos(ev.valorVencido)} corresponden a ${ev.cuotasVencidas} ${ev.cuotasVencidas === 1 ? 'cuota vencida' : 'cuotas vencidas'} a la fecha de corte.`);
      else parrafo('A la fecha de corte el crédito no registra cuotas vencidas.');
    }
    parrafo('Los intereses corrientes y otros cargos incluyen los de las cuotas pendientes del plan de pagos. Los intereses de mora están liquidados a la fecha de corte y pueden aumentar después de ella.', 9.5);
  }
  if (ev.saldoFavor > 0) parrafo(`El titular registra un saldo a favor de ${pesos(ev.saldoFavor)}, no incluido en los valores anteriores.`);

  parrafo(`Este certificado refleja la información registrada en el sistema con corte al ${fechaCorta(corte)} y se expide en esa fecha.`);

  const generado = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'short', timeStyle: 'short' }).format(expedido);
  const paginas = pdf.getPages();
  paginas.forEach((p, i) => {
    const pie = `Documento generado electrónicamente el ${generado} con NOMIA  ·  Página ${i + 1} de ${paginas.length}`;
    p.drawLine({ start: { x: M, y: 50 }, end: { x: W - M, y: 50 }, thickness: 0.5, color: LINEA });
    p.drawText(pie, { x: M, y: 36, size: 8, font, color: GRIS });
  });
  return Buffer.from(await pdf.save());
}
