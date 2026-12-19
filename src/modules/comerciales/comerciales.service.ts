import type { ClientLike } from '../../lib/db.js';
import { pool } from '../../lib/db.js';
import { SecurityError } from '../security/security.service.js';
import { ensureUsuariosVendedor } from './usuarios-vendedor.js';

interface CatalogRow {
  id: number;
  nombre: string;
}

interface TextCatalogRow {
  id: string;
  nombre: string;
}

export interface CreateLibranzeraInput {
  nit: string;
  razonSocial: string;
  domicilio?: string | null;
  sitioWeb?: string | null;
  correo?: string | null;
  telefono?: string | null;
  telefonoCallcenter?: string | null;
  camaraNumero?: string | null;
  camaraLibro?: string | null;
  camaraIdCiudad?: number | null;
  fechaConstitucion?: string | null;
  ciiu?: string | null;
  runeol?: string | null;
  representanteLegal?: ContactoLibranzeraInput | null;
  representanteCartera?: ContactoLibranzeraInput | null;
  idBanco?: number | null;
  idTipoCuenta?: number | null;
  numeroCuenta?: string | null;
  idEstado?: number | null;
}

export interface ContactoLibranzeraInput {
  idTipoIdentificacion?: number | null;
  identificacion?: string | null;
  nombre?: string | null;
  genero?: string | null;
  idCiudad?: number | null;
  telefono?: string | null;
  correo?: string | null;
}

export interface CreateComercialInput {
  idLibranzera?: number | null;
  idFinanciera?: number | null;
  identificacion: string;
  primerNombre: string;
  segundoNombre?: string | null;
  primerApellido: string;
  segundoApellido?: string | null;
  fechaNacimiento?: string | null;
  telefono: string;
  correo: string;
  codigoVendedor: string;
  idTipoIdentificacion: number;
  idRolVendedor?: number | null;
  idFormulaComercial?: number | null;
  tipoComision?: 'PORCENTAJE' | 'VALOR_FIJO' | null;
  valorComision?: number | null;
  domicilio?: string | null;
  idCiudad?: number | null;
  idBanco?: number | null;
  idTipoCuenta?: number | null;
  numeroCuenta?: string | null;
  idEstado?: number | null;
}

export type UpdateComercialInput = CreateComercialInput;

interface LibranzeraRow {
  id_libranzera: number;
  v_nit: string;
  v_razon_social: string;
  v_domicilio: string | null;
  v_sitio_web: string | null;
  v_correo: string | null;
  v_telefono: string | null;
  v_telefono_callcenter: string | null;
  camara_numero: string | null;
  camara_libro: string | null;
  camara_id_ciudad: number | null;
  camara_ciudad: string | null;
  fec_constitucion: string | null;
  v_ciiu: string | null;
  v_runeol: string | null;
  rl_nombre: string | null;
  rc_nombre: string | null;
  id_estado: number | null;
  estado: string | null;
  banco: string | null;
  tipo_cuenta: string | null;
  v_num_cuenta: string | null;
  vendedores: number;
}

interface ComercialRow {
  id_comercial: number;
  id_financiera: number | null;
  financiera: string;
  sigla_financiera: string | null;
  id_libranzera: number | null;
  libranzera: string;
  v_identificacion: string;
  v_nombre_completo: string;
  v_telefono: string;
  v_correo: string;
  v_codigo_vendedor: string;
  fec_nacimiento: string | null;
  tipo_identificacion: string;
  rol_vendedor: string | null;
  formula_comercial: string | null;
  tipo_comision: string | null;
  valor_comision: string | null;
  v_direccion: string | null;
  ciudad: string | null;
  banco: string | null;
  tipo_cuenta: string | null;
  v_num_cuenta: string | null;
  estado: string | null;
  usuario: string | null;
}

function normalizeText(value: string) {
  return value.trim();
}

function nullableText(value?: string | null) {
  const normalized = value?.trim();
  return normalized || null;
}

async function withClient<T>(runner: (client: ClientLike) => Promise<T>) {
  const client = await pool.connect();
  try {
    return await runner(client);
  } finally {
    client.release();
  }
}

