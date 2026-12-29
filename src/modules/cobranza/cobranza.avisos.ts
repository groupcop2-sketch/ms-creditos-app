import { PDFDocument, StandardFonts, rgb, type PDFImage } from 'pdf-lib';
import { pool } from '../../lib/db.js';
import { isMailConfigured, sendMail } from '../../lib/mailer.js';
import { AZUL, GRIS, LINEA, TEXTO, pesos, type Entidad } from '../creditos/certificados.js';
import { fechaCorta } from '../creditos/plan-pagos.js';
import { wrapByWidth } from '../documentos/documentos.service.js';
import { getConfigPlataforma, getLogo, getUrlPortal } from '../plataforma/plataforma.service.js';
import { SecurityError } from '../security/security.service.js';
import { DIAS_AVISO_CENTRALES, getConfigCobranza, type ConfigCobranza } from './cobranza.config.js';
import { ensureTablas, fichaCobranza, VENCIDAS } from './cobranza.service.js';

export const CODIGOS_AVISO = ['RECORDATORIO', 'MORA_CLIENTE', 'PAGADURIA', 'CARTA_PREJURIDICA', 'AVISO_CENTRALES'] as const;
export type CodigoAviso = typeof CODIGOS_AVISO[number];
export const NOMBRE_AVISO: Record<CodigoAviso, string> = {
  RECORDATORIO: 'Recordatorio de cuota', MORA_CLIENTE: 'Aviso de mora al cliente', PAGADURIA: 'Aviso de mora a la pagaduría',
  CARTA_PREJURIDICA: 'Carta prejurídica', AVISO_CENTRALES: 'Aviso previo a centrales de riesgo'
};
const CLAVE: Record<CodigoAviso, keyof ConfigCobranza['avisos']> = {
  RECORDATORIO: 'recordatorio', MORA_CLIENTE: 'moraCliente', PAGADURIA: 'pagaduria', CARTA_PREJURIDICA: 'cartaPrejuridica', AVISO_CENTRALES: 'avisoCentrales'
};

export type Candidato = { creditoId: number; dias: number | null; cuotaMasAntigua: number | null; proxima: { numero: number; diasParaVencer: number } | null; juridico: boolean };
export type AvisoDelDia = { creditoId: number; codigo: CodigoAviso; referencia: string; activo: boolean };

/** Which notices are due today for each credit, by the rules; `yaEnviados` holds "credit|code|reference" keys. Credits in legal get none. */
export function avisosDelDia(candidatos: Candidato[], c: ConfigCobranza, yaEnviados: Set<string>): AvisoDelDia[] {
  const out: AvisoDelDia[] = [];
  const a = c.avisos;
  const add = (creditoId: number, codigo: CodigoAviso, referencia: string) => {
    if (!yaEnviados.has(`${creditoId}|${codigo}|${referencia}`)) out.push({ creditoId, codigo, referencia, activo: a[CLAVE[codigo]].activo });
  };
  for (const x of candidatos) {
    if (x.juridico) continue;
    if (x.proxima && x.proxima.diasParaVencer > 0 && x.proxima.diasParaVencer <= a.recordatorio.dias) add(x.creditoId, 'RECORDATORIO', `cuota-${x.proxima.numero}`);
    if (x.dias === null || x.cuotaMasAntigua === null) continue;
    if (x.dias >= a.moraCliente.dias) add(x.creditoId, 'MORA_CLIENTE', `cuota-${x.cuotaMasAntigua}`);
    if (x.dias >= a.pagaduria.dias) add(x.creditoId, 'PAGADURIA', `cuota-${x.cuotaMasAntigua}`);
    if (x.dias > c.diasPrejuridico) add(x.creditoId, 'CARTA_PREJURIDICA', 'prejuridica');
    if (x.dias >= a.avisoCentrales.dias) add(x.creditoId, 'AVISO_CENTRALES', 'centrales');
  }
  return out;
}

