import { pool } from '../../lib/db.js';
import { getConfigPlataforma } from '../plataforma/plataforma.service.js';
import { SecurityError } from '../security/security.service.js';
/** Every {{variable}} a credit document can use, for the template editor. */
export const documentVariables = [
    { key: 'originadora.razon_social', label: 'Financiera: razón social' },
    { key: 'originadora.nit', label: 'Financiera: NIT' },
    { key: 'originadora.nombre_comercial', label: 'Financiera: nombre comercial' },
    { key: 'originadora.correo', label: 'Financiera: correo' },
    { key: 'originadora.telefono', label: 'Financiera: teléfono' },
    { key: 'originadora.sitio_web', label: 'Financiera: sitio web (portal de clientes)' },
    { key: 'credito.consecutivo', label: 'Consecutivo del crédito' },
    { key: 'credito.monto', label: 'Monto solicitado' },
    { key: 'credito.monto_letras', label: 'Monto en letras' },
    { key: 'credito.plazo', label: 'Plazo en meses' },
    { key: 'credito.tasa', label: 'Tasa mensual' },
    { key: 'credito.cuota', label: 'Valor de la cuota' },
    { key: 'credito.cuota_letras', label: 'Cuota en letras' },
    { key: 'credito.fecha', label: 'Fecha de radicación' },
    { key: 'credito.fecha_primera_cuota', label: 'Fecha de la primera cuota' },
    { key: 'credito.fecha_vencimiento', label: 'Fecha de la última cuota' },
    { key: 'credito.fianza', label: 'Fianza (nombre)' },
    { key: 'credito.fianza_porcentaje', label: 'Fianza (porcentaje)' },
    { key: 'credito.fianza_porcentaje_numero', label: 'Fianza (porcentaje, sin el signo %)' },
    { key: 'cliente.nombre_completo', label: 'Nombre del cliente' },
    { key: 'cliente.nombres', label: 'Nombres del cliente' },
    { key: 'cliente.primer_apellido', label: 'Primer apellido del cliente' },
    { key: 'cliente.segundo_apellido', label: 'Segundo apellido del cliente' },
    { key: 'cliente.salario', label: 'Salario del cliente (sin el signo $)' },
    { key: 'cliente.identificacion', label: 'Identificación del cliente' },
    { key: 'cliente.correo', label: 'Correo del cliente' },
    { key: 'cliente.telefono', label: 'Teléfono del cliente' },
    { key: 'cliente.direccion', label: 'Dirección del cliente' },
    { key: 'cliente.ciudad', label: 'Ciudad del cliente' },
    { key: 'cliente.cargo', label: 'Cargo del cliente' },
    { key: 'cliente.tipo_contrato', label: 'Tipo de contrato' },
    { key: 'cliente.banco', label: 'Banco del cliente' },
    { key: 'cliente.tipo_cuenta', label: 'Tipo de cuenta' },
    { key: 'cliente.numero_cuenta', label: 'Número de cuenta' },
    { key: 'cliente.cuenta_ahorros', label: 'Casilla: cuenta de ahorros' },
    { key: 'cliente.cuenta_corriente', label: 'Casilla: cuenta corriente' },
    { key: 'empresa.razon_social', label: 'Empresa o pagaduría' },
    { key: 'empresa.nit', label: 'NIT de la empresa' },
    { key: 'empresa.direccion', label: 'Dirección de la empresa' },
    { key: 'empresa.representante_legal', label: 'Representante legal de la empresa' },
    { key: 'libranzera.razon_social', label: 'Librancera' },
    { key: 'producto.nombre', label: 'Producto de crédito' },
    { key: 'fecha.hoy', label: 'Fecha de generación' },
    { key: 'fecha.dia', label: 'Día de generación' },
    { key: 'fecha.mes', label: 'Mes de generación (nombre)' },
    { key: 'fecha.anio', label: 'Año de generación' },
    { key: 'fecha.mes_numero', label: 'Mes de generación (número)' },
    { key: 'fijo.x', label: 'Marca X fija (casillas que siempre van marcadas)' }
];
const UNIDADES = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece',
    'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós', 'veintitrés',
    'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'];