async function getActiveStateId(client: ClientLike) {
  const result = await client.query<{ id_estado: number }>(
    'select id_estado from "Creditos"."TBL_ESTADOS" where lower(v_descripcion) = $1 limit 1',
    ['activo']
  );
  return result.rows[0]?.id_estado ?? null;
}

async function getInactiveStateId(client: ClientLike) {
  const result = await client.query<{ id_estado: number }>(
    `select id_estado from "Creditos"."TBL_ESTADOS"
     where lower(v_descripcion) in ('inactivo', 'inactiva')
     order by id_estado limit 1`
  );
  if (result.rows[0]?.id_estado) return result.rows[0].id_estado;
  const created = await client.query<{ id_estado: number }>(
    `insert into "Creditos"."TBL_ESTADOS" (v_descripcion)
     values ('Inactivo')
     returning id_estado`
  );
  return created.rows[0].id_estado;
}

async function prepararTablas(client: ClientLike) {
  await client.query(`
    create table if not exists "Creditos"."TBL_ROLES_VENDEDOR" (
      id_rol_vendedor serial primary key,
      des_rol_vendedor varchar(120) not null unique,
      id_estado integer null
    )
  `);
  await client.query(`
    create table if not exists "Creditos"."TBL_FORMULAS_COMERCIAL" (
      id_formula_comercial serial primary key,
      des_formula varchar(120) not null unique,
      id_estado integer null
    )
  `);
  await client.query(`
    insert into "Creditos"."TBL_FORMULAS_COMERCIAL" (des_formula)
    values ('Porcentaje'), ('Valor fijo')
    on conflict (des_formula) do nothing
  `);
  await client.query(`
    create table if not exists "Creditos"."TBL_ASESORES" (
      id_asesor serial primary key,
      id_libranzera integer not null references "Creditos"."TBL_LIBRANZERAS"(id_libranzera),
      v_identificacion varchar(40) not null,
      v_primer_nombre varchar(80) not null,
      v_seg_nombre varchar(80) null,
      v_primer_apell varchar(80) not null,
      v_seg_apell varchar(80) null,
      v_nombre_completo varchar(260) not null,
      fec_nacimiento date null,
      v_telefono varchar(60) not null,
      v_correo varchar(180) not null,
      v_codigo_vendedor varchar(60) not null,
      id_tip_identificacion integer not null references "Creditos"."TBL_TIP_IDENTIFICACIONES"(id_tip_identificacion),
      id_rol_vendedor integer null references "Creditos"."TBL_ROLES_VENDEDOR"(id_rol_vendedor),
      id_formula_comercial integer null references "Creditos"."TBL_FORMULAS_COMERCIAL"(id_formula_comercial),
      tipo_comision varchar(20) not null default 'PORCENTAJE',
      valor_comision numeric(18,4) not null default 0,
      v_direccion varchar(260) null,
      id_ciudad integer null references "Creditos"."TBL_CIUDADES"(id_ciudad),
      id_banco integer null references "Creditos"."TBL_BANCOS"(id_banco),
      id_tipo_cuenta integer null references "Creditos"."TBL_TIPO_CUENTAS"(id_tipo_cuenta),
      v_num_cuenta varchar(80) null,
      id_estado integer null references "Creditos"."TBL_ESTADOS"(id_estado),
      fec_creacion timestamp without time zone not null default now(),
      fec_actualizacion timestamp without time zone null
    )
  `);
  await client.query(`
    alter table "Creditos"."TBL_ASESORES"
      add column if not exists tipo_comision varchar(20) not null default 'PORCENTAJE',
      add column if not exists valor_comision numeric(18,4) not null default 0,
      add column if not exists id_financiera integer null references "Creditos"."TBL_FINANCIERA"(id_financiera)
  `);
  // Credits reference TBL_COMERCIALES: it is the only seller table. Sellers once saved in TBL_ASESORES are copied over.
  await client.query(`
    alter table "Creditos"."TBL_COMERCIALES"
      add column if not exists tipo_comision varchar(20) null,
      add column if not exists valor_comision numeric(18,4) null
  `);
  await client.query(`
    insert into "Creditos"."TBL_COMERCIALES" (
      id_financiera, id_libranzera, v_identificacion, v_primer_nombre, v_seg_nombre, v_primer_apell, v_seg_apell, v_nombre_completo, fec_nacimiento,
      v_telefono, v_correo, v_codigo_vendedor, id_tip_identificacion, id_rol_vendedor, id_formula_comercial, tipo_comision, valor_comision,
      v_direccion, id_ciudad, id_banco, id_tipo_cuenta, v_num_cuenta, id_estado, fec_creacion)
    select id_financiera, id_libranzera, v_identificacion, v_primer_nombre, v_seg_nombre, v_primer_apell, v_seg_apell, v_nombre_completo, fec_nacimiento,
      v_telefono, v_correo, v_codigo_vendedor, id_tip_identificacion, id_rol_vendedor, id_formula_comercial, tipo_comision, valor_comision,
      v_direccion, id_ciudad, id_banco, id_tipo_cuenta, v_num_cuenta, id_estado, fec_creacion
    from "Creditos"."TBL_ASESORES" a
    where not exists (select 1 from "Creditos"."TBL_COMERCIALES" c where c.v_identificacion = a.v_identificacion)
    on conflict do nothing
  `);
}

