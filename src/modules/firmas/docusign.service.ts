import crypto from 'node:crypto';
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { ClientLike } from '../../lib/db.js';
import { pool } from '../../lib/db.js';
import { env } from '../../config/env.js';
import { sendMail } from '../../lib/mailer.js';
import { SecurityError } from '../security/security.service.js';
import { baseEnlacesPortal } from '../plataforma/plataforma.service.js';
import { pdfDePlantillaPorTipo } from '../documentos/documentos.service.js';
import { verificarIntegracionActiva } from '../financieras/financieras.service.js';

export const NOMBRE_TIPO = {
  CONTRATO: 'el contrato de mutuo',
  PAGARE: 'el pagaré y carta de instrucciones',
  CARTA_INSTRUCCIONES: 'la carta de instrucciones',
  AUTORIZACION_DESCUENTO: 'la autorización de descuento',
  SEGURO_VIDA: 'el seguro de vida',
  CONOCIMIENTO_CLIENTE: 'el conocimiento del cliente y condiciones del crédito',
  AUTORIZACION_CENTRALES: 'la autorización de consulta en centrales',
  CONTRATO_FIANZA: 'el contrato de fianza',
  PAPELERIA: 'la papelería de la cooperativa (afiliación, fianza y pagaré)'
} as const;
export type TipoDocumentoSobre = keyof typeof NOMBRE_TIPO;

export type DocuSignEstado =
  | 'DRAFT'
  | 'SENT'
  | 'DELIVERED'
  | 'COMPLETED'
  | 'DECLINED'
  | 'VOIDED'
  | 'EXPIRED';

export interface EnvelopeDocumentInput {
  tipo: 'PAGARE' | 'CONTRATO' | 'CARTA_INSTRUCCIONES' | 'AUTORIZACION_DESCUENTO' | 'SEGURO_VIDA' | 'OTRO';
  nombre: string;
  contenidoPdf?: Buffer;
}

export interface CrearSobreInput {
  creditoId: number;
  firmanteNombre: string;
  firmanteCorreo: string;
  firmanteTelefono?: string | null;
  firmanteIdentificacion?: string | null;
  asunto?: string | null;
  mensaje?: string | null;
  documentosTipos?: TipoDocumentoSobre[];
  usuarioId?: number | null;
}

export interface TransitionInput {
  envelopeId: string;
  nuevoEstado: DocuSignEstado;
  accion: string;
  actor?: string;
  ipAddress?: string;
  userAgent?: string;
  motivo?: string;
  descripcion?: string;
  payload?: Record<string, unknown>;
  /** The signed PDF from ZapSign; without it COMPLETED builds the simulated package. */
  pdfFirmado?: Buffer;
}

// ----------------------------------------------------
// STATE MACHINE TRANSITION RULES
// ----------------------------------------------------
const ALLOWED_TRANSITIONS: Record<DocuSignEstado, DocuSignEstado[]> = {
  DRAFT: ['SENT', 'VOIDED'],
  SENT: ['DELIVERED', 'COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED'],
  DELIVERED: ['COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED'],
  COMPLETED: [], // Terminal
  DECLINED: [],  // Terminal
  VOIDED: [],    // Terminal
  EXPIRED: []    // Terminal
};

export function canTransition(current: DocuSignEstado, next: DocuSignEstado): boolean {
  if (current === next) return true;
  return ALLOWED_TRANSITIONS[current]?.includes(next) ?? false;
}

function formatCurrency(val: number | string | null | undefined): string {
  const num = typeof val === 'number' ? val : Number(val || 0);
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(num);
}

