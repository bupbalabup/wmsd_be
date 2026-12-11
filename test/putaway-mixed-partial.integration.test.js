// 09/12/2026 — Integration tests (Report 5.2): Mixed SKU storage, putaway recommendation and partial putaway
// confirmation (OPEN -> PARTIAL -> CONFIRMED), driven through the HTTP API on an isolated replica-set database.
// Starting stock comes from a purchase receipt into STAGING, which opens an empty PUTAWAY TO.
// Run: RUN_NATIVE_API_TESTS=1 MONGODB_TEST_PORT=<rs port> node --test test/putaway-mixed-partial.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { checkDestinationSpace } from '../src/modules/transfers/destination-capacity.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createPurchaseOrder, createLot, startApi,
  createDraft, receive, line, stockAt, okStatus,
} from './helpers/phase4-fixture.js';

const enc = (id) => encodeURIComponent(String(id));
const grOf = (res) => res.body?.data?.resultRefs?.find((ref) => ref.documentType === 'goods_receipts');
// Product 600 x 600 x 10 mm (3,600,000 mm³ per piece); warehouse clear height 4000 mm.
const BIN = { SMALL: ['600', '45'], MID: ['600', '90'], BIG: ['600', '600'], NARROW: ['300', '300'] }; // 30, 60, 400, 100 (does not fit) pieces

async function storage(fx, code, [usableLengthMm, usableWidthMm]) {
  return m.WarehouseLocation.create({ warehouseId: fx.warehouse._id, code: `${code}-${key().slice(-4)}`, locationType: 'STORAGE', usableLengthMm, usableWidthMm });
}

/** Purchase receipt of `boxes` cartons (10 pieces each) into STAGING; returns the PUTAWAY TO and the receipt line. */
async function receiveForPutaway(api, fx, { boxes = 10 } = {}) {
  const po = await createPurchaseOrder(fx, { pieces: [boxes * 10] });
  const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: String(boxes) })] });
  const res = await receive(api, draft, fx.worker);
  assert.ok(okStatus(res), JSON.stringify(res.body));
  const receipt = await m.GoodsReceipt.findById(grOf(res).documentId).orFail();
  const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id, 'header.taskKind': 'PUTAWAY' }).orFail();
  const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
  return { task, requirement, receipt, lineId: String(receipt.items[0]._id) };
}

const version = async (taskId) => (await m.TransferOrder.findById(taskId).orFail()).version;
async function confirm(api, fx, taskId, destinations, fields = {}) {
  return api('POST', `/warehouse-transfers/tasks/${enc(taskId)}/confirm`,
    { idempotencyKey: key(), expectedVersion: await version(taskId), destinations, ...fields }, fx.worker);
}
const suggestions = (api, fx, taskId) => api('GET', `/warehouse-transfers/tasks/${enc(taskId)}/putaway-suggestions`, undefined, fx.worker);
const postingCount = (taskId) => m.StockTransaction.countDocuments({ sourceType: 'transfer_orders', sourceId: taskId });
const quantities = (block) => [block.previouslyConfirmedQtyBase, block.confirmedQtyBase, block.remainingQtyBase];