let listo: Promise<void> | null = null;
function ensureAsesoresTables(client: ClientLike) {
  listo ??= prepararTablas(client).then(ensureUsuariosVendedor).catch((err) => { listo = null; throw err; });
  return listo;
}

/** Same seller twice would break codes in the portal, which are looked up without the company. */
async function assertVendedorUnico(client: ClientLike, input: CreateComercialInput, exceptoId: number) {
  const r = await client.query(
    `select 1 from "Creditos"."TBL_COMERCIALES" where (v_identificacion = $1 or upper(v_codigo_vendedor) = upper($2)) and id_comercial <> $3 limit 1`,
    [normalizeText(input.identificacion), normalizeText(input.codigoVendedor), exceptoId]);
  if (r.rowCount) throw new SecurityError('Ya existe un vendedor con esa identificación o ese código', 409);
}

function fullName(input: CreateComercialInput) {
  return [input.primerNombre, input.segundoNombre, input.primerApellido, input.segundoApellido]
    .map((item) => item?.trim())
    .filter(Boolean)
    .join(' ');
}

function mapLibranzera(row: LibranzeraRow) {
  return {
    id: row.id_libranzera,
    nit: row.v_nit,
    razonSocial: row.v_razon_social,
    domicilio: row.v_domicilio,
    sitioWeb: row.v_sitio_web,
    correo: row.v_correo,
    telefono: row.v_telefono,
    telefonoCallcenter: row.v_telefono_callcenter,
    camaraNumero: row.camara_numero,
    camaraLibro: row.camara_libro,
    camaraIdCiudad: row.camara_id_ciudad,
    camaraCiudad: row.camara_ciudad,
    fechaConstitucion: row.fec_constitucion,
    ciiu: row.v_ciiu,
    runeol: row.v_runeol,
    representanteLegal: row.rl_nombre,
    representanteCartera: row.rc_nombre,
    banco: row.banco,
    tipoCuenta: row.tipo_cuenta,
    numeroCuenta: row.v_num_cuenta,
    estado: row.estado,
    vendedores: Number(row.vendedores ?? 0)
  };
}

function mapComercial(row: ComercialRow) {
  return {
    id: row.id_comercial,
    idFinanciera: row.id_financiera,
    financiera: row.financiera,
    siglaFinanciera: row.sigla_financiera,
    idLibranzera: row.id_libranzera,
    libranzera: row.libranzera,
    identificacion: row.v_identificacion,
    nombreCompleto: row.v_nombre_completo,
    telefono: row.v_telefono,
    correo: row.v_correo,
    codigoVendedor: row.v_codigo_vendedor,
    fechaNacimiento: row.fec_nacimiento,
    tipoIdentificacion: row.tipo_identificacion,
    rolVendedor: row.rol_vendedor,
    formulaComercial: row.formula_comercial,
    tipoComision: row.tipo_comision,
    valorComision: row.valor_comision ? Number(row.valor_comision) : null,
    domicilio: row.v_direccion,
    ciudad: row.ciudad,
    banco: row.banco,
    tipoCuenta: row.tipo_cuenta,
    numeroCuenta: row.v_num_cuenta,
    estado: row.estado,
    usuario: row.usuario
  };
}

