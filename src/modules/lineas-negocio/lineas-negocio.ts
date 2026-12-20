import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { pool } from '../../lib/db.js';
import type { JwtUserPayload } from '../../types/auth.js';

/**
 * Business lines (P&S, MTB…). A credit belongs to the line of its product; a user with assigned lines only
 * sees credits of those lines. A user with no lines assigned sees everything (admins, current staff).
 */

let listo: Promise<void> | null = null;
export function ensureLineasNegocio() {
  listo ??= (async () => {
    await pool.query(`
      create table if not exists "Creditos"."TBL_LINEAS_NEGOCIO" (
        id_linea_negocio serial primary key,
        v_nombre varchar(80) not null unique,
        activo boolean not null default true,
        fec_creacion timestamp without time zone not null default now()
      );
      insert into "Creditos"."TBL_LINEAS_NEGOCIO" (v_nombre) values ('P&S') on conflict (v_nombre) do nothing;
      alter table "Creditos"."TBL_PRODUCTOS_CREDITO" add column if not exists id_linea_negocio integer references "Creditos"."TBL_LINEAS_NEGOCIO"(id_linea_negocio);
      alter table "Creditos"."TBL_INVERSIONISTAS" add column if not exists id_linea_negocio integer references "Creditos"."TBL_LINEAS_NEGOCIO"(id_linea_negocio);
      create table if not exists "Creditos"."TBL_USUARIO_LINEAS_NEGOCIO" (
        id_usuario integer not null references "Creditos"."TBL_USUARIOS"(id_usuario) on delete cascade,
        id_linea_negocio integer not null references "Creditos"."TBL_LINEAS_NEGOCIO"(id_linea_negocio) on delete cascade,
        primary key (id_usuario, id_linea_negocio)
      );`);
    // Existing and future products and investors without a line belong to the main line (P&S).
    const principal = Number((await pool.query<{ id: number }>(`select id_linea_negocio as id from "Creditos"."TBL_LINEAS_NEGOCIO" where v_nombre = 'P&S'`)).rows[0].id);
    for (const tabla of ['TBL_PRODUCTOS_CREDITO', 'TBL_INVERSIONISTAS']) {
      await pool.query(`alter table "Creditos"."${tabla}" alter column id_linea_negocio set default ${principal}`);
      await pool.query(`update "Creditos"."${tabla}" set id_linea_negocio = $1 where id_linea_negocio is null`, [principal]);
    }
  })().catch((error) => { listo = null; throw error; });
  return listo;
}

export async function listLineasNegocio() {
  await ensureLineasNegocio();
  const r = await pool.query<{ id: number; nombre: string }>(
    'select id_linea_negocio as id, v_nombre as nombre from "Creditos"."TBL_LINEAS_NEGOCIO" where activo order by id_linea_negocio');
  return r.rows;
}

/** Lines assigned to the user; empty = none assigned, so the user sees every line. */
export async function getLineasUsuario(usuarioId: number) {
  await ensureLineasNegocio();
  const r = await pool.query<{ id: number }>('select id_linea_negocio as id from "Creditos"."TBL_USUARIO_LINEAS_NEGOCIO" where id_usuario = $1', [usuarioId]);
  return r.rows.map((x) => x.id);
}

/** Line ids the user is limited to, or null when the user sees every line (none assigned, or all of them). */
export async function lineasDeUsuario(usuarioId: number): Promise<number[] | null> {
  if (!Number.isInteger(usuarioId) || usuarioId <= 0) return null;
  const propias = await getLineasUsuario(usuarioId);
  if (!propias.length || (await listLineasNegocio()).every((l) => propias.includes(l.id))) return null;
  return propias;
}

/** The main line (P&S): what applies when a request does not name one. */
export async function lineaPrincipal() {
  await ensureLineasNegocio();
  return (await pool.query<{ id: number }>(`select id_linea_negocio as id from "Creditos"."TBL_LINEAS_NEGOCIO" where v_nombre = 'P&S'`)).rows[0].id;
}