/** A second product (same size) with its own lot, sharing the fixture's warehouse and users. */
async function otherProduct(fx) {
  const product = await m.Product.create({
    sku: `SKU-${key()}`, name: 'Gạch thử B', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  return { ...fx, product, lot: await createLot({ product, owner: fx.owner, piecesPerCarton: 10 }) };
}

describe('Putaway — Mixed SKU, gợi ý vị trí, cất hàng một phần', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB replica set)' }, () => {
  let api;
  let stopApi;
  before(async () => { await openDatabase(); ({ api, close: stopApi } = await startApi()); });
  after(async () => { try { await stopApi?.(); } finally { await closeDatabase(); } });

  test('luồng chính: gợi ý (không ghi DB) → cất 40 → PARTIAL → cất phần còn lại → CONFIRMED, ITR COMPLETED', async () => {
    const fx = await createFixture();
    const [small, mid, big, narrow] = await Promise.all(Object.entries(BIN).map(([code, size]) => storage(fx, code, size)));
    const { task, requirement, lineId } = await receiveForPutaway(api, fx, { boxes: 10 });

    const before = await version(task._id);
    const advice = await suggestions(api, fx, task._id);
    assert.equal(advice.status, 200, JSON.stringify(advice.body));
    const [row] = advice.body.data.lines;
    assert.equal(advice.body.data.advisory, true);
    assert.deepEqual(row.plan.map((part) => [String(part.locationId), part.qtyBase, part.priorityCode]), [[String(big._id), '100', 'EMPTY']]);
    assert.equal(row.unplacedQtyBase, '0');
    assert.equal(row.dimensionMismatchCount, 1, 'ô hẹp hơn một viên bị loại, tách khỏi thiếu thể tích');
    assert.ok(!row.candidates.some((candidate) => String(candidate.locationId) === String(narrow._id)));
    assert.equal(await version(task._id), before, 'gợi ý không ghi gì vào TO');
    assert.equal(await m.StockReservation.countDocuments({ 'executionRef.documentId': task._id }), 0, 'gợi ý không giữ chỗ');

    const first = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(mid._id), qtyBase: '40' }]);
    assert.ok(okStatus(first), JSON.stringify(first.body));
    assert.equal(first.body.data.workflowStatus, 'PARTIAL');
    assert.equal(first.body.data.putaway.requestedQtyBase, '100');
    assert.deepEqual(quantities(first.body.data.putaway), ['0', '40', '60']);
    assert.equal((await m.InternalTransferRequirement.findById(requirement._id)).workflowStatus, 'OPEN');
    assert.equal((await stockAt(mid, fx.lot)).quantity, 40);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 60);

    const shown = await api('GET', `/warehouse-transfers/tasks/${enc(task._id)}`, undefined, fx.worker);
    assert.equal(shown.body.data.status, 'PARTIAL');
    assert.deepEqual([shown.body.data.lines[0].confirmedQtyBase, shown.body.data.lines[0].remainingQtyBase], ['40', '60']);
    assert.deepEqual(shown.body.data.lines[0].placements.map((p) => [p.locationId, p.qtyBase]), [[String(mid._id), '40']]);

    // Existing SKU First: the bin already holding this lot comes first, then best fit among empty bins.
    const again = (await suggestions(api, fx, task._id)).body.data.lines[0];
    assert.equal(again.remainingQtyBase, '60');
    assert.deepEqual(again.plan.map((part) => [String(part.locationId), part.qtyBase, part.priorityCode]),
      [[String(mid._id), '20', 'SAME_PRODUCT_SAME_LOT'], [String(big._id), '40', 'EMPTY']]);

    const second = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(small._id), qtyBase: '30' }]);
    assert.deepEqual(quantities(second.body.data.putaway), ['40', '30', '30']);
    const last = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id) }]);
    assert.ok(okStatus(last), JSON.stringify(last.body));
    assert.equal(last.body.data.workflowStatus, 'CONFIRMED');
    assert.deepEqual(quantities(last.body.data.putaway), ['70', '30', '0']);
    assert.equal(last.body.data.putaway.requirementStatus, 'COMPLETED');
    assert.equal((await m.InternalTransferRequirement.findById(requirement._id)).workflowStatus, 'COMPLETED');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
    assert.deepEqual(await Promise.all([mid, small, big].map(async (bin) => (await stockAt(bin, fx.lot)).quantity)), [40, 30, 30]);
    assert.equal(await postingCount(task._id), 3);

    const closed = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '1' }]);
    assert.equal(closed.status, 400, 'TO đã cất đủ không nhận thêm xác nhận');
  });

  test('lô 4 viên/hộp: API gợi ý và xác nhận cất 1 viên lẻ vào ô còn chỗ đúng 1 viên', async () => {
    const fx = await createFixture({ piecesPerCarton: 4 });
    await m.Warehouse.updateOne({ _id: fx.warehouse._id }, { $set: { weightEnforcement: 'ENFORCED' } });
    await m.Product.updateOne({ _id: fx.product._id }, { $set: { unitWeightKg: '2' } });
    const bin = await storage(fx, 'ONE-PIECE', BIN.BIG);
    await m.WarehouseLocation.updateOne({ _id: bin._id }, { $set: { maxLoadKg: '2' } });

    const po = await createPurchaseOrder(fx, { pieces: [1] });
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredUnit: 'PIECE', enteredQty: '1' })] });
    const received = await receive(api, draft, fx.worker);
    assert.ok(okStatus(received), JSON.stringify(received.body));
    const receipt = await m.GoodsReceipt.findById(grOf(received).documentId).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();

    const advice = await suggestions(api, fx, task._id);
    assert.equal(advice.status, 200, JSON.stringify(advice.body));
    const [row] = advice.body.data.lines;
    assert.equal(row.candidates.find(candidate => candidate.locationId === String(bin._id))?.remainingQuantityBase, '1');

    const result = await confirm(api, fx, task._id, [{ receiptLineId: row.receiptLineId, locationId: String(bin._id), qtyBase: '1' }]);
    assert.ok(okStatus(result), JSON.stringify(result.body));
    assert.equal(result.body.data.workflowStatus, 'CONFIRMED');
    assert.deepEqual(quantities(result.body.data.putaway), ['0', '1', '0']);
    const stored = await stockAt(bin, fx.lot);
    assert.equal(stored.quantity, 1);
    assert.deepEqual(stored.portions.map(portion => portion.packagingState), ['LOOSE']);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
  });

  test('hàng còn ở ô RECEIVING không cất trực tiếp được; tồn không đổi', async () => {
    const fx = await createFixture();
    const big = await storage(fx, 'BIG', BIN.BIG);
    const { task, lineId } = await receiveForPutaway(api, fx, { boxes: 2 });
    // Older purchase receipts left stock in RECEIVING; since 09/12/2026 putaway takes it from STAGING only.
    await m.WarehouseLocation.updateOne({ _id: fx.locations[0]._id }, { $set: { locationType: 'RECEIVING' } });
    const res = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id) }]);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.message, /Tồn cất hàng không khớp/);
    assert.deepEqual([(await stockAt(big, fx.lot)).quantity, (await stockAt(fx.locations[0], fx.lot)).quantity], [0, 20]);
    assert.equal(await postingCount(task._id), 0);
  });

  test('sức chứa kho đích tính hàng mua chờ cất ở khu tập kết và chỉ tính chỗ đã giữ một lần', async () => {
    const fx = await createFixture();
    const bin = await storage(fx, 'SMALL', BIN.SMALL);
    const { task, lineId } = await receiveForPutaway(api, fx, { boxes: 2 });
    const session = await mongoose.startSession();
    const check = qtyBase => session.withTransaction(() =>
      checkDestinationSpace(fx.warehouse._id, [{ lotId: fx.lot._id, qtyBase }], session));
    try {
      await check('10');
      await assert.rejects(check('11'), /chưa tìm được ô đủ dung lượng/);
      const destinations = [{ receiptLineId: lineId, locationId: String(bin._id), qtyBase: '10' }];
      const reservation = await api('POST', `/warehouse-transfers/tasks/${enc(task._id)}/destination-reservations`,
        { idempotencyKey: key(), expectedVersion: await version(task._id), destinations }, fx.worker);
      assert.ok(okStatus(reservation), JSON.stringify(reservation.body));
      await check('10');
      const partial = await confirm(api, fx, task._id, destinations);
      assert.ok(okStatus(partial), JSON.stringify(partial.body));
      await check('10');
      await assert.rejects(check('11'), /chưa tìm được ô đủ dung lượng/);
    } finally {
      await session.endSession();
    }
  });

  test('phát lại cùng idempotencyKey trả đúng kết quả cũ, không ghi thêm', async () => {
    const fx = await createFixture();
    const big = await storage(fx, 'BIG', BIN.BIG);
    const { task, lineId } = await receiveForPutaway(api, fx, { boxes: 5 });
    const body = { idempotencyKey: key(), expectedVersion: await version(task._id), destinations: [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '20' }] };
    const first = await api('POST', `/warehouse-transfers/tasks/${enc(task._id)}/confirm`, body, fx.worker);
    assert.ok(okStatus(first), JSON.stringify(first.body));
    await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '10' }]);

    const replay = await api('POST', `/warehouse-transfers/tasks/${enc(task._id)}/confirm`, body, fx.worker);
    assert.ok(okStatus(replay), JSON.stringify(replay.body));
    assert.equal(replay.body.data.replayed, true);
    assert.equal(replay.body.data.operationId, first.body.data.operationId);
    assert.deepEqual(quantities(replay.body.data.putaway), ['0', '20', '30'], 'số liệu của chính lần xác nhận đó');
    assert.equal(await postingCount(task._id), 2);
    assert.equal((await stockAt(big, fx.lot)).quantity, 30);
  });

  test('expectedVersion cũ bị từ chối; vượt lượng còn chờ cất bị từ chối; tồn không đổi', async () => {
    const fx = await createFixture();
    const big = await storage(fx, 'BIG', BIN.BIG);
    const { task, lineId } = await receiveForPutaway(api, fx, { boxes: 5 });
    const stale = await version(task._id);
    assert.ok(okStatus(await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '20' }])));

    const old = await api('POST', `/warehouse-transfers/tasks/${enc(task._id)}/confirm`,
      { idempotencyKey: key(), expectedVersion: stale, destinations: [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '5' }] }, fx.worker);
    assert.equal(old.status, 409, JSON.stringify(old.body));
    const over = await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(big._id), qtyBase: '31' }]);
    assert.equal(over.status, 400);
    assert.match(over.body.message, /vượt lượng còn chờ cất 30/);
    assert.equal((await stockAt(big, fx.lot)).quantity, 20);
    assert.equal((await m.TransferOrder.findById(task._id)).workflowStatus, 'PARTIAL');
  });

  test('một lần xác nhận lỗi (ô thứ hai vượt sức chứa) hoàn tác cả lần đó, lần trước vẫn giữ', async () => {
    const fx = await createFixture();
    const [small, big] = [await storage(fx, 'SMALL', BIN.SMALL), await storage(fx, 'BIG', BIN.BIG)];
    const { task, lineId } = await receiveForPutaway(api, fx, { boxes: 10 });
    assert.ok(okStatus(await confirm(api, fx, task._id, [{ receiptLineId: lineId, locationId: String(small._id), qtyBase: '30' }])));
    const versionBefore = await version(task._id);

    const failed = await confirm(api, fx, task._id, [
      { receiptLineId: lineId, locationId: String(big._id), qtyBase: '10' },
      { receiptLineId: lineId, locationId: String(small._id), qtyBase: '10' },
    ]);
    assert.equal(failed.status, 400, JSON.stringify(failed.body));
    assert.equal(failed.body.code, 'RACK_FIT_WARNING');
    assert.equal((await stockAt(big, fx.lot)).quantity, 0, 'phần hợp lệ của lần lỗi cũng không được ghi');
    assert.equal((await stockAt(small, fx.lot)).quantity, 30, 'lần xác nhận trước vẫn giữ');
    assert.equal(await version(task._id), versionBefore);
    assert.equal(await postingCount(task._id), 1);
  });

  test('phiếu hai dòng: một lần cất chia nhiều ô; dòng đã cất đủ không cất lại; đích sai loại/kho khác bị từ chối và hoàn tác', async () => {
    const fx = await createFixture();
    const [binA, binB, binC] = [await storage(fx, 'A', BIN.BIG), await storage(fx, 'B', BIN.BIG), await storage(fx, 'C', BIN.BIG)];
    const po = await createPurchaseOrder(fx, { pieces: [40, 60] });
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '4' }), line(po, fx, { poLineId: String(po.items[1]._id), enteredQty: '6' })] });
    const res = await receive(api, draft, fx.worker);
    assert.ok(okStatus(res), JSON.stringify(res.body));
    const receipt = await m.GoodsReceipt.findById(grOf(res).documentId).orFail();
    assert.equal(receipt.items.length, 2);
    const [first, second] = receipt.items.map((item) => String(item._id));
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();

    // One confirmation: line 1 in full, line 2 partly over two bins.
    const one = await confirm(api, fx, task._id, [
      { receiptLineId: first, locationId: String(binA._id) },
      { receiptLineId: second, locationId: String(binB._id), qtyBase: '20' },
      { receiptLineId: second, locationId: String(binC._id), qtyBase: '10' },
    ]);
    assert.ok(okStatus(one), JSON.stringify(one.body));
    assert.equal(one.body.data.workflowStatus, 'PARTIAL');
    assert.deepEqual(one.body.data.putaway.lines.map((row) => [row.confirmedQtyBase, row.remainingQtyBase]), [['40', '0'], ['30', '30']]);

    const again = await confirm(api, fx, task._id, [{ receiptLineId: first, locationId: String(binC._id), qtyBase: '10' }]);
    assert.equal(again.status, 400);
    assert.match(again.body.message, /đã cất đủ/);

    const other = await createFixture();
    const foreign = await storage(other, 'X', BIN.BIG);
    for (const wrong of [fx.locations[0], foreign]) {
      const bad = await confirm(api, fx, task._id, [{ receiptLineId: second, locationId: String(binA._id), qtyBase: '10' }, { receiptLineId: second, locationId: String(wrong._id), qtyBase: '10' }]);
      assert.ok(bad.status === 400 || bad.status === 404, `${wrong.code}: ${bad.status} ${JSON.stringify(bad.body)}`);
    }
    assert.deepEqual([(await stockAt(binA, fx.lot)).quantity, (await stockAt(binB, fx.lot)).quantity, (await stockAt(binC, fx.lot)).quantity, (await stockAt(fx.locations[0], fx.lot)).quantity], [40, 20, 10, 30]);
    assert.equal(await postingCount(task._id), 1);
    assert.equal((await m.TransferOrder.findById(task._id)).workflowStatus, 'PARTIAL');

    const last = await confirm(api, fx, task._id, [{ receiptLineId: second, locationId: String(binB._id) }]);
    assert.equal(last.body.data.workflowStatus, 'CONFIRMED');
    assert.equal((await stockAt(binB, fx.lot)).quantity, 50);
  });

  test('Mixed SKU: ô trống được gợi ý trước ô đang chứa mã hàng khác (10/12/2026); ô ghép vẫn nhận thêm mã/lô khác trong sức chứa', async () => {
    const fx = await createFixture();
    const [shared, empty] = [await storage(fx, 'MIX', BIN.BIG), await storage(fx, 'EMPTY', BIN.BIG)];
    const a = await receiveForPutaway(api, fx, { boxes: 10 });
    assert.ok(okStatus(await confirm(api, fx, a.task._id, [{ receiptLineId: a.lineId, locationId: String(shared._id) }])));

    const fxB = await otherProduct(fx);
    const b = await receiveForPutaway(api, fxB, { boxes: 5 });
    const adviceB = (await suggestions(api, fx, b.task._id)).body.data.lines[0];
    assert.deepEqual(adviceB.plan.map((part) => [String(part.locationId), part.priorityCode]), [[String(empty._id), 'EMPTY']]);
    assert.equal(adviceB.candidates.find((row) => row.locationId === String(shared._id))?.priorityCode, 'OTHER_PRODUCTS');
    const putB = await confirm(api, fxB, b.task._id, [{ receiptLineId: b.lineId, locationId: String(shared._id) }]);
    assert.ok(okStatus(putB), JSON.stringify(putB.body));

    const fxA2 = { ...fx, lot: await createLot({ product: fx.product, owner: fx.owner, piecesPerCarton: 10 }) };
    const a2 = await receiveForPutaway(api, fxA2, { boxes: 2 });
    const adviceA2 = (await suggestions(api, fx, a2.task._id)).body.data.lines[0];
    assert.deepEqual(adviceA2.plan.map((part) => [String(part.locationId), part.priorityCode]), [[String(shared._id), 'SAME_PRODUCT_OTHER_LOT']]);
    assert.ok(okStatus(await confirm(api, fxA2, a2.task._id, [{ receiptLineId: a2.lineId, locationId: String(shared._id) }])));

    assert.deepEqual([(await stockAt(shared, fx.lot)).quantity, (await stockAt(shared, fxB.lot)).quantity, (await stockAt(shared, fxA2.lot)).quantity], [100, 50, 20]);
    assert.equal((await stockAt(empty, fx.lot)).quantity, 0);
    // Each lot keeps its own balance (traceability): product, lot, quality and owner per balance.
    const point = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: shared._id }).orFail();
    const balances = await m.InventoryBalance.find({ holdingPointId: point._id }).lean();
    assert.equal(new Set(balances.map((row) => String(row.batchId))).size, 3);
    assert.ok(balances.every((row) => row.qualityStatus === 'GOOD' && row.ownerType === 'STORE'));

    // Over capacity with several products: warning by volume, not a single-product maximum.
    const fxB2 = { ...fxB };
    const b2 = await receiveForPutaway(api, fxB2, { boxes: 25 });
    const over = await confirm(api, fxB2, b2.task._id, [{ receiptLineId: b2.lineId, locationId: String(shared._id) }]);
    assert.equal(over.status, 400, JSON.stringify(over.body));
    assert.equal(over.body.code, 'RACK_FIT_WARNING');
    assert.equal(over.body.details.warnings[0].productCount, 2);
    assert.equal(over.body.details.warnings[0].maxQuantityBase, null);
    assert.match(over.body.message, /2 mã hàng dự kiến chiếm 1.512 m³, sức chứa 1.44 m³/);
  });

  test('BF04 liên kho: cất một phần giữ đơn chuyển APPROVED; cất hết hàng tốt thì đơn tự COMPLETED', async () => {
    // Source warehouse: stock put away into STORAGE through a purchase receipt.
    const fx = await createFixture();
    const sourceBin = await storage(fx, 'SRC', BIN.BIG);
    const staging = await m.WarehouseLocation.create({ warehouseId: fx.warehouse._id, code: `STG-${key().slice(-4)}`, locationType: 'STAGING', usableLengthMm: '5000', usableWidthMm: '5000' });
    const seed = await receiveForPutaway(api, fx, { boxes: 10 });
    assert.ok(okStatus(await confirm(api, fx, seed.task._id, [{ receiptLineId: seed.lineId, locationId: String(sourceBin._id) }])));

    // Destination warehouse with its own staging area, storage bins and warehouse staff member.
    const code = 'D' + key().slice(-6).toUpperCase();
    const target = await m.Warehouse.create({ code, name: code, lengthMm: '20000', widthMm: '20000', clearHeightMm: '4000' });
    const dest = { ...fx, warehouse: target };
    const [dockIn, binA, binB] = [
      await m.WarehouseLocation.create({ warehouseId: target._id, code: 'IN', locationType: 'STAGING', usableLengthMm: '10000', usableWidthMm: '10000' }),
      await storage(dest, 'DA', BIN.BIG), await storage(dest, 'DB', BIN.BIG)];
    const receiver = await m.User.create({ username: `recv-${key()}`, fullName: 'Thủ kho đích', passwordHash: 'test-only-unused', roleId: fx.worker.roleId._id, warehouseIds: [target._id] })
      .then((row) => m.User.findById(row._id).populate('roleId'));
    await m.User.updateOne({ _id: fx.owner._id }, { $addToSet: { warehouseIds: target._id } });
    const owner = await m.User.findById(fx.owner._id).populate('roleId');
    const ok = (res, label) => { assert.ok(okStatus(res), `${label}: ${res.status} ${JSON.stringify(res.body)}`); return res.body.data; };
    const requestOf = async (id) => m.WarehouseTransferRequest.findById(id).orFail();

    const created = ok(await api('POST', '/warehouse-transfers', { idempotencyKey: key(), sourceWarehouseId: String(fx.warehouse._id), destinationWarehouseId: String(target._id),
      reason: 'Bổ sung hàng', lines: [{ productId: String(fx.product._id), lotId: String(fx.lot._id), enteredUnit: 'PIECE', enteredQty: '60' }] }, fx.worker), 'create TR');
    ok(await api('POST', `/warehouse-transfers/${enc(created.id)}/review`, { idempotencyKey: key(), expectedVersion: (await requestOf(created.id)).version, decision: 'APPROVE' }, owner), 'approve TR');
    const tr = await requestOf(created.id);
    const point = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: sourceBin._id }).orFail();
    const balance = await m.InventoryBalance.findOne({ holdingPointId: point._id, batchId: fx.lot._id }).orFail();
    const dispatch = ok(await api('POST', `/warehouse-transfers/${enc(tr._id)}/outbound-deliveries`, { idempotencyKey: key(), expectedVersion: tr.version,
      lines: [{ requestLineId: String(tr.items[0]._id), sourceBalanceId: String(balance._id), stagingLocationId: String(staging._id), qtyBase: '60' }] }, fx.worker), 'dispatch');
    const td = await m.TransferDispatch.findById(dispatch.id).orFail();
    const pick = ok(await api('POST', `/warehouse-transfers/documents/${enc(td._id)}/internal-requirements`, { idempotencyKey: key(), expectedVersion: td.version }, fx.worker), 'pick requirement');
    ok(await api('POST', `/warehouse-transfers/tasks/${enc(pick.id)}/confirm`, { idempotencyKey: key(), expectedVersion: await version(pick.id), recipientName: 'Tài xế A' }, fx.worker), 'pick confirm');

    const shipped = await m.TransferDispatch.findById(td._id).orFail();
    ok(await api('POST', `/warehouse-transfers/dispatches/${enc(shipped._id)}/receipts`, { idempotencyKey: key(), expectedVersion: shipped.version,
      lines: [{ dispatchLineId: String(shipped.items[0]._id), locationId: String(dockIn._id), qtyBase: '60', qualityCode: 'GOOD' }] }, receiver), 'receive');
    const receipt = await m.GoodsReceipt.findOne({ 'header.dispatchId': shipped._id }).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
    const lineId = String(receipt.items[0]._id);
    const putaway = async (destinations) => api('POST', `/warehouse-transfers/tasks/${enc(task._id)}/confirm`,
      { idempotencyKey: key(), expectedVersion: await version(task._id), destinations }, receiver);

    const part = ok(await putaway([{ receiptLineId: lineId, locationId: String(binA._id), qtyBase: '20' }]), 'partial putaway');
    assert.equal(part.workflowStatus, 'PARTIAL');
    assert.deepEqual([part.putaway.transferRequestStatus, part.putaway.transferCompleted], ['APPROVED', false]);
    assert.equal((await requestOf(tr._id)).workflowStatus, 'APPROVED', 'đơn chuyển chưa hoàn thành khi còn hàng tốt chưa cất');

    const rest = ok(await putaway([{ receiptLineId: lineId, locationId: String(binB._id) }]), 'final putaway');
    assert.equal(rest.workflowStatus, 'CONFIRMED');
    assert.deepEqual(quantities(rest.putaway), ['20', '40', '0']);
    assert.deepEqual([rest.putaway.transferRequestStatus, rest.putaway.transferCompleted], ['COMPLETED', true]);
    assert.equal((await requestOf(tr._id)).workflowStatus, 'COMPLETED');
    assert.deepEqual([(await stockAt(binA, fx.lot)).quantity, (await stockAt(binB, fx.lot)).quantity, (await stockAt(dockIn, fx.lot)).quantity], [20, 40, 0]);
    assert.equal((await stockAt(sourceBin, fx.lot)).quantity, 40);
  });

  test('BF03 (hồi quy): chuyển vị trí cùng kho vào ô đang chứa lô/mã hàng khác', async () => {
    const fx = await createFixture();
    const [s1, s2] = [await storage(fx, 'S1', BIN.BIG), await storage(fx, 'S2', BIN.BIG)];
    const a = await receiveForPutaway(api, fx, { boxes: 3 });
    assert.ok(okStatus(await confirm(api, fx, a.task._id, [{ receiptLineId: a.lineId, locationId: String(s1._id) }])));
    const fxB = await otherProduct(fx);
    const b = await receiveForPutaway(api, fxB, { boxes: 2 });
    assert.ok(okStatus(await confirm(api, fxB, b.task._id, [{ receiptLineId: b.lineId, locationId: String(s2._id) }])));

    const point = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: s1._id }).orFail();
    const source = await m.InventoryBalance.findOne({ holdingPointId: point._id, batchId: fx.lot._id }).orFail();
    const created = await api('POST', '/location-movements', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Gom hàng',
      lines: [{ sourceBalanceId: String(source._id), sourceBalanceVersion: source.version, toLocationId: String(s2._id), enteredUnit: 'PIECE', enteredQty: '30' }] }, fx.worker);
    assert.ok(okStatus(created), JSON.stringify(created.body));
    const movement = await m.TransferOrder.findById(created.body.data.id).orFail();
    const confirmed = await api('POST', `/location-movements/${enc(movement._id)}/confirm`, { idempotencyKey: key(), expectedVersion: movement.version,
      lines: [{ lineId: String(movement.items[0]._id), actualQtyBase: '30' }] }, fx.worker);
    assert.ok(okStatus(confirmed), JSON.stringify(confirmed.body));
    assert.deepEqual([(await stockAt(s1, fx.lot)).quantity, (await stockAt(s2, fx.lot)).quantity, (await stockAt(s2, fxB.lot)).quantity], [0, 30, 20]);
  });

  test('Nhập khác (hồi quy): ghi hàng tốt thẳng vào ô lưu trữ đang chứa mã hàng khác', async () => {
    const fx = await createFixture();
    const bin = await storage(fx, 'S1', BIN.BIG);
    const a = await receiveForPutaway(api, fx, { boxes: 2 });
    assert.ok(okStatus(await confirm(api, fx, a.task._id, [{ receiptLineId: a.lineId, locationId: String(bin._id) }])));
    const fxB = await otherProduct(fx);

    const created = await api('POST', '/goods-receipts/other', { operationKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Hàng tặng kèm',
      lines: [{ productId: String(fxB.product._id), lotId: String(fxB.lot._id), enteredUnit: 'PIECE', enteredQty: '15', destinationLocationId: String(bin._id), qualityCode: 'GOOD' }] }, fx.worker);
    assert.ok(okStatus(created), JSON.stringify(created.body));
    const id = created.body.data.id;
    // Starting data: evidence attached to the draft (the upload flow is outside this test).
    const evidence = await m.Attachment.create({ ownerDocumentType: 'goods_receipts', ownerDocumentId: id, purpose: 'evidence', originalName: 'proof.png',
      mediaType: 'image/png', sizeBytes: 10, storageKey: `test/${key()}`, checksum: 'a'.repeat(64), uploadedBy: fx.worker._id, uploadedAt: new Date(),
      accessCategory: 'BUSINESS', status: 'ATTACHED' });
    await m.OtherGoodsReceipt.updateOne({ _id: id }, { $set: { evidenceIds: [evidence._id] } });
    const step = async (path, actor, fields = {}) => {
      const doc = await m.OtherGoodsReceipt.findById(id).orFail();
      const res = await api('POST', `/goods-receipts/other/${enc(id)}/${path}`, { expectedVersion: doc.version, operationKey: key(), ...fields }, actor);
      assert.ok(okStatus(res), `${path}: ${res.status} ${JSON.stringify(res.body)}`);
    };
    await step('submit', fx.worker);
    await step('approve', fx.owner, { decision: 'APPROVE', reason: 'Đồng ý' });
    await step('post', fx.worker);
    assert.deepEqual([(await stockAt(bin, fx.lot)).quantity, (await stockAt(bin, fxB.lot)).quantity], [20, 15]);
  });
});