const libranzeraSelect = `
  select l.*, est.v_descripcion as estado, c.v_nom_ciudad as camara_ciudad,
    b.des_banco as banco, tc.des_tipo_cuenta as tipo_cuenta, lc.v_num_cuenta,
    (select count(*)::int from "Creditos"."TBL_COMERCIALES" co where co.id_libranzera = l.id_libranzera) as vendedores
  from "Creditos"."TBL_LIBRANZERAS" l
  left join "Creditos"."TBL_ESTADOS" est on est.id_estado = l.id_estado
  left join "Creditos"."TBL_CIUDADES" c on c.id_ciudad = l.camara_id_ciudad
  left join lateral (
    select * from "Creditos"."TBL_LIBRANZERA_CUENTAS" cta
    where cta.id_libranzera = l.id_libranzera
    order by cta.es_principal desc, cta.id_libranzera_cuenta desc
    limit 1
  ) lc on true
  left join "Creditos"."TBL_BANCOS" b on b.id_banco = lc.id_banco
  left join "Creditos"."TBL_TIPO_CUENTAS" tc on tc.id_tipo_cuenta = lc.id_tipo_cuenta
`;

const comercialSelect = `
  select co.*,
    coalesce(fin.v_razon_social, l.v_razon_social, 'Sin asignar') as financiera,
    fin.v_sigla as sigla_financiera,
    coalesce(l.v_razon_social, fin.v_razon_social, 'Sin asignar') as libranzera,
    ti.v_sigla_identificacion as tipo_identificacion,
    rv.des_rol_vendedor as rol_vendedor, fc.des_formula as formula_comercial,
    ci.v_nom_ciudad as ciudad, b.des_banco as banco, tc.des_tipo_cuenta as tipo_cuenta,
    est.v_descripcion as estado, u.v_nom_usuario as usuario
  from "Creditos"."TBL_COMERCIALES" co
  left join "Creditos"."TBL_FINANCIERA" fin on fin.id_financiera = co.id_financiera
  left join "Creditos"."TBL_LIBRANZERAS" l on (l.id_libranzera = co.id_libranzera or (co.id_libranzera is null and l.id_libranzera = fin.id_libranzera))
  inner join "Creditos"."TBL_TIP_IDENTIFICACIONES" ti on ti.id_tip_identificacion = co.id_tip_identificacion
  left join "Creditos"."TBL_ROLES_VENDEDOR" rv on rv.id_rol_vendedor = co.id_rol_vendedor
  left join "Creditos"."TBL_FORMULAS_COMERCIAL" fc on fc.id_formula_comercial = co.id_formula_comercial
  left join "Creditos"."TBL_CIUDADES" ci on ci.id_ciudad = co.id_ciudad
  left join "Creditos"."TBL_BANCOS" b on b.id_banco = co.id_banco
  left join "Creditos"."TBL_TIPO_CUENTAS" tc on tc.id_tipo_cuenta = co.id_tipo_cuenta
  left join "Creditos"."TBL_ESTADOS" est on est.id_estado = co.id_estado
  left join "Creditos"."TBL_USUARIO_COMERCIAL" uc on uc.id_comercial = co.id_comercial
  left join "Creditos"."TBL_USUARIOS" u on u.id_usuario = uc.id_usuario
`;

