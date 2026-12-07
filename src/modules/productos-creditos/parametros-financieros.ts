// Panel and CRUD of financial parameters (minimum wage, VAT…). All rules live here; the admin only renders.
import type { ClientLike } from '../../lib/db.js';
import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { ensureParametrosFinancierosTable } from './productos-creditos.service.js';

// shortcut: aliases and uses are fixed here; move them to a table if users need to add new calculated parameters.
const CANONICO: Record<string, string> = { SMMLV: 'SMLMV', SMLV: 'SMLMV', IVA19: 'IVA' };
/** Codes the credit calculation reads (creditos.service getParametroFinanciero) and what for. */
const USO: Record<string, string> = { SMLMV: 'Cargos con fórmula sobre el salario mínimo', IVA: 'Cargos que aplican IVA' };
const DIAS_AVISO = 30;

export type Unidad = 'VALOR' | 'PORCENTAJE';
export type Registro = { id: number; codigo: string; nombre: string; valor: number; unidad: Unidad; vigenciaDesde: string; vigenciaHasta: string | null; activo: boolean };
type Tono = 'success' | 'warning' | 'danger' | 'neutral' | 'info';
export type EstadoVigencia = 'VIGENTE' | 'POR_VENCER' | 'FUTURA' | 'VENCIDA' | 'SOLAPADA' | 'DUPLICADA' | 'INACTIVA';
export type VigenciaInput = { codigo: string; nombre: string; valor: number; unidad: Unidad; vigenciaDesde: string; vigenciaHasta?: string | null; activo?: boolean };

const ETIQUETA: Record<EstadoVigencia, [string, Tono]> = {
  VIGENTE: ['Vigente', 'success'], POR_VENCER: ['Por vencer', 'warning'], FUTURA: ['Programada', 'info'], VENCIDA: ['Vencida', 'neutral'],
  SOLAPADA: ['Se cruza con otra', 'danger'], DUPLICADA: ['Duplicado', 'warning'], INACTIVA: ['Inactiva', 'neutral']
};

const canonico = (codigo: string) => CANONICO[codigo] ?? codigo;
const fin = (r: Pick<Registro, 'vigenciaHasta'>) => r.vigenciaHasta ?? '9999-12-31';
const seCruzan = (a: Pick<Registro, 'vigenciaDesde' | 'vigenciaHasta'>, b: Pick<Registro, 'vigenciaDesde' | 'vigenciaHasta'>) => a.vigenciaDesde <= fin(b) && b.vigenciaDesde <= fin(a);
const sumarDias = (iso: string, dias: number) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + dias); return d.toISOString().slice(0, 10); };
const diasEntre = (desde: string, hasta: string) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 864e5);
const fecha = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const valorTexto = (valor: number, unidad: Unidad) => unidad === 'PORCENTAJE'
  ? `${valor.toLocaleString('es-CO', { maximumFractionDigits: 4 })} %`
  : `$ ${valor.toLocaleString('es-CO', { maximumFractionDigits: 2 })}`;
const vigenciaTexto = (r: Registro) => `${fecha(r.vigenciaDesde)} → ${r.vigenciaHasta ? fecha(r.vigenciaHasta) : 'sin fecha de fin'}`;

/** Same rule the calculation uses: active, same code, covers the date, latest start wins. */
export function valorEn(rows: Registro[], codigo: string, dia: string) {
  return rows.filter((r) => r.activo && r.codigo === codigo && r.vigenciaDesde <= dia && fin(r) >= dia)
    .sort((a, b) => b.vigenciaDesde.localeCompare(a.vigenciaDesde))[0] ?? null;
}