const DECENAS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
function hasta999(n) {
    if (n === 100)
        return 'cien';
    const c = Math.floor(n / 100);
    const r = n % 100;
    const resto = r < 30 ? UNIDADES[r] : `${DECENAS[Math.floor(r / 10)]}${r % 10 ? ` y ${UNIDADES[r % 10]}` : ''}`;
    return [CENTENAS[c], resto].filter(Boolean).join(' ');
}
// "uno" shortens before a noun: veintiún mil, un millón, treinta y un pesos.
const apocope = (s) => s.replace(/veintiuno$/, 'veintiún').replace(/uno$/, 'un');
/** Whole pesos in words, as Colombian legal documents write them: 15000000 → "QUINCE MILLONES DE PESOS M/CTE". */
export function pesosEnLetras(valor) {
    const n = Math.round(Math.abs(valor));
    if (n === 0)
        return 'CERO PESOS M/CTE';
    const millones = Math.floor(n / 1_000_000);
    const miles = Math.floor((n % 1_000_000) / 1000);
    const resto = n % 1000;
    const partes = [];
    if (millones)
        partes.push(millones === 1 ? 'un millón' : `${apocope(enLetras(millones))} millones`);
    if (miles)
        partes.push(miles === 1 ? 'mil' : `${apocope(hasta999(miles))} mil`);
    if (resto)
        partes.push(apocope(hasta999(resto)));
    const de = !miles && !resto ? ' de' : '';
    return `${partes.join(' ')}${de} pesos m/cte`.toUpperCase();
}
// Millions can pass 999 (billions in Spanish are "mil millones").
function enLetras(n) {
    const miles = Math.floor(n / 1000);
    const resto = n % 1000;
    return [miles ? (miles === 1 ? 'mil' : `${apocope(hasta999(miles))} mil`) : '', resto ? hasta999(resto) : ''].filter(Boolean).join(' ');
}
const pesos = (v) => (v === null || v === undefined || v === '' ? '' : new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(Number(v)));
const texto = (v) => (v === null || v === undefined ? '' : String(v).trim());
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
/** The values of every variable for one credit. Missing data comes back empty (the PDF draws a blank line). */
export async function variablesCredito(creditoId, hoy = new Date()) {
    const [r, config] = await Promise.all([
        pool.query(`select c.consecutivo, c.val_monto_solicitado, c.num_plazo, c.val_tasa, c.val_cuota_estimada,
         to_char(c.fec_radicacion at time zone 'America/Bogota', 'DD/MM/YYYY') as fecha,
         c.v_nombre_cliente, c.v_identificacion_cliente, c.v_correo_cliente, c.v_telefono_cliente,
         c.fianza_nombre, c.fianza_porcentaje, p.nombre as producto, l.v_razon_social as libranzera,
         e.v_razon_social as empresa, e.v_nit as empresa_nit, e.v_domicilio as empresa_direccion, e.v_representante_legal as empresa_representante,
         cl.v_direccion as cliente_direccion, coalesce(emp.val_salario, cp.val_salario) as cliente_salario,
         coalesce(nullif(trim(concat_ws(' ', emp.v_primer_nombre, emp.v_segundo_nombre)), ''), nullif(trim(concat_ws(' ', cp.v_primer_nombre, cp.v_segundo_nombre)), ''), nullif(trim(concat_ws(' ', cl.v_primer_nombre, cl.v_seg_nombre)), '')) as cliente_nombres,
         coalesce(emp.v_primer_apellido, cp.v_primer_apellido, cl.v_primer_apell) as cliente_apellido1, coalesce(emp.v_segundo_apellido, cp.v_segundo_apellido, cl.v_seg_apell) as cliente_apellido2, ci.v_nom_ciudad as cliente_ciudad,
         coalesce(emp.v_cargo, cp.v_cargo) as cliente_cargo, tc.des_tipo_contrato as cliente_tipo_contrato,
         b.des_banco as cliente_banco, tcu.des_tipo_cuenta as cliente_tipo_cuenta, emp.v_cuenta_nomina as cliente_cuenta,
         (select to_char(min(fecha_vencimiento), 'DD/MM/YYYY') from "Creditos"."TBL_CREDITO_CUOTAS" q where q.id_credito = c.id_credito) as primera_cuota,
         (select to_char(max(fecha_vencimiento), 'DD/MM/YYYY') from "Creditos"."TBL_CREDITO_CUOTAS" q where q.id_credito = c.id_credito) as ultima_cuota
       from "Creditos"."TBL_CREDITOS" c
       left join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
       left join "Creditos"."TBL_LIBRANZERAS" l on l.id_libranzera = c.id_libranzera
       left join "Creditos"."TBL_EMPRESAS" e on e.id_empresa = c.id_empresa
       left join lateral (select v_direccion, id_ciudad, v_primer_nombre, v_seg_nombre, v_primer_apell, v_seg_apell from "Creditos"."TBL_CLIENTES" where v_identificacion = c.v_identificacion_cliente order by id_cliente desc limit 1) cl on true
       left join "Creditos"."TBL_CIUDADES" ci on ci.id_ciudad = cl.id_ciudad
       left join lateral (select v_cargo, id_tipo_contrato, val_salario, v_primer_nombre, v_segundo_nombre, v_primer_apellido, v_segundo_apellido from "Creditos"."TBL_CLIENTES_PORTAL" where v_identificacion = c.v_identificacion_cliente limit 1) cp on true
       left join lateral (select * from "Creditos"."TBL_EMPLEADOS_EMPRESA" x
         where x.id_empleado_empresa = c.id_empleado_empresa or (c.id_empleado_empresa is null and x.v_identificacion = c.v_identificacion_cliente and x.id_empresa = c.id_empresa)
         limit 1) emp on true
       left join "Creditos"."TBL_TIPO_CONTRATO" tc on tc.id_tipo_contrato = coalesce(emp.id_tipo_contrato, cp.id_tipo_contrato)
       left join "Creditos"."TBL_BANCOS" b on b.id_banco = emp.id_banco
       left join "Creditos"."TBL_TIPO_CUENTAS" tcu on tcu.id_tipo_cuenta = emp.id_tipo_cuenta
       where c.id_credito = $1`, [creditoId]),
        getConfigPlataforma()
    ]);
    if (!r.rowCount)
        throw new SecurityError('Credito no encontrado', 404);
    const c = r.rows[0];
    const [dia, mes, anio] = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric' })
        .format(hoy).split('/');
    const conValor = (v, f) => (v === null || v === undefined || v === '' ? '' : f(v));
    return {
        'originadora.razon_social': texto(config.razonSocial || config.nombreComercial),
        'originadora.nit': texto(config.nit),
        'originadora.nombre_comercial': texto(config.nombreComercial),
        'originadora.correo': texto(config.correoSoporte),
        'originadora.telefono': texto(config.telefono),
        'originadora.sitio_web': texto(config.urlPortal).replace(/^https?:\/\//, '').replace(/\/$/, ''),
        'credito.consecutivo': texto(c.consecutivo),
        'credito.monto': pesos(c.val_monto_solicitado),
        'credito.monto_letras': conValor(c.val_monto_solicitado, (v) => pesosEnLetras(Number(v))),
        'credito.plazo': texto(c.num_plazo),
        'credito.tasa': conValor(c.val_tasa, (v) => `${Number(v).toLocaleString('es-CO', { maximumFractionDigits: 5 })}% mensual`),
        'credito.cuota': pesos(c.val_cuota_estimada),
        'credito.cuota_letras': conValor(c.val_cuota_estimada, (v) => pesosEnLetras(Number(v))),
        'credito.fecha': texto(c.fecha),
        'credito.fecha_primera_cuota': texto(c.primera_cuota),
        'credito.fecha_vencimiento': texto(c.ultima_cuota),
        'credito.fianza': texto(c.fianza_nombre),
        'credito.fianza_porcentaje': conValor(c.fianza_porcentaje, (v) => `${Number(v).toLocaleString('es-CO', { maximumFractionDigits: 4 })}%`),
        'credito.fianza_porcentaje_numero': conValor(c.fianza_porcentaje, (v) => Number(v).toLocaleString('es-CO', { maximumFractionDigits: 4 })),
        'cliente.nombre_completo': texto(c.v_nombre_cliente),
        'cliente.identificacion': texto(c.v_identificacion_cliente),
        'cliente.correo': texto(c.v_correo_cliente),
        'cliente.telefono': texto(c.v_telefono_cliente),
        'cliente.nombres': texto(c.cliente_nombres),
        'cliente.primer_apellido': texto(c.cliente_apellido1),
        'cliente.segundo_apellido': texto(c.cliente_apellido2),
        'cliente.salario': conValor(c.cliente_salario, (v) => Number(v).toLocaleString('es-CO', { maximumFractionDigits: 0 })),
        'cliente.direccion': texto(c.cliente_direccion),
        'cliente.ciudad': texto(c.cliente_ciudad),
        'cliente.cargo': texto(c.cliente_cargo),
        'cliente.tipo_contrato': texto(c.cliente_tipo_contrato),
        'cliente.banco': texto(c.cliente_banco),
        'cliente.tipo_cuenta': texto(c.cliente_tipo_cuenta),
        'cliente.numero_cuenta': texto(c.cliente_cuenta),
        'cliente.cuenta_ahorros': /ahorro/i.test(texto(c.cliente_tipo_cuenta)) ? 'SI' : '',
        'cliente.cuenta_corriente': /corriente/i.test(texto(c.cliente_tipo_cuenta)) ? 'SI' : '',
        'empresa.razon_social': texto(c.empresa),
        'empresa.nit': texto(c.empresa_nit),
        'empresa.direccion': texto(c.empresa_direccion),
        'empresa.representante_legal': texto(c.empresa_representante),
        'libranzera.razon_social': texto(c.libranzera),
        'producto.nombre': texto(c.producto),
        'fecha.hoy': `${dia}/${mes}/${anio}`,
        'fecha.dia': dia,
        'fecha.mes': MESES[Number(mes) - 1],
        'fecha.anio': anio,
        'fecha.mes_numero': mes,
        'fijo.x': 'X'
    };
}
