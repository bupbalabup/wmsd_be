import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { rackGeometry } from '../src/models/capacity.js';
import { ROLE_PERMISSIONS } from '../src/seeds/data/permissions.data.js';
import { createSalesOrder } from '../src/modules/sales-orders/sales-create.service.js';
import { createIssue, postIssue } from '../src/modules/goods-issues/goods-issue.service.js';
import { complete, setDeliveredQuantities } from '../src/modules/goods-issues/direct-sales.service.js';
import { changeReturnDraft, createCustomerReturn } from '../src/modules/return-workflows/native.service.js';
import { traceRecords } from '../src/modules/return-workflows/native.trace.js';
import { detail, traceLot } from '../src/modules/return-workflows/native.read.js';
import { lookup } from '../src/modules/return-workflows/native.lookup.js';

const key = () => new mongoose.Types.ObjectId().toString();
test('two shipments of one purchase request supply one return with independent receipt and lot caps', { skip: process.env.RUN_GOODS_ISSUE_TESTS !== '1' }, async () => {
 const port = process.env.MONGODB_TEST_PORT || 27018, repl = process.env.MONGODB_TEST_REPLICA_SET || 'hieudt-test';
 await mongoose.connect(`mongodb://127.0.0.1:${port}/return_order_test_${key()}?replicaSet=${repl}`);
 try {
  for (const model of new Set(Object.values(m).filter(value => value?.modelName))) { await model.createCollection(); await model.createIndexes(); }
  const permissions = await m.Permission.insertMany([...new Set([...ROLE_PERMISSIONS.SALES, ...ROLE_PERMISSIONS.WAREHOUSE])].map(code => ({ code, name: code })));
  const warehouse = await m.Warehouse.create({ code: 'W1', name: 'Test', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' });
  async function actor(code) {
   const role = await m.Role.create({ code, name: code, permissionIds: permissions.filter(p => ROLE_PERMISSIONS[code].includes(p.code)).map(p => p._id) });
   const user = await m.User.create({ username: code.toLowerCase(), fullName: code, passwordHash: 'test', roleId: role._id, warehouseIds: [warehouse._id] });
   return user.populate({ path: 'roleId', populate: { path: 'permissionIds' } });
  }
  const sales = await actor('SALES'), worker = await actor('WAREHOUSE');
  await m.Uom.create([{ code: 'PIECE', name: 'Viên' }, { code: 'CARTON', name: 'Hộp', isCarton: true }]);
  const category = await m.Category.create({ code: 'TILE', name: 'Tiles' });
  const product = await m.Product.create({ sku: 'TILE', name: 'Tiles', manufacturerCode: 'T', categoryId: category._id, color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product._id, manufacturerLot: 'LOT-A', identificationStatus: 'VERIFIED', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
   stacking: { cartonsPerLayer: 1, maxLayers: 3, lengthMm: '650', widthMm: '650', baseHeightMm: '50', layerHeightMm: '50' } });
  const balances = [];
  for (const code of ['B1', 'B2', 'B3']) {
   const bin = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code, locationType: 'STORAGE', isPickable: true, usableLengthMm: '700', usableWidthMm: '700',
    rack: { code, level: 1, bay: 1, heightMm: '160', liftMm: '10' } });
   const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: bin._id });
   const cartons = code === 'B3' ? 1 : 2;
   const quantityBase = String(cartons * 4);
   balances.push(await m.InventoryBalance.create({ holdingPointId: point._id, batchId: batch._id, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase, version: 1,
    packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: cartons, quantityBase, packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' }, createdBy: worker._id }] }));
  }
  const makeOrder = () => createSalesOrder(sales, { idempotencyKey: key(), customerName: 'A', customerPhone: '0901234567', currencyCode: 'VND', lines: [{ productId: product.id, lotId: batch.id, quantity: '8', unitSellingPrice: '1' }] });
  const order = await makeOrder(), other = await makeOrder();
  async function ship(orderId, balance, checkCapacity = false) {
   const doc = await m.SalesOrder.findById(orderId);
   const created = await createIssue(worker, { idempotencyKey: key(), expectedVersion: doc.version, warehouseId: warehouse.id, salesOrderId: orderId, lines: [{ salesOrderLineId: doc.items[0].id, sourceBalanceId: balance.id, qtyBase: '4' }] });
   let issue = await m.SalesGoodsIssue.findById(created.id);
   await postIssue(worker, issue.id, { expectedVersion: issue.version, idempotencyKey: key(), recipientName: 'Driver' });
   issue = await m.SalesGoodsIssue.findById(created.id);
   await setDeliveredQuantities(worker, issue.id, { expectedVersion: issue.version, idempotencyKey: key(), lines: [{ lineId: String(issue.items[0]._id), qtyBase: '3' }] });
   issue = await m.SalesGoodsIssue.findById(created.id);
   const remaining = Number(String(balance.quantityBase)) - 4;
   assert.equal(String((await m.InventoryBalance.findById(balance.id)).quantityBase), String(remaining));
   const completion = { expectedVersion: issue.version, idempotencyKey: key() };
   if (checkCapacity) {
    const point = await m.StockHoldingPoint.findById(balance.holdingPointId);
    await m.WarehouseLocation.updateOne({ _id: point.locationId }, { 'rack.heightMm': '159' });
    const slot = await m.WarehouseLocation.findById(point.locationId);
    for (const [name, fit] of [
     ['old measurement', { measuredLoad: { lengthMm: '650', widthMm: '650', heightMm: '100' }, fitAcceptedFor: null }],
     ['old approval', { measuredLoad: null, fitAcceptedFor: rackGeometry(slot) }],
    ]) {
     await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: fit });
     await assert.rejects(complete(worker, issue.id, completion), /cao khả dụng 149 mm/, name);
     assert.equal(await m.FailedDeliveryReceipt.countDocuments({ 'header.goodsIssueId': issue._id }), 0);
     const rejected = await m.SalesGoodsIssue.findById(issue.id);
     assert.equal(rejected.header.completedAt, undefined);
     assert.equal((rejected.customerReceipts ?? []).length, 0);
     const unchanged = await m.InventoryBalance.findById(balance.id);
     assert.equal(String(unchanged.quantityBase), String(remaining));
     assert.equal(unchanged.fitAcceptedFor, fit.fitAcceptedFor);
     assert.equal(unchanged.measuredLoad?.heightMm?.toString(), fit.measuredLoad?.heightMm);
    }
    await m.WarehouseLocation.updateOne({ _id: point.locationId }, { 'rack.heightMm': '160' });
   }
   await complete(worker, issue.id, completion);
   assert.equal((await complete(worker, issue.id, completion)).replayed, true);
   assert.equal(await m.FailedDeliveryReceipt.countDocuments({ 'header.goodsIssueId': issue._id, workflowStatus: 'POSTED' }), 1);
   const restored = await m.InventoryBalance.findById(balance.id);
   assert.equal(String(restored.quantityBase), String(remaining + 1));
   assert.equal(restored.fitAcceptedFor, null);
   assert.equal(restored.measuredLoad, null);
   return issue;
  }
  const first = await ship(order.id, balances[0]), second = await ship(order.id, balances[1], true), unrelated = await ship(other.id, balances[2]);
  const trace = await traceRecords(worker,batch.id,{section:'documents',page:1,limit:25});
  assert.ok(trace.items.some(row=>row._id===order.id));
  assert.ok((await traceLot(worker,batch.id)).documents.some(row=>row._id===order.id));
  const filters = { warehouseId: warehouse.id, page: 1, limit: 10 };
  const orders = await lookup(sales, { ...filters, kind: 'return-orders' });
  assert.equal(orders.total, 2);
  const orderOption = orders.items.find(row => row._id === order.id);
  assert.equal(orderOption?.customerName, 'A');
  assert.equal(orderOption?.customerPhone, '0901234567');
  const linked = await lookup(sales, { page: 1, limit: 10, kind: 'return-orders', salesOrderId: order.id, documentId: first.id });
  assert.deepEqual(linked.items.map(row => [row._id, row.warehouseIds]), [[order.id, [warehouse.id]]]);
  assert.equal((await lookup(sales, { page: 1, limit: 10, kind: 'return-orders', salesOrderId: order.id, documentId: unrelated.id })).total, 0);
  const otherSeller = await m.User.create({ username: 'sales2', fullName: 'Other', passwordHash: 'test', roleId: sales.roleId._id, warehouseIds: [warehouse._id] });
  await otherSeller.populate({ path: 'roleId', populate: { path: 'permissionIds' } });
  assert.equal((await lookup(otherSeller, { ...filters, kind: 'return-orders' })).total, 0);
  const sources = await lookup(sales, { ...filters, kind: 'sources', purpose: 'customer-returns', salesOrderId: order.id });
  assert.deepEqual(sources.items.map(r => r.documentId).sort(), [first.id, second.id].sort());
  const independent = await lookup(sales, { ...filters, kind: 'sources', purpose: 'customer-returns', withoutSalesOrder: 'true' });
  assert.equal(independent.total, 0);
  const line = issue => ({ salesIssueLineId: String(issue.items[0]._id), lotId: batch.id, qtyBase: '2', reason: 'Returned' });
  const input = { warehouseId: warehouse.id, salesOrderId: order.id, lines: [line(first), line(second)], idempotencyKey: key() };
  await assert.rejects(createCustomerReturn(sales, { ...input, lines: [line(first), line(unrelated)] }), /không thuộc yêu cầu/);
  await assert.rejects(createCustomerReturn(sales, { ...input, lines: [line(first), { ...line(second), qtyBase: '4' }] }), /Vượt lượng/);
  await assert.rejects(createCustomerReturn(otherSeller, input));
  await assert.rejects(createCustomerReturn(sales, { ...input, warehouseId: key() }));
  await assert.rejects(createCustomerReturn(sales, { ...input, lines: [line(first), { ...line(second), lotId: key() }] }), /Chọn đúng lô/);
  assert.equal(await m.ReturnQuantityClaim.countDocuments(), 0);
  const draft = await createCustomerReturn(sales, { ...input, idempotencyKey: key(), saveDraft: true, note: 'General return note' });
  let saved = await detail(sales, 'customer-returns', draft.id);
  assert.equal(saved.header.customerPhone, '0901234567');
  assert.equal(saved.note, 'General return note');
  for (const [fields, expected] of [[{ customerPhone: '0907654321' }, '0907654321'], [{}, '0907654321'], [{ customerPhone: '' }, ''], [{}, '']]) {
   await changeReturnDraft(m.CustomerReturn, sales, draft.id, { ...input, ...fields, idempotencyKey: key(), expectedVersion: saved.version }, 'edit');
   saved = await detail(sales, 'customer-returns', draft.id);
   assert.equal(saved.header.customerPhone, expected);
   assert.equal(saved.note, 'General return note');
  }
  await changeReturnDraft(m.CustomerReturn, sales, draft.id, { ...input, note: 'Revised note', idempotencyKey: key(), expectedVersion: saved.version }, 'edit');
  saved = await detail(sales, 'customer-returns', draft.id);
  assert.equal(saved.note, 'Revised note');
  assert.equal(saved.items[0].details.reason, 'Returned');
  await changeReturnDraft(m.CustomerReturn, sales, draft.id, { ...input, note: '', idempotencyKey: key(), expectedVersion: saved.version }, 'edit');
  assert.equal((await detail(sales, 'customer-returns', draft.id)).note, '');
  assert.equal((await m.SalesOrder.findById(order.id)).header.customerPhone, '0901234567');
  const created = await createCustomerReturn(sales, input);
  assert.equal((await createCustomerReturn(sales, input)).id, created.id);
  const result = await detail(sales, 'customer-returns', created.id);
  assert.deepEqual(result.items.map(item => [item.packageUnit, item.baseUnitsPerPackage]),
   result.items.map(item => [item.packagingSnapshot?.packageUnit ?? 'CARTON', '4']));
  assert.deepEqual(result.sourceOrders.map(o => o.id), [order.id]);
  assert.deepEqual(result.sourceIssues.map(i => i.id).sort(), [first.id, second.id].sort());
  assert.equal(await m.ReturnQuantityClaim.countDocuments(), 2);
  const claimedSources = await lookup(sales, { ...filters, kind: 'sources', purpose: 'customer-returns', salesOrderId: order.id });
  for (const source of claimedSources.items) {
   assert.deepEqual(source.returnAllowance, { basis: 'RECEIVED', basisQty: '3', claimedQty: '2' });
   assert.equal(source.availableQty, '1');
   assert.deepEqual(source.sourceLots.map(lot => [lot.quantityBase, lot.claimedQty, lot.availableQty, lot.baseUnitsPerPackage]), [['4', '2', '2', '4']]);
   assert.equal(source.baseUnitsPerPackage, '4');
  }
  const lastUnit = { ...input, lines: [{ ...line(first), qtyBase: '1' }, { ...line(second), qtyBase: '1' }] };
  const attempts = await Promise.allSettled([key(),key()].map(idempotencyKey => createCustomerReturn(sales, { ...lastUnit, idempotencyKey })));
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(await m.ReturnQuantityClaim.countDocuments(), 4);
 } finally { await mongoose.connection.dropDatabase(); await mongoose.disconnect(); }
});
