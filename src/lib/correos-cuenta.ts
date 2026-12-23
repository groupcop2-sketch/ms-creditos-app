import { sendMail } from './mailer.js';

const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const boton = (url: string, texto: string) =>
  `<p><a href="${esc(url)}" style="display:inline-block;background:#164d83;color:white;padding:12px 18px;border-radius:6px;text-decoration:none">${texto}</a></p>`;
const marco = (cuerpo: string) => `<div style="font-family:Arial,sans-serif;font-size:15px;color:#172231;max-width:560px">${cuerpo}</div>`;

/** Never throws: the account is already saved, the email is a courtesy. */
async function enviar(to: string, subject: string, text: string, html: string) {
  try {
    return (await sendMail({ to, subject, text, html })).sent;
  } catch {
    return false;
  }
}

/** Welcome for a user created by staff. The temporary password is the only one ever sent by email. */
export function correoBienvenida(d: { correo: string; nombre: string; usuario: string; contrasenaTemporal: string; url: string }) {
  return enviar(
    d.correo,
    'Bienvenido: tu acceso al sistema de créditos',
    [
      `Hola ${d.nombre},`, '',
      'Se creó tu acceso al sistema de créditos.', '',
      `Usuario: ${d.usuario}`,
      `Contraseña temporal: ${d.contrasenaTemporal}`, '',
      `Ingresa en ${d.url}. Al entrar por primera vez el sistema te pedirá cambiar la contraseña temporal por una propia.`
    ].join('\n'),
    marco(`
      <h2>Bienvenido, ${esc(d.nombre)}</h2>
      <p>Se creó tu acceso al sistema de créditos.</p>
      <p>Usuario: <strong>${esc(d.usuario)}</strong><br>Contraseña temporal: <strong>${esc(d.contrasenaTemporal)}</strong></p>
      <p>Al entrar por primera vez el sistema te pedirá cambiar la contraseña temporal por una propia.</p>
      ${boton(d.url, 'Ingresar')}
      <p style="color:#5d6e7c;font-size:13px">Si el botón no abre, copia este enlace: ${esc(d.url)}</p>`)
  );
}

/** Notice that the password changed. Never includes the password. */
export function correoContrasenaCambiada(d: { correo: string; nombre: string; url: string; porAdministrador?: boolean }) {
  const detalle = d.porAdministrador
    ? 'Un administrador restableció tu contraseña. Te entregará la contraseña temporal y al ingresar deberás cambiarla por una propia.'
    : 'Tu contraseña fue cambiada correctamente.';
  const aviso = 'Si no reconoces este cambio, comunícate de inmediato con el administrador.';
  return enviar(
    d.correo,
    'Tu contraseña fue cambiada',
    [`Hola ${d.nombre},`, '', detalle, '', aviso, '', `Ingreso: ${d.url}`].join('\n'),
    marco(`
      <h2>Tu contraseña fue cambiada</h2>
      <p>Hola ${esc(d.nombre)},</p>
      <p>${detalle}</p>
      <p><strong>${aviso}</strong></p>
      ${boton(d.url, 'Ingresar')}`)
  );
}
