// Phase 4 (phiếu nhập kho) fixture. Tests are written from
// PLAN_doi_luong_mua_nhap_hang_2026-12-07.md (bản 15), not from the service code:
// they drive the public HTTP API and only touch models to build starting data
// or to read persisted results. Requires the local MongoDB replica set (rs0).
import assert from 'node:assert/strict';
import { once } from 'node:events';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import * as m from '../../src/models/runtime.js';
import { createApp } from '../../src/app.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../../src/seeds/data/permissions.data.js';

export const enabled = process.env.RUN_NATIVE_API_TESTS === '1';
export const key = () => new mongoose.Types.ObjectId().toString();
export const DB_PREFIX = 'wmsd_api_test_phase4_';
const JWT_SECRET = process.env.JWT_SECRET || 'wmsd_default_super_secret_jwt_key_2026';

export function testDatabaseUri(name) {
  const port = process.env.MONGODB_TEST_PORT || '27017';
  const replicaSet = process.env.MONGODB_TEST_REPLICA_SET || 'rs0';
  if (!/^\d+$/.test(port)) throw new Error('MONGODB_TEST_PORT must be a port number');
  return `mongodb://127.0.0.1:${port}/${name}?replicaSet=${encodeURIComponent(replicaSet)}&directConnection=true`;
}

// One fresh database per test file; dropped afterwards.
export async function openDatabase() {
  const name = DB_PREFIX + key();
  await mongoose.connect(testDatabaseUri(name), { autoCreate: false, autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const all = [...m.models.values()];
  for (let i = 0; i < all.length; i += 6) {
    await Promise.all(all.slice(i, i + 6).map(async (Model) => {
      await Model.createCollection();
      await Model.createIndexes();
    }));
  }
  return { name, uri: testDatabaseUri(name) };
}

export async function closeDatabase() {
  try {
    if (mongoose.connection.readyState === 1) {
      if (!mongoose.connection.name.startsWith(DB_PREFIX)) throw new Error('Refusing to drop a database outside this test suite');
      await mongoose.connection.dropDatabase();
    }
  } finally {
    await mongoose.disconnect();
  }
}

let shared;
// Catalogue rows shared by every fixture in one database.
async function catalogue() {
  if (shared) return shared;
  const permissions = await m.Permission.insertMany(PERMISSION_CATALOGUE.map((p) => ({ code: p.code, name: p.code, description: p.description })));
  const roles = {};
  for (const code of ['OWNER', 'WAREHOUSE', 'ACCOUNTANT', 'SALES']) {
    roles[code] = await m.Role.create({
      code, name: code,
      permissionIds: permissions.filter((p) => ROLE_PERMISSIONS[code].includes(p.code)).map((p) => p._id),
    });
  }
  const [piece, box] = await m.Uom.create([
    { code: 'PIECE', name: 'Viên' },
    { code: 'BOX', name: 'Hộp', isCarton: true },
  ]);
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  shared = { permissions, roles, piece, box, category };
  return shared;
}
export const resetCatalogue = () => { shared = undefined; };

async function user(code, warehouse) {
  const { roles } = await catalogue();
  const created = await m.User.create({
    username: `${code.toLowerCase()}-${key()}`, fullName: code, passwordHash: 'test-only-unused',
    roleId: roles[code]._id, warehouseIds: [warehouse._id],
  });
  return m.User.findById(created._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } });
}

/**
 * Warehouse with users, one product (base unit PIECE), a verified lot of
 * `piecesPerCarton` pieces per BOX and the given RECEIVING locations.
 */
export async function createFixture({ piecesPerCarton = 10, receiving = ['IN-A'], cartonSize = true } = {}) {
  const { category, box } = await catalogue();
  const code = 'T' + key().slice(-6).toUpperCase();
  const warehouse = await m.Warehouse.create({ code, name: code, lengthMm: '20000', widthMm: '20000', clearHeightMm: '4000' });
  const [owner, worker, accountant, sales] = await Promise.all(['OWNER', 'WAREHOUSE', 'ACCOUNTANT', 'SALES'].map((c) => user(c, warehouse)));
  const product = await m.Product.create({
    sku: `SKU-${key()}`, name: 'Gạch thử', manufacturerCode: 'TEST', categoryId: category._id, color: 'White',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  const supplier = await m.Supplier.create({ code: `SUP${key().slice(-6).toUpperCase()}`, name: 'NCC thử', status: 'ACTIVE' });
  const lot = await createLot({ product, owner, box, piecesPerCarton, cartonSize });
  const locations = [];
  for (const locationCode of receiving) {
    locations.push(await m.WarehouseLocation.create({
      warehouseId: warehouse._id, code: locationCode, locationType: 'RECEIVING', usableLengthMm: '10000', usableWidthMm: '10000',
    }));
  }
  return { warehouse, owner, worker, accountant, sales, product, supplier, lot, locations };
}

export async function createLot({ product, owner, box, piecesPerCarton, cartonSize = true }) {
  const lot = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: `L-${key().slice(-8)}`, identificationStatus: 'VERIFIED',
    piecesPerCarton, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  });
  await m.Conversion.create({
    productId: product._id, productBatchId: lot._id, uomId: (box ?? (await catalogue()).box)._id,
    basePerUnit: String(piecesPerCarton), validFrom: new Date(0), version: 1,
    verificationReference: 'Phase 4 fixture', createdBy: owner._id,
  });
  if (cartonSize) return lot;
  // Simulate historical lot data that predates required carton dimensions.
  await m.ProductBatch.collection.updateOne({ _id: lot._id }, {
    $unset: { cartonLengthMm: '', cartonWidthMm: '', cartonHeightMm: '' },
  });
  return m.ProductBatch.findById(lot._id).orFail();
}

