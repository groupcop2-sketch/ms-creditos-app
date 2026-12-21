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
    { codigo: 'AUTORIZACION_CENTRALES', nombre: 'Autorización de consulta en centrales de información', tipo: 'AUTORIZACION_CENTRALES', orden: 5, contenido: L.AUTORIZACION_CENTRALES },
    { codigo: 'CONTRATO_FIANZA', nombre: 'Contrato de fianza (Coophumana)', tipo: 'CONTRATO_FIANZA', orden: 6, contenido: L.CONTRATO_FIANZA }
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

  // Coophumana's papelería (its PDF is already loaded): the credit's data placed on it, published so the envelope can send it.
  const pap = (await q<{ id: number }>(`select id_plantilla_documento as id from "Creditos"."TBL_PLANTILLAS_DOCUMENTO" p
    where codigo = 'PAPELERIA_PS' and exists (select 1 from "Creditos"."TBL_PDF_BASE_PLANTILLA" b where b.id_plantilla_documento = p.id_plantilla_documento)`))[0]?.id;
  if (!pap) console.log('PAPELERIA_PS: no existe o no tiene PDF base, se omite');
  else {
    const r4 = (n: number) => Math.round(n * 10000) / 10000;
    const firma = (c: { variable: string; tipo: string; pagina: number; x: number; y: number; tamanoFuente: number }) => [c.variable, c.tipo, c.pagina, r4(c.x), r4(c.y), r4(c.tamanoFuente)].join('|');
    const actuales = await q(`select variable, tipo_campo as tipo, pagina, pos_x::float as x, pos_y::float as y, tamano_fuente::float as "tamanoFuente"
      from "Creditos"."TBL_CAMPOS_PDF_PLANTILLA" where id_plantilla_documento = $1`, [pap]);
    if (actuales.map(firma).sort().join() === L.CAMPOS_PAPELERIA.map(firma).sort().join()) console.log('PAPELERIA_PS: campos al día');
    else {
      await q(`delete from "Creditos"."TBL_CAMPOS_PDF_PLANTILLA" where id_plantilla_documento = $1`, [pap]);
      for (const c of L.CAMPOS_PAPELERIA) await q(`insert into "Creditos"."TBL_CAMPOS_PDF_PLANTILLA"
        (id_plantilla_documento, variable, etiqueta, tipo_campo, pagina, pos_x, pos_y, ancho, alto, tamano_fuente) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [pap, c.variable, c.etiqueta, c.tipo, c.pagina, c.x, c.y, c.ancho, c.alto, c.tamanoFuente]);
      console.log(`PAPELERIA_PS: ${L.CAMPOS_PAPELERIA.length} campos ubicados (antes ${actuales.length})`);
    }
    await q(`update "Creditos"."TBL_PLANTILLAS_DOCUMENTO" set nombre = 'Papelería P&S Digital (Coophumana)', tipo_documento = 'PAPELERIA', modo_plantilla = 'PDF_BASE',
      estado = 'PUBLICADA', orden = 7, fec_actualizacion = now() where id_plantilla_documento = $1`, [pap]);
    const pub = await q(`update "Creditos"."TBL_VERSIONES_PLANTILLA" set estado = 'PUBLICADA', fec_vigencia = coalesce(fec_vigencia, current_date)
      where id_version_plantilla = (select id_version_plantilla from "Creditos"."TBL_VERSIONES_PLANTILLA" where id_plantilla_documento = $1 order by numero_version desc limit 1)
        and estado <> 'PUBLICADA' returning numero_version`, [pap]);
    console.log(`PAPELERIA_PS: ${pub.length ? `versión ${pub[0].numero_version} publicada` : 'ya estaba publicada'}`);
  }

  // The fianza contract and the papelería go to every product, and to the credits in progress that already have their document list.
  for (const nombre of ['Contrato de fianza', 'Papelería Coophumana (afiliación, fianza y pagaré)']) {
    const doc = (await q<{ id: number }>(`select id_documento_credito as id from "Creditos"."TBL_DOCUMENTOS_CREDITO" where des_documento ilike $1 order by 1 limit 1`, [nombre]))[0]?.id
      ?? (await q<{ id: number }>(`insert into "Creditos"."TBL_DOCUMENTOS_CREDITO" (des_documento, grupo, activo) values ($1, 'CONTRATOS', true) returning id_documento_credito as id`, [nombre]))[0].id;
    const productos = await q<{ id: number }>(
      `insert into "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" (id_producto_credito, id_documento_credito, obligatorio, prioridad, aplica_a, requiere_firma, requiere_validacion)
       select p.id_producto_credito, $1::int, true, 5, 'CLIENTE', true, true from "Creditos"."TBL_PRODUCTOS_CREDITO" p
       where not exists (select 1 from "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" x where x.id_producto_credito = p.id_producto_credito and x.id_documento_credito = $1)
       returning id_producto_credito as id`, [doc]);
    console.log(`${nombre}: agregado a los productos ${productos.map((p) => p.id).join(', ') || '(ninguno nuevo)'}`);
    const creditos = await q<{ id: number }>(
      `insert into "Creditos"."TBL_CREDITO_DOCUMENTOS" (id_credito, id_documento_credito, obligatorio, aplica_a, prioridad, requiere_firma, requiere_validacion)
       select c.id_credito, $1::int, true, 'CLIENTE', 5, true, true from "Creditos"."TBL_CREDITOS" c
       where exists (select 1 from "Creditos"."TBL_CREDITO_DOCUMENTOS" d where d.id_credito = c.id_credito)
         and not exists (select 1 from "Creditos"."TBL_CREDITO_DOCUMENTOS" d where d.id_credito = c.id_credito and d.id_documento_credito = $1)
       returning id_credito as id`, [doc]);
    console.log(`${nombre}: agregado a ${creditos.length} créditos en curso`);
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
