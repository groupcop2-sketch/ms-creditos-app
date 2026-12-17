// Crea las etapas y documentos que les faltan a los créditos migrados que siguen en trámite.
// Uso: node scripts/migrar-etapas-creditos.mjs            (simulación: muestra el plan y no guarda nada)
//      node scripts/migrar-etapas-creditos.mjs --aplicar  (guarda los cambios)
//
// 1. Si el producto destino no tiene etapas/documentos, copia la configuración del producto modelo.
// 2. A cada crédito en trámite sin etapas le crea las del producto: las anteriores a la etapa que
//    corresponde a su estado quedan APROBADA, esa queda EN_PROCESO y las siguientes PENDIENTE.
import 'dotenv/config';
import pg from 'pg';

const PRODUCTO_MODELO = 2; // LIBRANZA PLUS
const PRODUCTO_DESTINO = 5; // LIBRANZA
const APLICAR = process.argv.includes('--aplicar');

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
// Misma lectura de nombres de etapa que creditos.service.ts (isClientDocsStage, isStudyStage, isApprovalStage)
const ETAPA_POR_ESTADO = {
  SOLICITADO: (e) => norm(e).includes('VALIDACION') && norm(e).includes('DOCUMENT'),
  EN_ESTUDIO: (e) => norm(e).includes('ESTUDIO') || norm(e).includes('ANALISIS'),
  EN_APROBACION: (e) => norm(e).includes('APROBACION') || norm(e).includes('VISACION'),
  APROBADO: (e) => norm(e).includes('APROBACION') || norm(e).includes('VISACION')
};

const pool = new pg.Pool({ max: 1 });
const client = await pool.connect();
try {
  await client.query('begin');

  const etapasDestino = await client.query('select 1 from "Creditos"."TBL_PRODUCTO_CREDITO_ETAPAS" where id_producto_credito = $1', [PRODUCTO_DESTINO]);
  if (!etapasDestino.rowCount) {
    const r = await client.query(
      `insert into "Creditos"."TBL_PRODUCTO_CREDITO_ETAPAS" (id_producto_credito, id_etapa_credito, orden, obligatoria, permite_devolucion, responsable, sla_horas)
       select $1, id_etapa_credito, orden, obligatoria, permite_devolucion, responsable, sla_horas
       from "Creditos"."TBL_PRODUCTO_CREDITO_ETAPAS" where id_producto_credito = $2`,
      [PRODUCTO_DESTINO, PRODUCTO_MODELO]
    );
    console.log(`Producto ${PRODUCTO_DESTINO}: ${r.rowCount} etapas copiadas del producto ${PRODUCTO_MODELO}`);
  }
  const docsDestino = await client.query('select 1 from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" where id_producto_credito = $1', [PRODUCTO_DESTINO]);
  if (!docsDestino.rowCount) {
    const r = await client.query(
      `insert into "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" (id_producto_credito, id_documento_credito, obligatorio, grupo, prioridad, aplica_a, requiere_firma, requiere_validacion)
       select $1, id_documento_credito, obligatorio, grupo, prioridad, aplica_a, requiere_firma, requiere_validacion
       from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" where id_producto_credito = $2`,
      [PRODUCTO_DESTINO, PRODUCTO_MODELO]
    );
    console.log(`Producto ${PRODUCTO_DESTINO}: ${r.rowCount} documentos copiados del producto ${PRODUCTO_MODELO}`);
  }

  const creditos = await client.query(
    `select c.id_credito, c.consecutivo, c.id_producto_credito, c.v_estado_solicitud
     from "Creditos"."TBL_CREDITOS" c
     where c.v_estado_solicitud = any($1)
       and not exists (select 1 from "Creditos"."TBL_CREDITO_ETAPAS" ce where ce.id_credito = c.id_credito)
     order by c.id_credito`,
    [Object.keys(ETAPA_POR_ESTADO)]
  );

  for (const c of creditos.rows) {
    const etapas = (await client.query(
      `select pe.orden, e.des_etapa from "Creditos"."TBL_PRODUCTO_CREDITO_ETAPAS" pe
       join "Creditos"."TBL_ETAPAS_CREDITO" e using (id_etapa_credito)
       where pe.id_producto_credito = $1 order by pe.orden`,
      [c.id_producto_credito]
    )).rows;
    const destino = etapas.find((e) => ETAPA_POR_ESTADO[c.v_estado_solicitud](e.des_etapa));
    if (!destino) {
      console.log(`OMITIDO ${c.consecutivo} (${c.v_estado_solicitud}): su producto ${c.id_producto_credito} no tiene una etapa que corresponda`);
      continue;
    }

    await client.query(
      `insert into "Creditos"."TBL_CREDITO_DOCUMENTOS" (id_credito, id_documento_credito, obligatorio, aplica_a, prioridad, requiere_firma, requiere_validacion)
       select $1, id_documento_credito, obligatorio, aplica_a, prioridad, requiere_firma, requiere_validacion
       from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" where id_producto_credito = $2`,
      [c.id_credito, c.id_producto_credito]
    );
    await client.query(
      `insert into "Creditos"."TBL_CREDITO_ETAPAS" (id_credito, id_etapa_credito, orden, obligatoria, permite_devolucion, responsable, sla_horas, estado_etapa, fec_inicio, fec_fin)
       select $1, id_etapa_credito, orden, obligatoria, permite_devolucion, responsable, sla_horas,
         case when orden < $3 then 'APROBADA' when orden = $3 then 'EN_PROCESO' else 'PENDIENTE' end,
         case when orden <= $3 then now() end,
         case when orden < $3 then now() end
       from "Creditos"."TBL_PRODUCTO_CREDITO_ETAPAS" where id_producto_credito = $2`,
      [c.id_credito, c.id_producto_credito, destino.orden]
    );
    await client.query(
      `insert into "Creditos"."TBL_CREDITO_HISTORIAL" (id_credito, id_credito_etapa, accion, estado_anterior, estado_nuevo, observacion, fec_creacion)
       values ($1, null, 'MIGRACION_ETAPAS', null, 'EN_PROCESO', $2, now())`,
      [c.id_credito, `Crédito migrado: etapas creadas; inicia en ${destino.des_etapa} según su estado ${c.v_estado_solicitud}`]
    );
    console.log(`${c.consecutivo} (${c.v_estado_solicitud}) -> ${destino.des_etapa}`);
  }

  await client.query(APLICAR ? 'commit' : 'rollback');
  console.log(APLICAR ? '\nCambios guardados.' : '\nSimulación: no se guardó nada. Ejecuta con --aplicar para guardar.');
} catch (err) {
  await client.query('rollback').catch(() => undefined);
  console.error('Error, no se guardó nada:', err.message);
  process.exitCode = 1;
} finally {
  client.release();
  await pool.end();
}
