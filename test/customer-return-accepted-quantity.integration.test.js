import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import * as service from '../src/modules/return-workflows/native.service.js';
import * as reads from '../src/modules/return-workflows/native.read.js';
import { processNotificationEvent } from '../src/modules/notifications/worker.js';
import { canReadSource, notificationHref } from '../src/modules/notifications/sources.js';
import { buildReviewedDemo } from '../src/seeds/rebuild/data.js';

const enabled = process.env.RUN_RETURNS_NATIVE_TESTS === '1';
const key = () => String(new mongoose.Types.ObjectId());
const evidence = { storageKey: 'isolated-test/return', checksum: 'a'.repeat(64), mediaType: 'image/png', sizeBytes: 100, originalName: 'return.png' };

test('an accepted-only return leaves the remainder open and reverses the same arrival', { skip: !enabled }, async () => {
  const db = `returns_test_${key()}`;
  const hilo = process.env.RUN_HIEUDT_TESTS === '1';
  await mongoose.connect(`mongodb://127.0.0.1:${hilo ? 27018 : 27017}/${db}?replicaSet=${hilo ? 'hieudt-test' : 'rs0'}`);
  try {
    const data = await buildReviewedDemo();
    for (const [name, Model] of m.models) {
      await Model.createCollection();
      if (data[name]?.length) await Model.collection.insertMany(data[name]);
      await Model.createIndexes();
    }
    const warehouse = await m.Warehouse.findOne({ code: 'WH01' }) ?? await m.Warehouse.findOne();
    const users = {};
    for (const code of ['OWNER', 'WAREHOUSE', 'SALES', 'ACCOUNTANT']) {
      const role = await m.Role.findOne({ code });
      const user = await m.User.findOne({ roleId: role._id }).populate('roleId');
      user.warehouseIds = [warehouse._id];
      await user.save();
      users[code] = user;
    }
    const receiving = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'CR-RECEIVING', locationType: 'STAGING', usableLengthMm: 5000, usableWidthMm: 5000 });
    const purchase = await m.PurchaseReceipt.findOne();
    const lot = await m.ProductBatch.findById(purchase.items[0].lotId);
    const external = new m.ExternalReference({
      sourceSystem: 'LEGACY-DELIVERY', referenceKind: 'HISTORICAL_DELIVERY', referenceNo: key(), referenceDate: new Date(),
      correlationId: key(), customerName: 'Customer return test', warehouseId: warehouse._id, status: 'VERIFIED',
      verifiedBy: users.ACCOUNTANT._id, verifiedAt: new Date(), items: [{ lineKey: '1', productId: lot.productId,
        lotId: lot._id, eligibleQty: '10', enteredUnit: purchase.items[0].baseUnitSnapshot,
        baseUnitSnapshot: purchase.items[0].baseUnitSnapshot, baseUnitsPerUnit: '1' }],
    });
    await reads.attachStored(external, evidence, users.ACCOUNTANT);
    await external.save();

    const result = await service.createCustomerReturn(users.SALES, { warehouseId: warehouse.id, idempotencyKey: key(),
      lines: [{ historicalExternalLineId: external.items[0].id, qtyBase: '10', reason: 'Unused stock' }] });
    const deliver = async () => {
      while (await processNotificationEvent(new Date(0))) { /* drain the test database */ }
    };
    const load = () => m.CustomerReturn.findById(result.id);
    let doc = await load();
    const cmd = (data) => ({ idempotencyKey: key(), expectedVersion: doc.version, note: 'Test return', ...data });
    await service.reviewCustomerRequest(users.OWNER, doc.id, { idempotencyKey: key(), expectedVersion: doc.version, decision: 'APPROVE' });
    doc = await load();
    await deliver();
    const inspectionNotice = await m.Notification.findOne({ recipientId: users.WAREHOUSE._id, type: 'REVIEW_CR_REQUEST' }).lean();
    assert.ok(inspectionNotice);
    assert.equal(notificationHref(inspectionNotice), `/returns/${encodeURIComponent(doc.id)}?inspection=inspect`);
    assert.equal(await canReadSource(users.WAREHOUSE, inspectionNotice), true);
    assert.equal(await canReadSource({ ...users.WAREHOUSE.toObject(), warehouseIds: [] }, inspectionNotice), false);
    const inspection = (quantity, qualityCode = 'GOOD') => cmd({ lines: [{ returnLineId: doc.items[0].id,
      qtyReceived: quantity, qualityCode, packagingCondition: 'LOOSE' }] });
    await assert.rejects(service.inspectCustomerReturn(users.WAREHOUSE, doc.id, inspection('4', 'DAMAGED')), /Chỉ nhập số lượng chấp nhận/);
    assert.equal((await load()).inspections.length, 0);
    await service.inspectCustomerReturn(users.WAREHOUSE, doc.id, inspection('6'));
    doc = await load();
    assert.equal(doc.workflowStatus, 'ACCEPTED');
    assert.equal(doc.inspections.length, 1);
    await deliver();
    const receiptNotice = await m.Notification.findOne({ recipientId: users.WAREHOUSE._id, type: 'INSPECT_CR' }).lean();
    const draft = await m.CustomerReturnReceipt.findOne({ 'header.returnId': doc._id, workflowStatus: 'DRAFT' });
    assert.ok(receiptNotice);
    assert.equal(notificationHref(receiptNotice), `/receipts/${encodeURIComponent(draft.id)}?kind=CUSTOMER_RETURN`);
    await assert.rejects(service.receiveCustomerReturn(users.WAREHOUSE, doc.id, cmd({ recipientName: 'Customer', lines: [] }), true), /không có bước bàn giao/);
    const post = async () => {
      const view = await reads.detail(users.WAREHOUSE, 'customer-returns', doc.id);
      assert.deepEqual(view.receivableLines.map(row => row.remainingQtyBase), ['6']);
      await service.receiveCustomerReturn(users.WAREHOUSE, doc.id, cmd({ lines: view.receivableLines.map(row => ({
        lineId: row.lineId, qtyBase: '6', locationId: receiving.id, qualityCode: 'GOOD',
      })) }));
      doc = await load();
    };
    await post();
    assert.equal(doc.workflowStatus, 'OPEN');
    const posted = await m.CustomerReturnReceipt.findOne({ 'header.returnId': doc._id, workflowStatus: 'POSTED' });
    assert.equal(String(posted.items[0].qtyBase), '6');
    await service.reverseCustomerReceipt(users.WAREHOUSE, doc.id, cmd({ documentId: posted.id }));
    doc = await load();
    const view = await reads.detail(users.WAREHOUSE, 'customer-returns', doc.id);
    assert.equal(doc.inspections.length, 1);
    assert.deepEqual(view.arrivalLineIds.map(id => String(doc.items.id(id).qtyBase)), ['4']);
    await post();
    await service.shortCloseCustomerReturn(users.SALES, doc.id, cmd({}));
    doc = await load();
    assert.equal(doc.workflowStatus, 'COMPLETED');
    assert.deepEqual(doc.shortClosure.lines.map(line => String(line.qtyBase)), ['4']);
    assert.deepEqual(doc.handbacks ?? [], []);
    const remainingRequest = () => service.createCustomerReturn(users.SALES, { warehouseId: warehouse.id, idempotencyKey: key(),
      lines: [{ historicalExternalLineId: external.items[0].id, qtyBase: '4', reason: 'Unused stock' }] });
    const racing = await remainingRequest();
    doc = await m.CustomerReturn.findById(racing.id).orFail();
    const attempts = await Promise.allSettled([
      service.reviewCustomerRequest(users.OWNER, doc.id, cmd({ decision: 'APPROVE' })),
      service.withdrawReturn(m.CustomerReturn, users.SALES, doc.id, cmd({})),
    ]);
    assert.equal(attempts.filter(row => row.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(row => row.status === 'rejected').reason.statusCode, 409);
    doc = await m.CustomerReturn.findById(doc.id).orFail();
    if (doc.workflowStatus === 'OPEN') await service.withdrawReturn(m.CustomerReturn, users.SALES, doc.id, cmd({}));

    const stockReturn = await remainingRequest();
    doc = await m.CustomerReturn.findById(stockReturn.id).orFail();
    await service.reviewCustomerRequest(users.OWNER, doc.id, cmd({ decision: 'APPROVE' }));
    doc = await m.CustomerReturn.findById(doc.id).orFail();
    const together = await service.inspectCustomerReturn(users.WAREHOUSE, doc.id, { ...inspection('4'), receiveNow: true });
    const receiptId = together.resultRefs.find(row => row.documentType === 'goods_receipts').documentId;
    const autoReceipt = await m.CustomerReturnReceipt.findById(receiptId).orFail();
    const storage = await m.WarehouseLocation.findById(autoReceipt.items[0].destinationLocationId).orFail();
    assert.equal(storage.locationType, 'STORAGE');
    assert.equal(autoReceipt.workflowStatus, 'POSTED');
    assert.equal(String(autoReceipt.items[0].qtyBase), '4');
    assert.equal(await m.CustomerReturnReceipt.countDocuments({ 'header.returnId': doc._id, workflowStatus: 'DRAFT' }), 0);
    assert.equal((await m.CustomerReturn.findById(doc.id)).workflowStatus, 'COMPLETED');
  } finally {
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