function estadoDe(r: Registro, rows: Registro[], hoy: string): EstadoVigencia {
  if (!r.activo) return 'INACTIVA';
  if (canonico(r.codigo) !== r.codigo) return 'DUPLICADA';
  if (rows.some((o) => o.id !== r.id && o.activo && o.codigo === r.codigo && o.vigenciaDesde > r.vigenciaDesde && seCruzan(o, r))) return 'SOLAPADA';
  if (r.vigenciaDesde > hoy) return 'FUTURA';
  if (fin(r) < hoy) return 'VENCIDA';
  if (valorEn(rows, r.codigo, hoy)?.id !== r.id) return 'SOLAPADA'; // covers today but another record wins
  if (r.vigenciaHasta && diasEntre(hoy, r.vigenciaHasta) <= DIAS_AVISO) {
    const siguiente = sumarDias(r.vigenciaHasta, 1);
    const tieneSucesora = rows.some((o) => o.activo && o.codigo === r.codigo && o.vigenciaDesde > r.vigenciaDesde && o.vigenciaDesde <= siguiente && fin(o) >= siguiente);
    if (!tieneSucesora) return 'POR_VENCER';
  }
  return 'VIGENTE';
}

export type Filtro = 'todos' | 'por_vencer' | 'conflictos';

export function armarPanel(rows: Registro[], hoy: string, filtro: Filtro = 'todos', search = '') {
  const codigos = [...new Set(rows.map((r) => canonico(r.codigo)))].sort((a, b) => Number(!USO[a]) - Number(!USO[b]) || a.localeCompare(b));
  const grupos = codigos.map((codigo) => {
    const propios = rows.filter((r) => canonico(r.codigo) === codigo)
      .sort((a, b) => Number(a.codigo !== codigo) - Number(b.codigo !== codigo) || b.vigenciaDesde.localeCompare(a.vigenciaDesde) || b.id - a.id);
    const vigente = valorEn(rows, codigo, hoy);
    const base = vigente ?? propios[0];
    const vigencias = propios.map((r) => {
      const estado = estadoDe(r, rows, hoy);
      const [etiqueta, tono] = ETIQUETA[estado];
      return { ...r, valorTexto: valorTexto(r.valor, r.unidad), vigenciaTexto: vigenciaTexto(r), estado, etiqueta, tono, seUsaHoy: r.id === vigente?.id };
    });
    const alertas: { tono: Tono; texto: string }[] = [];
    const duplicados = vigencias.filter((v) => v.estado === 'DUPLICADA');
    if (duplicados.length) alertas.push({ tono: 'warning', texto: `Hay ${duplicados.length} registro(s) con otro código (${[...new Set(duplicados.map((d) => d.codigo))].join(', ')}). Ningún cálculo los lee: unifícalos.` });
    for (const v of vigencias.filter((x) => x.estado === 'SOLAPADA')) alertas.push({ tono: 'danger', texto: `La vigencia ${v.vigenciaTexto} (${v.valorTexto}) se cruza con una posterior y no tiene cierre. Ajusta su fecha de fin.` });
    let proximoCambio: { fecha: string; dias: number; texto: string } | null = null;
    if (vigente?.vigenciaHasta && vigencias.find((v) => v.id === vigente.id)?.estado === 'POR_VENCER') {
      const despues = valorEn(rows, codigo, sumarDias(vigente.vigenciaHasta, 1));
      const dia = sumarDias(vigente.vigenciaHasta, 1);
      proximoCambio = { fecha: dia, dias: diasEntre(hoy, vigente.vigenciaHasta),
        texto: despues ? `Desde el ${fecha(dia)} los cálculos vuelven a tomar ${valorTexto(despues.valor, despues.unidad)}.` : `Desde el ${fecha(dia)} no habrá valor vigente.` };
      alertas.push({ tono: 'warning', texto: `Vence el ${fecha(vigente.vigenciaHasta)} y no hay una vigencia siguiente. ${proximoCambio.texto}` });
    }
    if (!vigente && USO[codigo]) alertas.push({ tono: 'danger', texto: 'No hay valor vigente hoy: los cálculos que lo usan quedan en cero.' });
    const conflicto = vigencias.some((v) => v.estado === 'SOLAPADA' || v.estado === 'DUPLICADA');
    const estado = conflicto ? 'CONFLICTO' : !vigente ? 'SIN_VIGENTE' : proximoCambio ? 'POR_VENCER' : 'VIGENTE';
    return {
      codigo, nombre: base.nombre, unidad: base.unidad, usadoPor: USO[codigo] ?? null, usadoPorTexto: USO[codigo] ?? 'Ningún cálculo lo usa',
      vigente: vigente ? { id: vigente.id, valorTexto: valorTexto(vigente.valor, vigente.unidad), vigenciaTexto: vigenciaTexto(vigente) } : null,
      estado, etiqueta: { CONFLICTO: 'Revisar', SIN_VIGENTE: 'Sin valor vigente', POR_VENCER: 'Por vencer', VIGENTE: 'Vigente' }[estado],
      tono: ({ CONFLICTO: 'danger', SIN_VIGENTE: 'danger', POR_VENCER: 'warning', VIGENTE: 'success' } as const)[estado],
      puedeUnificar: duplicados.some((d) => d.activo), proximoCambio, alertas, vigencias
    };
  });
  const q = search.trim().toLowerCase();
  const visibles = grupos.filter((g) =>
    (filtro === 'todos' || (filtro === 'por_vencer' ? Boolean(g.proximoCambio) : g.estado === 'CONFLICTO' || g.estado === 'SIN_VIGENTE'))
    && (!q || g.vigencias.some((v) => v.codigo.toLowerCase().includes(q) || v.nombre.toLowerCase().includes(q))));
  const conProblema = grupos.filter((g) => g.alertas.length);
  return {
    hoy,
    conteos: { todos: grupos.length, por_vencer: grupos.filter((g) => g.proximoCambio).length, conflictos: grupos.filter((g) => g.estado === 'CONFLICTO' || g.estado === 'SIN_VIGENTE').length },
    aviso: conProblema.length ? { titulo: `${conProblema.length} parámetro(s) necesitan revisión`, detalle: conProblema.map((g) => `${g.nombre} (${g.codigo})`).join(', ') } : null,
    tarjetas: grupos.filter((g) => g.usadoPor).map((g) => ({ codigo: g.codigo, nombre: g.nombre, valorTexto: g.vigente?.valorTexto ?? 'Sin valor', vigenciaTexto: g.vigente?.vigenciaTexto ?? 'Los cálculos quedan en cero', etiqueta: g.etiqueta, tono: g.tono })),
    proximoCambio: grupos.filter((g) => g.proximoCambio).sort((a, b) => a.proximoCambio!.dias - b.proximoCambio!.dias)
      .map((g) => ({ titulo: `${g.nombre}: falta la siguiente vigencia`, etiqueta: `Vence en ${g.proximoCambio!.dias} día(s)`, texto: g.proximoCambio!.texto }))[0] ?? null,
    grupos: visibles
  };
}

