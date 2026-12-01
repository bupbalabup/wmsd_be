// BachHM | Iteration 2 | Integration Test Round 1 (30/11/2026)
// Scope (Google Sheet Project_Tracking > WBS, Planned = Iteration 2, In-Charge = bachhm):
//   Stocktake: UC-135 Record Stocktake Difference Reason
//   Reports:   UC-164 View Operational Reports
//   System:    UC-167 View Audit Log List, UC-168 View Audit Log Details,
//              UC-169 View and Resolve Error Logs, UC-170 Manage API Endpoint Permissions,
//              UC-171 View System Monitor
// Every case drives the real Express app over HTTP (JWT bearer) against a temporary database
// (wmsd_bachhm_it2_<hex>) created on the server given by BACHHM_IT_MONGO and dropped afterwards.
// The command below targets the shared dev cluster from .env (user-approved 30/11/2026); only the
// temporary database is written, never wmsd_database. Point BACHHM_IT_MONGO at a local replica set
// to keep every write on this machine.
// Run (from building-material-management/; the URI is never printed):
//   BACHHM_IT_MONGO="$(node -e "require('dotenv').config({quiet:true});const u=new URL(process.env.MONGODB_URI);u.pathname='/';process.stdout.write(u.toString())")" RUN_BACHHM_IT_ITER2=1 node --test --test-concurrency=1 test/bachhm-iter2-round1.integration.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import * as m from '../src/models/runtime.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../src/seeds/data/permissions.data.js';
import { REDACTED } from '../src/modules/system/audit-log.service.js';
import { appendAudit } from '../src/shared/utils/audit.js';

const enabled = process.env.RUN_BACHHM_IT_ITER2 === '1';
const run = (name, fn) => test(name, { skip: !enabled }, fn);
const key = () => new mongoose.Types.ObjectId().toString();
const MONGO = process.env.BACHHM_IT_MONGO || 'mongodb://127.0.0.1:27326/?replicaSet=wireframe';
const PASSWORD = 'Iter2-Pass9';

let server, base;
let admin, owner, worker, stranger, sales, accountant, wa, wb, product, batch;
let bookA, emptyA, saleA, custodyA, transit;
let stocktakeId, snapshotId, latestCountId, roleId, roleEventId;
let manualEndpointId, systemEndpointId, ghostEndpointId, openErrorId, maskedAuditId, purchaseId, adjustmentId;