async function candidatos(): Promise<Candidato[]> {
  const r = await pool.query(`
    with v as (${VENCIDAS}),
    prox as (
      select distinct on (q.id_credito) q.id_credito, q.numero_cuota, (q.fecha_vencimiento - current_date)::int as faltan
      from "Creditos"."TBL_CREDITO_CUOTAS" q where q.estado <> 'PAGADA' and q.fecha_vencimiento >= current_date
      order by q.id_credito, q.fecha_vencimiento)
    select c.id_credito, v.dias, v.cuota_mas_antigua, prox.numero_cuota, prox.faltan, (j.id_credito is not null) as juridico
    from "Creditos"."TBL_CREDITOS" c
    left join v on v.id_credito = c.id_credito
    left join prox on prox.id_credito = c.id_credito
    left join "Creditos"."TBL_COBRANZA_JURIDICO" j on j.id_credito = c.id_credito
    where c.v_estado_solicitud = 'DESEMBOLSADO' and (v.id_credito is not null or prox.id_credito is not null)`);
  return r.rows.map((x) => ({
    creditoId: x.id_credito, dias: x.dias ?? null, cuotaMasAntigua: x.cuota_mas_antigua ?? null,
    proxima: x.numero_cuota ? { numero: x.numero_cuota, diasParaVencer: x.faltan } : null, juridico: x.juridico
  }));
}

async function enviados() {
  const r = await pool.query<{ id_credito: number; codigo: string; referencia: string }>('select id_credito, codigo, referencia from "Creditos"."TBL_COBRANZA_AVISOS"');
  return new Set(r.rows.map((x) => `${x.id_credito}|${x.codigo}|${x.referencia}`));
}

/** Today's notices, including the ones whose rule is off (marked), so the team can see what would go out before turning it on. */
export async function avisosPendientes() {
  await ensureTablas();
  const [cfg, lista, ya] = await Promise.all([getConfigCobranza(), candidatos(), enviados()]);
  const todos = avisosDelDia(lista, cfg, ya);
  if (!todos.length) return [];
  const nombres = await pool.query<{ id_credito: number; consecutivo: string; v_nombre_cliente: string }>(
    'select id_credito, consecutivo, v_nombre_cliente from "Creditos"."TBL_CREDITOS" where id_credito = any($1::int[])', [[...new Set(todos.map((t) => t.creditoId))]]);
  const de = new Map(nombres.rows.map((n) => [n.id_credito, n]));
  return todos.map((t) => ({ ...t, nombre: NOMBRE_AVISO[t.codigo], consecutivo: de.get(t.creditoId)?.consecutivo, cliente: de.get(t.creditoId)?.v_nombre_cliente }));
}

// shortcut: at most this many emails per run so the daily cron fits in the function time limit; the rest go out the next day.
const MAX_POR_EJECUCION = 40;

/** Sends today's notices whose rule is on. Used by the daily cron and the "send today's notices" button. */
export async function ejecutarAvisos(usuarioId: number | null) {
  const pendientes = (await avisosPendientes()).filter((p) => p.activo);
  const resultado = { enviados: 0, sinCorreo: 0, fallidos: 0, pendientes: Math.max(0, pendientes.length - MAX_POR_EJECUCION) };
  for (const p of pendientes.slice(0, MAX_POR_EJECUCION)) {
    const r = await enviarAviso(p.creditoId, p.codigo, p.referencia, usuarioId).catch(() => ({ enviado: false, registrado: false }));
    if (r.enviado) resultado.enviados++;
    else if (r.registrado) resultado.sinCorreo++;
    else resultado.fallidos++;
  }
  return resultado;
}

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const html = (parrafos: string[]) => `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">${parrafos.map((p) => `<p>${esc(p)}</p>`).join('')}</div>`;