/** Checks a create/update and says what will happen; `cierres` are the previous periods it closes. */
export function evaluarVigencia(rows: Registro[], input: VigenciaInput, hoy: string, id?: number) {
  const codigo = input.codigo.trim().toUpperCase();
  const errores: string[] = [];
  const mensajes: { tono: Tono; texto: string }[] = [];
  const cierres: { id: number; vigenciaHasta: string }[] = [];
  const actual = id ? rows.find((r) => r.id === id) : undefined;
  if (id && !actual) throw new SecurityError('Parámetro financiero no encontrado', 404);
  if (!/^[A-Z0-9_]{2,40}$/.test(codigo)) errores.push('El código debe tener de 2 a 40 letras, números o guion bajo, sin espacios.');
  if (CANONICO[codigo] && actual?.codigo !== codigo) errores.push(`Usa el código ${CANONICO[codigo]}: ${codigo} es un duplicado que ningún cálculo lee.`);
  if (actual && actual.codigo !== codigo) errores.push('El código no se puede cambiar; crea un parámetro nuevo.');
  if (!input.nombre.trim()) errores.push('El nombre es obligatorio.');
  if (!Number.isFinite(input.valor) || input.valor < 0) errores.push('El valor debe ser un número mayor o igual a cero.');
  if (input.unidad === 'PORCENTAJE' && input.valor > 100) errores.push('Un porcentaje no puede ser mayor a 100.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.vigenciaDesde)) errores.push('La fecha de inicio es obligatoria.');
  const hasta = input.vigenciaHasta || null;
  if (hasta && hasta < input.vigenciaDesde) errores.push('La fecha de fin no puede ser anterior a la de inicio.');
  const activo = input.activo ?? actual?.activo ?? true;
  const nueva: Registro = { id: id ?? 0, codigo, nombre: input.nombre.trim(), valor: input.valor, unidad: input.unidad, vigenciaDesde: input.vigenciaDesde, vigenciaHasta: hasta, activo };

  if (!errores.length && activo) {
    for (const r of rows.filter((o) => o.id !== id && o.activo && o.codigo === codigo && seCruzan(o, nueva))) {
      // The open/longer previous period is closed the day before; anything else is a real clash the user must fix.
      if (r.vigenciaDesde < nueva.vigenciaDesde && fin(r) <= fin(nueva)) {
        const cierre = sumarDias(nueva.vigenciaDesde, -1);
        cierres.push({ id: r.id, vigenciaHasta: cierre });
        mensajes.push({ tono: 'success', texto: `La vigencia ${vigenciaTexto(r)} (${valorTexto(r.valor, r.unidad)}) se cerrará el ${fecha(cierre)}. No se cruzan fechas.` });
      } else {
        errores.push(`Se cruza con la vigencia ${vigenciaTexto(r)} (${valorTexto(r.valor, r.unidad)}). Ajusta las fechas de una de las dos.`);
      }
    }
  }
  const usado = USO[codigo];
  const vigenteHoy = valorEn(rows, codigo, hoy);
  if (actual && !activo && actual.activo && vigenteHoy?.id === id && usado) errores.push('Es el valor que usan hoy los cálculos: registra otra vigencia antes de desactivarlo.');
  if (!errores.length) {
    if (!activo) mensajes.push({ tono: 'neutral', texto: 'Quedará inactiva: ningún cálculo la tomará.' });
    else if (nueva.vigenciaDesde <= hoy && fin(nueva) >= hoy) mensajes.push({ tono: 'info', texto: `Desde hoy los cálculos tomarán ${valorTexto(nueva.valor, nueva.unidad)}.` });
    else if (nueva.vigenciaDesde > hoy) mensajes.push({ tono: 'info', texto: `Aplica a liquidaciones desde el ${fecha(nueva.vigenciaDesde)}. Los créditos ya desembolsados no cambian.` });
    else mensajes.push({ tono: 'neutral', texto: 'Es una vigencia pasada: solo queda como historial.' });
    mensajes.push(usado ? { tono: 'info', texto: `Lo usan: ${usado.toLowerCase()}.` } : { tono: 'warning', texto: 'Ningún cálculo usa este código hoy.' });
  }
  return { valido: !errores.length, errores, mensajes, cierres, registro: nueva };
}

type Fila = { id_parametro_financiero: number; codigo: string; nombre: string; valor: string; unidad: string; vigencia_desde: string; vigencia_hasta: string | null; activo: boolean };
const leer = async (client: ClientLike, lock = false) => {
  const r = await client.query<Fila & { hoy: string }>(
    `select id_parametro_financiero, codigo, nombre, valor, unidad, to_char(vigencia_desde, 'YYYY-MM-DD') vigencia_desde,
       to_char(vigencia_hasta, 'YYYY-MM-DD') vigencia_hasta, activo, to_char((now() at time zone 'America/Bogota')::date, 'YYYY-MM-DD') hoy
     from "Creditos"."TBL_PARAMETROS_FINANCIEROS" order by id_parametro_financiero ${lock ? 'for update' : ''}`);
  const hoy = r.rows[0]?.hoy ?? (await client.query<{ hoy: string }>(`select to_char((now() at time zone 'America/Bogota')::date, 'YYYY-MM-DD') hoy`)).rows[0].hoy;
  const rows: Registro[] = r.rows.map((f) => ({ id: f.id_parametro_financiero, codigo: f.codigo, nombre: f.nombre, valor: Number(f.valor),
    unidad: f.unidad === 'PORCENTAJE' ? 'PORCENTAJE' : 'VALOR', vigenciaDesde: f.vigencia_desde, vigenciaHasta: f.vigencia_hasta, activo: f.activo }));
  return { rows, hoy };
};

async function enTransaccion<T>(fn: (client: ClientLike) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await ensureParametrosFinancierosTable(client);
    const out = await fn(client);
    await client.query('commit');
    return out;
  } catch (e) { await client.query('rollback'); throw e; } finally { client.release(); }
}