const reload = user => m.User.findById(user._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } });
const token = user => jwt.sign({ userId: String(user._id) }, process.env.JWT_SECRET);
async function call(method, path, { as, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (as) headers.authorization = 'Bearer ' + (typeof as === 'string' ? as : token(as));
  const response = await fetch(base + path, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json, data: json?.data, headers: response.headers };
}
const version = async id => (await m.Stocktake.findById(id)).version;
const op = async (id, extra = {}) => ({ idempotencyKey: key(), expectedVersion: await version(id), ...extra });
const qtyOf = async balance => String((await m.InventoryBalance.findById(balance._id)).quantityBase);
const auditCount = action => m.AuditLog.countDocuments({ action });

test.before(async () => {
  if (!enabled) return;
  process.env.JWT_SECRET = 'bachhm-it-iter2-isolated-secret'; // gitleaks:allow (test fixture, not a real secret)
  process.env.MAIL_TRANSPORT = 'console';
  process.env.NOTIFICATION_EMAIL = 'off';
  const url = new URL(MONGO);
  // Atlas caps database names at 38 bytes, so the random suffix is 12 hex (28 bytes total).
  url.pathname = '/wmsd_bachhm_it2_' + key().slice(0, 12);
  await mongoose.connect(url.toString(), { serverSelectionTimeoutMS: 5000 });
  const models = [...m.models.values()];
  for (let start = 0; start < models.length; start += 6)
    await Promise.all(models.slice(start, start + 6).map(async Model => { await Model.createCollection(); await Model.createIndexes(); }));

  const permissions = await m.Permission.insertMany(PERMISSION_CATALOGUE.map(p => ({ code: p.code, name: p.code, description: p.description })));
  const roles = {};
  for (const code of ['ADMIN', 'OWNER', 'WAREHOUSE', 'SALES', 'ACCOUNTANT'])
    roles[code] = await m.Role.create({ code, name: code, permissionIds: permissions.filter(p => ROLE_PERMISSIONS[code].includes(p.code)).map(p => p._id) });

  [wa, wb] = await m.Warehouse.create([
    { code: 'BA', name: 'Kho Bắc A', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' },
    { code: 'BB', name: 'Kho Bắc B', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' },
  ]);
  const passwordHash = await bcrypt.hash(PASSWORD, 10);
  const user = (username, role, warehouses) => m.User.create({ username, fullName: 'BachHM ' + username, email: username + '@wmsd.test', passwordHash, roleId: roles[role]._id, warehouseIds: warehouses.map(w => w._id) }).then(reload);
  admin = await user('bh.admin', 'ADMIN', []);
  owner = await user('bh.owner', 'OWNER', [wa, wb]);
  worker = await user('bh.worker', 'WAREHOUSE', [wa]);
  stranger = await user('bh.stranger', 'WAREHOUSE', [wa]);
  sales = await user('bh.sales', 'SALES', [wa]);
  accountant = await user('bh.accountant', 'ACCOUNTANT', []);

  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'BHT', name: 'Tile' });
  product = await m.Product.create({ sku: 'BH-TILE', name: 'Gạch kiểm kê', manufacturerCode: 'BH', categoryId: category._id, color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, isActive: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  batch = await m.ProductBatch.create({ productId: product._id, manufacturerLot: 'BH-LOT', identificationStatus: 'VERIFIED', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const packagingSnapshot = { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' };
  const portions = qty => [Number(qty) % 4 === 0
    ? { packagingState: 'SEALED', sealedPackCount: Number(qty) / 4, quantityBase: qty, createdBy: worker._id, packagingSnapshot }
    : { packagingState: 'LOOSE', quantityBase: qty, createdBy: worker._id, packagingSnapshot }];
  const location = async (code, qty, ownerType = 'STORE') => {
    const loc = await m.WarehouseLocation.create({ warehouseId: wa._id, code, name: code, locationType: 'STORAGE', isActive: true, isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
    const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: loc._id });
    const balance = qty ? await m.InventoryBalance.create({ holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType, ...(ownerType !== 'STORE' && { ownerId: new mongoose.Types.ObjectId() }), quantityBase: qty, version: 1, packagingPortions: portions(qty) }) : null;
    return { loc, point, balance };
  };
  bookA = await location('A-01', '12');
  emptyA = await location('A-02', null);
  saleA = await location('A-04', '10');
  custodyA = await location('A-05', '5', 'CUSTOMER');
  // Keep the reservation outside the stocktake scope: an in-scope hold blocks activation by design.
  await m.StockReservation.create({ demandRef: { documentType: 'sales_orders', documentId: key() }, balanceId: saleA.balance._id, reservedQty: '3', consumedQty: '0', releasedQty: '0', movedQty: '0', creationKey: key(), createdBy: worker._id });

  // Raw document fixtures: these are report inputs, not business transactions under test.
  const now = new Date();
  const line = (kind, qty, extra = {}) => ({ lineNo: 1, lineKind: kind, productId: product._id, enteredUnit: 'PIECE', baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '1', enteredQty: qty, qtyBase: qty, productNameSnapshot: product.name, ...extra });
  purchaseId = new mongoose.Types.ObjectId().toString();
  await m.PurchaseOrder.collection.insertOne({ _id: new mongoose.Types.ObjectId(purchaseId), documentNo: 'PO-IT2-000001', documentKind: 'PO', workflowStatus: 'APPROVED', version: 1, createdBy: accountant._id, occurredAt: now, createdAt: now, updatedAt: now, header: { warehouseId: wa._id, supplierId: new mongoose.Types.ObjectId() }, items: [line('PO', '20', { unitPurchasePrice: '100', lineAmount: '2000' })] });
  adjustmentId = new mongoose.Types.ObjectId().toString();
  await m.StockAdjustment.collection.insertOne({ _id: new mongoose.Types.ObjectId(adjustmentId), documentNo: 'DCK-IT2-000001', documentKind: 'ADJUSTMENT', workflowStatus: 'POSTED', version: 1, createdBy: owner._id, occurredAt: now, createdAt: now, updatedAt: now, header: { warehouseId: wa._id }, items: [line('ADJUSTMENT', '2', { quantityDeltaBase: '-2', beforeQty: '12', afterQty: '10', reason: 'LOST' })] });
  const dispatchLineId = new mongoose.Types.ObjectId();
  await m.TransferDispatch.collection.insertOne({ _id: new mongoose.Types.ObjectId(), documentNo: 'VD-IT2-000001', documentKind: 'TRANSFER_DISPATCH', workflowStatus: 'DISPATCHED', version: 1, createdBy: worker._id, occurredAt: now, createdAt: now, updatedAt: now, header: { sourceWarehouseId: wa._id, destinationWarehouseId: wb._id }, items: [{ ...line('TRANSFER_DISPATCH', '3'), _id: dispatchLineId }] });
  const dispatchPoint = await m.StockHoldingPoint.create({ type: 'IN_TRANSIT', dispatchLineId });
  transit = { point: dispatchPoint, balance: await m.InventoryBalance.create({ holdingPointId: dispatchPoint._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '3', version: 1, packagingPortions: portions('3') }) };

  const baseError = { level: 'ERROR', source: 'HTTP', statusCode: 500, method: 'GET', path: '/api/reports', message: 'BachHM test error', errorName: 'TestError', stack: 'stub-stack', count: 2, firstSeenAt: new Date(now - 60000), lastSeenAt: now };
  const openA = await m.ErrorLog.create({ ...baseError, fingerprint: 'it2-open-a', message: 'Lỗi kiểm thử A' });
  await m.ErrorLog.create({ ...baseError, fingerprint: 'it2-open-b', message: 'Lỗi kiểm thử B', count: 1 });
  await m.ErrorLog.create({ ...baseError, fingerprint: 'it2-resolved', message: 'Lỗi đã xử lý', resolvedAt: now, resolvedBy: admin._id });
  openErrorId = String(openA._id);

  const { default: app } = await import('../src/app.js');
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';

  const createdRole = await call('POST', '/roles', { as: admin, body: { code: 'BH_IT2_REVIEWER', name: 'BachHM reviewer', permissionCodes: ['stocktake:read'] } });
  assert.equal(createdRole.status, 200, JSON.stringify(createdRole.body));
  roleId = createdRole.data.id;
  const roleEvent = await m.AuditLog.findOne({ action: 'CREATE_ROLE', subjectId: { $in: [new mongoose.Types.ObjectId(roleId), roleId] } }).orFail();
  roleEventId = String(roleEvent._id);
});

test.after(async () => {
  if (!enabled) return;
  if (server) await new Promise(resolve => server.close(resolve));
  if (mongoose.connection.readyState) {
    assert.match(mongoose.connection.name, /^wmsd_bachhm_it2_[a-f0-9]{12}$/);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

// ---------------------------------------------------------------- UC-135 Record Stocktake Difference Reason
const createBody = (extra = {}) => ({ idempotencyKey: key(), warehouseId: String(wa._id), reason: 'Kiểm kê định kỳ kệ A', assignedCounterIds: [String(worker._id)], scope: { locationIds: [String(bookA.loc._id), String(emptyA.loc._id)] }, ...extra });
const reasonBody = (countId, reasonCode, extra = {}) => op(stocktakeId, { snapshotId, countId, reasonCode, ...extra });
const detailLine = async () => (await call('GET', '/stocktakes/' + stocktakeId, { as: worker })).data.lines.find(row => row.snapshotId === snapshotId);

run('ITC-BH-169 | UC-135 Normal | Counter chooses LOST for the differing line and it is persisted | 200 and header.countReasons stores reason, count and actor', async () => {
  const created = await call('POST', '/stocktakes', { as: owner, body: createBody() });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  stocktakeId = created.data.id;
  const activated = await call('POST', '/stocktakes/' + stocktakeId + '/activate', { as: worker, body: await op(stocktakeId) });
  assert.equal(activated.status, 200, JSON.stringify(activated.body));
  snapshotId = String((await m.StocktakeSnapshot.findOne({ stocktakeId }))._id);
  const counted = await call('POST', '/stocktakes/' + stocktakeId + '/counts', { as: worker, body: await op(stocktakeId, { targetType: 'STOCK', snapshotId, countedQtyBase: '8' }) });
  assert.equal(counted.status, 200, JSON.stringify(counted.body));
  latestCountId = (await detailLine()).latestCountId;
  const noReason = await call('POST', '/stocktakes/' + stocktakeId + '/reconcile', { as: worker, body: await op(stocktakeId) });
  assert.equal(noReason.status, 400);

  const res = await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(latestCountId, 'LOST') });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const stored = await m.Stocktake.findById(stocktakeId);
  assert.equal(stored.header.countReasons.length, 1);
  assert.equal(stored.header.countReasons[0].reasonCode, 'LOST');
  assert.equal(String(stored.header.countReasons[0].countId), latestCountId);
  assert.equal(String(stored.header.countReasons[0].setBy), String(worker._id));
  assert.equal((await detailLine()).countReason.reasonCode, 'LOST');
  assert.equal(await qtyOf(bookA.balance), '12');
});
run('ITC-BH-170 | UC-135 Boundary | OTHER without a note is refused, then a new choice replaces the old one | 400 then 200 with a single reason row', async () => {
  const invalid = await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(latestCountId, 'OTHER') });
  assert.equal(invalid.status, 400);
  const valid = await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(latestCountId, 'OTHER', { reasonNote: 'Thùng rách khi bốc dỡ' }) });
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  const stored = await m.Stocktake.findById(stocktakeId);
  assert.equal(stored.header.countReasons.length, 1);
  assert.equal(stored.header.countReasons[0].reasonCode, 'OTHER');
  assert.equal(stored.header.countReasons[0].reasonNote, 'Thùng rách khi bốc dỡ');
});
run('ITC-BH-171 | UC-135 Boundary | A count attempt makes the previous reason stale | 400 for the old countId, 200 for the newest', async () => {
  const previous = latestCountId;
  const recount = await call('POST', '/stocktakes/' + stocktakeId + '/counts', { as: worker, body: await op(stocktakeId, { targetType: 'STOCK', snapshotId, countedQtyBase: '8', previousCountId: previous, recountReason: 'Đếm lại xác nhận' }) });
  assert.equal(recount.status, 200, JSON.stringify(recount.body));
  const line = await detailLine();
  assert.notEqual(line.latestCountId, previous);
  latestCountId = line.latestCountId;
  assert.equal((await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(previous, 'DAMAGED') })).status, 400);
  const fresh = await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(latestCountId, 'DAMAGED') });
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  const stored = await m.Stocktake.findById(stocktakeId);
  assert.equal(stored.header.countReasons.length, 1);
  assert.equal(String(stored.header.countReasons[0].countId), latestCountId);
});
run('ITC-BH-172 | UC-135 Abnormal | Owner and an unassigned warehouse staff member cannot set a reason | 403/400 and no stored change', async () => {
  const before = JSON.stringify((await m.Stocktake.findById(stocktakeId)).header.countReasons.map(r => r.reasonCode));
  assert.equal((await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: owner, body: await reasonBody(latestCountId, 'LOST') })).status, 403);
  assert.ok([400, 403].includes((await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: stranger, body: await reasonBody(latestCountId, 'LOST') })).status));
  assert.equal(JSON.stringify((await m.Stocktake.findById(stocktakeId)).header.countReasons.map(r => r.reasonCode)), before);
});
run('ITC-BH-173 | UC-135 Normal | With every line explained, reconciliation succeeds and reasons become immutable | 200, RECONCILING, stock unchanged', async () => {
  const empty = await call('POST', '/stocktakes/' + stocktakeId + '/counts', { as: worker, body: await op(stocktakeId, { targetType: 'EMPTY_LOCATION', locationId: String(emptyA.loc._id), countedQtyBase: '0' }) });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  const res = await call('POST', '/stocktakes/' + stocktakeId + '/reconcile', { as: worker, body: await op(stocktakeId) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.data.workflowStatus, 'RECONCILING');
  assert.equal((await m.Stocktake.findById(stocktakeId)).header.selectedCounts.length, 1);
  assert.equal(await qtyOf(bookA.balance), '12');
  assert.equal((await call('POST', '/stocktakes/' + stocktakeId + '/count-reason', { as: worker, body: await reasonBody(latestCountId, 'LOST') })).status, 400);
});

// ---------------------------------------------------------------- UC-164 View Operational Reports
const REPORT_GROUPS = ['inventory', 'purchases', 'receipts', 'issues', 'sales', 'transfers', 'defects', 'returns', 'supplierReturns', 'stocktakes', 'adjustments'];
const NO_FINANCIAL = /"(unitPurchasePrice|lineAmount|totalAmount|revenue|profit|price|amount)":/;
run('ITC-BH-174 | UC-164 Normal | Owner runs every operational report group | 11 groups answer 200 with quantity-only rows; seeded purchase and adjustment rows are found', async () => {
  await m.StockAdjustment.updateOne({ _id: new mongoose.Types.ObjectId(adjustmentId) }, { $set: { 'header.stocktakeId': stocktakeId } });
  for (const group of REPORT_GROUPS) {
    const res = await call('GET', '/reports?group=' + group, { as: owner });
    assert.equal(res.status, 200, group + ': ' + JSON.stringify(res.body));
    assert.equal(res.data.group, group);
    assert.ok(Array.isArray(res.data.rows));
    assert.doesNotMatch(JSON.stringify(res.data), NO_FINANCIAL);
  }
  const purchases = await call('GET', '/reports?group=purchases', { as: owner });
  const po = purchases.data.rows.find(row => row.id === purchaseId);
  assert.ok(po);
  assert.equal(po.items[0].receivedQtyBase, '0');
  assert.equal(po.items[0].outstandingQtyBase, '20');
  const adjustments = await call('GET', '/reports?group=adjustments', { as: owner });
  const dck = adjustments.data.rows.find(row => row.id === adjustmentId);
  assert.ok(dck);
  assert.equal(dck.stocktakeId, stocktakeId);
  assert.equal(dck.items[0].quantityDeltaBase, '-2');
  assert.equal(dck.items[0].afterQty, '10');
  assert.equal(dck.items[0].reason, 'LOST');
});
run('ITC-BH-175 | UC-164 Normal | Inventory report separates physical, reserved, available, custody and in-transit stock | Values match the persisted balances and reservation', async () => {
  const res = await call('GET', '/reports?group=inventory', { as: owner });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const byId = Object.fromEntries(res.data.rows.map(row => [row.id, row]));
  const book = byId[String(bookA.balance._id)];
  assert.equal(book.physicalQtyBase, '12');
  assert.equal(book.reservedQtyBase, '0');
  assert.equal(book.availableQtyBase, '0');
  assert.equal(book.frozen, true);
  assert.equal(byId[String(saleA.balance._id)].reservedQtyBase, '3');
  assert.equal(byId[String(saleA.balance._id)].availableQtyBase, '7');
  assert.equal(byId[String(custodyA.balance._id)].custodyQtyBase, '5');
  assert.equal(byId[String(custodyA.balance._id)].availableQtyBase, '0');
  assert.equal(byId[String(transit.balance._id)].transitQtyBase, '3');
  assert.equal(byId[String(transit.balance._id)].physicalQtyBase, '0');
});
run('ITC-BH-176 | UC-164 Normal | Report options follow role groups and assigned warehouses | Owner sees 11 groups, Accountant 2, Warehouse 4', async () => {
  const own = await call('GET', '/reports/options', { as: owner });
  assert.equal(own.status, 200);
  assert.equal(own.data.groups.length, 11);
  assert.equal(own.data.warehouses.length, 2);
  const acc = await call('GET', '/reports/options', { as: accountant });
  assert.deepEqual(acc.data.groups, ['purchases', 'receipts']);
  const wh = await call('GET', '/reports/options', { as: worker });
  assert.deepEqual(wh.data.groups, ['inventory', 'transfers', 'stocktakes', 'adjustments']);
  assert.deepEqual(wh.data.warehouses.map(warehouse => warehouse.code), ['BA']);
  const scoped = await call('GET', '/reports?group=inventory&warehouseId=' + wa._id, { as: worker });
  assert.equal(scoped.status, 200);
  assert.ok(scoped.data.rows.length > 0);
  assert.ok(scoped.data.rows.every(row => row.warehouseId === String(wa._id)));
});
run('ITC-BH-177 | UC-164 Abnormal | Roles without a group and callers without report:read are refused | 403/401', async () => {
  assert.equal((await call('GET', '/reports', { as: sales })).status, 403);
  assert.equal((await call('GET', '/reports')).status, 401);
  assert.equal((await call('GET', '/reports?group=purchases', { as: worker })).status, 403);
  assert.equal((await call('GET', '/reports?group=inventory&warehouseId=' + wb._id, { as: worker })).status, 403);
});
run('ITC-BH-178 | UC-164 Boundary | Malformed filters are rejected; an owner may scope any warehouse | 400 for bad filters, 200 for Owner, 403 for Warehouse Staff', async () => {
  assert.equal((await call('GET', '/reports?group=unknown', { as: owner })).status, 400);
  assert.equal((await call('GET', '/reports?from=2026-12-02T00:00:00.000Z&to=2026-12-01T00:00:00.000Z', { as: owner })).status, 400);
  assert.equal((await call('GET', '/reports?foo=1', { as: owner })).status, 400);
  const ghostWarehouse = await call('GET', '/reports?warehouseId=' + key(), { as: owner });
  assert.equal(ghostWarehouse.status, 200);
  assert.deepEqual(ghostWarehouse.data.rows, []);
  assert.equal((await call('GET', '/reports?warehouseId=' + key(), { as: worker })).status, 403);
});

// ---------------------------------------------------------------- UC-167 View Audit Log List
run('ITC-BH-179 | UC-167 Normal | Administrator searches by actor, action, document type, result and time | CREATE_ROLE event returned with its actor snapshot', async () => {
  const event = await m.AuditLog.findById(roleEventId).orFail();
  const from = new Date(event.occurredAt.getTime() - 60000).toISOString();
  const to = new Date(event.occurredAt.getTime() + 60000).toISOString();
  const res = await call('GET', `/system/audit-logs?action=CREATE_ROLE&actorId=${admin._id}&subjectType=roles&result=SUCCESS&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=100`, { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = res.data.items.find(item => item.id === roleEventId);
  assert.ok(row);
  assert.equal(row.actionLabel, 'Tạo vai trò');
  assert.equal(row.subjectLabel, 'Vai trò');
  assert.equal(row.actor.id, String(admin._id));
  assert.deepEqual(row.actorSnapshot, { username: 'bh.admin', roleCode: 'ADMIN' });
  assert.ok(res.data.items.every(item => item.action === 'CREATE_ROLE' && item.subjectType === 'roles' && item.result === 'SUCCESS'));
});
run('ITC-BH-180 | UC-167 Normal | Options and free-text search expose known actions, subjects and actors | CREATE_ROLE options; search by subject id, document code and free text', async () => {
  const options = await call('GET', '/system/audit-logs/options', { as: admin });
  assert.equal(options.status, 200);
  assert.ok(options.data.actions.some(entry => entry.value === 'CREATE_ROLE'));
  assert.ok(options.data.subjectTypes.some(entry => entry.value === 'roles'));
  assert.ok(options.data.actors.some(entry => entry.value === String(admin._id)));
  const search = await call('GET', '/system/audit-logs?search=' + encodeURIComponent(roleId), { as: admin });
  assert.equal(search.status, 200);
  assert.ok(search.data.items.some(item => item.id === roleEventId));
  // Free text that is neither an ObjectId nor a document code must not be cast to subjectId (was a 500).
  const byAction = await call('GET', '/system/audit-logs?search=CREATE_ROLE', { as: admin });
  assert.equal(byAction.status, 200);
  assert.ok(byAction.data.items.some(item => item.id === roleEventId));
  const plain = await call('GET', '/system/audit-logs?search=' + encodeURIComponent('no such phrase here'), { as: admin });
  assert.equal(plain.status, 200);
  assert.equal(plain.data.total, 0);
  // A document code (stocktake KK-...) is still matched exactly against subjectId.
  const docEvent = await appendAudit({ actorId: admin._id, action: 'BH_IT2_DOC_SEARCH', entityType: 'stocktakes', entityId: stocktakeId });
  const byCode = await call('GET', '/system/audit-logs?search=' + encodeURIComponent(stocktakeId), { as: admin });
  assert.equal(byCode.status, 200, JSON.stringify(byCode.body));
  assert.ok(byCode.data.items.some(item => item.id === String(docEvent._id)));
});
run('ITC-BH-181 | UC-167 Abnormal | A warehouse staff member and an anonymous caller cannot read audit logs | 403/401', async () => {
  assert.equal((await call('GET', '/system/audit-logs', { as: worker })).status, 403);
  assert.equal((await call('GET', '/system/audit-logs/options', { as: worker })).status, 403);
  assert.equal((await call('GET', '/system/audit-logs')).status, 401);
});
run('ITC-BH-182 | UC-167 Boundary | Malformed filters are rejected and an unknown action returns no rows | 400 / empty list', async () => {
  assert.equal((await call('GET', '/system/audit-logs?actorId=bad', { as: admin })).status, 400);
  assert.equal((await call('GET', '/system/audit-logs?limit=101', { as: admin })).status, 400);
  const none = await call('GET', '/system/audit-logs?action=NOT_AN_ACTION', { as: admin });
  assert.equal(none.status, 200);
  assert.equal(none.data.total, 0);
});

// ---------------------------------------------------------------- UC-168 View Audit Log Details
run('ITC-BH-183 | UC-168 Normal | Administrator opens the role creation event | Changes, actor, target and time are returned', async () => {
  const res = await call('GET', '/system/audit-logs/' + roleEventId, { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.data.id, roleEventId);
  assert.equal(res.data.subjectId, roleId);
  assert.equal(res.data.subjectType, 'roles');
  assert.equal(res.data.actor.id, String(admin._id));
  assert.equal(res.data.actorSnapshot.roleCode, 'ADMIN');
  assert.ok(res.data.occurredAt);
  assert.ok(res.data.changes.some(change => change.field === 'code' && change.after === 'BH_IT2_REVIEWER'));
});
run('ITC-BH-184 | UC-168 Normal | Credential fields of an older event are masked at read time | [ĐÃ ẨN] for password/token/otp/nested secret, raw DB value unchanged', async () => {
  const seeded = await m.AuditLog.create({
    eventKey: key(), actorType: 'SYSTEM', action: 'UPDATE_SYSTEM_SETTINGS', result: 'SUCCESS',
    subjectType: 'app_settings', subjectId: new mongoose.Types.ObjectId(),
    changes: [
      { field: 'passwordHash', before: '$2b$10$old', after: '$2b$10$new' },
      { field: 'accessToken', before: 'tok-old', after: 'tok-new' },
      { field: 'otp', before: '111111', after: '222222' },
      { field: 'passed', before: 'no', after: 'yes' },
      { field: 'config', before: { secretKey: 's1', label: 'A' }, after: { secretKey: 's2', label: 'B' } },
    ],
    occurredAt: new Date(), recordedAt: new Date(),
  });
  maskedAuditId = String(seeded._id);
  const res = await call('GET', '/system/audit-logs/' + maskedAuditId, { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const fields = Object.fromEntries(res.data.changes.map(change => [change.field, change]));
  assert.equal(fields.passwordHash.before, REDACTED);
  assert.equal(fields.passwordHash.after, REDACTED);
  assert.equal(fields.accessToken.after, REDACTED);
  assert.equal(fields.otp.after, REDACTED);
  assert.equal(fields.passed.after, 'yes');
  assert.equal(fields.config.after.secretKey, REDACTED);
  assert.equal(fields.config.after.label, 'B');
  const stored = await m.AuditLog.findById(maskedAuditId);
  assert.equal(stored.changes.find(change => change.field === 'passwordHash').after, '$2b$10$new');
});
run('ITC-BH-185 | UC-168 Abnormal | A warehouse staff member and an anonymous caller cannot open details | 403/401', async () => {
  assert.equal((await call('GET', '/system/audit-logs/' + roleEventId, { as: worker })).status, 403);
  assert.equal((await call('GET', '/system/audit-logs/' + roleEventId)).status, 401);
});
run('ITC-BH-186 | UC-168 Boundary | Malformed and unknown audit identifiers are not found | 404', async () => {
  assert.equal((await call('GET', '/system/audit-logs/not-an-id', { as: admin })).status, 404);
  assert.equal((await call('GET', '/system/audit-logs/' + key(), { as: admin })).status, 404);
});

// ---------------------------------------------------------------- UC-169 View and Resolve Error Logs
run('ITC-BH-187 | UC-169 Normal | Administrator lists open system errors and searches by message | Open error with status, count and source is returned', async () => {
  const res = await call('GET', '/system/error-logs?status=open', { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = res.data.items.find(item => item.id === openErrorId);
  assert.ok(row);
  assert.equal(row.statusCode, 500);
  assert.equal(row.source, 'HTTP');
  assert.equal(row.count, 2);
  assert.equal(row.resolvedAt, null);
  const searched = await call('GET', '/system/error-logs?status=open&search=' + encodeURIComponent('Lỗi kiểm thử B'), { as: admin });
  assert.equal(searched.status, 200);
  assert.equal(searched.data.total, 1);
});
run('ITC-BH-188 | UC-169 Normal | Administrator investigates and resolves an error | 200, resolvedAt/resolvedBy persisted with an audit event', async () => {
  const before = await auditCount('RESOLVE_ERROR_LOG');
  const res = await call('POST', '/system/error-logs/' + openErrorId + '/resolve', { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.data.resolvedAt);
  const stored = await m.ErrorLog.findById(openErrorId);
  assert.ok(stored.resolvedAt);
  assert.equal(String(stored.resolvedBy), String(admin._id));
  assert.equal(await auditCount('RESOLVE_ERROR_LOG'), before + 1);
  const event = await m.AuditLog.findOne({ action: 'RESOLVE_ERROR_LOG', subjectId: { $in: [new mongoose.Types.ObjectId(openErrorId), openErrorId] } }).orFail();
  assert.deepEqual(event.actorSnapshot.toObject(), { username: 'bh.admin', roleCode: 'ADMIN' });
});
run('ITC-BH-189 | UC-169 Boundary | Resolving the same error twice is idempotent | Original timestamp and actor kept, no second audit', async () => {
  const first = await m.ErrorLog.findById(openErrorId);
  const before = await auditCount('RESOLVE_ERROR_LOG');
  const again = await call('POST', '/system/error-logs/' + openErrorId + '/resolve', { as: admin });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.data.resolvedAt, first.resolvedAt.toISOString());
  const stored = await m.ErrorLog.findById(openErrorId);
  assert.equal(stored.resolvedAt.getTime(), first.resolvedAt.getTime());
  assert.equal(String(stored.resolvedBy), String(admin._id));
  assert.equal(await auditCount('RESOLVE_ERROR_LOG'), before);
  const resolved = await call('GET', '/system/error-logs?status=resolved', { as: admin });
  assert.ok(resolved.data.items.some(item => item.id === openErrorId && item.resolvedBy === 'BachHM bh.admin'));
});
run('ITC-BH-190 | UC-169 Abnormal | Non-admins and unknown errors are refused | 403/401/404', async () => {
  assert.equal((await call('GET', '/system/error-logs', { as: worker })).status, 403);
  assert.equal((await call('GET', '/system/error-logs', { as: owner })).status, 403);
  assert.equal((await call('GET', '/system/error-logs')).status, 401);
  assert.equal((await call('POST', '/system/error-logs/' + openErrorId + '/resolve', { as: worker })).status, 403);
  assert.equal((await call('POST', '/system/error-logs/' + key() + '/resolve', { as: admin })).status, 404);
  assert.equal((await call('POST', '/system/error-logs/bad/resolve', { as: admin })).status, 404);
});

// ---------------------------------------------------------------- UC-170 Manage API Endpoint Permissions
run('ITC-BH-191 | UC-170 Normal | First list synchronises discovered routes into the catalogue | SYSTEM rows persisted with names, modules and active state', async () => {
  const res = await call('GET', '/system/api-endpoints?page=1&limit=200', { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.data.total > 0);
  systemEndpointId = res.data.items.find(row => row.source === 'SYSTEM').id;
  assert.ok(systemEndpointId);
  const stored = await m.ApiEndpoint.findById(systemEndpointId);
  assert.equal(stored.source, 'SYSTEM');
  assert.equal(stored.isPresent, true);
  assert.equal(stored.isActive, true);
  assert.ok(res.data.modules.length > 0);
  assert.ok(res.data.summary.SYSTEM > 0);
});
run('ITC-BH-192 | UC-170 Normal | Administrator adds a manual API and edits its name, description and active state | MANUAL row and update audit are persisted', async () => {
  const create = await call('POST', '/system/api-endpoints', { as: admin, body: { method: 'GET', url: '/it2/manual', name: 'BachHM manual', description: 'Manual entry', module: 'it2' } });
  assert.equal(create.status, 200, JSON.stringify(create.body));
  manualEndpointId = create.data.id;
  const row = await m.ApiEndpoint.findById(manualEndpointId);
  assert.equal(row.source, 'MANUAL');
  assert.equal(row.isPresent, true);
  assert.equal(String(row.updatedBy), String(admin._id));
  const update = await call('PATCH', '/system/api-endpoints/' + manualEndpointId, { as: admin, body: { name: 'BachHM renamed', description: 'Updated by admin', isActive: false } });
  assert.equal(update.status, 200, JSON.stringify(update.body));
  const stored = await m.ApiEndpoint.findById(manualEndpointId);
  assert.equal(stored.name, 'BachHM renamed');
  assert.equal(stored.description, 'Updated by admin');
  assert.equal(stored.isActive, false);
  const event = await m.AuditLog.findOne({ action: 'UPDATE_API_ENDPOINT', subjectId: { $in: [new mongoose.Types.ObjectId(manualEndpointId), manualEndpointId] } }).orFail();
  assert.ok(event.changes.some(change => change.field === 'name' && change.after === 'BachHM renamed'));
  assert.deepEqual(event.actorSnapshot.toObject(), { username: 'bh.admin', roleCode: 'ADMIN' });
});
run('ITC-BH-193 | UC-170 Normal | Synchronisation keeps admin edits and flags a route that disappeared | Discovered row unchanged, stale row isPresent=false', async () => {
  ghostEndpointId = String((await m.ApiEndpoint.create({ method: 'GET', url: '/it2/removed', name: 'Removed route', source: 'SYSTEM', isPresent: true, isActive: true }))._id);
  await m.ApiEndpoint.updateOne({ _id: systemEndpointId }, { $set: { name: 'Admin named endpoint' } });
  const before = await m.ApiEndpoint.countDocuments();
  const sync = await call('POST', '/system/api-endpoints/sync', { as: admin });
  assert.equal(sync.status, 200, JSON.stringify(sync.body));
  assert.ok(sync.data.discovered > 0);
  assert.equal(sync.data.inserted, 0);
  assert.ok(sync.data.missing >= 1);
  assert.equal((await m.ApiEndpoint.countDocuments()), before);
  assert.equal((await m.ApiEndpoint.findById(systemEndpointId)).name, 'Admin named endpoint');
  assert.equal((await m.ApiEndpoint.findById(ghostEndpointId)).isPresent, false);
  assert.equal(await auditCount('SYNC_API_CATALOGUE') >= 1, true);
});
run('ITC-BH-194 | UC-170 Abnormal | Non-admins cannot manage the catalogue and duplicate manual rows are refused | 403 and 409', async () => {
  assert.equal((await call('GET', '/system/api-endpoints', { as: owner })).status, 403);
  assert.equal((await call('POST', '/system/api-endpoints/sync', { as: owner })).status, 403);
  assert.equal((await call('POST', '/system/api-endpoints', { as: owner, body: { url: '/it2/x', name: 'Owner entry' } })).status, 403);
  assert.equal((await call('PATCH', '/system/api-endpoints/' + manualEndpointId, { as: owner, body: { name: 'Owner edit' } })).status, 403);
  assert.equal((await call('DELETE', '/system/api-endpoints/' + manualEndpointId, { as: owner })).status, 403);
  const duplicate = await call('POST', '/system/api-endpoints', { as: admin, body: { method: 'GET', url: '/it2/manual', name: 'Duplicate entry' } });
  assert.equal(duplicate.status, 409);
  assert.equal(await m.ApiEndpoint.countDocuments({ method: 'GET', url: '/it2/manual' }), 1);
});
run('ITC-BH-195 | UC-170 Boundary | Discovered URLs are immutable, manual-only deletion is enforced and filters work | 400 for protected edits, filtered rows otherwise', async () => {
  assert.equal((await call('PATCH', '/system/api-endpoints/' + systemEndpointId, { as: admin, body: { url: '/it2/renamed' } })).status, 400);
  assert.equal((await call('DELETE', '/system/api-endpoints/' + systemEndpointId, { as: admin })).status, 400);
  assert.equal((await call('POST', '/system/api-endpoints', { as: admin, body: { url: '/it2/strict', name: 'Strict', surprise: 1 } })).status, 400);
  assert.equal((await call('PATCH', '/system/api-endpoints/not-an-id', { as: admin, body: { name: 'Bad id' } })).status, 400);
  const filtered = await call('GET', '/system/api-endpoints?source=MANUAL&status=inactive&method=GET&module=it2&search=renamed', { as: admin });
  assert.equal(filtered.status, 200);
  assert.equal(filtered.data.total, 1);
  assert.equal(filtered.data.items[0].id, manualEndpointId);
});

// ---------------------------------------------------------------- UC-171 View System Monitor
run('ITC-BH-196 | UC-171 Normal | Administrator sees service status, host, request counters and DB ping | OK state matches the connected database and error counts', async () => {
  const res = await call('GET', '/system/monitor', { as: admin });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.data.server.status, 'OK');
  assert.equal(res.data.database.state, 1);
  assert.equal(typeof res.data.database.pingMs, 'number');
  assert.ok(res.data.server.hostname);
  assert.ok(Array.isArray(res.data.server.loadAverage));
  assert.ok(res.data.server.node);
  assert.ok(res.data.requests.total > 0);
  assert.ok(res.data.requests.errors4xx > 0);
  assert.equal(res.data.errors.open, await m.ErrorLog.countDocuments({ resolvedAt: null }));
  assert.ok('emailEnabled' in res.data.background);
});
run('ITC-BH-197 | UC-171 Normal | Recent error statistics follow the persisted error log after resolution | Open count decreased and still equals the DB count', async () => {
  const before = (await call('GET', '/system/monitor', { as: admin })).data.errors.open;
  const other = await m.ErrorLog.findOne({ fingerprint: 'it2-open-b' }).orFail();
  await call('POST', '/system/error-logs/' + other._id + '/resolve', { as: admin });
  const res = await call('GET', '/system/monitor', { as: admin });
  assert.equal(res.status, 200);
  assert.equal(res.data.errors.open, before - 1);
  assert.equal(res.data.errors.open, await m.ErrorLog.countDocuments({ resolvedAt: null }));
  assert.equal(res.data.errors.last24h, await m.ErrorLog.countDocuments({ lastSeenAt: { $gte: new Date(Date.now() - 86400000) } }));
});
run('ITC-BH-198 | UC-171 Abnormal | A warehouse staff member, an owner and an anonymous caller cannot monitor the server | 403/401', async () => {
  assert.equal((await call('GET', '/system/monitor', { as: worker })).status, 403);
  assert.equal((await call('GET', '/system/monitor', { as: owner })).status, 403);
  assert.equal((await call('GET', '/system/monitor')).status, 401);
});
run('ITC-BH-199 | UC-171 Boundary | A failed DB ping degrades the monitor instead of failing the request | 200 with DEGRADED state and a restored OK state afterwards', async () => {
  const db = mongoose.connection.db;
  const originalAdmin = db.admin;
  db.admin = () => ({ command: async () => { throw new Error('stubbed DB ping failure'); } });
  try {
    const res = await call('GET', '/system/monitor', { as: admin });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.data.server.status, 'DEGRADED');
    assert.equal(res.data.database.state, 0);
    assert.equal(res.data.database.stateLabel, 'Không phản hồi');
  } finally {
    db.admin = originalAdmin;
  }
  const restored = await call('GET', '/system/monitor', { as: admin });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.server.status, 'OK');
});
