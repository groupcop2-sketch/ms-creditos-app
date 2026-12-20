import { pool } from '../../lib/db.js';
import { listFianzas, listPlazos } from '../productos-creditos/configuracion-financiera.service.js';
import { listParametrosFinancieros, listProductoAtributos, listProductosCredito, listProductosCreditoCatalogs } from '../productos-creditos/productos-creditos.service.js';
import { productoEnLineas } from '../lineas-negocio/lineas-negocio.js';
import { SecurityError } from '../security/security.service.js';

/** What the simulator lets the user choose. Only names: whoever simulates may not be allowed to see the companies or the products. */
export async function catalogosSimulacion(lineas: number[] | null) {
  const [empresas, plazos, fianzas, productos] = await Promise.all([
    pool.query<{ id: number; razonSocial: string }>('select id_empresa as id, v_razon_social as "razonSocial" from "Creditos"."TBL_EMPRESAS" order by v_razon_social').then((r) => r.rows),
    listPlazos('MESES'),
    listFianzas(),
    listProductosCredito()
  ]);
  return {
    empresas,
    plazos: plazos.filter((p) => p.activo && p.unidad === 'MESES'),
    fianzas: fianzas.filter((f) => f.activo),
    lineas: productos.filter((p) => p.activo !== false && (!lineas || lineas.includes(Number(p.idLineaNegocio)))).map((p) => ({
      id: p.id, nombre: [p.consecutivo, p.nombre].filter(Boolean).join(' - '),
      montoMinimo: p.montoMinimo, montoMaximo: p.montoMaximo, plazoMinimo: p.plazoMinimo, plazoMaximo: p.plazoMaximo
    }))
  };
}

/** Product setup the simulator needs to apply the chosen guarantee with the exact formulas. */
export async function contextoSimulacion(productoId: number, lineas: number[] | null) {
  if (lineas && !(await productoEnLineas(productoId, lineas))) throw new SecurityError('Registro no encontrado', 404);
  const [atributos, catalogos, parametros] = await Promise.all([listProductoAtributos(productoId), listProductosCreditoCatalogs(), listParametrosFinancieros()]);
  return { atributos, formulas: catalogos.tiposCalculo, parametros };
}