export async function panelParametros(filtro: Filtro, search?: string) {
  const client = await pool.connect();
  try { await ensureParametrosFinancierosTable(client); const { rows, hoy } = await leer(client); return armarPanel(rows, hoy, filtro, search); } finally { client.release(); }
}

export async function vistaPreviaVigencia(input: VigenciaInput, id?: number) {
  const client = await pool.connect();
  try { const { rows, hoy } = await leer(client); const { valido, errores, mensajes } = evaluarVigencia(rows, input, hoy, id); return { valido, errores, mensajes }; } finally { client.release(); }
}

export async function guardarVigencia(input: VigenciaInput, id?: number) {
  return enTransaccion(async (client) => {
    await client.query('lock table "Creditos"."TBL_PARAMETROS_FINANCIEROS" in share row exclusive mode'); // two saves can't both pass the overlap check
    const { rows, hoy } = await leer(client);
    const r = evaluarVigencia(rows, input, hoy, id);
    if (!r.valido) throw new SecurityError(r.errores.join(' '), 409);
    for (const c of r.cierres) await client.query('update "Creditos"."TBL_PARAMETROS_FINANCIEROS" set vigencia_hasta = $2 where id_parametro_financiero = $1', [c.id, c.vigenciaHasta]);
    const v = r.registro;
    const values = [v.codigo, v.nombre, v.valor, v.unidad, v.vigenciaDesde, v.vigenciaHasta, v.activo];
    const res = id
      ? await client.query<{ id: number }>(`update "Creditos"."TBL_PARAMETROS_FINANCIEROS" set codigo=$1, nombre=$2, valor=$3, unidad=$4, vigencia_desde=$5, vigencia_hasta=$6, activo=$7
          where id_parametro_financiero = $8 returning id_parametro_financiero id`, [...values, id])
      : await client.query<{ id: number }>(`insert into "Creditos"."TBL_PARAMETROS_FINANCIEROS" (codigo, nombre, valor, unidad, vigencia_desde, vigencia_hasta, activo)
          values ($1,$2,$3,$4,$5,$6,$7) returning id_parametro_financiero id`, values);
    return { id: res.rows[0].id, mensajes: r.mensajes };
  });
}

export async function eliminarVigencia(id: number) {
  return enTransaccion(async (client) => {
    const { rows, hoy } = await leer(client, true);
    const r = rows.find((x) => x.id === id);
    if (!r) throw new SecurityError('Parámetro financiero no encontrado', 404);
    if (USO[r.codigo] && valorEn(rows, r.codigo, hoy)?.id === id) throw new SecurityError('Es el valor que usan hoy los cálculos: registra otra vigencia antes de eliminarlo.', 409);
    await client.query('delete from "Creditos"."TBL_PARAMETROS_FINANCIEROS" where id_parametro_financiero = $1', [id]);
    return { ok: true };
  });
}

/** Deactivates (does not delete) the records saved under an alias of `codigo`. */
export async function unificarParametro(codigo: string) {
  const alias = Object.keys(CANONICO).filter((k) => CANONICO[k] === codigo.toUpperCase());
  if (!alias.length) throw new SecurityError('Ese parámetro no tiene duplicados conocidos', 400);
  return enTransaccion(async (client) => {
    const res = await client.query('update "Creditos"."TBL_PARAMETROS_FINANCIEROS" set activo = false where codigo = any($1) and activo', [alias]);
    return { desactivados: res.rowCount ?? 0 };
  });
}