type Ficha = Awaited<ReturnType<typeof fichaCobranza>>;
async function mensaje(codigo: CodigoAviso, f: Ficha, referencia: string) {
  const conf = await getConfigPlataforma();
  const entidad = conf.razonSocial || conf.nombreComercial;
  const portal = (await getUrlPortal())?.replace(/\/$/, '');
  const nombre = f.cliente.split(' ')[0] || f.cliente;
  const total = `${pesos(f.totalConGastos)}${f.gastosCobranza ? ` (incluye ${pesos(f.gastosCobranza)} de gastos de cobranza)` : ''}`;
  const pagar = portal ? `Puedes pagar o ver el detalle en el portal: ${portal}` : 'Puedes ver el detalle en el portal de clientes.';
  const contacto = `Si ya pagaste o quieres acordar un pago, responde a este correo${conf.telefono ? ` o llámanos al ${conf.telefono}` : ''}.`;
  switch (codigo) {
    case 'RECORDATORIO': {
      const n = Number(referencia.replace('cuota-', ''));
      const q = await pool.query<{ valor_cuota: string; fv: string }>(`select valor_cuota, to_char(fecha_vencimiento, 'YYYY-MM-DD') as fv from "Creditos"."TBL_CREDITO_CUOTAS" where id_credito = $1 and numero_cuota = $2`, [f.creditoId, n]);
      const cuota = q.rows[0];
      return { destino: f.contacto.correo, canal: 'CORREO', subject: `Crédito ${f.consecutivo}: tu cuota vence pronto`, parrafos: [
        `Hola ${nombre},`, `Te recordamos que la cuota ${n} de tu crédito ${f.consecutivo} por ${pesos(Number(cuota?.valor_cuota ?? 0))} vence el ${cuota ? fechaCorta(cuota.fv) : ''}.`,
        'Si se descuenta por nómina, no tienes que hacer nada: es solo un recordatorio.', pagar, entidad] };
    }
    case 'MORA_CLIENTE':
      return { destino: f.contacto.correo, canal: 'CORREO', subject: `Crédito ${f.consecutivo}: tienes cuotas vencidas`, parrafos: [
        `Hola ${nombre},`, `Tu crédito ${f.consecutivo} tiene ${f.cuotas.length} cuota(s) vencida(s), con ${f.dias} días de mora. Para ponerte al día debes pagar ${total}.`,
        'Si la cuota se descuenta por nómina, revisa con tu empresa si se hizo el descuento.', pagar, contacto, entidad] };
    case 'PAGADURIA':
      return { destino: f.correoEmpresa, canal: 'PAGADURIA', subject: `Libranza ${f.consecutivo}: cuota sin descontar de ${f.cliente}`, parrafos: [
        `Señores ${f.empresa ?? 'pagaduría'},`, `El crédito de libranza ${f.consecutivo} de su empleado(a) ${f.cliente} (CC ${f.identificacion}) registra ${f.cuotas.length} cuota(s) sin recaudar, con ${f.dias} días de mora y un valor vencido de ${pesos(f.totalVencido)}.`,
        'Les pedimos confirmar si el descuento se realizó en nómina y, si hubo una novedad (retiro, licencia, falta de cupo), informarla respondiendo este correo.', entidad] };
    case 'CARTA_PREJURIDICA':
      return { destino: f.contacto.correo, canal: 'CORREO', subject: `Crédito ${f.consecutivo}: aviso de cobro prejurídico`, parrafos: [
        `Señor(a) ${f.cliente},`, `Le enviamos adjunta la comunicación de cobro prejurídico de su crédito ${f.consecutivo}, que registra ${f.dias} días de mora y un saldo vencido de ${total}.`,
        contacto, entidad] };
    case 'AVISO_CENTRALES':
      return { destino: f.contacto.correo, canal: 'CORREO', subject: `Crédito ${f.consecutivo}: aviso previo de reporte a centrales de riesgo`, parrafos: [
        `Señor(a) ${f.cliente},`,
        `Su crédito ${f.consecutivo} con ${entidad} registra un saldo vencido de ${total} y ${f.dias} días de mora.`,
        `De acuerdo con el artículo 12 de la Ley 1266 de 2008, le informamos que si no paga o no demuestra el pago dentro de los ${DIAS_AVISO_CENTRALES} días calendario siguientes a este aviso, la obligación podrá ser reportada como incumplida ante las centrales de información crediticia.`,
        'Si considera que la información no es correcta, puede presentar un reclamo respondiendo a este correo.', pagar, entidad] };
  }
}

