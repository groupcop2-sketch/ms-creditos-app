import { pool } from '../../lib/db.js';
import { isMailConfigured, sendMail } from '../../lib/mailer.js';
import { getConfigPlataforma } from '../plataforma/plataforma.service.js';
import { SecurityError } from '../security/security.service.js';

/** Ley 1581 de 2012 y Decreto 1377 de 2013 (compilado en el 1074 de 2015). Change the version when the policy text changes: clients are asked again. */
export const VERSION_POLITICA = '2026-12-24';

export const TIPOS_SOLICITUD = ['CONSULTA', 'ACTUALIZACION', 'RECTIFICACION', 'SUPRESION', 'REVOCATORIA'] as const;
export type TipoSolicitudDatos = typeof TIPOS_SOLICITUD[number];
const NOMBRE_TIPO: Record<TipoSolicitudDatos, string> = {
  CONSULTA: 'Consulta de mis datos', ACTUALIZACION: 'Actualización de datos', RECTIFICACION: 'Corrección de datos',
  SUPRESION: 'Eliminación de datos', REVOCATORIA: 'Revocar la autorización'
};

let listo: Promise<void> | null = null;
function ensureTablas() {
  listo ??= pool.query(`
    create table if not exists "Creditos"."TBL_AUTORIZACIONES_DATOS" (
      id_autorizacion serial primary key,
      id_cliente_portal integer null,
      identificacion varchar(30) not null,
      version_politica varchar(20) not null,
      texto_aceptado text not null,
      canal varchar(30) not null,
      ip varchar(64) null,
      user_agent text null,
      fec_creacion timestamp without time zone not null default now()
    );
    create index if not exists ix_autorizaciones_datos_cliente on "Creditos"."TBL_AUTORIZACIONES_DATOS" (id_cliente_portal, version_politica);
    create table if not exists "Creditos"."TBL_SOLICITUDES_DATOS" (
      id_solicitud serial primary key,
      id_cliente_portal integer null,
      identificacion varchar(30) not null,
      nombre varchar(200) not null,
      correo varchar(200) null,
      tipo varchar(20) not null,
      detalle text not null,
      estado varchar(20) not null default 'RADICADA',
      fecha_limite date not null,
      respuesta text null,
      fec_respuesta timestamp without time zone null,
      id_usuario_respuesta integer null,
      fec_creacion timestamp without time zone not null default now()
    );`).then(() => undefined).catch((err) => { listo = null; throw err; });
  return listo;
}

/** The text the client accepts; stored with each acceptance as evidence. */
export async function textoAutorizacion() {
  const c = await getConfigPlataforma();
  const entidad = c.razonSocial || c.nombreComercial;
  return `Autorizo de forma previa, expresa e informada a ${entidad}${c.nit ? ` (NIT ${c.nit})` : ''} para tratar mis datos personales según su Política de Tratamiento de Datos Personales (versión ${VERSION_POLITICA}), `
    + 'para estudiar, otorgar, administrar y cobrar mi crédito de libranza; para consultar y reportar mi información ante centrales de información crediticia (Ley 1266 de 2008); '
    + 'y para compartirla con mi empleador (pagaduría), la entidad que financia el crédito y los proveedores de firma electrónica y verificación de identidad. '
    + 'Entiendo que mi foto del rostro y mi información biométrica son datos sensibles, que no estoy obligado(a) a entregarlos y que sin ellos no es posible verificar mi identidad en línea. '
    + 'Conozco mis derechos a conocer, actualizar, corregir y pedir la eliminación de mis datos y a revocar esta autorización.';
}

type Contexto = { ip?: string | null; userAgent?: string | null };

