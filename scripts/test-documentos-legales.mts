// Legal documents: amounts in words, catalog → document type, contract fixes, and what a credit sends to signature.
import assert from 'node:assert/strict';
import '../src/config/env.ts';
const { pesosEnLetras } = await import('../src/modules/documentos/variables-credito.ts');
const { corregirContratoMutuo, CAMPOS_PAPELERIA } = await import('../src/modules/documentos/plantillas-legales.ts');
for (const c of CAMPOS_PAPELERIA) assert.ok(c.pagina >= 1 && c.pagina <= 4 && c.x > 0 && c.x < 1 && c.y > 0 && c.y < 1 && c.tamanoFuente >= 5, c.etiqueta);
const { tipoDeDocumentoCatalogo, documentosParaFirma, vistaPreviaDocumento, estadoZapSign, celularZapSign, unirPdfs } = await import('../src/modules/firmas/docusign.service.ts');
// ZapSign: document/signer status → envelope state, Colombian mobile without country code, one merged PDF.
assert.equal(estadoZapSign({ status: 'signed' }), 'COMPLETED');
assert.equal(estadoZapSign({ status: 'refused' }), 'DECLINED');
assert.equal(estadoZapSign({ status: 'pending', deleted: true }), 'VOIDED');
assert.equal(estadoZapSign({ status: 'pending', signers: [{ status: 'link-opened' }] }), 'DELIVERED');
assert.equal(estadoZapSign({ status: 'pending', signers: [{ status: 'new' }] }), 'SENT');
assert.equal(celularZapSign('+57 300 123 4567'), '3001234567');
{
  const { PDFDocument } = await import('pdf-lib');
  const pdf = async (n: number) => { const d = await PDFDocument.create(); for (let i = 0; i < n; i++) d.addPage(); return Buffer.from(await d.save()); };
  assert.equal((await PDFDocument.load(await unirPdfs([await pdf(2), await pdf(3)]))).getPageCount(), 5);
}
const { pdfDePlantillaPorTipo } = await import('../src/modules/documentos/documentos.service.ts');
const { pool } = await import('../src/lib/db.ts');

const letras: Array<[number, string]> = [
  [15_000_000, 'QUINCE MILLONES DE PESOS M/CTE'],
  [1_000_000, 'UN MILLÓN DE PESOS M/CTE'],
  [2_203_723, 'DOS MILLONES DOSCIENTOS TRES MIL SETECIENTOS VEINTITRÉS PESOS M/CTE'],
  [21_000, 'VEINTIÚN MIL PESOS M/CTE'],
  [31_000_100, 'TREINTA Y UN MILLONES CIEN PESOS M/CTE'],
  [101, 'CIENTO UN PESOS M/CTE'],
  [1_000, 'MIL PESOS M/CTE'],
  [982_663, 'NOVECIENTOS OCHENTA Y DOS MIL SEISCIENTOS SESENTA Y TRES PESOS M/CTE'],
  [1_500_000_000, 'MIL QUINIENTOS MILLONES DE PESOS M/CTE']
];
for (const [n, texto] of letras) assert.equal(pesosEnLetras(n), texto, String(n));

const catalogo: Array<[string, string | null]> = [
  ['Pagare', 'PAGARE'], ['CONTRATO DE MUTUO CON DESCUENTO DIRECTO', 'CONTRATO'], ['Autorizacion descuento nomina', 'AUTORIZACION_DESCUENTO'],
  ['AUTORIZACION DE DESCUENTO POR NOMINA', 'AUTORIZACION_DESCUENTO'], ['SEGURO DE VIDA DEUDORES', 'SEGURO_VIDA'],
  ['AUTORIZACION DE CONSULTA EN CENTRALES DE INFORMACION', 'AUTORIZACION_CENTRALES'], ['CONOCIMIENTO DEL CLIENTE - CONDICIONES DEL CREDITO', 'CONOCIMIENTO_CLIENTE'], ['Contrato de fianza', 'PAPELERIA'], ['Papelería Coophumana (afiliación, fianza y pagaré)', 'PAPELERIA'],
  ['Cedula de ciudadania', null]
];
for (const [nombre, tipo] of catalogo) assert.equal(tipoDeDocumentoCatalogo(nombre), tipo, nombre);

const contrato = corregirContratoMutuo('<p>MUTUANTE: Es la empresa {{libranzera.razon_social}}, sociedad comercial, con numero de identificación tributaria No. {{cliente.identificacion}}, inscrita. Consulte www.finsocial.co. y WWW.XXXXXXXXXXXXXXXX y {{libranzera.razon_social}}</p>');
assert.ok(!/libranzera|finsocial|XXXXXX/i.test(contrato), contrato);
assert.match(contrato, /Es la empresa \{\{originadora\.razon_social\}\}.*tributaria No\. \{\{originadora\.nit\}\}/);

// Against the database (read only): every type is listed once, and a type without a published template gives no PDF.
const credito = (await pool.query(`select id_credito from "Creditos"."TBL_CREDITOS" order by id_credito desc limit 1`)).rows[0].id_credito;
const docs = await documentosParaFirma(credito);
assert.deepEqual(docs.map((d) => d.tipo).sort(), ['AUTORIZACION_CENTRALES', 'AUTORIZACION_DESCUENTO', 'CONOCIMIENTO_CLIENTE', 'CONTRATO', 'CONTRATO_FIANZA', 'PAGARE', 'PAPELERIA', 'SEGURO_VIDA']);
assert.ok(docs.every((d) => ['PUBLICADA', 'GENERICA', 'FALTA'].includes(d.plantilla)));
assert.equal(await pdfDePlantillaPorTipo('TIPO_QUE_NO_EXISTE', credito), null);
// Preview: the catalog name gives the same PDF the envelope would carry; uploaded documents have none.
const previa = await vistaPreviaDocumento(credito, 'CONTRATO DE MUTUO CON DESCUENTO DIRECTO');
assert.equal(previa.contenido.subarray(0, 4).toString(), '%PDF');
assert.match(previa.nombre, /^CONTRATO_/);
await assert.rejects(vistaPreviaDocumento(credito, 'Cedula de ciudadania'), /no lo genera el sistema/);
await pool.end();
console.log('documentos legales: OK');
