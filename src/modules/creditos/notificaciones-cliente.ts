import { pool } from '../../lib/db.js';
import { isMailConfigured, sendMail } from '../../lib/mailer.js';
import { getConfigPlataforma, getUrlPortal } from '../plataforma/plataforma.service.js';
import { construirPlanPagosPdf, datosPlanPagos, fechaCorta, nombreArchivoPlanPagos } from './plan-pagos.js';

export const TIPO_SOPORTE_LABEL: Record<string, string> = {
  CEDULA_FRENTE: 'Foto de la cédula (frente)',
  CEDULA_REVERSO: 'Foto de la cédula (reverso)',
  FOTO_ROSTRO: 'Foto del rostro (selfie)',
  CERTIFICADO_COMPRA_CARTERA: 'Certificado de compra de cartera',
  CERTIFICADO_BANCARIO: 'Certificado bancario',
  VOLANTE_PAGO: 'Volante de pago'
};

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

type Aviso = {
  creditoId: number;
  /** What was rejected, e.g. "Foto de la cédula (frente)" or "la etapa Estudio de crédito". */
  que: string;
  resultado: 'RECHAZADO' | 'DEVUELTO';
  motivo: string;
  usuarioId?: number | null;
};

/**
 * Emails the client why a document or a stage of their credit was rejected/returned, and logs the
 * attempt in the credit history. Never throws: the rejection is already saved, the email is a courtesy.
 */