/** Sends one notice now and records it (once per credit, code and reference; a manual resend updates the record). */
export async function enviarAviso(creditoId: number, codigo: CodigoAviso, referencia: string, usuarioId: number | null) {
  await ensureTablas();
  const f = await fichaCobranza(creditoId);
  const m = await mensaje(codigo, f, referencia);
  const attachments = codigo === 'CARTA_PREJURIDICA'
    ? [{ filename: `cobro-prejuridico_${f.consecutivo.replace(/[^\w-]/g, '')}.pdf`, content: await cartaPrejuridicaPdf(f), contentType: 'application/pdf' }] : undefined;
  let enviado = false;
  let detalle: string;
  // Without SMTP nothing is recorded, so the notice goes out on a later run.
  if (!isMailConfigured()) return { enviado: false, registrado: false, detalle: 'el servidor de correo (SMTP) no está configurado' };
  if (!m.destino) detalle = codigo === 'PAGADURIA' ? 'la pagaduría no tiene correo de contacto' : 'el cliente no tiene correo';
  else {
    try {
      enviado = (await sendMail({ to: m.destino, subject: m.subject, text: m.parrafos.join('\n\n'), html: html(m.parrafos), attachments })).sent;
      detalle = enviado ? `enviado a ${m.destino}` : 'no se pudo enviar';
    } catch (err) {
      return { enviado: false, registrado: false, detalle: `error al enviar: ${err instanceof Error ? err.message : 'desconocido'}` };
    }
  }
  await pool.query(
    `insert into "Creditos"."TBL_COBRANZA_AVISOS" (id_credito, codigo, referencia, destino, enviado, detalle, id_usuario) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (id_credito, codigo, referencia) do update set destino = excluded.destino, enviado = excluded.enviado, detalle = excluded.detalle,
       id_usuario = excluded.id_usuario, fec_creacion = now()`,
    [creditoId, codigo, referencia, m.destino, enviado, detalle, usuarioId]);
  if (enviado) {
    await pool.query(
      `insert into "Creditos"."TBL_COBRANZA_GESTIONES" (id_credito, canal, resultado, observacion, id_usuario) values ($1, $2, 'AVISO_ENVIADO', $3, $4)`,
      [creditoId, m.canal, `${NOMBRE_AVISO[codigo]} ${detalle}`, usuarioId]);
  }
  return { enviado, registrado: true, detalle };
}

/** Manual send from the credit's file; the legal notices are not sent to a credit with nothing past due. */
export async function enviarAvisoManual(creditoId: number, codigo: 'CARTA_PREJURIDICA' | 'AVISO_CENTRALES', usuarioId: number | null) {
  const f = await fichaCobranza(creditoId);
  if (!f.cuotas.length) throw new SecurityError('El crédito no tiene cuotas vencidas', 409);
  const r = await enviarAviso(creditoId, codigo, codigo === 'CARTA_PREJURIDICA' ? 'prejuridica' : 'centrales', usuarioId);
  if (!r.registrado) throw new SecurityError(`No se envió: ${r.detalle}`, 502);
  return { ...r, ficha: await fichaCobranza(creditoId) };
}

export async function marcarJuridico(creditoId: number, motivo: string, usuarioId: number | null) {
  await ensureTablas();
  const r = await pool.query(
    `insert into "Creditos"."TBL_COBRANZA_JURIDICO" (id_credito, motivo, id_usuario)
     select id_credito, $2, $3 from "Creditos"."TBL_CREDITOS" where id_credito = $1 and v_estado_solicitud = 'DESEMBOLSADO'
     on conflict (id_credito) do nothing`, [creditoId, motivo, usuarioId]);
  if (r.rowCount) {
    await pool.query(`insert into "Creditos"."TBL_COBRANZA_GESTIONES" (id_credito, canal, resultado, observacion, id_usuario) values ($1, 'VISITA', 'REMITIDO_JURIDICO', $2, $3)`,
      [creditoId, `Remitido a cobro jurídico: ${motivo}`, usuarioId]);
  }
  return fichaCobranza(creditoId);
}

export async function quitarJuridico(creditoId: number, motivo: string, usuarioId: number | null) {
  await ensureTablas();
  const r = await pool.query('delete from "Creditos"."TBL_COBRANZA_JURIDICO" where id_credito = $1', [creditoId]);
  if (r.rowCount) {
    await pool.query(`insert into "Creditos"."TBL_COBRANZA_GESTIONES" (id_credito, canal, resultado, observacion, id_usuario) values ($1, 'VISITA', 'CONTACTADO', $2, $3)`,
      [creditoId, `Sale de cobro jurídico: ${motivo}`, usuarioId]);
  }
  return fichaCobranza(creditoId);
}