export async function listComercialesCatalogs() {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const [bancos, tiposCuenta, rolesVendedor, formulas, libranzeras, generos, financieras] = await Promise.all([
      client.query<CatalogRow>('select id_banco as id, des_banco as nombre from "Creditos"."TBL_BANCOS" order by des_banco'),
      client.query<CatalogRow>('select id_tipo_cuenta as id, des_tipo_cuenta as nombre from "Creditos"."TBL_TIPO_CUENTAS" where activo order by des_tipo_cuenta'),
      client.query<CatalogRow>('select id_rol_vendedor as id, des_rol_vendedor as nombre from "Creditos"."TBL_ROLES_VENDEDOR" where activo order by des_rol_vendedor'),
      client.query<CatalogRow>('select id_formula_comercial as id, des_formula as nombre from "Creditos"."TBL_FORMULAS_COMERCIAL" order by des_formula'),
      client.query<CatalogRow>('select id_libranzera as id, v_razon_social as nombre from "Creditos"."TBL_LIBRANZERAS" order by v_razon_social'),
      client.query<TextCatalogRow>('select cod_genero as id, des_genero as nombre from "Creditos"."TBL_GENEROS" where activo order by des_genero'),
      client.query<CatalogRow>('select id_financiera as id, coalesce(v_sigla || \' - \' || v_razon_social, v_razon_social) as nombre from "Creditos"."TBL_FINANCIERA" where ind_activo = true order by v_razon_social')
    ]);

    return {
      bancos: bancos.rows,
      tiposCuenta: tiposCuenta.rows,
      rolesVendedor: rolesVendedor.rows,
      formulas: formulas.rows,
      libranzeras: libranzeras.rows,
      generos: generos.rows,
      financieras: financieras.rows
    };
  });
}

export async function listLibranzeras() {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const result = await client.query<LibranzeraRow>(`${libranzeraSelect} order by l.v_razon_social`);
    return result.rows.map(mapLibranzera);
  });
}

export async function createLibranzera(input: CreateLibranzeraInput) {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const duplicate = await client.query('select 1 from "Creditos"."TBL_LIBRANZERAS" where lower(v_nit) = lower($1) limit 1', [normalizeText(input.nit)]);
    if (duplicate.rowCount) throw new SecurityError('Ya existe una libranzera con ese NIT', 409);

    const stateId = input.idEstado ?? await getActiveStateId(client);
    const created = await client.query<{ id_libranzera: number }>(
      `insert into "Creditos"."TBL_LIBRANZERAS" (
        v_nit, v_razon_social, v_domicilio, v_sitio_web, v_correo, v_telefono, v_telefono_callcenter,
        camara_numero, camara_libro, camara_id_ciudad, fec_constitucion, v_ciiu, v_runeol,
        rl_id_tip_identificacion, rl_identificacion, rl_nombre, rl_genero, rl_id_ciudad,
        rc_id_tip_identificacion, rc_identificacion, rc_nombre, rc_genero, rc_id_ciudad, rc_telefono, rc_correo,
        id_estado
      ) values (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13,
        $14, $15, $16, $17, $18,
        $19, $20, $21, $22, $23, $24, $25,
        $26
      ) returning id_libranzera`,
      [
        normalizeText(input.nit),
        normalizeText(input.razonSocial),
        nullableText(input.domicilio),
        nullableText(input.sitioWeb),
        nullableText(input.correo),
        nullableText(input.telefono),
        nullableText(input.telefonoCallcenter),
        nullableText(input.camaraNumero),
        nullableText(input.camaraLibro),
        input.camaraIdCiudad ?? null,
        input.fechaConstitucion || null,
        nullableText(input.ciiu),
        nullableText(input.runeol),
        input.representanteLegal?.idTipoIdentificacion ?? null,
        nullableText(input.representanteLegal?.identificacion),
        nullableText(input.representanteLegal?.nombre),
        nullableText(input.representanteLegal?.genero),
        input.representanteLegal?.idCiudad ?? null,
        input.representanteCartera?.idTipoIdentificacion ?? null,
        nullableText(input.representanteCartera?.identificacion),
        nullableText(input.representanteCartera?.nombre),
        nullableText(input.representanteCartera?.genero),
        input.representanteCartera?.idCiudad ?? null,
        nullableText(input.representanteCartera?.telefono),
        nullableText(input.representanteCartera?.correo),
        stateId
      ]
    );

    if (input.idBanco && input.idTipoCuenta && nullableText(input.numeroCuenta)) {
      await client.query(
        `insert into "Creditos"."TBL_LIBRANZERA_CUENTAS" (id_libranzera, id_banco, id_tipo_cuenta, v_num_cuenta, es_principal)
         values ($1, $2, $3, $4, true)`,
        [created.rows[0].id_libranzera, input.idBanco, input.idTipoCuenta, nullableText(input.numeroCuenta)]
      );
    }

    const result = await client.query<LibranzeraRow>(`${libranzeraSelect} where l.id_libranzera = $1`, [created.rows[0].id_libranzera]);
    return mapLibranzera(result.rows[0]);
  });
}