export async function notificarRechazoCliente(aviso: Aviso) {
  try {
    const c = await pool.query<{ consecutivo: string; v_nombre_cliente: string; v_correo_cliente: string | null }>(
      'select consecutivo, v_nombre_cliente, v_correo_cliente from "Creditos"."TBL_CREDITOS" where id_credito = $1',
      [aviso.creditoId]
    );
    const credito = c.rows[0];
    if (!credito) return { enviado: false, detalle: 'Crédito no encontrado' };
    const correo = credito.v_correo_cliente?.trim();

    let enviado = false;
    let detalle: string;
    if (!correo) detalle = 'el cliente no tiene correo registrado';
    else if (!isMailConfigured()) detalle = 'el servidor de correo (SMTP) no está configurado';
    else {
      const accion = aviso.resultado === 'DEVUELTO' ? 'devuelto para corrección' : 'rechazado';
      const nombre = credito.v_nombre_cliente.split(' ')[0] || credito.v_nombre_cliente;
      const portal = (await getUrlPortal())?.replace(/\/$/, '');
      const subject = `Crédito ${credito.consecutivo}: ${aviso.que} ${accion}`;
      const text = [
        `Hola ${nombre},`,
        '',
        `Revisamos tu solicitud de crédito ${credito.consecutivo} y ${aviso.que} fue ${accion}.`,
        '',
        `Motivo: ${aviso.motivo}`,
        '',
        portal ? `Ingresa al portal para corregirlo: ${portal}` : 'Ingresa al portal de clientes para corregirlo.',
        '',
        'Si tienes dudas, responde a este correo.'
      ].join('\n');
      const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
        <p>Hola ${esc(nombre)},</p>
        <p>Revisamos tu solicitud de crédito <strong>${esc(credito.consecutivo)}</strong> y <strong>${esc(aviso.que)}</strong> fue ${accion}.</p>
        <p style="margin:16px 0;padding:12px 16px;border-left:4px solid #b42318;background:#fdecea"><strong>Motivo:</strong> ${esc(aviso.motivo)}</p>
        <p>${portal ? `Ingresa al <a href="${esc(portal)}">portal de clientes</a> para corregirlo.` : 'Ingresa al portal de clientes para corregirlo.'}</p>
        <p style="color:#5a6577">Si tienes dudas, responde a este correo.</p>
      </div>`;
      try {
        enviado = (await sendMail({ to: correo, subject, text, html })).sent;
        detalle = enviado ? `enviado a ${correo}` : 'no se pudo enviar';
      } catch (err) {
        detalle = `error al enviar: ${err instanceof Error ? err.message : 'desconocido'}`;
      }
    }

    await pool.query(
      `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, observacion, id_usuario) values ($1, $2, $3, $4)`,
      [aviso.creditoId, enviado ? 'CORREO_CLIENTE_ENVIADO' : 'CORREO_CLIENTE_NO_ENVIADO', `${aviso.que} ${aviso.resultado.toLowerCase()}: ${aviso.motivo} (correo ${detalle})`, aviso.usuarioId ?? null]
    ).catch(() => undefined);
    return { enviado, detalle };
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}

type AvisoPropuesta = {
  creditoId: number;
  anterior: { monto: number; plazo: number; cuota: number | null };
  nueva: { monto: number; plazo: number; cuota: number; valorCredito: number };
  observacion: string | null;
  usuarioId?: number | null;
};

const pesos = (n: number | null) => (n == null ? '—' : new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n));

/** Asks the client to review new conditions in the portal. Never throws; logs the attempt in the history. */
export async function notificarPropuestaCliente(aviso: AvisoPropuesta) {
  try {
    const c = await pool.query<{ consecutivo: string; v_nombre_cliente: string; v_correo_cliente: string | null }>(
      'select consecutivo, v_nombre_cliente, v_correo_cliente from "Creditos"."TBL_CREDITOS" where id_credito = $1', [aviso.creditoId]);
    const credito = c.rows[0];
    if (!credito) return { enviado: false, detalle: 'Crédito no encontrado' };
    const correo = credito.v_correo_cliente?.trim();
    let enviado = false;
    let detalle: string;
    if (!correo) detalle = 'el cliente no tiene correo registrado';
    else if (!isMailConfigured()) detalle = 'el servidor de correo (SMTP) no está configurado';
    else {
      const nombre = credito.v_nombre_cliente.split(' ')[0] || credito.v_nombre_cliente;
      const portal = (await getUrlPortal())?.replace(/\/$/, '');
      const filas: Array<[string, string, string]> = [
        ['Valor a recibir', pesos(aviso.anterior.monto), pesos(aviso.nueva.monto)],
        ['Plazo', `${aviso.anterior.plazo} meses`, `${aviso.nueva.plazo} meses`],
        ['Cuota mensual', pesos(aviso.anterior.cuota), pesos(aviso.nueva.cuota)]
      ];
      const subject = `Crédito ${credito.consecutivo}: revisa y aprueba las nuevas condiciones`;
      const text = [
        `Hola ${nombre},`, '',
        `Al estudiar tu solicitud de crédito ${credito.consecutivo} te proponemos estas condiciones:`, '',
        ...filas.map(([k, a, n]) => `${k}: ${a} → ${n}`), '',
        ...(aviso.observacion ? [`Nota del analista: ${aviso.observacion}`, ''] : []),
        'Tu solicitud queda en espera hasta que aceptes o rechaces la propuesta.',
        portal ? `Ingresa al portal para responder: ${portal}` : 'Ingresa al portal de clientes para responder.', '',
        'Si tienes dudas, responde a este correo.'
      ].join('\n');
      const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
        <p>Hola ${esc(nombre)},</p>
        <p>Al estudiar tu solicitud de crédito <strong>${esc(credito.consecutivo)}</strong> te proponemos estas condiciones:</p>
        <table style="border-collapse:collapse;width:100%;margin:12px 0">
          <tr><th style="text-align:left;padding:8px;border-bottom:1px solid #e4e7ec"></th><th style="text-align:right;padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">Solicitado</th><th style="text-align:right;padding:8px;border-bottom:1px solid #e4e7ec">Propuesta</th></tr>
          ${filas.map(([k, a, n]) => `<tr><td style="padding:8px;border-bottom:1px solid #e4e7ec">${k}</td><td style="text-align:right;padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">${esc(a)}</td><td style="text-align:right;padding:8px;border-bottom:1px solid #e4e7ec"><strong>${esc(n)}</strong></td></tr>`).join('')}
        </table>
        ${aviso.observacion ? `<p style="margin:16px 0;padding:12px 16px;border-left:4px solid #14325c;background:#f1f3f6"><strong>Nota del analista:</strong> ${esc(aviso.observacion)}</p>` : ''}
        <p>Tu solicitud queda en espera hasta que aceptes o rechaces la propuesta.</p>
        <p>${portal ? `<a href="${esc(portal)}" style="display:inline-block;padding:10px 18px;background:#14325c;color:#fff;border-radius:6px;text-decoration:none">Revisar en el portal</a>` : 'Ingresa al portal de clientes para responder.'}</p>
        <p style="color:#5a6577">Si tienes dudas, responde a este correo.</p>
      </div>`;
      try {
        enviado = (await sendMail({ to: correo, subject, text, html })).sent;
        detalle = enviado ? `enviado a ${correo}` : 'no se pudo enviar';
      } catch (err) {
        detalle = `error al enviar: ${err instanceof Error ? err.message : 'desconocido'}`;
      }
    }
    await pool.query(
      `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, observacion, id_usuario) values ($1, $2, $3, $4)`,
      [aviso.creditoId, enviado ? 'CORREO_CLIENTE_ENVIADO' : 'CORREO_CLIENTE_NO_ENVIADO', `Propuesta de nuevas condiciones (correo ${detalle})`, aviso.usuarioId ?? null]
    ).catch(() => undefined);
    return { enviado, detalle };
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}

