import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { notificarRechazoCliente } from './notificaciones-cliente.js';

/** States where the money already left or the credit is closed: rejecting is no longer possible. */
const NO_RECHAZABLE = ['DESEMBOLSADO', 'PAGADO', 'RECHAZADO', 'ANULADO'];

export const puedeRechazarse = (estado: string | null) => !NO_RECHAZABLE.includes((estado ?? '').toUpperCase());

/**
 * Rejects the whole credit from any stage (not just the current step): the open stage is closed as RECHAZADA,
 * the credit goes to RECHAZADO and the client receives the reason by email.
 */
export async function rechazarCredito(creditoId: number, input: { motivo: string; usuarioId: number | null }) {
  const motivo = input.motivo.trim();
  if (motivo.length < 5) throw new SecurityError('Escribe el motivo del rechazo: se le envía al cliente', 400);
  const client = await pool.connect();
  try {
    await client.query('begin');
    const c = await client.query<{ estado: string | null }>(
      `select v_estado_solicitud as estado from "Creditos"."TBL_CREDITOS" where id_credito = $1 for update`, [creditoId]);
    if (!c.rowCount) throw new SecurityError('Solicitud de credito no encontrada', 404);
    if (!puedeRechazarse(c.rows[0].estado)) throw new SecurityError(`No se puede rechazar un crédito en estado ${c.rows[0].estado}`, 400);
    const desembolso = await client.query(
      `select 1 from "Creditos"."TBL_CREDITO_DESEMBOLSOS" where id_credito = $1 and estado_desembolso <> 'ANULADO' limit 1`, [creditoId]);
    if (desembolso.rowCount) throw new SecurityError('El crédito ya tiene un desembolso: anúlalo antes de rechazarlo', 400);

    await client.query(
      `update "Creditos"."TBL_CREDITO_ETAPAS"
       set estado_etapa = 'RECHAZADA', fec_fin = now(), fec_actualizacion = now()
       where id_credito = $1 and estado_etapa = 'EN_PROCESO'`, [creditoId]);
    await client.query(
      `update "Creditos"."TBL_CREDITOS" set v_estado_solicitud = 'RECHAZADO', fec_actualizacion = now() where id_credito = $1`, [creditoId]);
    await client.query(
      `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, accion, estado_anterior, estado_nuevo, observacion, id_usuario)
       values ($1, 'CREDITO_RECHAZADO', $2, 'RECHAZADO', $3, $4)`,
      [creditoId, c.rows[0].estado, motivo, input.usuarioId]);
    await client.query('commit');
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    client.release();
  }
  // After commit: the email never throws, so a mail failure does not undo the rejection.
  await notificarRechazoCliente({ creditoId, que: 'el crédito', resultado: 'RECHAZADO', motivo, usuarioId: input.usuarioId });
}