export async function registrarAutorizacion(cliente: { id: number; identificacion: string }, canal: 'REGISTRO' | 'PORTAL' | 'SOLICITUD', ctx: Contexto) {
  await ensureTablas();
  await pool.query(
    `insert into "Creditos"."TBL_AUTORIZACIONES_DATOS" (id_cliente_portal, identificacion, version_politica, texto_aceptado, canal, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [cliente.id, cliente.identificacion, VERSION_POLITICA, await textoAutorizacion(), canal, ctx.ip?.slice(0, 64) ?? null, ctx.userAgent?.slice(0, 500) ?? null]);
}

/** Whether the client accepted the current policy version and has not revoked it since. */
export async function autorizacionVigente(clienteId: number) {
  await ensureTablas();
  const r = await pool.query<{ fecha: Date }>(
    `select a.fec_creacion as fecha from "Creditos"."TBL_AUTORIZACIONES_DATOS" a
     where a.id_cliente_portal = $1 and a.version_politica = $2
       and not exists (select 1 from "Creditos"."TBL_SOLICITUDES_DATOS" s
                       where s.id_cliente_portal = a.id_cliente_portal and s.tipo = 'REVOCATORIA' and s.estado = 'RESPONDIDA' and s.fec_respuesta > a.fec_creacion)
     order by a.fec_creacion desc limit 1`, [clienteId, VERSION_POLITICA]);
  return { vigente: Boolean(r.rowCount), version: VERSION_POLITICA, fecha: r.rows[0]?.fecha ?? null, texto: await textoAutorizacion() };
}

/** Adds business days (Mon–Fri). shortcut: ignores Colombian holidays, so the deadline errs early (the safe side); add a holiday table if it must be exact. */
export function sumarDiasHabiles(desde: string, dias: number) {
  const d = new Date(`${desde}T12:00:00Z`);
  for (let n = 0; n < dias;) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) n++;
  }
  return d.toISOString().slice(0, 10);
}

/** Legal terms: consultas 10 business days, reclamos (everything else) 15 (arts. 14 and 15 Ley 1581). */
export const plazoDias = (tipo: TipoSolicitudDatos) => (tipo === 'CONSULTA' ? 10 : 15);
const hoyBogota = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Bogota' }).format(new Date());

/** The published policy, built from the entity's settings so it always names the current responsible party. */
export async function politicaDatos() {
  const c = await getConfigPlataforma();
  const entidad = c.razonSocial || c.nombreComercial;
  const contacto = [c.correoSoporte && `correo ${c.correoSoporte}`, c.telefono && `teléfono ${c.telefono}`].filter(Boolean).join(' o ');
  return {
    version: VERSION_POLITICA,
    titulo: 'Política de Tratamiento de Datos Personales',
    secciones: [
      { titulo: '1. Responsable del tratamiento', parrafos: [
        `${entidad}${c.nit ? `, identificada con NIT ${c.nit}` : ''}, es la responsable del tratamiento de los datos personales que recoge por este portal y en el trámite de los créditos de libranza.${contacto ? ` Contacto: ${contacto}.` : ''}`
      ] },
      { titulo: '2. Datos que tratamos', parrafos: [
        'Datos de identificación y contacto (nombre, documento, correo, teléfono); datos laborales y financieros (empleador, cargo, salario, embargos, obligaciones y comportamiento de pago); datos bancarios para el desembolso; y los documentos que usted carga.',
        'Datos sensibles: la foto de su rostro y la información biométrica usada para verificar su identidad. Usted no está obligado(a) a entregarlos; sin ellos no es posible la verificación de identidad en línea. No tratamos datos de menores de edad.'
      ] },
      { titulo: '3. Finalidades', parrafos: [
        'Estudiar, aprobar, desembolsar, administrar y cobrar su crédito; verificar su identidad y prevenir el fraude y el lavado de activos (SARLAFT); consultar y reportar su información ante centrales de información crediticia conforme a la Ley 1266 de 2008; gestionar el descuento por nómina con su empleador; enviarle el plan de pagos, avisos y certificados; atender sus peticiones; y cumplir obligaciones legales y contables.'
      ] },
      { titulo: '4. Con quién compartimos sus datos', parrafos: [
        'Con su empleador o pagaduría (para el descuento por libranza), la entidad o inversionista que financia el crédito, las centrales de información crediticia, y los proveedores de firma electrónica, verificación de identidad, correo y alojamiento en la nube que actúan como encargados del tratamiento. Algunos de esos proveedores alojan la información fuera de Colombia, en países con niveles adecuados de protección o bajo contratos que la garantizan. También a las autoridades que lo pidan con base legal.'
      ] },
      { titulo: '5. Sus derechos', parrafos: [
        'Conocer, actualizar y corregir sus datos; pedir prueba de la autorización que nos dio; ser informado(a) del uso que les damos; revocar la autorización o pedir que se eliminen, cuando no exista un deber legal o contractual de conservarlos (por ejemplo, mientras el crédito tenga saldo); acceder gratis a sus datos; y presentar quejas ante la Superintendencia de Industria y Comercio después de agotar el trámite ante nosotros.'
      ] },
      { titulo: '6. Cómo ejercer sus derechos', parrafos: [
        `Desde el portal, en "Mis datos personales", o escribiendo${contacto ? ` al ${contacto}` : ' a nuestros canales de atención'} con su nombre, documento, lo que pide y una dirección para responderle.`,
        'Las consultas se responden en máximo 10 días hábiles (prorrogables 5 más, avisándole el motivo). Los reclamos de corrección, actualización, eliminación o revocatoria se responden en máximo 15 días hábiles (prorrogables 8 más). Si el reclamo está incompleto le pediremos lo que falte dentro de los 5 días siguientes.'
      ] },
      { titulo: '7. Seguridad', parrafos: [
        'Aplicamos controles de acceso por roles, conexiones cifradas y almacenamiento cifrado, y dejamos registro de los cambios hechos en cada crédito. Los incidentes de seguridad se reportan a la Superintendencia de Industria y Comercio.'
      ] },
      { titulo: '8. Vigencia', parrafos: [
        `Esta política rige desde el ${VERSION_POLITICA.split('-').reverse().join('/')}. Los datos se conservan mientras exista la relación con usted y durante el tiempo que exigen las normas contables, tributarias y de prevención de lavado de activos. Si la cambiamos de forma sustancial se lo informaremos y le pediremos de nuevo su autorización.`
      ] }
    ]
  };
}

type FilaSolicitud = {
  id_solicitud: number; identificacion: string; nombre: string; correo: string | null; tipo: TipoSolicitudDatos; detalle: string; estado: string;
  fecha_limite: string; respuesta: string | null; fec_respuesta: Date | null; fec_creacion: Date;
};
const mapSolicitud = (r: FilaSolicitud) => ({
  id: r.id_solicitud, identificacion: r.identificacion, nombre: r.nombre, correo: r.correo, tipo: r.tipo, tipoNombre: NOMBRE_TIPO[r.tipo] ?? r.tipo,
  detalle: r.detalle, estado: r.estado, fechaLimite: r.fecha_limite, respuesta: r.respuesta, fechaRespuesta: r.fec_respuesta, fecha: r.fec_creacion
});
const SELECT = `select id_solicitud, identificacion, nombre, correo, tipo, detalle, estado, to_char(fecha_limite, 'YYYY-MM-DD') as fecha_limite, respuesta, fec_respuesta, fec_creacion
  from "Creditos"."TBL_SOLICITUDES_DATOS"`;

async function avisar(to: string | null | undefined, subject: string, text: string) {
  if (!to || !isMailConfigured()) return false;
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#0f1a2a;max-width:560px;white-space:pre-line">${text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)}</div>`;
  return sendMail({ to, subject, text, html }).then((r) => r.sent).catch(() => false);
}

export async function crearSolicitudDatos(cliente: { id: number; identificacion: string; nombreCompleto: string; correo: string | null }, input: { tipo: TipoSolicitudDatos; detalle: string }) {
  await ensureTablas();
  const fechaLimite = sumarDiasHabiles(hoyBogota(), plazoDias(input.tipo));
  const r = await pool.query<FilaSolicitud>(
    `insert into "Creditos"."TBL_SOLICITUDES_DATOS" (id_cliente_portal, identificacion, nombre, correo, tipo, detalle, fecha_limite)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id_solicitud, identificacion, nombre, correo, tipo, detalle, estado, to_char(fecha_limite, 'YYYY-MM-DD') as fecha_limite, respuesta, fec_respuesta, fec_creacion`,
    [cliente.id, cliente.identificacion, cliente.nombreCompleto, cliente.correo, input.tipo, input.detalle.trim(), fechaLimite]);
  const s = mapSolicitud(r.rows[0]);
  const config = await getConfigPlataforma();
  const limite = fechaLimite.split('-').reverse().join('/');
  await avisar(config.correoSoporte, `Datos personales: nueva solicitud #${s.id} (${s.tipoNombre})`,
    `${s.nombre} (documento ${s.identificacion}) radicó una solicitud de ${s.tipoNombre.toLowerCase()}.\n\n${s.detalle}\n\nDebe responderse a más tardar el ${limite}. Respóndala en el admin, en Datos personales.`);
  await avisar(cliente.correo, `Recibimos tu solicitud #${s.id} sobre tus datos personales`,
    `Hola ${cliente.nombreCompleto.split(' ')[0]},\n\nRecibimos tu solicitud de ${s.tipoNombre.toLowerCase()} con el número ${s.id}. Te responderemos a más tardar el ${limite}.\n\nPuedes ver su estado en el portal, en Mis datos personales.`);
  return s;
}

export async function listSolicitudesDatosCliente(clienteId: number) {
  await ensureTablas();
  return (await pool.query<FilaSolicitud>(`${SELECT} where id_cliente_portal = $1 order by fec_creacion desc`, [clienteId])).rows.map(mapSolicitud);
}

export async function listSolicitudesDatos() {
  await ensureTablas();
  return (await pool.query<FilaSolicitud>(`${SELECT} order by (estado = 'RADICADA') desc, fecha_limite, fec_creacion desc limit 500`)).rows.map(mapSolicitud);
}

export async function responderSolicitudDatos(id: number, respuesta: string, usuarioId: number | null) {
  await ensureTablas();
  const r = await pool.query<FilaSolicitud>(
    `update "Creditos"."TBL_SOLICITUDES_DATOS" set estado = 'RESPONDIDA', respuesta = $2, fec_respuesta = now(), id_usuario_respuesta = $3
     where id_solicitud = $1 and estado = 'RADICADA'
     returning id_solicitud, identificacion, nombre, correo, tipo, detalle, estado, to_char(fecha_limite, 'YYYY-MM-DD') as fecha_limite, respuesta, fec_respuesta, fec_creacion`,
    [id, respuesta.trim(), usuarioId]);
  if (!r.rowCount) throw new SecurityError('La solicitud no existe o ya fue respondida', 409);
  const s = mapSolicitud(r.rows[0]);
  await avisar(s.correo, `Respuesta a tu solicitud #${s.id} sobre tus datos personales`,
    `Hola ${s.nombre.split(' ')[0]},\n\nEsta es la respuesta a tu solicitud de ${s.tipoNombre.toLowerCase()}:\n\n${s.respuesta}\n\nSi no estás de acuerdo puedes acudir a la Superintendencia de Industria y Comercio.`);
  return s;
}