async function enviarYRegistrar(creditoId: number, correo: string | null | undefined, sinCorreo: string, mail: { subject: string; text: string; html: string; attachments?: Array<{ filename: string; content: Buffer; contentType?: string }> },
  acciones: [string, string], observacion: string, usuarioId?: number | null) {
  let enviado = false;
  let detalle: string;
  if (!correo) detalle = sinCorreo;
  else if (!isMailConfigured()) detalle = 'el servidor de correo (SMTP) no está configurado';
  else {
    try {
      enviado = (await sendMail({ to: correo, ...mail })).sent;
      detalle = enviado ? `enviado a ${correo}` : 'no se pudo enviar';
    } catch (err) {
      detalle = `error al enviar: ${err instanceof Error ? err.message : 'desconocido'}`;
    }
  }
  await pool.query(
    `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, observacion, id_usuario) values ($1, $2, $3, $4)`,
    [creditoId, enviado ? acciones[0] : acciones[1], `${observacion} (correo ${detalle})`, usuarioId ?? null]
  ).catch(() => undefined);
  return { enviado, detalle };
}

/** After the disbursement: emails the client their payment plan as a PDF. Never throws; logs the attempt in the credit history. */
export async function notificarPlanPagosCliente(creditoId: number, usuarioId?: number | null) {
  try {
    const plan = await datosPlanPagos(creditoId);
    if (!plan) return { enviado: false, detalle: 'El crédito no tiene plan de pagos' };
    const { credito } = plan;
    const nombre = credito.nombreCliente.split(' ')[0] || credito.nombreCliente;
    const primera = plan.cuotas[0];
    const portal = (await getUrlPortal())?.replace(/\/$/, '');
    const resumen = `Tu crédito tiene ${plan.cuotas.length} cuotas. La primera es de ${pesos(primera.valorCuota)} y vence el ${fechaCorta(primera.vence)}.`;
    const subject = `Crédito ${credito.consecutivo}: tu plan de pagos`;
    const text = [
      `Hola ${nombre},`, '',
      `Tu crédito ${credito.consecutivo} fue desembolsado. Te enviamos adjunto tu plan de pagos con el valor y la fecha de cada cuota.`, resumen, '',
      portal ? `También puedes ver tus cuotas en el portal: ${portal}` : 'También puedes ver tus cuotas en el portal de clientes.', '',
      'Si tienes dudas, responde a este correo.'
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Hola ${esc(nombre)},</p>
      <p>Tu crédito <strong>${esc(credito.consecutivo)}</strong> fue desembolsado. Te enviamos adjunto tu plan de pagos con el valor y la fecha de cada cuota.</p>
      <p style="margin:16px 0;padding:12px 16px;border-left:4px solid #067647;background:#ecfdf3">${esc(resumen)}</p>
      <p>${portal ? `También puedes ver tus cuotas en el <a href="${esc(portal)}">portal de clientes</a>.` : 'También puedes ver tus cuotas en el portal de clientes.'}</p>
      <p style="color:#5a6577">Si tienes dudas, responde a este correo.</p>
    </div>`;
    const attachments = [{ filename: nombreArchivoPlanPagos(credito.consecutivo), content: await construirPlanPagosPdf(plan), contentType: 'application/pdf' }];
    return await enviarYRegistrar(creditoId, credito.correoCliente, 'el cliente no tiene correo registrado', { subject, text, html, attachments },
      ['CORREO_CLIENTE_ENVIADO', 'CORREO_CLIENTE_NO_ENVIADO'], 'Plan de pagos enviado al cliente', usuarioId);
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}

/** Tells the client a stage of their credit was approved, and what comes next. Never throws; logs the attempt. */
export async function notificarEtapaAprobadaCliente(aviso: { creditoId: number; etapa: string; usuarioId?: number | null }) {
  try {
    const c = await pool.query<{ consecutivo: string; v_nombre_cliente: string; v_correo_cliente: string | null; siguiente: string | null }>(
      `select c.consecutivo, c.v_nombre_cliente, c.v_correo_cliente,
         (select et.des_etapa from "Creditos"."TBL_CREDITO_ETAPAS" ce inner join "Creditos"."TBL_ETAPAS_CREDITO" et on et.id_etapa_credito = ce.id_etapa_credito
          where ce.id_credito = c.id_credito and ce.estado_etapa = 'EN_PROCESO' order by ce.orden limit 1) as siguiente
       from "Creditos"."TBL_CREDITOS" c where c.id_credito = $1`, [aviso.creditoId]);
    const credito = c.rows[0];
    if (!credito) return { enviado: false, detalle: 'Crédito no encontrado' };
    const nombre = credito.v_nombre_cliente.split(' ')[0] || credito.v_nombre_cliente;
    const portal = (await getUrlPortal())?.replace(/\/$/, '');
    const siguiente = credito.siguiente ? `Ahora sigue: ${credito.siguiente}.` : 'Completaste todas las etapas: tu crédito fue aprobado.';
    const subject = `Crédito ${credito.consecutivo}: ${aviso.etapa} aprobada`;
    const text = [
      `Hola ${nombre},`, '',
      `Tu solicitud de crédito ${credito.consecutivo} avanzó: la etapa ${aviso.etapa} fue aprobada.`, siguiente, '',
      portal ? `Puedes ver el estado en el portal: ${portal}` : 'Puedes ver el estado en el portal de clientes.', '',
      'Si tienes dudas, responde a este correo.'
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Hola ${esc(nombre)},</p>
      <p>Tu solicitud de crédito <strong>${esc(credito.consecutivo)}</strong> avanzó: la etapa <strong>${esc(aviso.etapa)}</strong> fue aprobada.</p>
      <p style="margin:16px 0;padding:12px 16px;border-left:4px solid #067647;background:#ecfdf3">${esc(siguiente)}</p>
      <p>${portal ? `Puedes ver el estado en el <a href="${esc(portal)}">portal de clientes</a>.` : 'Puedes ver el estado en el portal de clientes.'}</p>
      <p style="color:#5a6577">Si tienes dudas, responde a este correo.</p>
    </div>`;
    return await enviarYRegistrar(aviso.creditoId, credito.v_correo_cliente?.trim(), 'el cliente no tiene correo registrado', { subject, text, html },
      ['CORREO_CLIENTE_ENVIADO', 'CORREO_CLIENTE_NO_ENVIADO'], `Etapa ${aviso.etapa} aprobada`, aviso.usuarioId);
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}

/**
 * New portal request: tells the employer (pagaduría) and the financiera that manages the credit.
 * Financiera = the one linked to the credit's libranzera, else the only active one, else the libranzera's own email.
 * Never throws; logs each attempt in the credit history.
 */
export async function notificarSolicitudPagaduria(creditoId: number) {
  try {
    const c = await pool.query<{ consecutivo: string; nombre: string; identificacion: string; monto: string; plazo: number; cuota: string | null; producto: string | null; empresa: string | null; correo: string | null; financiera: string | null; correo_financiera: string | null }>(
      `select c.consecutivo, c.v_nombre_cliente as nombre, c.v_identificacion_cliente as identificacion, c.val_monto_solicitado as monto,
         c.num_plazo as plazo, c.val_cuota_estimada as cuota, p.nombre as producto, e.v_razon_social as empresa,
         coalesce(nullif(trim(e.v_contacto_correo), ''), nullif(trim(e.v_correo), '')) as correo,
         coalesce(f.v_razon_social, l.v_razon_social) as financiera,
         coalesce(nullif(trim(f.v_correo), ''), nullif(trim(l.v_correo), '')) as correo_financiera
       from "Creditos"."TBL_CREDITOS" c
       left join "Creditos"."TBL_EMPLEADOS_EMPRESA" emp on emp.id_empleado_empresa = c.id_empleado_empresa
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = coalesce(c.id_empresa, emp.id_empresa)
       left join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
       left join "Creditos"."TBL_LIBRANZERAS" l on l.id_libranzera = c.id_libranzera
       left join lateral (
         select fi.v_razon_social, fi.v_correo from "Creditos"."TBL_FINANCIERA" fi
         where fi.ind_activo is not false and nullif(trim(fi.v_correo), '') is not null
           and (fi.id_libranzera = c.id_libranzera
             or (fi.id_libranzera is null and (select count(*) from "Creditos"."TBL_FINANCIERA" x where x.ind_activo is not false) = 1))
         order by (fi.id_libranzera = c.id_libranzera) desc nulls last
         limit 1
       ) f on true
       where c.id_credito = $1`, [creditoId]);
    const r = c.rows[0];
    if (!r) return { enviado: false, detalle: 'Crédito no encontrado' };
    const filas: Array<[string, string]> = [
      ['Solicitud', r.consecutivo], ['Empleado', r.nombre], ['Identificación', r.identificacion], ['Línea de crédito', r.producto ?? '—'],
      ['Monto solicitado', pesos(Number(r.monto))], ['Plazo', `${r.plazo} meses`], ['Cuota aproximada', pesos(r.cuota == null ? null : Number(r.cuota))]
    ];
    const subject = `Nueva solicitud de crédito por libranza ${r.consecutivo} - ${r.nombre}`;
    const text = [
      `Señores ${r.empresa ?? 'pagaduría'},`, '',
      'Les informamos que un empleado de su empresa radicó una solicitud de crédito por libranza:', '',
      ...filas.map(([k, v]) => `${k}: ${v}`), '',
      'La solicitud está en estudio. Les contactaremos para la visación cuando corresponda.'
    ].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Señores <strong>${esc(r.empresa ?? 'pagaduría')}</strong>,</p>
      <p>Les informamos que un empleado de su empresa radicó una solicitud de crédito por libranza:</p>
      <table style="border-collapse:collapse;width:100%;margin:12px 0">
        ${filas.map(([k, v]) => `<tr><td style="padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">${k}</td><td style="padding:8px;border-bottom:1px solid #e4e7ec"><strong>${esc(v)}</strong></td></tr>`).join('')}
      </table>
      <p>La solicitud está en estudio. Les contactaremos para la visación cuando corresponda.</p>
    </div>`;
    const pagaduria = await enviarYRegistrar(creditoId, r.correo, 'la pagaduría no tiene correo registrado', { subject, text, html },
      ['CORREO_PAGADURIA_ENVIADO', 'CORREO_PAGADURIA_NO_ENVIADO'], `Aviso de nueva solicitud a la pagaduría ${r.empresa ?? ''}`.trim());

    const equipo = r.financiera ?? 'de crédito';
    const filasFinanciera: Array<[string, string]> = [...filas.slice(0, 3), ['Pagaduría', r.empresa ?? '—'], ...filas.slice(3)];
    await enviarYRegistrar(creditoId, r.correo_financiera, 'la financiera no tiene correo registrado', {
      subject,
      text: [
        `Equipo ${equipo},`, '',
        'Se radicó una nueva solicitud de crédito desde el portal de clientes:', '',
        ...filasFinanciera.map(([k, v]) => `${k}: ${v}`), '',
        'Ingresa al módulo de créditos para iniciar su gestión.'
      ].join('\n'),
      html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Equipo <strong>${esc(equipo)}</strong>,</p>
      <p>Se radicó una nueva solicitud de crédito desde el portal de clientes:</p>
      <table style="border-collapse:collapse;width:100%;margin:12px 0">
        ${filasFinanciera.map(([k, v]) => `<tr><td style="padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">${k}</td><td style="padding:8px;border-bottom:1px solid #e4e7ec"><strong>${esc(v)}</strong></td></tr>`).join('')}
      </table>
      <p>Ingresa al módulo de créditos para iniciar su gestión.</p>
    </div>`
    }, ['CORREO_FINANCIERA_ENVIADO', 'CORREO_FINANCIERA_NO_ENVIADO'], `Aviso de nueva solicitud a la financiera ${r.financiera ?? ''}`.trim());
    return pagaduria;
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}

/** Credit moved to a new pagaduría (or to cobro directo): tells the new company and the client. Never throws; logs each attempt. */
export async function notificarTrasladoPagaduria(aviso: { creditoId: number; empresaAnterior: string | null; fechaEfectiva: string; usuarioId?: number | null }) {
  try {
    const c = await pool.query<{ consecutivo: string; nombre: string; identificacion: string; correo_cliente: string | null; cuota: string | null; saldo: string; empresa: string | null; correo_empresa: string | null }>(
      `select c.consecutivo, c.v_nombre_cliente as nombre, c.v_identificacion_cliente as identificacion, c.v_correo_cliente as correo_cliente,
         coalesce((select q.valor_cuota from "Creditos"."TBL_CREDITO_CUOTAS" q where q.id_credito = c.id_credito and q.estado <> 'PAGADA' order by q.fecha_vencimiento limit 1), c.val_cuota_estimada) as cuota, e.v_razon_social as empresa,
         coalesce(nullif(trim(e.v_contacto_correo), ''), nullif(trim(e.v_correo), '')) as correo_empresa,
         coalesce((select sum(q.valor_cuota + q.valor_mora - q.valor_pagado) from "Creditos"."TBL_CREDITO_CUOTAS" q where q.id_credito = c.id_credito and q.estado <> 'PAGADA'), 0) as saldo
       from "Creditos"."TBL_CREDITOS" c left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       where c.id_credito = $1`, [aviso.creditoId]);
    const r = c.rows[0];
    if (!r) return;
    const nombre = r.nombre.split(' ')[0] || r.nombre;
    if (r.empresa) {
      const filas: Array<[string, string]> = [['Crédito', r.consecutivo], ['Empleado', r.nombre], ['Identificación', r.identificacion],
        ['Cuota mensual a descontar', pesos(r.cuota == null ? null : Number(r.cuota))], ['Saldo pendiente', pesos(Number(r.saldo))], ['A partir de', aviso.fechaEfectiva]];
      const subject = `Traslado de libranza ${r.consecutivo} - ${r.nombre}`;
      const text = [`Señores ${r.empresa},`, '', 'Les informamos que el siguiente crédito por libranza de un empleado suyo queda a cargo de su pagaduría para el descuento por nómina:', '',
        ...filas.map(([k, v]) => `${k}: ${v}`), '', 'Recibirán la cuenta de cobro de cada periodo con esta cuota incluida.'].join('\n');
      const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
        <p>Señores <strong>${esc(r.empresa)}</strong>,</p>
        <p>Les informamos que el siguiente crédito por libranza de un empleado suyo queda a cargo de su pagaduría para el descuento por nómina:</p>
        <table style="border-collapse:collapse;width:100%;margin:12px 0">
          ${filas.map(([k, v]) => `<tr><td style="padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">${k}</td><td style="padding:8px;border-bottom:1px solid #e4e7ec"><strong>${esc(v)}</strong></td></tr>`).join('')}
        </table>
        <p>Recibirán la cuenta de cobro de cada periodo con esta cuota incluida.</p>
      </div>`;
      await enviarYRegistrar(aviso.creditoId, r.correo_empresa, 'la pagaduría no tiene correo registrado', { subject, text, html },
        ['CORREO_PAGADURIA_ENVIADO', 'CORREO_PAGADURIA_NO_ENVIADO'], `Aviso de traslado a la pagaduría ${r.empresa}`, aviso.usuarioId);
    }
    const destino = r.empresa ? `a la pagaduría de ${r.empresa}, que descontará la cuota por nómina` : 'a cobro directo: mientras no tengas un nuevo empleador, pagarás la cuota directamente';
    const subject = `Tu crédito ${r.consecutivo} cambió de pagaduría`;
    const text = [`Hola ${nombre},`, '', `Desde el ${aviso.fechaEfectiva} tu crédito ${r.consecutivo} pasó ${destino}.`,
      `Saldo pendiente: ${pesos(Number(r.saldo))}.`, '', 'Si tienes dudas, responde a este correo.'].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Hola ${esc(nombre)},</p>
      <p>Desde el <strong>${esc(aviso.fechaEfectiva)}</strong> tu crédito <strong>${esc(r.consecutivo)}</strong> pasó ${esc(destino)}.</p>
      <p>Saldo pendiente: <strong>${esc(pesos(Number(r.saldo)))}</strong>.</p>
      <p style="color:#5a6577">Si tienes dudas, responde a este correo.</p>
    </div>`;
    await enviarYRegistrar(aviso.creditoId, r.correo_cliente?.trim(), 'el cliente no tiene correo registrado', { subject, text, html },
      ['CORREO_CLIENTE_ENVIADO', 'CORREO_CLIENTE_NO_ENVIADO'], `Aviso de traslado (antes: ${aviso.empresaAnterior ?? 'cobro directo'})`, aviso.usuarioId);
  } catch {
    // Notices never break the transfer itself.
  }
}

/**
 * The employer answered the visación letter from its user: tells the financiera (same one as the new-request notice,
 * else the platform support email) so the credit team acts on it. Never throws; logs the attempt.
 */
export async function notificarDecisionEmpresa(creditoId: number, d: { aprobada: boolean; quien: string; cargo: string | null; motivo?: string; justificacion?: string }) {
  try {
    const c = await pool.query<{ consecutivo: string; nombre: string; identificacion: string; empresa: string | null; financiera: string | null; correo_financiera: string | null }>(
      `select c.consecutivo, c.v_nombre_cliente as nombre, c.v_identificacion_cliente as identificacion, e.v_razon_social as empresa,
         coalesce(f.v_razon_social, l.v_razon_social) as financiera,
         coalesce(nullif(trim(f.v_correo), ''), nullif(trim(l.v_correo), '')) as correo_financiera
       from "Creditos"."TBL_CREDITOS" c
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       left join "Creditos"."TBL_LIBRANZERAS" l on l.id_libranzera = c.id_libranzera
       left join lateral (
         select fi.v_razon_social, fi.v_correo from "Creditos"."TBL_FINANCIERA" fi
         where fi.ind_activo is not false and nullif(trim(fi.v_correo), '') is not null
           and (fi.id_libranzera = c.id_libranzera
             or (fi.id_libranzera is null and (select count(*) from "Creditos"."TBL_FINANCIERA" x where x.ind_activo is not false) = 1))
         order by (fi.id_libranzera = c.id_libranzera) desc nulls last
         limit 1
       ) f on true
       where c.id_credito = $1`, [creditoId]);
    const r = c.rows[0];
    if (!r) return { enviado: false, detalle: 'Crédito no encontrado' };
    const correo = r.correo_financiera ?? (await getConfigPlataforma()).correoSoporte;
    const empresa = r.empresa ?? 'La empresa';
    const firma = `${d.quien.trim()}${d.cargo?.trim() ? ` (${d.cargo.trim()})` : ''}`;
    const subject = d.aprobada
      ? `Crédito ${r.consecutivo}: ${empresa} aprobó el descuento por libranza`
      : `Crédito ${r.consecutivo}: ${empresa} NO aprobó el descuento por libranza`;
    const filas: Array<[string, string]> = [
      ['Crédito', r.consecutivo], ['Empleado', r.nombre], ['Identificación', r.identificacion], ['Respondió', firma],
      ...(d.aprobada ? [] : [['Motivo', d.motivo ?? ''], ['Justificación', d.justificacion?.trim() ?? '']] as Array<[string, string]>)
    ];
    const siguiente = d.aprobada
      ? 'La empresa cargó la carta firmada. Revísala en el crédito, etapa de aprobación, y continúa con la firma del cliente.'
      : 'Revisa el crédito: puedes ajustar las condiciones y enviar una nueva carta, o rechazarlo.';
    const text = [`Equipo ${r.financiera ?? 'de crédito'},`, '', ...filas.map(([k, v]) => `${k}: ${v}`), '', siguiente].join('\n');
    const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px">
      <p>Equipo ${esc(r.financiera ?? 'de crédito')},</p>
      <p style="margin:16px 0;padding:12px 16px;border-left:4px solid ${d.aprobada ? '#067647;background:#ecfdf3' : '#b42318;background:#fef3f2'}"><strong>${esc(subject)}</strong></p>
      <table style="border-collapse:collapse;width:100%;margin:12px 0">
        ${filas.map(([k, v]) => `<tr><td style="padding:8px;border-bottom:1px solid #e4e7ec;color:#5a6577">${k}</td><td style="padding:8px;border-bottom:1px solid #e4e7ec"><strong>${esc(v)}</strong></td></tr>`).join('')}
      </table>
      <p>${esc(siguiente)}</p>
    </div>`;
    return await enviarYRegistrar(creditoId, correo, 'la financiera no tiene correo registrado', { subject, text, html },
      ['CORREO_FINANCIERA_ENVIADO', 'CORREO_FINANCIERA_NO_ENVIADO'], d.aprobada ? 'Aviso de aprobación de la empresa' : 'Aviso de rechazo de la empresa');
  } catch (err) {
    return { enviado: false, detalle: err instanceof Error ? err.message : 'error' };
  }
}
