/**
 * Loads the financiera's legal documents as published templates and links the two new ones to the products that
 * already ask for a pagaré. Dry run by default; `--aplicar` writes. Safe to run twice: unchanged content is skipped.
 *   npx tsx scripts/sembrar-plantillas-legales.mts [--aplicar]
 */
import '../src/config/env.ts';
const { pool } = await import('../src/lib/db.ts');
const L = await import('../src/modules/documentos/plantillas-legales.ts');

const aplicar = process.argv.includes('--aplicar');
const client = await pool.connect();
const q = <T = any>(sql: string, p: unknown[] = []) => client.query(sql, p).then((r) => r.rows as T[]);
const variables = (html: string) => [...new Set([...html.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]))];

try {
  await client.query('begin');
  const ultima = async (codigo: string) => (await q<{ id: number; contenido: string | null }>(
    `select p.id_plantilla_documento as id, v.contenido from "Creditos"."TBL_PLANTILLAS_DOCUMENTO" p
     left join lateral (select contenido from "Creditos"."TBL_VERSIONES_PLANTILLA" where id_plantilla_documento = p.id_plantilla_documento
       order by numero_version desc limit 1) v on true where p.codigo = $1`, [codigo]))[0];

  const contrato = await ultima('CONTRATO_MUTUO');
  const plantillas = [
    { codigo: 'PAGARE_BASE', nombre: 'Pagaré y carta de instrucciones', tipo: 'PAGARE', orden: 1, contenido: L.PAGARE },
    { codigo: 'CONTRATO_MUTUO', nombre: 'Contrato de mutuo', tipo: 'CONTRATO', orden: 2, contenido: contrato?.contenido ? L.corregirContratoMutuo(contrato.contenido) : null },
    { codigo: 'AUTORIZACION_DESCUENTO', nombre: 'Autorización de descuento', tipo: 'AUTORIZACION_DESCUENTO', orden: 3, contenido: L.AUTORIZACION_DESCUENTO },
    { codigo: 'CONOCIMIENTO_CLIENTE', nombre: 'Conocimiento del cliente – Condiciones del crédito', tipo: 'CONOCIMIENTO_CLIENTE', orden: 4, contenido: L.CONOCIMIENTO_CLIENTE },
    { codigo: 'AUTORIZACION_CENTRALES', nombre: 'Autorización de consulta en centrales de información', tipo: 'AUTORIZACION_CENTRALES', orden: 5, contenido: L.AUTORIZACION_CENTRALES }
  ];
  for (const t of plantillas) {
    if (!t.contenido) { console.log(`${t.codigo}: sin contenido previo, se omite`); continue; }
    const actual = await ultima(t.codigo);
    if (actual?.contenido === t.contenido) { console.log(`${t.codigo}: ya está al día`); continue; }
    let id = actual?.id;
    if (!id) {
      id = (await q<{ id: number }>(`insert into "Creditos"."TBL_PLANTILLAS_DOCUMENTO" (codigo, nombre, tipo_documento, modo_plantilla, estado, orden)
        values ($1, $2, $3, 'TEXTO', 'PUBLICADA', $4) returning id_plantilla_documento as id`, [t.codigo, t.nombre, t.tipo, t.orden]))[0].id;
    }
    await q(`update "Creditos"."TBL_PLANTILLAS_DOCUMENTO" set nombre = $2, tipo_documento = $3, modo_plantilla = 'TEXTO', estado = 'PUBLICADA', orden = $4, fec_actualizacion = now()
      where id_plantilla_documento = $1`, [id, t.nombre, t.tipo, t.orden]);
    const v = await q<{ n: number }>(`insert into "Creditos"."TBL_VERSIONES_PLANTILLA" (id_plantilla_documento, numero_version, contenido, variables, estado, fec_vigencia)
      select $1, coalesce(max(numero_version), 0) + 1, $2, $3::jsonb, 'PUBLICADA', current_date from "Creditos"."TBL_VERSIONES_PLANTILLA" where id_plantilla_documento = $1
      returning numero_version as n`, [id, t.contenido, JSON.stringify(variables(t.contenido))]);
    console.log(`${t.codigo}: ${actual ? 'nueva' : 'creada,'} versión ${v[0].n} publicada (${variables(t.contenido).length} variables)`);
  }

  // The two new documents join the catalog and every product that already sends a pagaré to signature.
  for (const nombre of ['CONOCIMIENTO DEL CLIENTE - CONDICIONES DEL CREDITO', 'AUTORIZACION DE CONSULTA EN CENTRALES DE INFORMACION']) {
    let doc = (await q<{ id: number }>(`select id_documento_credito as id from "Creditos"."TBL_DOCUMENTOS_CREDITO" where upper(des_documento) = $1`, [nombre]))[0]?.id;
    if (!doc) doc = (await q<{ id: number }>(`insert into "Creditos"."TBL_DOCUMENTOS_CREDITO" (des_documento, grupo, activo) values ($1, 'CONTRATOS', true) returning id_documento_credito as id`, [nombre]))[0].id;
    const nuevos = await q<{ nombre: number }>(
      `insert into "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" (id_producto_credito, id_documento_credito, obligatorio, prioridad, aplica_a, requiere_firma, requiere_validacion)
       select distinct pd.id_producto_credito, $1::int, true, 5, 'CLIENTE', true, true
       from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" pd join "Creditos"."TBL_DOCUMENTOS_CREDITO" d on d.id_documento_credito = pd.id_documento_credito
       where d.des_documento ilike '%pagare%'
         and not exists (select 1 from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" x where x.id_producto_credito = pd.id_producto_credito and x.id_documento_credito = $1)
       returning id_producto_credito as nombre`, [doc]);
    console.log(`${nombre}: agregado a los productos ${nuevos.map((n) => n.nombre).join(", ") || "(ninguno nuevo)"}`);
  }

  await client.query(aplicar ? 'commit' : 'rollback');
  console.log(aplicar ? 'Guardado.' : 'Prueba: nada se guardó. Usa --aplicar para guardar.');
} catch (e) {
  await client.query('rollback');
  throw e;
} finally {
  client.release();
  await pool.end();
}