export async function listComerciales() {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const result = await client.query<ComercialRow>(`${comercialSelect} order by co.v_nombre_completo`);
    return result.rows.map(mapComercial);
  });
}

export async function createComercial(input: CreateComercialInput) {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    await assertVendedorUnico(client, input, 0);

    let idFinanciera = input.idFinanciera ?? null;
    let idLibranzera = input.idLibranzera ?? null;

    if (idFinanciera) {
      const fin = await client.query<{ id_financiera: number; id_libranzera: number | null }>(
        'select id_financiera, id_libranzera from "Creditos"."TBL_FINANCIERA" where id_financiera = $1 limit 1',
        [idFinanciera]
      );
      if (!fin.rowCount) throw new SecurityError('Entidad financiera no encontrada', 404);
      if (!idLibranzera && fin.rows[0].id_libranzera) {
        idLibranzera = fin.rows[0].id_libranzera;
      }
    } else if (idLibranzera) {
      const fin = await client.query<{ id_financiera: number }>(
        'select id_financiera from "Creditos"."TBL_FINANCIERA" where id_libranzera = $1 limit 1',
        [idLibranzera]
      );
      if (fin.rowCount) {
        idFinanciera = fin.rows[0].id_financiera;
      }
    }

    if (!idFinanciera && !idLibranzera) {
      const defaultFin = await client.query<{ id_financiera: number; id_libranzera: number | null }>(
        'select id_financiera, id_libranzera from "Creditos"."TBL_FINANCIERA" where ind_activo = true order by id_financiera limit 1'
      );
      if (defaultFin.rowCount) {
        idFinanciera = defaultFin.rows[0].id_financiera;
        idLibranzera = defaultFin.rows[0].id_libranzera;
      }
    }

    const stateId = input.idEstado ?? await getActiveStateId(client);
    const created = await client.query<{ id_comercial: number }>(
      `insert into "Creditos"."TBL_COMERCIALES" (
        id_financiera, id_libranzera, v_identificacion, v_primer_nombre, v_seg_nombre, v_primer_apell, v_seg_apell,
        v_nombre_completo, fec_nacimiento, v_telefono, v_correo, v_codigo_vendedor,
        id_tip_identificacion, id_rol_vendedor, id_formula_comercial, tipo_comision, valor_comision, v_direccion, id_ciudad,
        id_banco, id_tipo_cuenta, v_num_cuenta, id_estado
      ) values (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12,
        $13, $14, $15, $16, $17, $18, $19,
        $20, $21, $22, $23
      ) returning id_comercial`,
      [
        idFinanciera,
        idLibranzera,
        normalizeText(input.identificacion),
        normalizeText(input.primerNombre),
        nullableText(input.segundoNombre),
        normalizeText(input.primerApellido),
        nullableText(input.segundoApellido),
        fullName(input),
        input.fechaNacimiento || null,
        normalizeText(input.telefono),
        normalizeText(input.correo),
        normalizeText(input.codigoVendedor),
        input.idTipoIdentificacion,
        input.idRolVendedor ?? null,
        input.idFormulaComercial ?? null,
        input.tipoComision ?? 'PORCENTAJE',
        input.valorComision ?? 0,
        nullableText(input.domicilio),
        input.idCiudad ?? null,
        input.idBanco ?? null,
        input.idTipoCuenta ?? null,
        nullableText(input.numeroCuenta),
        stateId
      ]
    );

    const result = await client.query<ComercialRow>(`${comercialSelect} where co.id_comercial = $1`, [created.rows[0].id_comercial]);
    return mapComercial(result.rows[0]);
  });
}