/** An OPEN purchase order with one line per entry of `pieces` (base unit PIECE). */
export async function createPurchaseOrder(fx, { pieces = [40], status = 'OPEN' } = {}) {
  const items = pieces.map((qty, index) => ({
    _id: new mongoose.Types.ObjectId(),
    lineNo: index + 1, lineKind: 'STANDARD', productId: fx.product._id,
    enteredUnit: 'PIECE', baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '1',
    enteredQty: String(qty), qtyBase: String(qty), productNameSnapshot: fx.product.name,
    priceUnit: 'PIECE', priceUnitsPerBase: '1', unitPurchasePrice: '1000', lineAmount: String(qty * 1000),
  }));
  const po = await m.PurchaseOrder.create({
    documentNo: `PO-FIXTURE-${key()}`, workflowStatus: status, version: 1, createdBy: fx.accountant._id,
    occurredAt: new Date(),
    header: {
      warehouseId: fx.warehouse._id, supplierId: fx.supplier._id, expectedOn: new Date(),
      supplierSnapshot: { code: fx.supplier.code, name: fx.supplier.name },
    },
    items, currency: 'VND', totalAmount: String(pieces.reduce((s, q) => s + q * 1000, 0)),
  });
  return po;
}

export async function startApi() {
  const server = createApp({ logRequests: false }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const api = async (method, path, body, actor) => {
    assert.ok(actor, 'actor is required');
    const token = jwt.sign({ userId: String(actor._id) }, JWT_SECRET);
    const response = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    return { status: response.status, body: json };
  };
  return { api, close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

export const arrivedAt = () => new Date(Date.now() - 60_000).toISOString();

export const line = (po, fx, fields = {}) => ({
  poLineId: String(po.items[0]._id), lotId: String(fx.lot._id), enteredUnit: 'BOX', enteredQty: '2', ...fields,
});

/** POST /purchase-orders/:id/inspections → saved draft (re-read from DB). */
export async function createDraft(api, fx, po, { lines, deliveryReference, actor = fx.worker } = {}) {
  const fresh = await m.PurchaseOrder.findById(po._id);
  const res = await api('POST', `/purchase-orders/${encodeURIComponent(String(po._id))}/inspections`, {
    creationKey: key(), expectedPoVersion: fresh.version, arrivedAt: arrivedAt(),
    ...(deliveryReference !== undefined && { deliveryReference }),
    lines: lines ?? [line(po, fx)],
  }, actor);
  assert.ok(okStatus(res), `create draft: ${res.status} ${JSON.stringify(res.body)}`);
  return m.GoodsInspection.findById(res.body.data.id).orFail();
}

export async function receiveBody(inspection, fields = {}) {
  const arrival = await m.GoodsArrival.findById(inspection.header.arrivalId).orFail();
  const po = await m.PurchaseOrder.findById(arrival.header.purchaseOrderId).orFail();
  return { expectedVersion: inspection.version, expectedPoVersion: po.version, operationKey: key(), ...fields };
}

export const receive = async (api, inspection, actor, fields) =>
  api('POST', `/goods-inspections/${encodeURIComponent(String(inspection._id))}/receive`, await receiveBody(inspection, fields), actor);

export const detail = (api, id, actor) => api('GET', `/goods-inspections/${encodeURIComponent(String(id))}`, undefined, actor);

export const rows = (body) => (Array.isArray(body?.data) ? body.data : body?.data?.items ?? body?.data?.rows ?? []);

/** Store-owned quantity and packaging portions on one location for one lot. */
export async function stockAt(location, lot) {
  const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: location._id }).lean();
  const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map((p) => p._id) }, batchId: lot._id }).lean();
  const quantity = balances.reduce((sum, b) => sum + Number(b.quantityBase), 0);
  const portions = balances.flatMap((b) => b.packagingPortions ?? []).filter((p) => Number(p.quantityBase) > 0);
  return { quantity, portions };
}

export const okStatus = (res) => res.status >= 200 && res.status < 300;
