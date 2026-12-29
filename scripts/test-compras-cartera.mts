// Pure checks of how a mixto / compra de cartera disbursement is split. No DB writes.
import assert from 'node:assert/strict';
import { repartirDesembolso } from '../src/modules/creditos/compras-cartera-desembolso.ts';

const compras = [{ id: 1, entidad: 'Pys', valor: 214000 }, { id: 2, entidad: 'Banco X', valor: 500000 }];
const propios = [{ id: 222, consecutivo: 'CR-001126', saldo: 430626.16 }];
const cuenta = { banco: 'Bancolombia', tipoCuenta: 'AHORROS', numeroCuenta: '123' };

// Cruce uses the real balance of our credit, not what the client declared; the transfer uses the certified value.
const r = repartirDesembolso(2286000, compras, [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 222 }, { idCompraCartera: 2, tipo: 'ENTIDAD', ...cuenta }], propios);
assert.equal(r.giros[0].valor, 430626.16);
assert.equal(r.giros[1].valor, 500000);
assert.equal(r.efectivo, 1355373.84);

const falla = (fn: () => unknown, texto: RegExp) => assert.throws(fn, (e: Error) => texto.test(e.message));
falla(() => repartirDesembolso(2286000, compras, [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 222 }], propios), /Indica cómo se paga la deuda con Banco X/);
falla(() => repartirDesembolso(2286000, compras.slice(1), [{ idCompraCartera: 2, tipo: 'ENTIDAD', banco: 'B' }], propios), /Falta el banco/);
falla(() => repartirDesembolso(2286000, compras.slice(0, 1), [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 999 }], propios), /Elige el crédito propio/);
falla(() => repartirDesembolso(300000, compras.slice(0, 1), [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 222 }], propios), /no alcanza/);
falla(() => repartirDesembolso(2286000, [compras[0], { id: 3, entidad: 'Pys 2', valor: 1 }],
  [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 222 }, { idCompraCartera: 3, tipo: 'CRUCE', idCreditoCruce: 222 }], propios), /solo se puede cancelar una vez/);
// Pure compra de cartera: nothing left for the client.
assert.equal(repartirDesembolso(430626.16, compras.slice(0, 1), [{ idCompraCartera: 1, tipo: 'CRUCE', idCreditoCruce: 222 }], propios).efectivo, 0);
console.log('test-compras-cartera ok');