export async function updateComercial(comercialId: number, input: UpdateComercialInput) {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const exists = await client.query('select 1 from "Creditos"."TBL_COMERCIALES" where id_comercial = $1', [comercialId]);
    if (!exists.rowCount) throw new SecurityError('Vendedor no encontrado', 404);
    await assertVendedorUnico(client, input, comercialId);

    let idFinanciera = input.idFinanciera ?? null;
    let idLibranzera = input.idLibranzera ?? null;

    if (idFinanciera) {
      const fin = await client.query<{ id_financiera: number; id_libranzera: number | null }>(
        'select id_financiera, id_libranzera from "Creditos"."TBL_FINANCIERA" where id_financiera = $1 limit 1',
        [idFinanciera]
      );
      if (fin.rowCount && !idLibranzera) {
        idLibranzera = fin.rows[0].id_libranzera;
      }
    } else if (idLibranzera) {
      const fin = await client.query<{ id_financiera: number }>(
        'select id_financiera from "Creditos"."TBL_FINANCIERA" where id_libranzera = $1 limit 1',
        [idLibranzera]
      );
      if (fin.rowCount) {
        idFinanciera = fin.rows[0].id_financiera;
      }
    }

    await client.query(
      `update "Creditos"."TBL_COMERCIALES"
       set id_financiera = coalesce($2, id_financiera),
           id_libranzera = coalesce($3, id_libranzera),
           v_identificacion = $4,
           v_primer_nombre = $5,
           v_seg_nombre = $6,
           v_primer_apell = $7,
           v_seg_apell = $8,
           v_nombre_completo = $9,
           fec_nacimiento = $10,
           v_telefono = $11,
           v_correo = $12,
           v_codigo_vendedor = $13,
           id_tip_identificacion = $14,
           id_rol_vendedor = $15,
           id_formula_comercial = $16,
           tipo_comision = $17,
           valor_comision = $18,
           v_direccion = $19,
           id_ciudad = $20,
           id_banco = $21,
           id_tipo_cuenta = $22,
           v_num_cuenta = $23,
           fec_actualizacion = now()
       where id_comercial = $1`,
      [
        comercialId,
        idFinanciera,
        idLibranzera,
        normalizeText(input.identificacion),
        normalizeText(input.primerNombre),
        nullableText(input.segundoNombre),
        normalizeText(input.primerApellido),
        nullableText(input.segundoApellido),
        fullName(input),
        input.fechaNacimiento || null,
        normalizeText(input.telefono),
        normalizeText(input.correo),
        normalizeText(input.codigoVendedor),
        input.idTipoIdentificacion,
        input.idRolVendedor ?? null,
        input.idFormulaComercial ?? null,
        input.tipoComision ?? 'PORCENTAJE',
        input.valorComision ?? 0,
        nullableText(input.domicilio),
        input.idCiudad ?? null,
        input.idBanco ?? null,
        input.idTipoCuenta ?? null,
        nullableText(input.numeroCuenta)
      ]
    );

    const result = await client.query<ComercialRow>(`${comercialSelect} where co.id_comercial = $1`, [comercialId]);
    return mapComercial(result.rows[0]);
  });
}

export async function updateComercialEstado(comercialId: number, activo: boolean) {
  return withClient(async (client) => {
    await ensureAsesoresTables(client);
    const stateId = activo ? await getActiveStateId(client) : await getInactiveStateId(client);
    const updated = await client.query(
      `update "Creditos"."TBL_COMERCIALES"
       set id_estado = $2, fec_actualizacion = now()
       where id_comercial = $1`,
      [comercialId, stateId]
    );
    if (!updated.rowCount) throw new SecurityError('Vendedor no encontrado', 404);
    const result = await client.query<ComercialRow>(`${comercialSelect} where co.id_comercial = $1`, [comercialId]);
    return mapComercial(result.rows[0]);
  });
}