/** The prejudicial collection letter: past-due installments, total with fees, and what follows if unpaid. */
export async function cartaPrejuridicaPdf(f: Ficha, generado = new Date()) {
  const [conf, logoRaw, cfg] = await Promise.all([getConfigPlataforma(), getLogo(), getConfigCobranza()]);
  const e: Entidad = { nombre: conf.razonSocial || conf.nombreComercial, nit: conf.nit, correo: conf.correoSoporte, telefono: conf.telefono, logo: logoRaw };
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Cobro prejurídico - ${f.consecutivo}`);
  pdf.setAuthor(e.nombre);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo: PDFImage | null = null;
  if (e.logo?.mime === 'image/png') logo = await pdf.embedPng(e.logo.contenido).catch(() => null);
  else if (e.logo && /jpe?g/.test(e.logo.mime)) logo = await pdf.embedJpg(e.logo.contenido).catch(() => null);

  const W = 595, H = 842, M = 56;
  const page = pdf.addPage([W, H]);
  let y = H - M, x = M;
  if (logo) {
    const s = logo.scaleToFit(110, 44);
    page.drawImage(logo, { x, y: y - s.height, width: s.width, height: s.height });
    x += s.width + 14;
  }
  page.drawText(e.nombre, { x, y: y - 14, size: 13, font: bold, color: AZUL });
  const contacto = [e.nit && `NIT ${e.nit}`, e.correo, e.telefono].filter(Boolean).join('  ·  ');
  if (contacto) page.drawText(contacto, { x, y: y - 30, size: 9, font, color: GRIS });
  y -= 56;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1, color: LINEA });
  y -= 26;

  const fecha = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long', year: 'numeric' }).format(generado);
  const linea = (t: string, f2 = font, size = 10.5, color = TEXTO) => { page.drawText(t, { x: M, y, size, font: f2, color }); y -= size + 5; };
  const parrafo = (t: string) => { for (const l of wrapByWidth(t, font, 10.5, W - 2 * M)) linea(l); y -= 6; };
  linea(fecha, font, 10.5, GRIS); y -= 8;
  linea('Señor(a)'); linea(f.cliente, bold); linea(`CC ${f.identificacion}`); if (f.empresa) linea(`Pagaduría: ${f.empresa}`); y -= 8;
  linea(`Referencia: cobro prejurídico del crédito ${f.consecutivo}`, bold); y -= 8;
  parrafo(`Respetado(a) señor(a): a la fecha su crédito ${f.consecutivo} registra ${f.cuotas.length} cuota(s) vencida(s) y ${f.dias} días de mora. El detalle es el siguiente:`);

  const cols = [70, 100, 110, 103, 100];
  const fila = (vals: string[], f2 = font, color = TEXTO) => {
    let cx = M;
    vals.forEach((v, i) => { const tx = i < 2 ? cx + 4 : cx + cols[i] - 4 - f2.widthOfTextAtSize(v, 9.5); page.drawText(v, { x: tx, y, size: 9.5, font: f2, color }); cx += cols[i]; });
    y -= 17;
  };
  page.drawRectangle({ x: M, y: y - 5, width: W - 2 * M, height: 19, color: AZUL });
  fila(['Cuota', 'Vencimiento', 'Valor cuota', 'Mora', 'Pendiente'], bold, rgb(1, 1, 1));
  // shortcut: one page fits 18 installments; a credit with more past-due ones lists the oldest 18 and the totals cover all.
  for (const q of f.cuotas.slice(0, 18)) fila([String(q.numero), fechaCorta(q.vencimiento), pesos(q.valorCuota), pesos(q.mora), pesos(q.pendiente)]);
  page.drawLine({ start: { x: M, y: y + 12 }, end: { x: W - M, y: y + 12 }, thickness: 0.6, color: LINEA });
  fila(['', 'Total vencido', '', '', pesos(f.totalVencido)], bold);
  if (f.gastosCobranza) fila(['', `Gastos de cobranza (${cfg.gastos.porcentaje}%)`, '', '', pesos(f.gastosCobranza)], font);
  fila(['', 'Total a pagar', '', '', pesos(f.totalConGastos)], bold);
  y -= 10;

  parrafo(`Le invitamos a pagar el total o a comunicarse con nosotros para acordar un pago dentro de los cinco (5) días hábiles siguientes al recibo de esta comunicación${e.telefono ? `, al teléfono ${e.telefono}` : ''}${e.correo ? ` o al correo ${e.correo}` : ''}.`);
  parrafo('De no recibir el pago o un acuerdo en ese plazo, la obligación será remitida a cobro jurídico, lo que incluye la ejecución del pagaré firmado por usted, y podrá ser reportada ante las centrales de información crediticia, previo aviso según la Ley 1266 de 2008.');
  parrafo('Si usted ya realizó el pago, le pedimos enviarnos el soporte para actualizar su información.');
  y -= 18;
  linea('Atentamente,'); y -= 24;
  linea('Departamento de Cartera', bold); linea(e.nombre);
  return Buffer.from(await pdf.save());
}