export async function replaceLineasUsuario(usuarioId: number, lineaIds: number[]) {
  await ensureLineasNegocio();
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('delete from "Creditos"."TBL_USUARIO_LINEAS_NEGOCIO" where id_usuario = $1', [usuarioId]);
    if (lineaIds.length) {
      await client.query(
        'insert into "Creditos"."TBL_USUARIO_LINEAS_NEGOCIO" (id_usuario, id_linea_negocio) select $1, unnest($2::int[]) on conflict do nothing',
        [usuarioId, [...new Set(lineaIds)]]);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
  return { updated: true };
}

/** SQL condition "credit alias `c` is in the user's lines" (true when the user sees everything). */
export function condicionLinea(lineas: number[] | null, params: unknown[], aliasCredito = 'c') {
  if (!lineas) return 'true';
  params.push(lineas);
  return `exists (select 1 from "Creditos"."TBL_PRODUCTOS_CREDITO" pl where pl.id_producto_credito = ${aliasCredito}.id_producto_credito and pl.id_linea_negocio = any($${params.length}::int[]))`;
}

const idsSql = (lineas: number[]) => lineas.filter((x) => Number.isInteger(x) && x > 0).join(',');

/**
 * SQL condition "the credit in column `columnaCredito` belongs to the lines" (true = no restriction, false = no line).
 * Ids are integers from the DB or validated input, so they are inlined; reports reuse it in queries with their own params.
 */
export function enLineaSql(lineas: number[] | null, columnaCredito: string) {
  if (!lineas) return 'true';
  if (!idsSql(lineas)) return 'false';
  return `${columnaCredito} in (select cx.id_credito from "Creditos"."TBL_CREDITOS" cx inner join "Creditos"."TBL_PRODUCTOS_CREDITO" px on px.id_producto_credito = cx.id_producto_credito where px.id_linea_negocio in (${idsSql(lineas)}))`;
}

/** Same as enLineaSql for a column holding an investor id. */
export function inversionistaEnLineaSql(lineas: number[] | null, columnaInversionista: string) {
  if (!lineas) return 'true';
  if (!idsSql(lineas)) return 'false';
  return `${columnaInversionista} in (select ix.id_inversionista from "Creditos"."TBL_INVERSIONISTAS" ix where ix.id_linea_negocio in (${idsSql(lineas)}))`;
}

/** Restricted users always get their own lines; a requested line narrows it further (unrestricted users may pick any). */
export function lineasEfectivas(propias: number[] | null, pedida?: number | null) {
  if (!pedida) return propias;
  return propias ? propias.filter((x) => x === pedida) : [pedida];
}

/** Sub-resources reachable by id, and how to find their credit. Table/column names are fixed here, never from the request. */
const RECURSOS: Record<string, { tabla: string; id: string }> = {
  credito: { tabla: 'TBL_CREDITOS', id: 'id_credito' },
  liquidacion: { tabla: 'TBL_CREDITO_LIQUIDACIONES_FINALES', id: 'id_credito_liquidacion_final' },
  desembolso: { tabla: 'TBL_CREDITO_DESEMBOLSOS', id: 'id_credito_desembolso' },
  pago: { tabla: 'TBL_CREDITO_PAGOS', id: 'id_credito_pago' },
  etapa: { tabla: 'TBL_CREDITO_ETAPAS', id: 'id_credito_etapa' },
  documento: { tabla: 'TBL_CREDITO_DOCUMENTOS', id: 'id_credito_documento' },
  aprobacionEmpresa: { tabla: 'TBL_CREDITO_APROBACION_EMPRESA', id: 'id_aprobacion_empresa' },
  visacion: { tabla: 'TBL_CREDITO_VISACIONES', id: 'id_credito_visacion' },
  documentoAdicional: { tabla: 'TBL_CREDITO_DOCUMENTOS_ADICIONALES', id: 'id_documento_adicional' },
  soporteCliente: { tabla: 'TBL_CREDITO_SOPORTES_CLIENTE', id: 'id_soporte' },
  firma: { tabla: 'TBL_CREDITO_FIRMAS', id: 'id_credito_firma' }
};
export type Recurso = keyof typeof RECURSOS;

/** True when the record exists and its credit belongs to one of the lines. Missing records return true (the route answers 404). */
export async function recursoEnLineas(recurso: Recurso, id: number, lineas: number[]) {
  const { tabla, id: columna } = RECURSOS[recurso];
  const r = await pool.query<{ ok: boolean }>(
    `select coalesce(p.id_linea_negocio = any($2::int[]), false) as ok
     from "Creditos"."${tabla}" x
     inner join "Creditos"."TBL_CREDITOS" c on c.id_credito = x.id_credito
     left join "Creditos"."TBL_PRODUCTOS_CREDITO" p on p.id_producto_credito = c.id_producto_credito
     where x.${columna} = $1`, [id, lineas]);
  return r.rowCount ? r.rows[0].ok : true;
}

export async function productoEnLineas(productoId: number, lineas: number[]) {
  const r = await pool.query('select 1 from "Creditos"."TBL_PRODUCTOS_CREDITO" where id_producto_credito = $1 and id_linea_negocio = any($2::int[])', [productoId, lineas]);
  return Boolean(r.rowCount);
}

const entero = (v: unknown) => (typeof v === 'number' || typeof v === 'string') && /^\d+$/.test(String(v)) ? Number(v) : null;

/**
 * Adds a line check after authentication to every route of the plugin. `porSegmento` maps the path segment
 * before `:id` (relative to the plugin prefix, '' for routes starting with '/:id') to the resource it names.
 * Routes with `:creditoId`, or a body with `creditoId` / `idProductoCredito`, are checked too.
 * Out-of-line records answer 404, as if they did not exist.
 */
export function protegerPorLinea(app: FastifyInstance, porSegmento: Record<string, Recurso>) {
  app.addHook('onRoute', (route: RouteOptions) => {
    const relativa = route.url.slice(((route as RouteOptions & { prefix?: string }).prefix ?? '').length);
    const segmento = relativa.match(/^\/?(.*?)\/?:id(?:\/|$)/)?.[1];
    const recurso = segmento !== undefined ? porSegmento[segmento] : undefined;
    const verificar = async (request: FastifyRequest, reply: FastifyReply) => {
      const user = request.user as JwtUserPayload | undefined;
      if (!user) return;
      const lineas = await lineasDeUsuario(Number(user.sub));
      if (!lineas) return;
      const params = (request.params ?? {}) as Record<string, unknown>;
      const body = (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>;
      const chequeos: Array<Promise<boolean>> = [];
      const idRecurso = recurso ? entero(params.id) : null;
      if (recurso && idRecurso) chequeos.push(recursoEnLineas(recurso, idRecurso, lineas));
      for (const v of [params.creditoId, body.creditoId]) { const id = entero(v); if (id) chequeos.push(recursoEnLineas('credito', id, lineas)); }
      const producto = entero(body.idProductoCredito);
      if (producto) chequeos.push(productoEnLineas(producto, lineas));
      if ((await Promise.all(chequeos)).some((ok) => !ok)) return reply.code(404).send({ message: 'Registro no encontrado' });
    };
    const previos = route.preHandler ? (Array.isArray(route.preHandler) ? route.preHandler : [route.preHandler]) : [];
    route.preHandler = [...previos, verificar];
  });
}

/** Lines of the authenticated user (null = all), for list endpoints. */
export const lineasDeRequest = (request: FastifyRequest) => lineasDeUsuario(Number((request.user as JwtUserPayload | undefined)?.sub));

/** preHandler: 403 to users limited to some lines (operations that cover every line, e.g. the monthly close). */
export function soloTodasLasLineas(mensaje: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (await lineasDeRequest(request)) return reply.code(403).send({ message: mensaje });
  };
}
