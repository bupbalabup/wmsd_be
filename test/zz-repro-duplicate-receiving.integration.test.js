// TEMP repro: one physical delivery recorded twice through "new inspection" + "correct old inspection".
import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { PERMISSION_CATALOGUE, ROLE_PERMISSIONS } from '../src/seeds/data/permissions.data.js';
import * as rr from '../src/modules/replenishments/replenishment.commands.js';
import * as po from '../src/modules/purchase-orders/purchase-order.commands.js';
import { purchaseOrderQuantities } from '../src/modules/purchase-orders/purchase-order.service.js';
import * as receiving from '../src/modules/goods-inspections/goods-inspection.service.js';
import * as purchaseReceipt from '../src/modules/goods-receipts/purchase-receipt.service.js';
import * as custody from '../src/modules/custody/custody.service.js';
import * as correction from '../src/modules/goods-inspections/goods-inspection.correction.js';
import * as reversals from '../src/modules/stock-reversals/stock-reversal.service.js';

const enabled = process.env.RUN_NATIVE_API_TESTS === '1';
let owner, worker, accountant, warehouse, product, batch, supplier, receivingLocation, custodyLocation;
const key = () => new mongoose.Types.ObjectId().toString();
const op = () => ({ operationKey: key() });

test.before(async () => {
  if (!enabled) return;
  await mongoose.connect(`mongodb://127.0.0.1:27017/wmsd_api_test_${key()}?replicaSet=rs0`, { serverSelectionTimeoutMS: 5000 });
  for (const Model of m.models.values()) {
    await Model.createCollection();
    const indexes = Model.schema.indexes().map(([k, o]) => ({ key: k, ...o }));
    if (indexes.length) await Model.collection.createIndexes(indexes);
  }
  await m.Uom.create([{ code: 'PIECE', name: 'Viên' }, { code: 'BOX', name: 'Thùng', isCarton: true }]);
  const permissions = await m.Permission.insertMany(PERMISSION_CATALOGUE.map(p => ({ code: p.code, description: p.description, name: p.code })));
  warehouse = await m.Warehouse.create({ code: 'TEST', name: 'Test', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' });
  const users = [];
  for (const code of ['OWNER', 'WAREHOUSE', 'ACCOUNTANT']) {
    const role = await m.Role.create({ code, name: code, permissionIds: permissions.filter(p => ROLE_PERMISSIONS[code].includes(p.code)).map(p => p._id) });
    const u = await m.User.create({ username: code.toLowerCase(), fullName: code, passwordHash: 'x', roleId: role._id, warehouseIds: [warehouse._id] });
    users.push(await m.User.findById(u._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } }));
  }
  [owner, worker, accountant] = users;
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  product = await m.Product.create({ sku: 'T', name: 'Tile', manufacturerCode: 'T', categoryId: category._id, color: 'W', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  batch = await m.ProductBatch.create({ productId: product._id, manufacturerLot: 'B1', identificationStatus: 'VERIFIED', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  supplier = await m.Supplier.create({ code: 'SUP', name: 'Supplier', status: 'ACTIVE' });
  receivingLocation = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'IN', locationType: 'RECEIVING', usableLengthMm: '5000', usableWidthMm: '5000' });
  custodyLocation = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'CU', locationType: 'CUSTODY', usableLengthMm: '5000', usableWidthMm: '5000' });
});
test.after(async () => {
  if (!enabled) return;
  if (!mongoose.connection.name.startsWith('wmsd_api_test_')) throw Error('Unsafe test DB');
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function openPo(qty) {
  const body = { creationKey: key(), action: 'SUBMIT', warehouseId: String(warehouse._id), neededOn: '2026-12-01', triggerReason: 'Repro',
    lines: [{ productId: String(product._id), lotId: String(batch._id), enteredUnit: 'PIECE', enteredQty: qty, reasonNote: 'Repro' }] };
  const assessed = await rr.evaluateReplenishment(worker, body);
  body.lines = body.lines.map((l, i) => assessed[i].warningRequired ? { ...l, independentNeedConfirmed: true, independentNeedReason: 'Repro need' } : l);
  const created = await rr.createReplenishment(worker, body);
  let request = await m.ReplenishmentRequest.findById(created.id);
  await rr.reviewReplenishment(owner, created.id, { ...op(), expectedVersion: request.version, decision: 'APPROVE', reason: 'Repro',
    lines: request.items.map(i => ({ lineId: String(i._id), approvedQtyBase: qty })) });
  request = await m.ReplenishmentRequest.findById(created.id);
  const order = await po.createPurchaseOrder(accountant, { creationKey: key(), warehouseId: String(warehouse._id), supplierId: String(supplier._id),
    expectedOn: '2026-12-01', currency: 'VND', lines: [{ rrLineId: String(request.items[0]._id), approvalId: String(request.header.latestDecisionId), uomCode: 'PIECE', enteredQty: qty, priceUnit: 'PIECE', unitPurchasePrice: '1000' }] });
  await po.confirmPurchaseOrder(accountant, order.id, { ...op(), expectedVersion: 1 });
  return order.id;
}

const lines = (poDoc, accept, held) => [
  ...(accept ? [{ poLineId: String(poDoc.items[0]._id), lotId: String(batch._id), enteredUnit: 'PIECE', enteredQty: accept, qualityCode: 'GOOD', ownershipDecision: 'ACCEPT', packagingCondition: 'LOOSE' }] : []),
  ...(held ? [{ poLineId: String(poDoc.items[0]._id), lotId: String(batch._id), enteredUnit: 'PIECE', enteredQty: held, qualityCode: 'DAMAGED', ownershipDecision: 'CUSTODY', packagingCondition: 'LOOSE' }] : []),
];

// Confirms an inspection, then posts its GR and custody receipt.
async function confirmAndPost(inspectionId, poId) {
  const inspected = await m.GoodsInspection.findById(inspectionId);
  const confirmed = await receiving.confirmInspection(worker, inspectionId, { ...op(), expectedVersion: inspected.version,
    expectedPoVersion: (await m.PurchaseOrder.findById(poId)).version,
    destinations: inspected.items.filter(i => i.details.ownershipDecision === 'ACCEPT').map(i => ({ inspectionItemId: String(i._id), locationId: String(receivingLocation._id) })) });
  const out = {};
  const gr = confirmed.resultRefs.find(r => r.documentType === 'goods_receipts');
  if (gr) {
    await purchaseReceipt.postReceipt(worker, gr.documentId, { ...op(), expectedVersion: 1, expectedPoVersion: (await m.PurchaseOrder.findById(poId)).version });
    out.receipt = await m.PurchaseReceipt.findById(gr.documentId);
  }
  const cr = confirmed.resultRefs.find(r => r.documentType === 'custody_receipts');
  if (cr) {
    const d = await m.CustodyReceipt.findById(cr.documentId);
    await custody.postCustodyReceipt(worker, d._id, { ...op(), expectedVersion: d.version, destinations: d.items.map(i => ({ lineId: String(i._id), locationId: String(custodyLocation._id) })) });
    out.custody = await m.CustodyReceipt.findById(d._id);
  }
  return out;
}

async function newInspection(poId, accept, held) {
  const poDoc = await m.PurchaseOrder.findById(poId);
  const created = await receiving.createInspection(worker, poId, { creationKey: key(), expectedPoVersion: poDoc.version,
    arrivedAt: new Date().toISOString(), lines: lines(poDoc, accept, held) });
  return created.id;
}

const received = async poId => (await purchaseOrderQuantities(await m.PurchaseOrder.findById(poId)))[0].receivedQtyBase;
const stock = async (ownerType) => (await m.InventoryBalance.find({ batchId: batch._id, ownerType })).reduce((s, b) => s + Number(String(b.quantityBase)), 0);

test('A: một lần giao 4 viên bị ghi nhận 8 viên qua đợt kiểm mới + sửa phiếu kiểm cũ', { skip: !enabled }, async () => {
  const poId = await openPo('8');
  const firstIns = await newInspection(poId, '4');
  const { receipt } = await confirmAndPost(firstIns, poId);
  assert.equal(await received(poId), '4');

  // Phát hiện sai -> đảo phiếu nhập.
  await reversals.reverseReceipt(worker, receipt._id, { ...op(), expectedVersion: receipt.version,
    expectedPoVersion: (await m.PurchaseOrder.findById(poId)).version, reason: 'Ghi sai' });
  assert.equal(await received(poId), '0');

  // Người 1: tạo đợt kiểm mới từ PO cho chính lần giao đó.
  await confirmAndPost(await newInspection(poId, '4'), poId);
  assert.equal(await received(poId), '4');

  // Người 2: sửa phiếu kiểm cũ. Preflight có chặn không?
  const preflight = await correction.correctionPreflight(worker, firstIns);
  console.log('A preflight phiếu kiểm cũ:', JSON.stringify(preflight));
  const oldIns = await m.GoodsInspection.findById(firstIns);
  const poDoc = await m.PurchaseOrder.findById(poId);
  const replaced = await correction.replaceInspection(worker, firstIns, { ...op(), expectedVersion: oldIns.version, expectedPoVersion: poDoc.version,
    arrivedAt: new Date().toISOString(), reason: 'Sửa kết quả', lines: lines(poDoc, '4') });
  await confirmAndPost(replaced.id, poId);

  const after = await received(poId);
  console.log('A PO đã nhận:', after, '| tồn STORE:', await stock('STORE'), '| trạng thái PO:', (await m.PurchaseOrder.findById(poId)).workflowStatus);
  assert.equal(after, '8', 'lỗ hổng: 1 lần giao 4 viên thành 8');
});

test('B: hàng lỗi tạm giữ bị nhận giữ hộ 2 lần khi chỉ đảo phiếu nhập rồi kiểm lại từ PO', { skip: !enabled }, async () => {
  const poId = await openPo('8');
  const firstIns = await newInspection(poId, '4', '2');
  const { receipt, custody: held } = await confirmAndPost(firstIns, poId);
  assert.equal(held.workflowStatus, 'POSTED');
  const custodyBefore = await stock('SUPPLIER');

  await reversals.reverseReceipt(worker, receipt._id, { ...op(), expectedVersion: receipt.version,
    expectedPoVersion: (await m.PurchaseOrder.findById(poId)).version, reason: 'Ghi sai' });
  // Phiếu tạm giữ cũ vẫn POSTED; đợt kiểm mới tạm giữ lại 2 viên lỗi đó.
  await confirmAndPost(await newInspection(poId, '4', '2'), poId);

  const custodyAfter = await stock('SUPPLIER');
  console.log('B tồn giữ hộ NCC trước/sau:', custodyBefore, custodyAfter, '| PO đã nhận:', await received(poId));
  assert.equal(custodyAfter - custodyBefore, 2, 'lỗ hổng: 2 viên lỗi được giữ hộ 2 lần');
});