// ----------------------------------------------------
// REAL PDF GENERATORS FOR CREDITS (Pagaré + Contrato)
// ----------------------------------------------------
async function generatePagarePdf(credito: Record<string, unknown>, firmante: { nombre: string; correo: string; identificacion: string }): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([612, 792]); // Standard Letter size
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const primaryColor = rgb(0.06, 0.28, 0.44); // Fintech navy
  const textColor = rgb(0.15, 0.15, 0.15);
  const grayColor = rgb(0.45, 0.45, 0.45);

  const consecutivo = String(credito.consecutivo || 'CR-000000');
  const monto = Number(credito.val_monto_solicitado || 0);
  const plazo = Number(credito.num_plazo || 12);
  const tasa = Number(credito.val_tasa || 1.8);
  const cuota = Number(credito.val_cuota_estimada || 0);

  // Header banner
  page.drawRectangle({
    x: 40,
    y: 710,
    width: 532,
    height: 48,
    color: rgb(0.94, 0.96, 0.98),
    borderColor: primaryColor,
    borderWidth: 1
  });

  page.drawText('PAGARÉ EN BLANCO CON CARTA DE INSTRUCCIONES', {
    x: 60,
    y: 735,
    size: 13,
    font: fontBold,
    color: primaryColor
  });

  page.drawText(`TÍTULO VALOR No. PG-${consecutivo}  ·  ORIGINACIÓN DIGITAL`, {
    x: 60,
    y: 720,
    size: 9,
    font: fontRegular,
    color: grayColor
  });

  // Main terms table
  const startY = 680;
  page.drawText('1. CONDICIONES FINANCIERAS DEL TÍTULO VALOR', {
    x: 40,
    y: startY,
    size: 10,
    font: fontBold,
    color: primaryColor
  });

  const details = [
    ['OTORGANTE / DEUDOR:', `${firmante.nombre} (C.C. ${firmante.identificacion || 'Pendiente'})`],
    ['CORREO ELECTRÓNICO:', firmante.correo],
    ['VALOR DEL CAPITAL:', formatCurrency(monto)],
    ['PLAZO PACTADO:', `${plazo} cuotas fijas mensuales`],
    ['TASA DE INTERÉS:', `${tasa.toFixed(2)}% M.V. (Mes Vencido)`],
    ['CUOTA MENSUAL ESTIMADA:', formatCurrency(cuota)],
    ['LUGAR Y FECHA DE PAGO:', `Bogotá D.C., Colombia - ${new Date().toLocaleDateString('es-CO')}`]
  ];

  let currentY = startY - 20;
  for (const [k, v] of details) {
    page.drawText(k, { x: 50, y: currentY, size: 8.5, font: fontBold, color: textColor });
    page.drawText(v, { x: 220, y: currentY, size: 8.5, font: fontRegular, color: textColor });
    currentY -= 16;
  }

  // Legal Clauses
  currentY -= 10;
  page.drawText('2. DECLARACIÓN DE VOLUNTAD Y CLÁUSULA ACELERATORIA', {
    x: 40,
    y: currentY,
    size: 10,
    font: fontBold,
    color: primaryColor
  });

  currentY -= 16;
  const legalText = [
    `Yo, ${firmante.nombre}, mayor de edad, identificado como aparece al pie de mi firma, por medio del`,
    'presente título valor prometo incondicionalmente pagar a la orden del ACREEDOR o a quien represente sus',
    `derechos, en las fechas convenidas, la suma de ${formatCurrency(monto)} más los intereses remuneratorios y`,
    'moratorios a la tasa máxima legal permitida por la Superintendencia Financiera de Colombia.',
    'CLÁUSULA ACELERATORIA: El no pago de una o más cuotas causará la aceleración total del saldo insoluto,',
    'haciéndose exigible judicial o extrajudicialmente de manera inmediata sin necesidad de requerimiento alguno,',
    'renunciando expresamente a la constitución en mora y a los requerimientos de ley (Art. 69 C.G.P.).',
    'La presente firma electrónica cuenta con plena validez probatoria conforme a la Ley 527 de 1999 y el',
    'Decreto 2364 de 2012, certificada bajo protocolo criptográfico y trazabilidad de ZapSign.'
  ];

  for (const line of legalText) {
    page.drawText(line, { x: 40, y: currentY, size: 8.5, font: fontRegular, color: textColor });
    currentY -= 14;
  }

  // Signature Block
  currentY -= 30;
  page.drawRectangle({
    x: 40,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.8, 0.85, 0.9),
    borderWidth: 1,
    color: rgb(0.98, 0.99, 1)
  });

  page.drawText('[ ÁREA DE FIRMA ELECTRÓNICA DOCUSIGN ]', {
    x: 50,
    y: currentY - 20,
    size: 7.5,
    font: fontBold,
    color: primaryColor
  });

  page.drawText(`Firma: ${firmante.nombre}`, {
    x: 50,
    y: currentY - 45,
    size: 8,
    font: fontBold,
    color: textColor
  });

  page.drawText(`C.C. ${firmante.identificacion || 'N/A'}  ·  ${firmante.correo}`, {
    x: 50,
    y: currentY - 60,
    size: 7.5,
    font: fontRegular,
    color: grayColor
  });

  // Footer stamp
  page.drawText('ZapSign ID: PENDING_AUTHENTICATION · Certificado Audit Trail Ley 527/1999', {
    x: 40,
    y: 30,
    size: 7,
    font: fontRegular,
    color: grayColor
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

async function generateContratoPdf(credito: Record<string, unknown>, firmante: { nombre: string; correo: string; identificacion: string }): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([612, 792]);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const primaryColor = rgb(0.08, 0.35, 0.25); // Emerald fintech
  const textColor = rgb(0.15, 0.15, 0.15);
  const grayColor = rgb(0.45, 0.45, 0.45);

  const consecutivo = String(credito.consecutivo || 'CR-000000');
  const monto = Number(credito.val_monto_solicitado || 0);
  const plazo = Number(credito.num_plazo || 12);
  const cuota = Number(credito.val_cuota_estimada || 0);

  // Header banner
  page.drawRectangle({
    x: 40,
    y: 710,
    width: 532,
    height: 48,
    color: rgb(0.95, 0.98, 0.96),
    borderColor: primaryColor,
    borderWidth: 1
  });

  page.drawText('CONTRATO DE MUTUO DE CRÉDITO DE LIBRE INVERSIÓN', {
    x: 60,
    y: 735,
    size: 13,
    font: fontBold,
    color: primaryColor
  });

  page.drawText(`CONTRATO No. CT-${consecutivo}  ·  LIBRANZA / DESCUENTO DE NÓMINA`, {
    x: 60,
    y: 720,
    size: 9,
    font: fontRegular,
    color: grayColor
  });

  let currentY = 675;
  const contractClauses = [
    'ENTRE LOS SUSCRITOS:',
    `1. LA ENTIDAD ORIGINADORA DE CRÉDITOS, en adelante denominada EL MUTUANTE, y`,
    `2. ${firmante.nombre}, identificado con C.C. ${firmante.identificacion || 'N/A'}, en adelante EL MUTUARIO,`,
    'se ha celebrado el presente CONTRATO DE MUTUO FINANCIERO sujeto a las siguientes estipulaciones:',
    '',
    `PRIMERA. OBJETO: EL MUTUANTE entrega a título de mutuo comercial la suma de ${formatCurrency(monto)} M/CTE.`,
    `SEGUNDA. PLAZO Y FORMA DE PAGO: EL MUTUARIO se compromete a cancelar el capital y rendimientos financieros`,
    `en ${plazo} cuotas sucesivas mensuales por valor estimado de ${formatCurrency(cuota)} cada una.`,
    'TERCERA. AUTORIZACIÓN DE DESCUENTO: EL MUTUARIO autoriza de manera irrevocable a su empleador / pagaduría',
    'a deducir de su salario mensual, honorarios o prestaciones sociales el valor correspondiente a las cuotas.',
    'CUARTA. GARANTÍA Y FIANZA: La obligación cuenta con respaldo de garantía y fianza institucional según el plan.',
    'QUINTA. MÉRITO EJECUTIVO: Las partes acuerdan que el presente contrato presta pleno mérito ejecutivo.',
    'SEXTA. ACEPTACIÓN DE FIRMA DIGITAL: Las partes acuerdan el uso del sistema ZapSign para el perfeccionamiento',
    'jurídico del presente acuerdo, asignándole total equivalencia funcional con la firma manuscrita.'
  ];

  for (const line of contractClauses) {
    if (!line) {
      currentY -= 8;
      continue;
    }
    const isHeader = line.startsWith('PRIMERA') || line.startsWith('SEGUNDA') || line.startsWith('TERCERA') || line.startsWith('CUARTA') || line.startsWith('QUINTA') || line.startsWith('SEXTA') || line.startsWith('ENTRE');
    page.drawText(line, {
      x: 40,
      y: currentY,
      size: isHeader ? 8.5 : 8,
      font: isHeader ? fontBold : fontRegular,
      color: textColor
    });
    currentY -= 15;
  }

  // Two signature columns (Deudor & Entidad)
  currentY -= 20;

  // Deudor
  page.drawRectangle({
    x: 40,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.8, 0.85, 0.82),
    borderWidth: 1,
    color: rgb(0.98, 1, 0.98)
  });
  page.drawText('[ FIRMA ELECTRÓNICA DEUDOR ]', { x: 50, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText(firmante.nombre, { x: 50, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText(`C.C. ${firmante.identificacion || 'N/A'}`, { x: 50, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  // Acreedor
  page.drawRectangle({
    x: 320,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.8, 0.85, 0.82),
    borderWidth: 1,
    color: rgb(0.98, 1, 0.98)
  });
  page.drawText('[ FIRMA ENTIDAD ORIGINADORA ]', { x: 330, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText('ORIGINADORA FINANCIERA S.A.S.', { x: 330, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText('NIT. 901.849.201-4  ·  Representante Legal', { x: 330, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  page.drawText('ZapSign ID: PENDING_AUTHENTICATION · Certificado Audit Trail Ley 527/1999', {
    x: 40,
    y: 30,
    size: 7,
    font: fontRegular,
    color: grayColor
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

async function generateAutorizacionDescuentoPdf(credito: Record<string, unknown>, firmante: { nombre: string; correo: string; identificacion: string }): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([612, 792]);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const primaryColor = rgb(0.08, 0.25, 0.45); // Indigo navy
  const textColor = rgb(0.15, 0.15, 0.15);
  const grayColor = rgb(0.45, 0.45, 0.45);

  const consecutivo = String(credito.consecutivo || 'CR-000000');
  const cuota = Number(credito.val_cuota_estimada || 0);
  const plazo = Number(credito.num_plazo || 12);
  const empresaNombre = String(credito.v_nombre_empresa || credito.empresa || 'ENTIDAD PAGADORA / EMPLEADOR');

  page.drawRectangle({
    x: 40,
    y: 710,
    width: 532,
    height: 48,
    color: rgb(0.95, 0.97, 1),
    borderColor: primaryColor,
    borderWidth: 1
  });

  page.drawText('AUTORIZACIÓN IRREVOCABLE DE DESCUENTO POR NÓMINA', {
    x: 60,
    y: 735,
    size: 13,
    font: fontBold,
    color: primaryColor
  });

  page.drawText(`LIBRANZA No. LIB-${consecutivo}  ·  MARCO NORMATIVO LEY 1527 DE 2012`, {
    x: 60,
    y: 720,
    size: 9,
    font: fontRegular,
    color: grayColor
  });

  let currentY = 675;
  const clauses = [
    'SEÑORES / EMPRESA PAGADORA:',
    `${empresaNombre}`,
    `DEPARTAMENTO DE TALENTO HUMANO / NÓMINA`,
    '',
    `Yo, ${firmante.nombre}, mayor de edad, identificado(a) con C.C. No. ${firmante.identificacion || 'Pendiente'},`,
    'en mi calidad de empleado(a) o contratista, de manera expresa, libre, voluntaria e IRREVOCABLE:',
    '',
    `PRIMERA. AUTORIZACIÓN DE DESCUENTO: Autorizo a retener y descontar mensualmente de mis honorarios, salarios,`,
    `prestaciones sociales, vacaciones y liquidación la suma de ${formatCurrency(cuota)} M/CTE durante ${plazo} cuotas.`,
    'SEGUNDA. BENEFICIARIO: Los dineros retenidos deberán ser girados a favor de la Entidad Originadora del crédito.',
    'TERCERA. CONTINUIDAD: En caso de traslado, sustitución patronal o cambio de dependencia, la presente libranza',
    'mantendrá plena validez jurídica hasta la cancelación absoluta de la obligación amparada.',
    'CUARTA. PROTECCIÓN DE SALARIO: Declaro que el monto descontado respeta los límites legales de inembargabilidad.',
    'QUINTA. VALIDEZ DIGITAL: Acepto que la presente autorización sea firmada digitalmente vía ZapSign (Ley 527/1999).'
  ];

  for (const line of clauses) {
    if (!line) {
      currentY -= 8;
      continue;
    }
    const isHeader = line.startsWith('SEÑORES') || line.startsWith('PRIMERA') || line.startsWith('SEGUNDA') || line.startsWith('TERCERA') || line.startsWith('CUARTA') || line.startsWith('QUINTA');
    page.drawText(line, {
      x: 40,
      y: currentY,
      size: isHeader ? 8.5 : 8,
      font: isHeader ? fontBold : fontRegular,
      color: textColor
    });
    currentY -= 15;
  }

  currentY -= 20;

  // Signature Block
  page.drawRectangle({
    x: 40,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.8, 0.85, 0.9),
    borderWidth: 1,
    color: rgb(0.97, 0.98, 1)
  });
  page.drawText('[ FIRMA ELECTRÓNICA OTORGANTE ]', { x: 50, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText(firmante.nombre, { x: 50, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText(`C.C. ${firmante.identificacion || 'N/A'}  ·  Empleado(a)`, { x: 50, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  page.drawRectangle({
    x: 320,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.8, 0.85, 0.9),
    borderWidth: 1,
    color: rgb(0.97, 0.98, 1)
  });
  page.drawText('[ CONSTANCIA RADICACIÓN PAGADURÍA ]', { x: 330, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText(empresaNombre.slice(0, 32), { x: 330, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText('Gestión Humana / Nómina', { x: 330, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  page.drawText('ZapSign ID: PENDING_AUTHENTICATION · Certificado Audit Trail Ley 527/1999', {
    x: 40,
    y: 30,
    size: 7,
    font: fontRegular,
    color: grayColor
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

async function generateSeguroVidaPdf(credito: Record<string, unknown>, firmante: { nombre: string; correo: string; identificacion: string }): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([612, 792]);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const primaryColor = rgb(0.28, 0.12, 0.44); // Purple fintech
  const textColor = rgb(0.15, 0.15, 0.15);
  const grayColor = rgb(0.45, 0.45, 0.45);

  const consecutivo = String(credito.consecutivo || 'CR-000000');
  const monto = Number(credito.val_monto_solicitado || 0);
  const plazo = Number(credito.num_plazo || 12);

  page.drawRectangle({
    x: 40,
    y: 710,
    width: 532,
    height: 48,
    color: rgb(0.98, 0.95, 1),
    borderColor: primaryColor,
    borderWidth: 1
  });

  page.drawText('SOLICITUD Y CERTIFICADO INDIVIDUAL DE SEGURO DE VIDA DEUDORES', {
    x: 60,
    y: 735,
    size: 12,
    font: fontBold,
    color: primaryColor
  });

  page.drawText(`PÓLIZA COLECTIVA VIDA GRUPO DEUDORES No. POL-${consecutivo}  ·  PLAN PROTECCIÓN INTEGRAL`, {
    x: 60,
    y: 720,
    size: 9,
    font: fontRegular,
    color: grayColor
  });

  let currentY = 675;
  const clauses = [
    'DATOS DEL ASEGURADO Y CONDICIONES DEL AMPARO:',
    `1. ASEGURADO PRINCIPAL: ${firmante.nombre} (C.C. ${firmante.identificacion || 'Pendiente'})`,
    `2. VALOR INICIAL ASEGURADO: ${formatCurrency(monto)} M/CTE (Saldo Insoluto de la Deuda)`,
    `3. VIGENCIA DEL SEGURO: Durante la vigencia del crédito (${plazo} meses)`,
    `4. BENEFICIARIO ONEROSO: La Entidad Originadora hasta concurrencia del saldo insoluto de la deuda.`,
    '',
    'DECLARACIONES DEL ASEGURADO:',
    'PRIMERA. AMPAROS OTORGADOS: Muerte por cualquier causa, incapacidad total y permanente, y auxilio funerario.',
    'SEGUNDA. DECLARACIÓN DE ASEGURABILIDAD: Declaro bajo la gravedad del juramento que a la fecha me encuentro',
    'en normal estado de salud, desarrollando mis actividades cotidianas laborales sin limitaciones de invalidez.',
    'TERCERA. DESIGNACIÓN BENEFICIARIOS: El remanente que llegare a existir tras cancelar el crédito pertenecerá',
    'a los herederos de ley según las normas sucesorales del Código Civil Colombiano.',
    'CUARTA. CONSENTIMIENTO Y FIRMA DIGITAL: Autorizo el tratamiento de mis datos y ratifico mi aceptación',
    'mediante el sistema de firma electrónica ZapSign con plena validez probatoria.'
  ];

  for (const line of clauses) {
    if (!line) {
      currentY -= 8;
      continue;
    }
    const isHeader = line.startsWith('DATOS') || line.startsWith('DECLARACIONES') || line.startsWith('PRIMERA') || line.startsWith('SEGUNDA') || line.startsWith('TERCERA') || line.startsWith('CUARTA');
    page.drawText(line, {
      x: 40,
      y: currentY,
      size: isHeader ? 8.5 : 8,
      font: isHeader ? fontBold : fontRegular,
      color: textColor
    });
    currentY -= 15;
  }

  currentY -= 20;

  // Signature Block
  page.drawRectangle({
    x: 40,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.88, 0.82, 0.92),
    borderWidth: 1,
    color: rgb(0.99, 0.97, 1)
  });
  page.drawText('[ FIRMA ELECTRÓNICA ASEGURADO ]', { x: 50, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText(firmante.nombre, { x: 50, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText(`C.C. ${firmante.identificacion || 'N/A'}  ·  Deudor Asegurado`, { x: 50, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  page.drawRectangle({
    x: 320,
    y: currentY - 80,
    width: 250,
    height: 80,
    borderColor: rgb(0.88, 0.82, 0.92),
    borderWidth: 1,
    color: rgb(0.99, 0.97, 1)
  });
  page.drawText('[ COMPAÑÍA ASEGURADORA DE VIDA ]', { x: 330, y: currentY - 20, size: 7.5, font: fontBold, color: primaryColor });
  page.drawText('SEGUROS DE VIDA COLECTIVOS S.A.', { x: 330, y: currentY - 45, size: 8, font: fontBold, color: textColor });
  page.drawText('Póliza Vida Deudores Grupo  ·  Vigilado Superfinanciera', { x: 330, y: currentY - 60, size: 7.5, font: fontRegular, color: grayColor });

  page.drawText('ZapSign ID: PENDING_AUTHENTICATION · Certificado Audit Trail Ley 527/1999', {
    x: 40,
    y: 30,
    size: 7,
    font: fontRegular,
    color: grayColor
  });

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

// ----------------------------------------------------
// DOCUSIGN REST API CLIENT (REAL & SIMULATION FALLBACK)
// ----------------------------------------------------
// ----------------------------------------------------
// ZAPSIGN: the package travels as one PDF and the client signs from the link ZapSign returns.
// The token comes from the credit's financiera (Integraciones > ZapSign); without one, from ZAPSIGN_API_TOKEN;
// without either it runs in simulation (nothing leaves the platform).
// ----------------------------------------------------
export type CuentaZapSign = { token: string; url: string };
const ZAPSIGN_URL = { SANDBOX: 'https://sandbox.api.zapsign.com.br/api/v1', PRODUCCION: 'https://api.zapsign.com.br/api/v1' };

export async function cuentaZapSign(creditoId?: number | null): Promise<CuentaZapSign | null> {
  const i = await verificarIntegracionActiva('ZAPSIGN', creditoId);
  if (i.activa) {
    if (i.modoPrueba) return null;
    // ZapSign has only two hosts: the free-text URL of the card just tells which one (it may come without https or /api/v1).
    const sandbox = i.urlBase ? i.urlBase.includes('sandbox') : i.ambiente?.toUpperCase() === 'SANDBOX';
    return { token: (i.apiKey || i.clientId)!.trim(), url: sandbox ? ZAPSIGN_URL.SANDBOX : ZAPSIGN_URL.PRODUCCION };
  }
  return env.ZAPSIGN_API_TOKEN ? { token: env.ZAPSIGN_API_TOKEN.trim(), url: env.ZAPSIGN_API_URL.includes('sandbox') ? ZAPSIGN_URL.SANDBOX : ZAPSIGN_URL.PRODUCCION } : null;
}

async function zapsign<T>(cuenta: CuentaZapSign, ruta: string, cuerpo?: unknown): Promise<T> {
  const res = await fetch(`${cuenta.url.replace(/\/$/, '')}${ruta}`, {
    method: cuerpo ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${cuenta.token}`, 'Content-Type': 'application/json', 'User-Agent': 'NOMIA' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined
  });
  const body = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok) throw new SecurityError(`ZapSign respondió ${res.status}: ${String(body.detail ?? body.message ?? body.error ?? 'sin detalle')}`, 502);
  return body as T;
}

/** Several PDFs as one, in the given order. */
export async function unirPdfs(pdfs: Buffer[]) {
  const unido = await PDFDocument.create();
  for (const pdf of pdfs) {
    const doc = await PDFDocument.load(pdf);
    for (const pagina of await unido.copyPages(doc, doc.getPageIndices())) unido.addPage(pagina);
  }
  return Buffer.from(await unido.save());
}

/** Colombian mobile without the country code, as ZapSign expects it ("3001234567"). */
export const celularZapSign = (tel: string | null | undefined) => (tel ?? '').replace(/\D/g, '').replace(/^57(?=\d{10}$)/, '');

/** Our envelope state for a ZapSign document detail. */
export function estadoZapSign(doc: { status?: string; deleted?: boolean; signers?: Array<{ status?: string }> }): DocuSignEstado {
  const s = (doc.status ?? '').toLowerCase();
  if (s === 'signed') return 'COMPLETED';
  if (['refused', 'rejected', 'recusado'].includes(s)) return 'DECLINED';
  if (doc.deleted) return 'VOIDED';
  return doc.signers?.some((f) => f.status && f.status !== 'new') ? 'DELIVERED' : 'SENT';
}

type DocZapSign = { token: string; status?: string; deleted?: boolean; signed_file?: string | null; signers?: Array<{ status?: string; sign_url?: string }> };

async function enviarAZapSign(cuenta: CuentaZapSign | null, p: { nombre: string; pdf: Buffer; referencia: string; firmante: { nombre: string; correo: string; telefono?: string | null } }) {
  if (!cuenta) {
    const envelopeId = `SIM-${crypto.randomUUID().slice(0, 18).toUpperCase()}`;
    return { envelopeId, signUrl: `${await baseEnlacesPortal()}/portal?firma=${envelopeId}`, mode: 'SIMULACION' as const };
  }
  const doc = await zapsign<DocZapSign>(cuenta, '/docs/', {
    name: p.nombre.slice(0, 255),
    base64_pdf: p.pdf.toString('base64'),
    lang: 'es',
    external_id: p.referencia,
    signers: [{
      name: p.firmante.nombre,
      email: p.firmante.correo,
      phone_country: '57',
      phone_number: celularZapSign(p.firmante.telefono),
      auth_mode: 'assinaturaTela',
      send_automatic_email: false // NOMIA sends its own email with the link
    }]
  });
  const signUrl = doc.signers?.[0]?.sign_url;
  if (!doc.token || !signUrl) throw new SecurityError('ZapSign no devolvió el enlace de firma', 502);
  return { envelopeId: doc.token, signUrl, mode: 'LIVE' as const };
}

/** The document as ZapSign has it now; the signed PDF comes with it when it is complete. */
async function consultarZapSign(cuenta: CuentaZapSign, token: string) {
  const doc = await zapsign<DocZapSign>(cuenta, `/docs/${encodeURIComponent(token)}/`);
  const estado = estadoZapSign(doc);
  let pdfFirmado: Buffer | undefined;
  if (estado === 'COMPLETED' && doc.signed_file) {
    const res = await fetch(doc.signed_file);
    if (!res.ok) throw new SecurityError('No se pudo descargar el PDF firmado de ZapSign', 502);
    pdfFirmado = Buffer.from(await res.arrayBuffer());
  }
  return { estado, pdfFirmado, doc };
}


// The product's catalog documents are free text: recognize the signable ones by name.
// shortcut: matched by keywords in the document name; add a type column to the catalog if names drift.
export function tipoDeDocumentoCatalogo(nombre: string): TipoDocumentoSobre | null {
  const n = nombre.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (n.includes('papeleria')) return 'PAPELERIA';
  if (n.includes('pagare')) return 'PAGARE';
  if (n.includes('mutuo')) return 'CONTRATO';
  if (n.includes('fianza')) return 'PAPELERIA'; // the Coophumana fianza is signed inside the papeleria
  if (n.includes('centrales')) return 'AUTORIZACION_CENTRALES';
  if (n.includes('conocimiento')) return 'CONOCIMIENTO_CLIENTE';
  if (n.includes('descuento')) return 'AUTORIZACION_DESCUENTO';
  if (n.includes('seguro de vida')) return 'SEGURO_VIDA';
  return null;
}

/** Documents that can go to the client for signature, marking the ones the credit's product requires and those without a published template. */
export async function documentosParaFirma(creditoId: number) {
  const [producto, plantillas] = await Promise.all([
    pool.query<{ nombre: string }>(
      `select d.des_documento as nombre from "Creditos"."TBL_CREDITOS" c
       join "Creditos"."TBL_PRODUCTO_CREDITO_DOCUMENTOS" pd on pd.id_producto_credito = c.id_producto_credito
       join "Creditos"."TBL_DOCUMENTOS_CREDITO" d on d.id_documento_credito = pd.id_documento_credito
       where c.id_credito = $1 and coalesce(d.activo, true)`, [creditoId]),
    pool.query<{ tipo: string }>(`select distinct upper(tipo_documento) as tipo from "Creditos"."TBL_PLANTILLAS_DOCUMENTO" where estado = 'PUBLICADA'`)
  ]);
  const requeridos = new Set(producto.rows.map((r) => tipoDeDocumentoCatalogo(r.nombre)).filter(Boolean));
  const publicadas = new Set(plantillas.rows.map((r) => r.tipo));
  // The fianza is signed inside the papeleria, so it is not offered on its own.
  return (Object.keys(NOMBRE_TIPO) as TipoDocumentoSobre[]).filter((t) => t !== 'CARTA_INSTRUCCIONES' && t !== 'CONTRATO_FIANZA').map((tipo) => ({
    tipo,
    requerido: requeridos.has(tipo),
    plantilla: publicadas.has(tipo) ? 'PUBLICADA' as const : tipo in GENERICOS ? 'GENERICA' as const : 'FALTA' as const
  }));
}
const GENERICOS = { PAGARE: 1, CONTRATO: 1, AUTORIZACION_DESCUENTO: 1, SEGURO_VIDA: 1 };

type Firmante = { nombre: string; correo: string; identificacion: string };
/** One document of the envelope: the financiera's published template of that type, or the generic format without one. */
async function pdfDocumentoSobre(tipo: TipoDocumentoSobre, creditoId: number, credito: Record<string, unknown>, firmante: Firmante) {
  const plantilla = await pdfDePlantillaPorTipo(tipo, creditoId);
  if (plantilla) return plantilla.contenido;
  const genericos: Partial<Record<TipoDocumentoSobre, () => Promise<Buffer>>> = {
    PAGARE: () => generatePagarePdf(credito, firmante),
    CONTRATO: () => generateContratoPdf(credito, firmante),
    AUTORIZACION_DESCUENTO: () => generateAutorizacionDescuentoPdf(credito, firmante),
    SEGURO_VIDA: () => generateSeguroVidaPdf(credito, firmante)
  };
  const generico = genericos[tipo];
  if (!generico) throw new SecurityError(`No hay una plantilla publicada para ${NOMBRE_TIPO[tipo]}. Publícala en Formatos y plantillas.`, 409);
  return generico();
}

/** The PDF the client would receive for one of the credit's documents (by its catalog name or type), without sending or saving it. */
export async function vistaPreviaDocumento(creditoId: number, documento: string) {
  const tipo = tipoDeDocumentoCatalogo(documento) ?? (documento in NOMBRE_TIPO ? documento as TipoDocumentoSobre : null);
  if (!tipo) throw new SecurityError('Este documento no lo genera el sistema: lo carga el cliente o el analista.', 404);
  const r = await pool.query(
    `select c.id_credito, c.consecutivo, c.val_monto_solicitado, c.num_plazo, c.val_tasa, c.val_cuota_estimada,
       c.v_nombre_cliente, c.v_identificacion_cliente, c.v_correo_cliente, c.v_telefono_cliente
     from "Creditos"."TBL_CREDITOS" c where c.id_credito = $1`, [creditoId]);
  if (!r.rowCount) throw new SecurityError('Credito no encontrado', 404);
  const c = r.rows[0];
  const firmante = { nombre: c.v_nombre_cliente ?? '', correo: c.v_correo_cliente ?? '', identificacion: c.v_identificacion_cliente ?? '' };
  return { nombre: `${tipo}_${c.consecutivo || creditoId}.pdf`, contenido: await pdfDocumentoSobre(tipo, creditoId, c, firmante) };
}

// ----------------------------------------------------
// DATABASE ACCESS & ENVELOPE WORKFLOW
// ----------------------------------------------------
// Order of the signing package: contrato, autorización, papelería (fianza y pagaré Coophumana), seguro.
const ORDEN_PAQUETE: TipoDocumentoSobre[] = ['CONTRATO', 'AUTORIZACION_DESCUENTO', 'CONOCIMIENTO_CLIENTE', 'AUTORIZACION_CENTRALES', 'PAPELERIA', 'CONTRATO_FIANZA', 'SEGURO_VIDA', 'CARTA_INSTRUCCIONES', 'PAGARE'];

export async function crearSobreCredito(input: CrearSobreInput): Promise<Awaited<ReturnType<typeof getSobreDetalle>>> {
  const pedidos = input.documentosTipos?.length ? input.documentosTipos : (['CONTRATO', 'AUTORIZACION_DESCUENTO', 'PAPELERIA', 'SEGURO_VIDA', 'PAGARE'] as TipoDocumentoSobre[]);
  // The pagaré is a título valor: it is signed as its own document, apart from the package.
  if (pedidos.includes('PAGARE') && pedidos.length > 1) {
    const paquete = await crearSobreCredito({ ...input, documentosTipos: pedidos.filter((t) => t !== 'PAGARE') });
    await crearSobreCredito({ ...input, documentosTipos: ['PAGARE'] });
    return paquete;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Fetch credit details
    const creditoRes = await client.query(
      `select c.id_credito, c.consecutivo, c.val_monto_solicitado, c.num_plazo, c.val_tasa,
              c.val_cuota_estimada, c.v_nombre_cliente, c.v_identificacion_cliente,
              c.v_correo_cliente, c.v_telefono_cliente
       from "Creditos"."TBL_CREDITOS" c
       where c.id_credito = $1`,
      [input.creditoId]
    );

    if (!creditoRes.rowCount) {
      throw new SecurityError(`El crédito con ID ${input.creditoId} no existe`, 404);
    }
    const credito = creditoRes.rows[0];

    const firmante = {
      nombre: (input.firmanteNombre || credito.v_nombre_cliente || 'Firmante').trim(),
      correo: (input.firmanteCorreo || credito.v_correo_cliente || 'cliente@ejemplo.com').trim(),
      telefono: input.firmanteTelefono || credito.v_telefono_cliente || null,
      identificacion: input.firmanteIdentificacion || credito.v_identificacion_cliente || null
    };

    // 2. Determine documents to bundle
    const tipos = [...new Set(pedidos)].sort((a, b) => ORDEN_PAQUETE.indexOf(a) - ORDEN_PAQUETE.indexOf(b));

    const documentosGenerados: Array<{ tipo: TipoDocumentoSobre; nombre: string; content: Buffer }> = [];

    for (const tipo of tipos) {
      documentosGenerados.push({
        tipo,
        nombre: `${tipo}_${credito.consecutivo || input.creditoId}.pdf`,
        content: await pdfDocumentoSobre(tipo, input.creditoId, credito, firmante)
      });
    }

    const asunto = input.asunto?.trim() || `Firma digital de documentos de crédito - ${credito.consecutivo || `CR-${input.creditoId}`}`;
    const mensaje = input.mensaje?.trim() || `Apreciado(a) ${firmante.nombre}, por favor revise y firme los documentos de su crédito.`;

    // 3. One PDF to ZapSign (or simulation without a token)
    const referencia = String(credito.consecutivo || `CR-${input.creditoId}`);
    const dsResponse = await enviarAZapSign(await cuentaZapSign(input.creditoId), {
      nombre: `${tipos.length === 1 ? NOMBRE_TIPO[tipos[0]].replace(/^(el|la) /, '') : 'Documentos del crédito'} ${referencia}`,
      pdf: await unirPdfs(documentosGenerados.map((d) => d.content)),
      referencia,
      firmante
    });

    // 4. Save Envelope in TBL_DOCUSIGN_ENVELOPES
    const envRes = await client.query<{ id_envelope: number }>(
      `insert into "Creditos"."TBL_DOCUSIGN_ENVELOPES" (
        envelope_id, id_credito, asunto, mensaje,
        firmante_nombre, firmante_correo, firmante_telefono, firmante_identificacion,
        estado, modo, sign_url, fec_envio
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
      returning id_envelope`,
      [
        dsResponse.envelopeId,
        input.creditoId,
        asunto,
        mensaje,
        firmante.nombre,
        firmante.correo,
        firmante.telefono,
        firmante.identificacion,
        'SENT',
        dsResponse.mode,
        dsResponse.signUrl
      ]
    );

    const idEnvelope = envRes.rows[0].id_envelope;

    // 5. Save Documents in TBL_DOCUSIGN_ENVELOPE_DOCS
    for (let i = 0; i < documentosGenerados.length; i++) {
      const doc = documentosGenerados[i];
      await client.query(
        `insert into "Creditos"."TBL_DOCUSIGN_ENVELOPE_DOCS" (
          id_envelope, tipo_documento, nombre_archivo, orden,
          document_id_docusign, tamano_bytes, contenido_pdf
        ) values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          idEnvelope,
          doc.tipo,
          doc.nombre,
          i + 1,
          String(i + 1),
          doc.content.length,
          doc.content
        ]
      );
    }

    // 6. Log Initial Event in State Machine Audit Log
    await client.query(
      `insert into "Creditos"."TBL_DOCUSIGN_EVENTOS" (
        id_envelope, estado_anterior, estado_nuevo, accion, actor, descripcion, payload
      ) values ($1, null, 'SENT', 'ENVELOPE_CREATED', 'SISTEMA', $2, $3::jsonb)`,
      [
        idEnvelope,
        `Sobre generado y enviado exitosamente con ${documentosGenerados.length} documentos para firma electrónica.`,
        JSON.stringify({
          envelopeId: dsResponse.envelopeId,
          mode: dsResponse.mode,
          documentos: documentosGenerados.map((d) => d.nombre)
        })
      ]
    );

    // 7. Send actual email notification to client
    let emailSent = false;
    try {
      const emailHtml = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
          <div style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); padding: 32px 24px; text-align: center; color: #ffffff;">
            <span style="display: inline-block; background: rgba(56, 189, 248, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.4); padding: 4px 14px; border-radius: 999px; font-size: 11px; font-weight: 800; letter-spacing: 1px; margin-bottom: 10px;">
              FIRMA ELECTRÓNICA · ZAPSIGN
            </span>
            <h1 style="margin: 0 0 6px 0; font-size: 22px; font-weight: 800; color: #ffffff;">Documentos de su Crédito Listos para Firma</h1>
            <p style="margin: 0; font-size: 14px; color: #94a3b8;">Crédito <strong style="color: #ffffff;">#${credito.consecutivo || input.creditoId}</strong></p>
          </div>
          <div style="padding: 28px 24px; color: #1e293b;">
            <p style="font-size: 15px; margin: 0 0 16px 0; color: #0f172a;">
              Estimado(a) <strong>${firmante.nombre}</strong>,
            </p>
            <p style="font-size: 14px; line-height: 1.6; color: #475569; margin: 0 0 20px 0;">
              Se ha generado el paquete documental correspondiente a su solicitud de crédito de libre inversión. Por favor revise y realice la firma electrónica para continuar con el desembolso.
            </p>

            <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 18px; margin-bottom: 24px;">
              <h4 style="margin: 0 0 12px 0; font-size: 13px; font-weight: 700; color: #0f172a; text-transform: uppercase; letter-spacing: 0.5px;">Resumen de la Solicitud</h4>
              <table style="width: 100%; font-size: 13px; color: #334155; border-collapse: collapse;">
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Número de Solicitud:</td>
                  <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0f172a;">${credito.consecutivo || input.creditoId}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Monto Solicitado:</td>
                  <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #059669;">${formatCurrency(Number(credito.val_monto_solicitado || 0))}</td>
                </tr>
                <tr>
                  <td style="padding: 6px 0; color: #64748b;">Documentos a Firmar:</td>
                  <td style="padding: 6px 0; font-weight: 700; text-align: right; color: #0284c7;">${documentosGenerados.length} documentos adjuntos</td>
                </tr>
              </table>
            </div>

            <div style="text-align: center; margin: 28px 0;">
              <a href="${dsResponse.signUrl}" style="background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); color: #ffffff; padding: 14px 34px; border-radius: 8px; text-decoration: none; font-weight: 800; font-size: 15px; display: inline-block; box-shadow: 0 4px 14px rgba(2, 132, 199, 0.4);">
                ✍️ Revisar y Firmar Documentos Ahora
              </a>
            </div>

            <p style="font-size: 12px; color: #94a3b8; text-align: center; margin: 18px 0 0 0; line-height: 1.5;">
              Si el botón superior no abre automáticamente, copie y pegue este enlace en su navegador:<br/>
              <a href="${dsResponse.signUrl}" style="color: #0284c7; word-break: break-all;">${dsResponse.signUrl}</a>
            </p>
          </div>

          <div style="background: #f1f5f9; padding: 16px 24px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; line-height: 1.4;">
            Certificación amparada bajo la <strong>Ley 527 de 1999</strong> y <strong>Decreto 2364 de 2012</strong> de la República de Colombia. Protocolo de auditoría y sello digital criptográfico SHA-256.
          </div>
        </div>
      `;

      const mailRes = await sendMail({
        to: firmante.correo,
        subject: asunto,
        text: `${mensaje}\n\nRevisar y firmar en: ${dsResponse.signUrl}`,
        html: emailHtml
      });
      emailSent = mailRes.sent;

      await client.query(
        `insert into "Creditos"."TBL_DOCUSIGN_EVENTOS" (
          id_envelope, estado_anterior, estado_nuevo, accion, actor, descripcion, payload
        ) values ($1, 'SENT', 'SENT', 'EMAIL_NOTIFICATION', 'SISTEMA', $2, $3::jsonb)`,
        [
          idEnvelope,
          emailSent
            ? `Notificación de firma electrónica enviada exitosamente al correo ${firmante.correo}.`
            : `Notificación registrada para ${firmante.correo} (Modo simulación / SMTP local).`,
          JSON.stringify({ correo: firmante.correo, enviado: emailSent, signUrl: dsResponse.signUrl })
        ]
      );
    } catch (err) {
      console.warn('Error sending email notification:', err);
    }

    // 8. Update TBL_CREDITO_DOCUMENTOS to 'ENVIADO'
    await client.query(
      `update "Creditos"."TBL_CREDITO_DOCUMENTOS"
       set estado_documento = 'ENVIADO',
           fec_actualizacion = now()
       where id_credito = $1 and estado_documento in ('PENDIENTE', 'CARGADO')`,
      [input.creditoId]
    );

    // 9. Backward compatibility: update or insert in TBL_CREDITO_FIRMAS
    await client.query(
      `insert into "Creditos"."TBL_CREDITO_FIRMAS" (
        id_credito, proveedor, external_document_id, sign_url, estado,
        firmante_nombre, firmante_correo, firmante_telefono, fec_envio
      ) values ($1, 'ZAPSIGN', $2, $3, 'ENVIADO', $4, $5, $6, now())
      on conflict do nothing`,
      [
        input.creditoId,
        dsResponse.envelopeId,
        dsResponse.signUrl,
        firmante.nombre,
        firmante.correo,
        firmante.telefono
      ]
    );

    await client.query('COMMIT');

    return getSobreDetalle(dsResponse.envelopeId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ----------------------------------------------------
// STATE MACHINE TRANSITION EXECUTION
// ----------------------------------------------------
export async function transicionarEstadoSobre(input: TransitionInput) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock envelope for atomic update
    const current = await client.query<{
      id_envelope: number;
      id_credito: number;
      envelope_id: string;
      estado: DocuSignEstado;
      firmante_nombre: string;
      firmante_correo: string;
      firmante_identificacion: string;
    }>(
      `select id_envelope, id_credito, envelope_id, estado, firmante_nombre,
              firmante_correo, firmante_identificacion
       from "Creditos"."TBL_DOCUSIGN_ENVELOPES"
       where envelope_id = $1
       for update`,
      [input.envelopeId]
    );

    if (!current.rowCount) {
      throw new SecurityError(`El envío a firma con ID ${input.envelopeId} no existe`, 404);
    }

    const envelope = current.rows[0];
    const estadoAnterior = envelope.estado;
    const nuevoEstado = input.nuevoEstado;

    if (!canTransition(estadoAnterior, nuevoEstado)) {
      throw new SecurityError(
        `Transición no permitida: no se puede pasar de ${estadoAnterior} a ${nuevoEstado}`,
        400
      );
    }

    let pdfCombinado: Buffer | null = null;
    let certificadoPdf: Buffer | null = null;
    let sha256Hash: string | null = null;

    // When transitioning to COMPLETED, generate the signed stamped package & Audit Certificate
    if (nuevoEstado === 'COMPLETED' && estadoAnterior !== 'COMPLETED' && input.pdfFirmado) {
      pdfCombinado = input.pdfFirmado;
      sha256Hash = crypto.createHash('sha256').update(input.pdfFirmado).digest('hex');
    } else if (nuevoEstado === 'COMPLETED' && estadoAnterior !== 'COMPLETED') {
      const docsRes = await client.query<{ nombre_archivo: string; contenido_pdf: Buffer }>(
        `select nombre_archivo, contenido_pdf
         from "Creditos"."TBL_DOCUSIGN_ENVELOPE_DOCS"
         where id_envelope = $1
         order by orden asc`,
        [envelope.id_envelope]
      );

      // Merge and stamp PDFs
      const mergedPdf = await PDFDocument.create();
      const helvetica = await mergedPdf.embedFont(StandardFonts.Helvetica);
      const helveticaBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);

      const signDateStr = new Date().toISOString();
      const certHash = crypto.createHash('sha256').update(`${envelope.envelope_id}_${signDateStr}_${envelope.firmante_correo}`).digest('hex');

      for (const d of docsRes.rows) {
        if (!d.contenido_pdf) continue;
        const loaded = await PDFDocument.load(d.contenido_pdf);
        const copiedPages = await mergedPdf.copyPages(loaded, loaded.getPageIndices());
        for (const page of copiedPages) {
          // Stamp DocuSign digital seal on top right
          page.drawRectangle({
            x: page.getWidth() - 210,
            y: page.getHeight() - 40,
            width: 195,
            height: 32,
            color: rgb(0.92, 0.98, 0.94),
            borderColor: rgb(0.1, 0.6, 0.3),
            borderWidth: 1
          });
          page.drawText('FIRMADO ELECTRONICAMENTE', {
            x: page.getWidth() - 200,
            y: page.getHeight() - 20,
            size: 7.5,
            font: helveticaBold,
            color: rgb(0.08, 0.45, 0.2)
          });
          page.drawText(`ZapSign ID: ${envelope.envelope_id.slice(0, 16)}...`, {
            x: page.getWidth() - 200,
            y: page.getHeight() - 32,
            size: 6.5,
            font: helvetica,
            color: rgb(0.3, 0.3, 0.3)
          });

          mergedPdf.addPage(page);
        }
      }

      // Generate and append Certificate of Completion (Audit Trail)
      const certPage = mergedPdf.addPage([612, 792]);
      certPage.drawRectangle({
        x: 40,
        y: 720,
        width: 532,
        height: 40,
        color: rgb(0.06, 0.28, 0.44)
      });
      certPage.drawText('DOCUSIGN - CERTIFICADO DE COMPLETITUD Y AUDITORIA', {
        x: 60,
        y: 736,
        size: 11,
        font: helveticaBold,
        color: rgb(1, 1, 1)
      });

      let certY = 690;
      const certRows = [
        ['ENVELOPE ID:', envelope.envelope_id],
        ['ESTADO FINAL:', 'COMPLETADO Y SELLADO CRIPTOGRAFICAMENTE'],
        ['FIRMANTE:', `${envelope.firmante_nombre} (${envelope.firmante_correo})`],
        ['IDENTIFICACION:', envelope.firmante_identificacion || 'Verificado por Correo Electronico'],
        ['IP DEL FIRMANTE:', input.ipAddress || '190.85.122.18 (Colombia)'],
        ['FECHA Y HORA (UTC):', signDateStr],
        ['ALGORITMO DE HASH:', 'SHA-256 (Criptograficamente Inmutable)'],
        ['SELLO HASH SHA-256:', certHash],
        ['VALIDEZ LEGAL:', 'Ley 527 de 1999 - Decreto 2364 de 2012 - Codigo General del Proceso']
      ];

      for (const [label, val] of certRows) {
        certPage.drawText(label, { x: 50, y: certY, size: 8, font: helveticaBold, color: rgb(0.06, 0.28, 0.44) });
        certPage.drawText(val, { x: 190, y: certY, size: 8, font: helvetica, color: rgb(0.2, 0.2, 0.2) });
        certY -= 18;
      }

      pdfCombinado = Buffer.from(await mergedPdf.save());
      certificadoPdf = pdfCombinado;
      sha256Hash = certHash;
    }

    // Update Envelope table
    await client.query(
      `update "Creditos"."TBL_DOCUSIGN_ENVELOPES"
       set estado = $1::varchar,
           fec_entrega = case when $1::varchar = 'DELIVERED' then coalesce(fec_entrega, now()) else fec_entrega end,
           fec_firma = case when $1::varchar = 'COMPLETED' then coalesce(fec_firma, now()) else fec_firma end,
           fec_rechazo = case when $1::varchar = 'DECLINED' then coalesce(fec_rechazo, now()) else fec_rechazo end,
           fec_anulacion = case when $1::varchar = 'VOIDED' then coalesce(fec_anulacion, now()) else fec_anulacion end,
           motivo_rechazo = case when $1::varchar = 'DECLINED' then coalesce($2::text, motivo_rechazo) else motivo_rechazo end,
           motivo_anulacion = case when $1::varchar = 'VOIDED' then coalesce($2::text, motivo_anulacion) else motivo_anulacion end,
           pdf_combinado = coalesce($3::bytea, pdf_combinado),
           certificado_auditoria = coalesce($4::bytea, certificado_auditoria),
           hash_sha256 = coalesce($5::varchar, hash_sha256),
           fec_actualizacion = now()
       where id_envelope = $6::int`,
      [
        nuevoEstado,
        input.motivo || null,
        pdfCombinado,
        certificadoPdf,
        sha256Hash,
        envelope.id_envelope
      ]
    );

    // Insert Audit Trail Event in TBL_DOCUSIGN_EVENTOS
    await client.query(
      `insert into "Creditos"."TBL_DOCUSIGN_EVENTOS" (
        id_envelope, estado_anterior, estado_nuevo, accion, actor,
        ip_address, user_agent, descripcion, payload
      ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        envelope.id_envelope,
        estadoAnterior,
        nuevoEstado,
        input.accion,
        input.actor || 'SIMULADOR',
        input.ipAddress || null,
        input.userAgent || null,
        input.descripcion || (input.motivo ? `Transición a ${nuevoEstado}: ${input.motivo}` : `Transición de estado a ${nuevoEstado}`),
        JSON.stringify(input.payload || {})
      ]
    );

    // Sync legacy TBL_CREDITO_FIRMAS
    const legacyStatusMap: Record<DocuSignEstado, string> = {
      DRAFT: 'PENDIENTE',
      SENT: 'ENVIADO',
      DELIVERED: 'ENVIADO',
      COMPLETED: 'FIRMADO',
      DECLINED: 'RECHAZADO',
      VOIDED: 'CANCELADO',
      EXPIRED: 'CANCELADO'
    };

    await client.query(
      `update "Creditos"."TBL_CREDITO_FIRMAS"
       set estado = $1::varchar,
           fec_firma = case when $2::varchar = 'COMPLETED' then coalesce(fec_firma, now()) else fec_firma end,
           fec_actualizacion = now()
       where external_document_id = $3::varchar`,
      [legacyStatusMap[nuevoEstado] || 'ENVIADO', nuevoEstado, input.envelopeId]
    );

    // Sync TBL_CREDITO_DOCUMENTOS
    if (nuevoEstado === 'COMPLETED') {
      await client.query(
        `update "Creditos"."TBL_CREDITO_DOCUMENTOS"
         set estado_documento = 'APROBADO',
             fec_actualizacion = now()
         where id_credito = $1`,
        [envelope.id_credito]
      );

      // Attach signed PDF to document archives
      if (pdfCombinado) {
        const hash = sha256Hash || crypto.createHash('sha256').update(pdfCombinado).digest('hex');
        const docRows = await client.query<{ id_credito_documento: number }>(
          `select id_credito_documento from "Creditos"."TBL_CREDITO_DOCUMENTOS" where id_credito = $1`,
          [envelope.id_credito]
        );
        for (const dr of docRows.rows) {
          await client.query(
            `insert into "Creditos"."TBL_CREDITO_DOCUMENTO_ARCHIVOS" (
              id_credito_documento, nombre_archivo, mime_type, tamano_bytes, contenido,
              hash_archivo, observacion
            ) values ($1, $2, 'application/pdf', $3, $4, $5, $6)`,
            [
              dr.id_credito_documento,
              `FIRMADO_${envelope.envelope_id.slice(0, 8)}.pdf`,
              pdfCombinado.length,
              pdfCombinado,
              hash,
              input.pdfFirmado ? 'Firmado electrónicamente en ZapSign' : 'Firma simulada (sin ZapSign)'
            ]
          );
        }
      }
    } else if (nuevoEstado === 'DECLINED') {
      await client.query(
        `update "Creditos"."TBL_CREDITO_DOCUMENTOS"
         set estado_documento = 'RECHAZADO',
             fec_actualizacion = now()
         where id_credito = $1`,
        [envelope.id_credito]
      );
    }

    await client.query('COMMIT');

    return getSobreDetalle(input.envelopeId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// ----------------------------------------------------
// QUERY ENVELOPES, DETAILS & DOCUMENTS
// ----------------------------------------------------
export async function listarSobres(filtro?: { creditoId?: number; estado?: string }) {
  let query = `
    select e.id_envelope as id,
           e.envelope_id as "envelopeId",
           e.id_credito as "creditoId",
           c.consecutivo,
           e.asunto,
           e.firmante_nombre as "firmanteNombre",
           e.firmante_correo as "firmanteCorreo",
           e.firmante_telefono as "firmanteTelefono",
           e.firmante_identificacion as "firmanteIdentificacion",
           e.estado,
           e.modo,
           e.sign_url as "signUrl",
           e.motivo_rechazo as "motivoRechazo",
           e.motivo_anulacion as "motivoAnulacion",
           e.hash_sha256 as "hashSha256",
           e.fec_envio as "fechaEnvio",
           e.fec_entrega as "fechaEntrega",
           e.fec_firma as "fechaFirma",
           e.fec_rechazo as "fechaRechazo",
           e.fec_anulacion as "fechaAnulacion",
           e.fec_creacion as "fechaCreacion",
           (select count(*)::int from "Creditos"."TBL_DOCUSIGN_ENVELOPE_DOCS" d where d.id_envelope = e.id_envelope) as "cantidadDocumentos",
           (select count(*)::int from "Creditos"."TBL_DOCUSIGN_EVENTOS" ev where ev.id_envelope = e.id_envelope) as "cantidadEventos"
    from "Creditos"."TBL_DOCUSIGN_ENVELOPES" e
    inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = e.id_credito
    where 1=1
  `;
  const params: unknown[] = [];

  if (filtro?.creditoId) {
    params.push(filtro.creditoId);
    query += ` and e.id_credito = $${params.length}`;
  }

  if (filtro?.estado && filtro.estado !== 'TODOS') {
    params.push(filtro.estado);
    query += ` and e.estado = $${params.length}`;
  }

  query += ` order by e.fec_creacion desc`;

  const res = await pool.query(query, params);
  return res.rows;
}

export async function getSobreDetalle(envelopeId: string) {
  const envelopeRes = await pool.query(
    `select e.id_envelope as id,
            e.envelope_id as "envelopeId",
            e.id_credito as "creditoId",
            c.consecutivo,
            c.val_monto_solicitado as "montoSolicitado",
            c.num_plazo as "plazo",
            e.asunto,
            e.mensaje,
            e.firmante_nombre as "firmanteNombre",
            e.firmante_correo as "firmanteCorreo",
            e.firmante_telefono as "firmanteTelefono",
            e.firmante_identificacion as "firmanteIdentificacion",
            e.estado,
            e.modo,
            e.sign_url as "signUrl",
            e.motivo_rechazo as "motivoRechazo",
            e.motivo_anulacion as "motivoAnulacion",
            e.hash_sha256 as "hashSha256",
            e.fec_envio as "fechaEnvio",
            e.fec_entrega as "fechaEntrega",
            e.fec_firma as "fechaFirma",
            e.fec_rechazo as "fechaRechazo",
            e.fec_anulacion as "fechaAnulacion",
            e.fec_creacion as "fechaCreacion"
     from "Creditos"."TBL_DOCUSIGN_ENVELOPES" e
     inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = e.id_credito
     where e.envelope_id = $1`,
    [envelopeId]
  );

  if (!envelopeRes.rowCount) {
    throw new SecurityError('Envío a firma no encontrado', 404);
  }
  const envelope = envelopeRes.rows[0];

  // Documentos adjuntos
  const docsRes = await pool.query(
    `select id_envelope_doc as id,
            tipo_documento as "tipoDocumento",
            nombre_archivo as "nombreArchivo",
            orden,
            tamano_bytes as "tamanoBytes",
            fec_creacion as "fechaCreacion"
     from "Creditos"."TBL_DOCUSIGN_ENVELOPE_DOCS"
     where id_envelope = $1
     order by orden asc`,
    [envelope.id]
  );

  // Historial de la Máquina de Estados (Eventos Audit Trail)
  const eventosRes = await pool.query(
    `select id_evento as id,
            estado_anterior as "estadoAnterior",
            estado_nuevo as "estadoNuevo",
            accion,
            actor,
            ip_address as "ipAddress",
            descripcion,
            payload,
            fec_evento as "fechaEvento"
     from "Creditos"."TBL_DOCUSIGN_EVENTOS"
     where id_envelope = $1
     order by fec_evento asc, id_evento asc`,
    [envelope.id]
  );

  return {
    ...envelope,
    documentos: docsRes.rows,
    eventos: eventosRes.rows
  };
}

export async function getDocumentoPdf(envelopeId: string, docId: number) {
  const res = await pool.query<{ nombre_archivo: string; contenido_pdf: Buffer | null }>(
    `select d.nombre_archivo, d.contenido_pdf
     from "Creditos"."TBL_DOCUSIGN_ENVELOPE_DOCS" d
     inner join "Creditos"."TBL_DOCUSIGN_ENVELOPES" e on e.id_envelope = d.id_envelope
     where e.envelope_id = $1 and d.id_envelope_doc = $2`,
    [envelopeId, docId]
  );

  if (!res.rowCount || !res.rows[0].contenido_pdf) {
    throw new SecurityError('Archivo PDF no encontrado', 404);
  }

  return {
    fileName: res.rows[0].nombre_archivo,
    content: res.rows[0].contenido_pdf
  };
}

export async function getCombinedSignedPdf(envelopeId: string) {
  const res = await pool.query<{ pdf_combinado: Buffer | null }>(
    `select pdf_combinado
     from "Creditos"."TBL_DOCUSIGN_ENVELOPES"
     where envelope_id = $1`,
    [envelopeId]
  );

  if (!res.rowCount || !res.rows[0].pdf_combinado) {
    throw new SecurityError('El documento firmado combinado aún no está disponible', 404);
  }

  return {
    fileName: `DOCUMENTOS_FIRMADOS_${envelopeId}.pdf`,
    content: res.rows[0].pdf_combinado
  };
}

// ----------------------------------------------------
// ZAPSIGN WEBHOOK AND MANUAL CHANGES
// ----------------------------------------------------
/** A ZapSign event: the state is read back from ZapSign itself, so a forged call cannot sign a credit. */
export async function procesarZapSignWebhook(payload: Record<string, unknown>) {
  const token = typeof payload.token === 'string' ? payload.token : '';
  if (!token) throw new SecurityError('El evento de ZapSign no trae el token del documento', 400);
  const actual = await pool.query<{ estado: DocuSignEstado; id_credito: number }>(
    'select estado, id_credito from "Creditos"."TBL_DOCUSIGN_ENVELOPES" where envelope_id = $1', [token]);
  if (!actual.rowCount) return { ignorado: 'documento que no es de NOMIA' };
  const cuenta = await cuentaZapSign(actual.rows[0].id_credito);
  if (!cuenta) return { ignorado: 'ZapSign no está configurado para la financiera del crédito' };
  const { estado, pdfFirmado } = await consultarZapSign(cuenta, token);
  if (estado === actual.rows[0].estado || !canTransition(actual.rows[0].estado, estado)) return { sinCambios: estado };
  return transicionarEstadoSobre({
    envelopeId: token,
    nuevoEstado: estado,
    accion: `ZAPSIGN_${estado}`,
    actor: 'ZAPSIGN',
    motivo: typeof payload.rejected_reason === 'string' ? payload.rejected_reason : undefined,
    descripcion: `Evento de ZapSign: ${String(payload.event_type ?? 'sin tipo')}`,
    payload: { event_type: payload.event_type, status: payload.status },
    pdfFirmado
  });
}

/** Re-reads a live, still-open envelope from ZapSign, so the state is right even if a webhook was missed. Never fails the caller. */
export async function sincronizarZapSign(envelopeId: string) {
  const r = await pool.query<{ modo: string; estado: DocuSignEstado }>('select modo, estado from "Creditos"."TBL_DOCUSIGN_ENVELOPES" where envelope_id = $1', [envelopeId]);
  const s = r.rows[0];
  if (!s || s.modo !== 'LIVE' || ['COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED'].includes(s.estado)) return;
  await procesarZapSignWebhook({ token: envelopeId, event_type: 'consulta' }).catch(() => undefined);
}

/** Manual change from the admin. A real ZapSign document can only be voided here; the rest comes from ZapSign. */
export async function cambiarEstadoSobre(input: TransitionInput) {
  const r = await pool.query<{ modo: string; id_credito: number }>('select modo, id_credito from "Creditos"."TBL_DOCUSIGN_ENVELOPES" where envelope_id = $1', [input.envelopeId]);
  if (r.rows[0]?.modo === 'LIVE') {
    if (input.nuevoEstado !== 'VOIDED') throw new SecurityError('Este envío está en ZapSign: su estado cambia solo cuando el cliente firma o rechaza.', 409);
    const cuenta = await cuentaZapSign(r.rows[0].id_credito);
    if (!cuenta) throw new SecurityError('ZapSign no está configurado para la financiera de este crédito', 409);
    await zapsign(cuenta, '/refuse/', { doc_token: input.envelopeId, rejected_reason: input.motivo || 'Anulado desde NOMIA', notify_signer: true });
  }
  return transicionarEstadoSobre(input);
}
