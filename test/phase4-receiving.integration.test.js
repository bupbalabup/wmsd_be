// Phase 4 — Tạo phiếu nhập kho → Nhập kho (PLAN_doi_luong_mua_nhap_hang_2026-12-07.md, bản 15).
// Black-box: every expectation comes from the plan (4.B–4.G, D8, D9, D18, D19, D21, D23, D26),
// exercised through the HTTP API. Run: RUN_NATIVE_API_TESTS=1 node --test test/phase4-receiving.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { processNotificationEvent } from '../src/modules/notifications/worker.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createPurchaseOrder, createLot, startApi,
  createDraft, receive, receiveBody, detail, line, rows, stockAt, okStatus, arrivedAt,
} from './helpers/phase4-fixture.js';

const enc = (id) => encodeURIComponent(String(id));
const grOf = (res) => res.body?.data?.resultRefs?.find((ref) => ref.documentType === 'goods_receipts');

describe('Phase 4 — phiếu nhập kho', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  before(async () => { await openDatabase(); });
  before(async () => { ({ api, close: stopApi } = await startApi()); });
  after(async () => {
    try {
      await stopApi?.();
    } finally {
      await closeDatabase();
    }
  });

  test('4.G luồng chính: nháp → Nhập kho → INS CONFIRMED, ARR RECORDED, GR POSTED v2, PO +2, tồn ô STAGING tăng', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx, { pieces: [40] });
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '2' })] });
    assert.equal(draft.workflowStatus, 'DRAFT');

    const res = await receive(api, draft, fx.worker);
    assert.ok(okStatus(res), JSON.stringify(res.body));
    const ref = grOf(res);
    assert.ok(ref, 'resultRefs phải có goods_receipts');
    assert.equal(ref.revision, 2);

    const inspection = await m.GoodsInspection.findById(draft._id);
    const arrival = await m.GoodsArrival.findById(draft.header.arrivalId);
    const gr = await m.PurchaseReceipt.findById(ref.documentId);
    const after1 = await m.PurchaseOrder.findById(po._id);
    assert.equal(inspection.workflowStatus, 'CONFIRMED');
    assert.equal(arrival.workflowStatus, 'RECORDED');
    assert.equal(gr.workflowStatus, 'POSTED');
    assert.equal(gr.version, 2);
    assert.equal(String(gr.items[0].destinationLocationId), String(fx.locations[0]._id));
    assert.equal(after1.version, po.version + 2);
    assert.equal(after1.workflowStatus, 'PARTIAL');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);

    const shown = await detail(api, draft._id, fx.worker);
    assert.equal(shown.status, 200);
    assert.equal(shown.body.data.displayStatus, 'RECEIVED');
    assert.equal(shown.body.data.receiptCode, gr.documentNo);
    assert.equal(String(shown.body.data.receiptId), String(gr._id));

    const second = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '2' })] });
    assert.ok(okStatus(await receive(api, second, fx.worker)));
    assert.equal((await m.PurchaseOrder.findById(po._id)).workflowStatus, 'COMPLETED');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 40);
  });

  test('4.G-BF03 nhập mua, cất hàng hai lượt rồi chuyển vị trí cùng kho bằng tài khoản kho', async () => {
    const fx = await createFixture();
    const [staging] = fx.locations;
    const bin = await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: `K-${key().slice(-8)}`, locationType: 'STORAGE', isPickable: true,
      usableLengthMm: '4000', usableWidthMm: '4000', maxLoadKg: '500',
    });
    const total = async () => (await stockAt(staging, fx.lot)).quantity + (await stockAt(bin, fx.lot)).quantity;
    const po = await createPurchaseOrder(fx, { pieces: [40] });
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '2' })] });
    const ref = grOf(await receive(api, draft, fx.worker));
    assert.ok(ref, 'nhập kho phải sinh phiếu nhập');
    // Thực nhận 2 hộp × 10 viên ghi tăng ngay tại ô tập kết mặc định.
    assert.deepEqual([(await stockAt(staging, fx.lot)).quantity, (await stockAt(bin, fx.lot)).quantity, await total()], [20, 0, 20]);
    const gr = await m.PurchaseReceipt.findById(ref.documentId).orFail();
    const intake = await m.StockTransaction.findById(gr.stockTransactionId).orFail();
    assert.deepEqual(intake.movements.map((move) => [Boolean(move.fromBalanceId), String(move.quantityBase)]), [[false, '20']]);
    const shown = await api('GET', `/goods-receipts/purchase/${enc(gr._id)}`, undefined, fx.worker);
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    assert.deepEqual([shown.body.data.items[0].destinationLocationCode, shown.body.data.items[0].destinationLocationType], [staging.code, 'STAGING']);

    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': gr._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const taskId = (await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail())._id;
    const putaway = async (qtyBase) => {
      const task = await m.TransferOrder.findById(taskId).orFail();
      const res = await api('POST', `/putaway/tasks/${enc(taskId)}/confirm`, {
        idempotencyKey: key(), expectedVersion: task.version,
        destinations: [{ receiptLineId: String(gr.items[0]._id), locationId: String(bin._id), qtyBase }],
      }, fx.worker);
      assert.ok(okStatus(res), JSON.stringify(res.body));
      return res.body.data;
    };
    // Hàng nguyên hộp 10 viên: lượt đầu cất 1 hộp.
    const first = await putaway('10');
    assert.equal(first.workflowStatus, 'PARTIAL');
    // Ô nguồn giảm 10, ô đích tăng 10, tổng tồn giữ 20.
    assert.deepEqual([(await stockAt(staging, fx.lot)).quantity, (await stockAt(bin, fx.lot)).quantity, await total()], [10, 10, 20]);
    const firstPosting = (await m.TransferOrder.findById(taskId).orFail()).stockTransactionId;
    const move = (await m.StockTransaction.findById(firstPosting).orFail()).movements;
    assert.deepEqual(move.map((row) => [row.fromBefore, row.fromAfter, row.toBefore, row.toAfter].map(String)), [['20', '10', '0', '10']]);

    assert.equal((await putaway('10')).workflowStatus, 'CONFIRMED');
    assert.deepEqual([(await stockAt(staging, fx.lot)).quantity, (await stockAt(bin, fx.lot)).quantity, await total()], [0, 20, 20]);
    assert.equal((await m.InternalTransferRequirement.findById(requirement._id)).workflowStatus, 'COMPLETED');
    const map = await api('GET', `/warehouse-catalogue/${enc(fx.warehouse._id)}`, undefined, fx.worker);
    assert.equal(map.status, 200, JSON.stringify(map.body));
    assert.equal(map.body.data.locations.find((row) => row.id === String(bin._id)).fill.state, 'STOCKED');

    const destination = await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: `B-${key().slice(-8)}`, locationType: 'STORAGE', isPickable: true,
      usableLengthMm: '4000', usableWidthMm: '4000', maxLoadKg: '500',
    });
    const source = await m.StockHoldingPoint.findOne({ type: 'LOCATION', locationId: bin._id }).orFail();
    const balance = await m.InventoryBalance.findOne({ holdingPointId: source._id, batchId: fx.lot._id }).orFail();
    const movement = {
      warehouseId: String(fx.warehouse._id), idempotencyKey: key(), reason: 'Sắp xếp lại kệ',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
        toLocationId: String(destination._id), enteredUnit: 'Hộp', enteredQty: '1', packagingState: 'SEALED' }],
    };
    const created = await api('POST', '/location-movements', movement, fx.worker);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const order = await m.TransferOrder.findById(created.body.data.id).orFail();
    const url = `/location-movements/${enc(order._id)}`;
    const confirmation = { idempotencyKey: key(), expectedVersion: order.version,
      lines: [{ lineId: String(order.items[0]._id), actualQtyBase: '10' }] };
    const confirmed = await api('POST', url + '/confirm', confirmation, fx.worker);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
    assert.equal(confirmed.body.data.workflowStatus, 'CONFIRMED');
    assert.deepEqual([(await stockAt(bin, fx.lot)).quantity, (await stockAt(destination, fx.lot)).quantity], [10, 10]);
  });

  test('BF03 chỉ nhân viên kho được cất hàng và thao tác lệnh, Owner chỉ xem kể cả lệnh cũ của mình', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx, { pieces: [40] });
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx)] });
    const ref = grOf(await receive(api, draft, fx.worker));
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': ref.documentId }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
    const taskUrl = `/putaway/tasks/${enc(task._id)}`;
    for (const actor of [fx.owner, fx.sales, fx.accountant]) {
      assert.equal((await api('GET', taskUrl, undefined, actor)).status, 403);
      assert.equal((await api('POST', taskUrl + '/confirm', {}, actor)).status, 403);
      assert.equal((await api('POST', '/location-movements', {}, actor)).status, 403);
    }
    assert.equal((await m.TransferOrder.findById(task._id)).workflowStatus, 'OPEN');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);
    const legacy = await m.TransferOrder.create({
      _id: key(), documentNo: 'TO-' + key(), workflowStatus: 'OPEN', createdBy: fx.owner._id, version: 1,
      header: { taskKind: 'RELOCATE', warehouseId: fx.warehouse._id, reason: 'Lệnh cũ', assignedTo: fx.owner._id },
      items: [],
    });
    const url = `/location-movements/${enc(legacy._id)}`;
    const detail = await api('GET', url, undefined, fx.owner);
    assert.equal(detail.status, 200, JSON.stringify(detail.body));
    assert.equal(detail.body.data.canCancel, false);
    for (const [method, suffix] of [['PATCH', ''], ['POST', '/confirm'], ['POST', '/cancel']]) {
      assert.equal((await api(method, url + suffix, {}, fx.owner)).status, 403);
    }
    assert.equal((await m.TransferOrder.findById(legacy._id)).workflowStatus, 'OPEN');
  });

  test('4.C.1 lưu nháp bỏ qua chất lượng/quyết định/vị trí gửi lên: dòng luôn GOOD/ACCEPT', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po, {
      lines: [line(po, fx, { qualityCode: 'DAMAGED', ownershipDecision: 'REJECT', receivingLocationId: String(fx.locations[0]._id) })],
    });
    for (const item of draft.items) {
      assert.equal(item.details.qualityCode, 'GOOD');
      assert.equal(item.details.ownershipDecision, 'ACCEPT');
      assert.equal(item.details.receivingLocationId ?? null, null);
    }
  });

  test('R4-12 replay cùng operationKey trả lại đúng GR, không ghi tồn lần hai', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const body = await receiveBody(draft);
    const path = `/goods-inspections/${enc(draft._id)}/receive`;
    const first = await api('POST', path, body, fx.worker);
    assert.ok(okStatus(first), JSON.stringify(first.body));
    const again = await api('POST', path, body, fx.worker);
    assert.ok(okStatus(again), JSON.stringify(again.body));
    assert.equal(again.body.data.replayed, true);
    assert.deepEqual(grOf(again), grOf(first));
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 1);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);
  });

  test('4.C.2 replay sau khi đổi từ vai trò kho sang kế toán → 403', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const user = fx.worker;
    const draft = await createDraft(api, fx, po, { actor: user });
    const body = await receiveBody(draft);
    const path = `/goods-inspections/${enc(draft._id)}/receive`;
    assert.ok(okStatus(await api('POST', path, body, user)));
    await m.User.updateOne({ _id: user._id }, { roleId: fx.accountant.roleId._id });
    const replay = await api('POST', path, body, user);
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
  });

  test('Chủ cửa hàng và Kế toán chỉ đọc phiếu nhập, Nhân viên kho ngoài kho được giao bị chặn ghi', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const path = `/goods-inspections/${enc(draft._id)}`;
    const receiveCommand = await receiveBody(draft);
    const form = { arrivedAt: arrivedAt(), expectedPoVersion: receiveCommand.expectedPoVersion, lines: [line(po, fx)] };

    for (const actor of [fx.owner, fx.accountant]) {
      const shown = await detail(api, draft._id, actor);
      assert.equal(shown.status, 200, JSON.stringify(shown.body));
      const { edit, cancel, receive: canReceive } = shown.body.data.capabilities;
      assert.deepEqual({ edit, cancel, canReceive }, { edit: false, cancel: false, canReceive: false });
      for (const [method, endpoint, body] of [
        ['POST', `/purchase-orders/${enc(po._id)}/inspections`, { ...form, creationKey: key() }],
        ['PUT', path, { ...form, expectedVersion: draft.version, operationKey: key() }],
        ['POST', `${path}/cancel`, { expectedVersion: draft.version, operationKey: key(), reason: 'Nhập sai PO' }],
        ['POST', `${path}/receive`, receiveCommand],
      ]) {
        const res = await api(method, endpoint, body, actor);
        assert.equal(res.status, 403, JSON.stringify(res.body));
      }
    }

    const other = await createFixture();
    const outside = await api('POST', `${path}/receive`, receiveCommand, other.worker);
    assert.equal(outside.status, 403, JSON.stringify(outside.body));
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
    const persisted = await m.GoodsInspection.findById(draft._id).orFail();
    assert.equal(persisted.workflowStatus, 'DRAFT');
    assert.equal(persisted.version, draft.version);
    assert.equal((await m.PurchaseOrder.findById(po._id).orFail()).version, receiveCommand.expectedPoVersion);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
  });

  test('4.C.2 capability: Thủ kho thấy receive; không còn confirm/correct/reopen', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const caps = (await detail(api, draft._id, fx.worker)).body.data.capabilities ?? {};
    assert.equal(caps.receive, true);
    assert.ok(!caps.confirm && !caps.correct && !caps.reopen, JSON.stringify(caps));
  });

  test('4.C.2 body Nhập kho strict: không nhận vị trí/destinations từ input (D8)', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const res = await receive(api, draft, fx.worker, {
      destinations: [{ inspectionItemId: String(draft.items[0]._id), locationId: String(fx.locations[0]._id) }],
    });
    assert.equal(res.status, 400);
    assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
  });

  test('R4-3 hai nháp cùng PO: nháp Nhập kho sau vượt phần PO còn được nhận → 400', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx, { pieces: [30] });
    const a = await createDraft(api, fx, po);
    const b = await createDraft(api, fx, po);
    assert.ok(okStatus(await receive(api, a, fx.worker)));
    const res = await receive(api, b, fx.worker);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal((await m.GoodsInspection.findById(b._id)).workflowStatus, 'DRAFT');
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 1);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);
  });

  test('kho có khu tiếp nhận nhưng thiếu ô STAGING hoạt động → 400, phiếu vẫn nháp', async () => {
    const fx = await createFixture({ locationType: 'RECEIVING' });
    await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: 'STG-OFF', locationType: 'STAGING', isActive: false, usableLengthMm: '10000', usableWidthMm: '10000',
    });
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const res = await receive(api, draft, fx.worker);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /khu tập kết/i);
    assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
  });

  test('nhiều ô STAGING: hàng vào ô đang hoạt động có code nhỏ nhất', async () => {
    const fx = await createFixture({ locationCodes: ['STG-Z', 'STG-B'] });
    await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: 'STG-A', locationType: 'STAGING', isActive: false, usableLengthMm: '10000', usableWidthMm: '10000',
    });
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    assert.ok(okStatus(await receive(api, draft, fx.worker)));
    const [stagingZ, stagingB] = fx.locations;
    assert.equal((await stockAt(stagingB, fx.lot)).quantity, 20);
    assert.equal((await stockAt(stagingZ, fx.lot)).quantity, 0);
  });

  test('R4-7 khu tập kết bị khóa kiểm kê → 400, không sinh GR, phiếu vẫn nháp', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: fx.locations[0]._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: fx.owner._id, status: 'LOCKED', version: 1,
    });
    const res = await receive(api, draft, fx.worker);
    assert.equal(res.status, 400);
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
    assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
  });

  test('R4-8 Nhập kho tạo ITR + TO cất hàng rỗng; đảo GR khi TO rỗng → OK, ITR/TO hủy, PO về OPEN, Đã đảo', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const ref = grOf(await receive(api, draft, fx.worker));
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': ref.documentId, 'header.taskKind': 'PUTAWAY' });
    assert.ok(requirement, 'phải có ITR PUTAWAY');
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY' });
    assert.ok(task, 'phải có TO PUTAWAY');
    assert.equal(task.items.length, 0);

    const gr = await m.PurchaseReceipt.findById(ref.documentId);
    const poNow = await m.PurchaseOrder.findById(po._id);
    const grPath = `/goods-receipts/purchase/${enc(gr._id)}`;
    const reverse = {
      expectedVersion: gr.version, operationKey: key(), reason: 'Nhập nhầm', expectedPoVersion: poNow.version,
    };
    for (const actor of [fx.owner, fx.accountant]) {
      const shown = await api('GET', grPath, undefined, actor);
      assert.equal(shown.status, 200, JSON.stringify(shown.body));
      assert.equal(shown.body.data.capabilities.reversePreflight, false);
      for (const result of [
        await api('GET', `${grPath}/reversal-preflight`, undefined, actor),
        await api('POST', `${grPath}/reverse`, reverse, actor),
      ]) {
        assert.equal(result.status, 403, JSON.stringify(result.body));
      }
    }
    assert.equal((await m.PurchaseReceipt.findById(gr._id).orFail()).version, gr.version);
    assert.equal((await m.PurchaseOrder.findById(po._id).orFail()).version, poNow.version);
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);

    const reversed = await api('POST', `${grPath}/reverse`, reverse, fx.worker);
    assert.ok(okStatus(reversed), JSON.stringify(reversed.body));
    assert.equal((await m.PurchaseReceipt.findById(gr._id)).workflowStatus, 'REVERSED');
    assert.equal((await m.InternalTransferRequirement.findById(requirement._id)).workflowStatus, 'CANCELLED');
    assert.equal((await m.TransferOrder.findById(task._id)).workflowStatus, 'CANCELLED');
    assert.equal((await m.PurchaseOrder.findById(po._id)).workflowStatus, 'OPEN');
    assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
    assert.equal((await detail(api, draft._id, fx.worker)).body.data.displayStatus, 'REVERSED');
  });

  test('D21 trạng thái hiển thị: DRAFT, CANCELLED (hủy nháp hủy luôn ARR); list và detail trùng nhau', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    assert.equal((await detail(api, draft._id, fx.worker)).body.data.displayStatus, 'DRAFT');
    const cancel = await api('POST', `/goods-inspections/${enc(draft._id)}/cancel`, {
      expectedVersion: draft.version, operationKey: key(), reason: 'Nhập sai PO',
    }, fx.worker);
    assert.ok(okStatus(cancel), JSON.stringify(cancel.body));
    assert.equal((await detail(api, draft._id, fx.worker)).body.data.displayStatus, 'CANCELLED');
    assert.equal((await m.GoodsArrival.findById(draft.header.arrivalId)).workflowStatus, 'CANCELLED');

    const received = await createDraft(api, fx, po);
    assert.ok(okStatus(await receive(api, received, fx.worker)));
    const list = await api('GET', `/goods-inspections?purchaseOrderId=${enc(po._id)}`, undefined, fx.worker);
    assert.equal(list.status, 200);
    for (const row of rows(list.body)) {
      const id = row.id ?? row._id;
      assert.equal(row.displayStatus, (await detail(api, id, fx.worker)).body.data.displayStatus, `list/detail lệch ở ${id}`);
    }
    assert.deepEqual(new Set(rows(list.body).map((row) => row.displayStatus)), new Set(['CANCELLED', 'RECEIVED']));
  });

  test('D21 tìm phiếu nhập kho bằng mã GR', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const gr = await m.PurchaseReceipt.findById(grOf(await receive(api, draft, fx.worker)).documentId);
    await createDraft(api, fx, po); // phiếu khác cùng PO, không được khớp
    const found = await api('GET', `/goods-inspections?q=${encodeURIComponent(gr.documentNo)}`, undefined, fx.worker);
    assert.equal(found.status, 200);
    const ids = rows(found.body).map((row) => String(row.id ?? row._id));
    assert.deepEqual(ids, [String(draft._id)]);
  });

  describe('D19/D23 chống ghi trùng chuyến theo số chứng từ giao', () => {
    test('trùng sau trim/không phân biệt hoa thường → 400; hai nháp cùng số → nháp sau 400; bỏ trống không kiểm; đảo xong dùng lại được', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx, { pieces: [80] });
      const a = await createDraft(api, fx, po, { deliveryReference: 'SG-01' });
      const gr = await m.PurchaseReceipt.findById(grOf(await receive(api, a, fx.worker)).documentId);

      const withVersion = async (deliveryReference) => {
        const fresh = await m.PurchaseOrder.findById(po._id);
        return api('POST', `/purchase-orders/${enc(po._id)}/inspections`, {
          creationKey: key(), expectedPoVersion: fresh.version, arrivedAt: arrivedAt(), deliveryReference, lines: [line(po, fx)],
        }, fx.worker);
      };

      const dup = await withVersion(' sg-01 ');
      assert.equal(dup.status, 400, JSON.stringify(dup.body));
      assert.match(dup.body.message, /Số chứng từ giao/);

      assert.ok(okStatus(await withVersion('SG-02')));
      const second = await withVersion('SG-02');
      assert.equal(second.status, 400, 'nháp chưa nhập cũng giữ số chứng từ giao');

      assert.ok(okStatus(await withVersion(undefined)));
      assert.ok(okStatus(await withVersion(undefined)), 'bỏ trống số chứng từ giao thì không kiểm trùng');

      const poNow = await m.PurchaseOrder.findById(po._id);
      const reversed = await api('POST', `/goods-receipts/purchase/${enc(gr._id)}/reverse`, {
        expectedVersion: gr.version, operationKey: key(), reason: 'Đảo để nhập lại', expectedPoVersion: poNow.version,
      }, fx.worker);
      assert.ok(okStatus(reversed), JSON.stringify(reversed.body));
      const again = await withVersion('SG-01');
      assert.ok(okStatus(again), JSON.stringify(again.body));
      const b = await m.GoodsInspection.findById(again.body.data.id);
      assert.ok(okStatus(await receive(api, b, fx.worker)));
      assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20, 'tổng tồn hiệu lực = một chuyến');
    });

    test('hai lượt sửa nháp đồng thời cùng số chứng từ giao → tối đa một lượt thành công', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx, { pieces: [80] });
      const a = await createDraft(api, fx, po, { deliveryReference: 'X-1' });
      const b = await createDraft(api, fx, po, { deliveryReference: 'X-2' });
      const poNow = await m.PurchaseOrder.findById(po._id);
      const put = (draft) => api('PUT', `/goods-inspections/${enc(draft._id)}`, {
        expectedVersion: draft.version, operationKey: key(), expectedPoVersion: poNow.version,
        arrivedAt: arrivedAt(), deliveryReference: 'SG-03', lines: [line(po, fx)],
      }, fx.worker);
      const results = await Promise.all([put(a), put(b)]);
      assert.ok(results.filter(okStatus).length <= 1, results.map((r) => r.status).join(','));
      const arrivals = await m.GoodsArrival.find({ 'header.purchaseOrderId': po._id, workflowStatus: { $ne: 'CANCELLED' } });
      assert.ok(arrivals.filter((row) => row.header.deliveryReference?.trim().toLowerCase() === 'sg-03').length <= 1);
    });
  });

  describe('D26 nguyên/lẻ theo đơn vị nhập', () => {
    const portionsOf = async (fx) => (await stockAt(fx.locations[0], fx.lot)).portions
      .map((p) => ({ state: p.packagingState, qty: Number(p.quantityBase), packs: p.sealedPackCount ?? null }))
      .sort((x, y) => x.state.localeCompare(y.state));

    test('dòng Hộp 2 → một phần SEALED 2 hộp (20 viên); dòng ghi SEALED', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredUnit: 'Hộp', enteredQty: '2' })] });
      assert.equal(draft.items[0].details.packagingCondition, 'SEALED');
      assert.ok(okStatus(await receive(api, draft, fx.worker)));
      assert.deepEqual(await portionsOf(fx), [{ state: 'SEALED', qty: 20, packs: 2 }]);
    });

    test('dòng Viên 20 (lô 10 viên/hộp) → một phần LOOSE 20, không tự tách hộp; dòng ghi LOOSE', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredUnit: 'Viên', enteredQty: '20' })] });
      assert.equal(draft.items[0].details.packagingCondition, 'LOOSE');
      assert.ok(okStatus(await receive(api, draft, fx.worker)));
      const portions = await portionsOf(fx);
      assert.deepEqual(portions.map((p) => [p.state, p.qty]), [['LOOSE', 20]]);
    });

    test('hai dòng cùng dòng PO (2 Hộp + 5 Viên) → SEALED 20 + LOOSE 5', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, {
        lines: [line(po, fx, { enteredUnit: 'Hộp', enteredQty: '2' }), line(po, fx, { enteredUnit: 'Viên', enteredQty: '5' })],
      });
      assert.ok(okStatus(await receive(api, draft, fx.worker)));
      const portions = await portionsOf(fx);
      assert.deepEqual(portions.map((p) => [p.state, p.qty]), [['LOOSE', 5], ['SEALED', 20]]);
    });

    test('R4-16 dòng Hộp với lô thiếu kích thước thùng → bị từ chối (lúc lưu hoặc lúc Nhập kho), không sinh GR, tồn 0', async () => {
      const fx = await createFixture();
      const lot = await createLot({ product: fx.product, owner: fx.owner, piecesPerCarton: 10, cartonSize: false });
      const po = await createPurchaseOrder(fx);
      const fresh = await m.PurchaseOrder.findById(po._id);
      const created = await api('POST', `/purchase-orders/${enc(po._id)}/inspections`, {
        creationKey: key(), expectedPoVersion: fresh.version, arrivedAt: arrivedAt(),
        lines: [line(po, fx, { lotId: String(lot._id), enteredUnit: 'Hộp', enteredQty: '2' })],
      }, fx.worker);
      if (okStatus(created)) {
        const draft = await m.GoodsInspection.findById(created.body.data.id);
        const res = await receive(api, draft, fx.worker);
        assert.equal(res.status, 400, JSON.stringify(res.body));
        assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
      } else {
        assert.equal(created.status, 400);
      }
      assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
      assert.equal((await stockAt(fx.locations[0], lot)).quantity, 0);
    });
  });

  test('D18 API của quy trình cũ đã xóa → 404; /goods-receipts/purchase/:id/post vẫn còn', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const id = enc(draft._id);
    const body = { expectedVersion: 1, operationKey: key() };
    for (const [method, path] of [
      ['POST', `/goods-inspections/${id}/confirm`],
      ['POST', `/goods-inspections/${id}/reopen`],
      ['POST', `/goods-inspections/${id}/corrections`],
      ['GET', `/goods-inspections/${id}/correction-preflight`],
      ['POST', `/goods-receipts/purchase/${id}/destinations`],
    ]) {
      const res = await api(method, path, method === 'GET' ? undefined : body, fx.worker);
      assert.equal(res.status, 404, `${method} ${path} → ${res.status}`);
    }
    const kept = await api('POST', `/goods-receipts/purchase/${id}/post`, {}, fx.worker);
    assert.notEqual(kept.status, 404, 'route ghi tồn GR giữ cho module tạm giữ');
  });
  // User decision 10/12/2026: a PO ordered in cartons is counted in cartons. The PO factor (4/carton, product default)
  // differs from the received lot (6/carton); 10 cartons ordered and 10 received must match, an 11th must not fit.
  test('PO đặt theo hộp so theo hộp: 10 hộp lô 6 viên khớp PO 10 hộp quy đổi 4 viên; hộp thứ 11 bị chặn', async () => {
    const fx = await createFixture({ piecesPerCarton: 6 });
    const cartonPo = async () => {
      const po = await createPurchaseOrder(fx, { pieces: [40] });
      await m.PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: {
        'items.0.enteredUnit': 'Hộp', 'items.0.enteredQty': mongoose.Types.Decimal128.fromString('10'),
        'items.0.baseUnitsPerUnit': mongoose.Types.Decimal128.fromString('4'),
        'items.0.packagingSnapshot': { packageUnit: 'Hộp', baseUnitsPerPackage: mongoose.Types.Decimal128.fromString('4') },
      } });
      return m.PurchaseOrder.findById(po._id).orFail();
    };
    const quantities = async (po) =>
      (await api('GET', '/purchase-orders/' + enc(po._id), undefined, fx.accountant)).body.data.quantities[0];

    const po = await cartonPo();
    const before1 = await quantities(po);
    assert.equal(before1.countsCartons, true);
    assert.equal(before1.quantityUnit, 'Hộp');
    assert.equal(before1.orderedQtyBase, '10');
    const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '10' })] });
    assert.equal(String(draft.items[0].qtyBase), '60');
    const res = await receive(api, draft, fx.worker);
    assert.ok(okStatus(res), JSON.stringify(res.body));
    const after1 = await quantities(po);
    assert.equal(after1.receivedQtyBase, '10');
    assert.equal(after1.outstandingQtyBase, '0');
    assert.equal((await m.PurchaseOrder.findById(po._id)).workflowStatus, 'COMPLETED');

    const over = await cartonPo();
    const tooMany = await createDraft(api, fx, over, { lines: [line(over, fx, { enteredQty: '11' })] });
    const rejected = await receive(api, tooMany, fx.worker);
    assert.equal(rejected.status, 400, JSON.stringify(rejected.body));
    assert.match(rejected.body.message, /vượt/);
    assert.equal((await quantities(over)).receivedQtyBase, '0');
  });

  describe('Phase 1 danh sách phiếu nhập kho — bản nháp nhập mua', () => {
    const idOf = (row) => String(row._id ?? row.id);

    /** GET /goods-receipts; `drafts` bật includePurchaseDrafts. Trả { status, body, items, ids }. */
    async function list(actor, params = {}, { drafts = true } = {}) {
      const search = new URLSearchParams({ page: '1', limit: '50', ...(drafts && { includePurchaseDrafts: 'true' }), ...params });
      const res = await api('GET', `/goods-receipts?${search}`, undefined, actor);
      const items = rows(res.body);
      return { ...res, items, ids: items.map(idOf) };
    }
    const ok = (res, label) => assert.equal(res.status, 200, `${label}: ${res.status} ${JSON.stringify(res.body)}`);
    const receiveOk = async (draft, actor) => {
      const res = await receive(api, draft, actor);
      assert.ok(okStatus(res), JSON.stringify(res.body));
      return String(grOf(res).documentId);
    };

    test('1. không bật includePurchaseDrafts → như cũ, không có dòng nháp', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const grId = await receiveOk(await createDraft(api, fx, po), fx.worker);
      const scope = { warehouseId: String(fx.warehouse._id) };
      const res = await list(fx.worker, scope, { drafts: false });
      ok(res, 'list');
      assert.deepEqual(res.ids, [grId]);
      assert.ok(res.items.every((row) => row.draftSource === undefined));
      const explicitFalse = await list(fx.worker, { ...scope, includePurchaseDrafts: 'false' });
      assert.deepEqual(explicitFalse.body.data, res.body.data);
      const invalid = await list(fx.worker, { ...scope, includePurchaseDrafts: 'invalid' });
      assert.equal(invalid.status, 400);
      const wrongDetail = await api('GET', `/goods-receipts/${enc(draft._id)}`, undefined, fx.worker);
      assert.equal(wrongDetail.status, 404);
    });

    test('2. lưu nháp từ PO → dòng PURCHASE/DRAFT/draftSource=INSPECTION, đủ NCC, kho và số lượng', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredQty: '2' })] });
      const res = await list(fx.worker, { warehouseId: String(fx.warehouse._id) });
      ok(res, 'list');
      const row = res.items.find((item) => idOf(item) === String(draft._id));
      assert.ok(row, 'phải có dòng nháp');
      assert.equal(row.documentKind, 'PURCHASE');
      assert.equal(row.workflowStatus, 'DRAFT');
      assert.equal(row.draftSource, 'INSPECTION');
      assert.equal(row.documentNo, draft.documentNo);
      assert.equal(row.header.warehouseName, fx.warehouse.name);
      assert.equal(row.header.supplierName, fx.supplier.name);
      assert.equal(row.lineCount, 1);
      assert.equal(row.totalQtyBase, '20');
      assert.deepEqual(row.totalsByBaseUnit, [{ unit: 'Viên', quantity: '20' }]);
      const time = new Date(draft.createdAt).getTime();
      const exactDate = { from: new Date(time).toISOString(), to: new Date(time).toISOString() };
      assert.deepEqual((await list(fx.worker, exactDate)).ids, [String(draft._id)]);
      assert.deepEqual((await list(fx.worker, { from: new Date(time + 1).toISOString() })).ids, []);
      assert.deepEqual((await list(fx.worker, { to: new Date(time - 1).toISOString() })).ids, []);
    });

    test('3. Nhập kho xong → chỉ còn dòng PNM, không còn dòng nháp', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const grId = await receiveOk(draft, fx.worker);
      const res = await list(fx.worker, { warehouseId: String(fx.warehouse._id) });
      ok(res, 'list');
      assert.ok(!res.ids.includes(String(draft._id)), 'phiếu kiểm đã hoàn tất không được hiện');
      const gr = res.items.find((item) => idOf(item) === grId);
      assert.ok(gr, 'phải có dòng PNM');
      assert.equal(gr.documentKind, 'PURCHASE');
      assert.equal(gr.workflowStatus, 'POSTED');
      assert.equal(gr.draftSource, undefined);
    });

    test('4. hủy nháp → hiện ở status=CANCELLED, không hiện ở status=DRAFT', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const cancel = await api('POST', `/goods-inspections/${enc(draft._id)}/cancel`, {
        expectedVersion: draft.version, operationKey: key(), reason: 'Nhập sai PO',
      }, fx.worker);
      assert.ok(okStatus(cancel), JSON.stringify(cancel.body));
      const scope = { warehouseId: String(fx.warehouse._id) };
      const cancelled = await list(fx.worker, { ...scope, status: 'CANCELLED' });
      ok(cancelled, 'CANCELLED');
      const row = cancelled.items.find((item) => idOf(item) === String(draft._id));
      assert.ok(row, 'phải có dòng đã hủy');
      assert.equal(row.workflowStatus, 'CANCELLED');
      assert.equal(row.draftSource, 'INSPECTION');
      const drafts = await list(fx.worker, { ...scope, status: 'DRAFT' });
      ok(drafts, 'DRAFT');
      assert.ok(!drafts.ids.includes(String(draft._id)));
    });

    test('5. ObjectId lịch sử chỉ nối qua sources (INS→ARR, ARR→PO) → lọc theo PO và mở được', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const inspection = await m.GoodsInspection.collection.findOne({ _id: draft._id });
      const arrival = await m.GoodsArrival.collection.findOne({ _id: draft.header.arrivalId });
      const [arrivalId, inspectionId] = [key(), key()].map(id => new mongoose.Types.ObjectId(id));
      const { purchaseOrderId, ...arrivalHeader } = arrival.header;
      const { arrivalId: currentArrivalId, ...inspectionHeader } = inspection.header;
      assert.ok(purchaseOrderId instanceof mongoose.Types.ObjectId);
      assert.equal(currentArrivalId, draft.header.arrivalId);
      assert.ok(arrival.sources.some(source => source.subjectCollection === 'purchase_orders' && source.documentId.equals(po._id)));
      await m.GoodsArrival.collection.insertOne({
        ...arrival, _id: arrivalId, documentNo: `${arrival.documentNo}-OLD`, header: arrivalHeader,
      });
      await m.GoodsInspection.collection.insertOne({
        ...inspection, _id: inspectionId, documentNo: `${inspection.documentNo}-OLD`, header: inspectionHeader,
        sources: inspection.sources.map(source =>
          source.subjectCollection === 'goods_arrivals' ? { ...source, documentId: arrivalId } : source),
      });
      const poNo = `PO-${fx.warehouse.code}-261211-000001`;
      await m.PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: { documentNo: poNo } });
      for (const poId of [String(po._id), poNo]) {
        const byPo = await list(fx.worker, { purchaseOrderId: poId });
        ok(byPo, 'lọc theo PO');
        const row = byPo.items.find((item) => item._id === String(inspectionId));
        assert.ok(row, 'dòng nháp lịch sử liên kết qua sources phải lọc được theo PO');
        assert.equal(row.header.supplierName, fx.supplier.name);
      }
      const byOtherPo = await list(fx.worker, { purchaseOrderId: key() });
      ok(byOtherPo, 'lọc theo PO khác');
      assert.deepEqual(byOtherPo.ids, []);
      const opened = await detail(api, inspectionId, fx.worker);
      assert.equal(opened.status, 200, JSON.stringify(opened.body));
    });

    test('6. hồ sơ hàng đến khác kho hoặc cả hai chứng từ thiếu kho → không hiện', async () => {
      const fx = await createFixture();
      const other = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      await m.GoodsArrival.collection.updateOne(
        { _id: draft.header.arrivalId },
        { $set: { 'header.warehouseId': other.warehouse._id } },
      );
      const res = await list(fx.owner);
      ok(res, 'list');
      assert.ok(!res.ids.includes(String(draft._id)));

      const missingWarehouse = { $set: { 'header.warehouseId': null } };
      await m.GoodsArrival.collection.updateOne({ _id: draft.header.arrivalId }, missingWarehouse);
      await m.GoodsInspection.collection.updateOne({ _id: draft._id }, missingWarehouse);
      const broken = await list(fx.owner, { q: draft.documentNo });
      ok(broken, 'lọc phiếu khi cả hai chứng từ thiếu kho');
      assert.deepEqual(broken.ids, []);
    });

    test('7. tìm theo chuyến giao: cùng số chứng từ giao ra nháp trước, ra PNM sau khi nhập; tìm được theo người giao', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const reference = `GIAO-${key().slice(-8)}`;
      const driver = `Tài xế ${key().slice(-6)}`;
      const draft = await createDraft(api, fx, po, { deliveryReference: reference, deliveredBy: `${driver} - 0901234567` });
      const other = await createDraft(api, fx, po); // không được khớp

      const before = await list(fx.worker, { q: reference });
      ok(before, 'q trước khi nhập');
      assert.deepEqual(before.ids, [String(draft._id)]);
      const byDriver = await list(fx.worker, { q: driver });
      ok(byDriver, 'q theo người giao');
      assert.deepEqual(byDriver.ids, [String(draft._id)]);
      assert.deepEqual((await list(fx.worker, { q: '0901234567' })).ids, []);
      assert.deepEqual((await list(fx.worker, { q: reference }, { drafts: false })).ids, []);

      const grId = await receiveOk(draft, fx.worker);
      const afterPost = await list(fx.worker, { q: reference });
      ok(afterPost, 'q sau khi nhập');
      assert.deepEqual(afterPost.ids, [grId]);
      assert.deepEqual((await list(fx.worker, { q: driver, status: 'POSTED' })).ids, [grId]);
      assert.ok(!afterPost.ids.includes(String(other._id)));

      const omittedFlag = await list(fx.worker, { q: reference }, { drafts: false });
      ok(omittedFlag, 'tìm số chứng từ giao khi bỏ cờ');
      assert.deepEqual(omittedFlag.ids, []);
      const falseFlag = await list(fx.worker, { q: driver, includePurchaseDrafts: 'false' });
      ok(falseFlag, 'tìm người giao khi tắt cờ');
      assert.deepEqual(falseFlag.ids, []);
    });

    test('8. phân quyền: Sales không thấy nháp nhập mua; kho khác không thấy; Owner/Kế toán thấy mọi kho', async () => {
      const fx = await createFixture();
      const outsider = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const id = String(draft._id);

      const sales = await list(fx.sales);
      ok(sales, 'Sales (có quyền đọc phiếu nhập khách trả/điều chuyển, không có nhập mua)');
      assert.ok(!sales.ids.includes(id));
      const salesPurchase = await list(fx.sales, { kind: 'PURCHASE' });
      ok(salesPurchase, 'Sales lọc loại nhập mua');
      assert.ok(!salesPurchase.ids.includes(id));

      const foreign = await list(outsider.worker);
      ok(foreign, 'thủ kho kho khác');
      assert.ok(!foreign.ids.includes(id));
      const foreignScoped = await list(outsider.worker, { warehouseId: String(fx.warehouse._id) });
      ok(foreignScoped, 'lọc kho ngoài phạm vi');
      assert.ok(!foreignScoped.ids.includes(id));

      for (const actor of [outsider.owner, outsider.accountant]) {
        const all = await list(actor, { warehouseId: String(fx.warehouse._id) });
        ok(all, actor.roleId.code);
        assert.ok(all.ids.includes(id), `${actor.roleId.code} phải thấy nháp của mọi kho`);
      }
    });

    test('9. phân trang trộn PNM và nháp: ghép các trang ra đủ, không trùng, total đúng, mới nhất trước', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx, { pieces: [400] });
      const expected = [];
      for (let i = 0; i < 2; i += 1) expected.push(await receiveOk(await createDraft(api, fx, po), fx.worker));
      for (let i = 0; i < 3; i += 1) expected.push(String((await createDraft(api, fx, po))._id));

      const scope = { warehouseId: String(fx.warehouse._id), limit: '2' };
      const pages = [];
      for (let page = 1; page <= 3; page += 1) {
        const res = await list(fx.owner, { ...scope, page: String(page) });
        ok(res, `trang ${page}`);
        assert.equal(res.body.data.total, 5, `total trang ${page}`);
        pages.push(res);
      }
      assert.deepEqual(pages.map((p) => p.ids.length), [2, 2, 1]);
      const ids = pages.flatMap((p) => p.ids);
      const full = await list(fx.owner, { warehouseId: scope.warehouseId });
      ok(full, 'danh sách không chia trang');
      assert.deepEqual(ids, full.ids);
      assert.equal(new Set(ids).size, ids.length, 'không trùng giữa các trang');
      assert.deepEqual(new Set(ids), new Set(expected));
      const times = pages.flatMap((p) => p.items.map((row) => new Date(row.createdAt).getTime()));
      assert.deepEqual(times, [...times].sort((a, b) => b - a), 'sắp xếp createdAt giảm dần');
    });

    test('10. đọc danh sách song song lúc Nhập kho → mỗi lần thấy nháp hoặc PNM, không bao giờ cả hai, không lỗi', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const scope = { warehouseId: String(fx.warehouse._id), kind: 'PURCHASE' };
      const [received, ...reads] = await Promise.all([
        receive(api, draft, fx.worker),
        ...Array.from({ length: 8 }, () => list(fx.worker, scope)),
      ]);
      assert.ok(okStatus(received), JSON.stringify(received.body));
      const grId = String(grOf(received).documentId);
      for (const read of reads) {
        ok(read, 'đọc song song');
        const seen = [read.ids.includes(String(draft._id)), read.ids.includes(grId)];
        assert.equal(seen.filter(Boolean).length, 1, `phải thấy đúng một trong nháp/PNM, thấy ${JSON.stringify(seen)}`);
      }
    });

    test('OTHER shared draft: save, restore, approve and post without losing revisions', async () => {
      const fx = await createFixture();
      const { worker, owner, warehouse, product, lot } = fx;
      const colleague = await m.User.create({
        username: 'co-' + key(), fullName: 'Warehouse colleague', passwordHash: 'test-only-unused',
        roleId: worker.roleId._id, warehouseIds: [warehouse._id],
      });
      const draft = qty => ({
        operationKey: key(), reason: 'Gift ' + qty, note: 'Count ' + qty,
        lines: [{ productId: String(product._id), lotId: String(lot._id),
          enteredUnit: 'Viên', enteredQty: qty, qualityCode: 'GOOD' }],
      });
      const data = res => {
        assert.ok(okStatus(res), JSON.stringify(res.body));
        return res.body.data;
      };
      const { id } = data(await api('POST', '/goods-receipts/other', {
        ...draft('2'), warehouseId: String(warehouse._id),
      }, worker));
      const root = '/goods-receipts/other/' + enc(id);
      const history = user => api('GET', root + '/history', undefined, user);
      const post = (path, actor, expectedVersion, args = {}) => api('POST', root + path, {
        operationKey: key(), expectedVersion, ...args,
      }, actor);
      data(await api('PUT', root, { ...draft('4'), expectedVersion: 1 }, colleague));
      const restore = { operationKey: key(), sourceVersion: 1 };
      const restored = data(await post('/restore', colleague, 2, restore));
      assert.equal(restored.version, 3);
      const doc = data(await api('GET', root, undefined, worker));
      assert.equal(doc.header.reason, 'Gift 2');
      assert.equal(doc.note, 'Count 2');
      assert.equal(doc.items[0].enteredQty, '2');
      assert.equal(doc.createdBy, String(worker._id));
      assert.equal(doc.updatedBy, String(colleague._id));
      const revisions = data(await history(owner)).items;
      assert.deepEqual(revisions.map(r => [r.version, r.lines[0].quantity]), [[3,'2'],[2,'4'],[1,'2']]);
      assert.equal(revisions[0].restoredFrom, 1);
      assert.equal(revisions[0].actor, colleague.username);
      assert.equal((await stockAt(fx.locations[0], lot)).quantity, 0);
      const page = data(await api('GET', root + '/history?limit=1&page=2', undefined, worker));
      assert.deepEqual(page.items.map(row => row.version), [2]);
      assert.equal(page.previous.version, 1);
      assert.equal(data(await post('/restore', colleague, 2, restore)).version, 3);
      assert.equal((await post('/restore', worker, 2, { sourceVersion: 1 })).status, 409);
      assert.equal((await post('/restore', owner, 3, { sourceVersion: 1 })).status, 403);
      assert.equal((await history(fx.sales)).status, 403);
      const outsider = (await createFixture()).worker;
      assert.equal((await history(outsider)).status, 403);
      assert.equal((await post('/restore', outsider, 3, { sourceVersion: 1 })).status, 403);
      const cutoff = new Date();
      data(await post('/submit', colleague, 3));
      assert.equal((await post('/restore', worker, 4, { sourceVersion: 1 })).status, 400);
      data(await post('/approve', owner, 4, { decision: 'REJECT', reason: 'Recheck' }));
      assert.equal((await post('/restore', worker, 5, { sourceVersion: 4 })).status, 400);
      data(await post('/submit', worker, 5));
      data(await post('/approve', owner, 6, { decision: 'APPROVE', reason: 'Checked' }));
      for (let i = 0; i < 4; i++) await processNotificationEvent(cutoff);
      for (const staff of [worker, colleague]) {
        assert.equal(await m.Notification.countDocuments({
          sourceId: id, recipientId: staff._id, type: 'APPROVE_OTHER_RECEIPT',
        }), 2);
      }
      assert.equal(await m.Notification.countDocuments({ sourceId: id, recipientId: outsider._id }), 0);
      assert.equal(data(await post('/post', colleague, 7)).workflowStatus, 'POSTED');
      assert.equal((await post('/restore', worker, 8, { sourceVersion: 2 })).status, 400);
      const all = data(await history(worker)).items;
      assert.equal(all.length, 8);
      assert.equal(all[3].status, 'DRAFT');
      assert.equal(all[3].actionReason, 'Recheck');
      assert.equal(all[0].status, 'POSTED');
      assert.equal((await stockAt(fx.locations[0], lot)).quantity, 2);
      await m.User.updateOne({ _id: worker._id }, { $set: { warehouseIds: [] } });
      assert.equal((await history(worker)).status, 403);
      assert.equal(data(await history(colleague)).items.length, 8);
    });

    test('11. kind=OTHER không trả nháp nhập mua', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const scope = { warehouseId: String(fx.warehouse._id) };
      const other = await api('POST', '/goods-receipts/other', {
        ...scope, operationKey: key(), reason: 'Hàng tặng kèm',
        lines: [{
          productId: String(fx.product._id), lotId: String(fx.lot._id),
          enteredUnit: 'Viên', enteredQty: '1',
          destinationLocationId: String(fx.locations[0]._id), qualityCode: 'GOOD',
        }],
      }, fx.worker);
      assert.ok(okStatus(other), JSON.stringify(other.body));

      const res = await list(fx.owner, { ...scope, kind: 'OTHER' });
      ok(res, 'list');
      assert.deepEqual(res.ids, [other.body.data.id]);
      assert.equal(res.items[0].documentKind, 'OTHER');
      assert.equal(res.items[0].draftSource, undefined);
      const mixed = await list(fx.owner, scope);
      ok(mixed, 'list đủ loại');
      assert.deepEqual(new Set(mixed.ids), new Set([other.body.data.id, String(draft._id)]));
      assert.deepEqual(mixed.items.find(row => row._id === other.body.data.id), res.items[0]);
      assert.deepEqual((await list(fx.owner, { ...scope, q: other.body.data.id })).ids, [other.body.data.id]);
      const exported = await api('GET', '/goods-receipts/export?' + new URLSearchParams({
        ...scope, includePurchaseDrafts: 'true', kind: 'OTHER',
      }), undefined, fx.worker);
      ok(exported, 'xuất Nhập khác');
      assert.deepEqual(exported.body.data, { items: res.items, total: 1 });
    });
  });

  test('Lô của sản phẩm có đơn vị gốc Hộp chỉ nhận quy cách 1 và không sinh quy đổi', async () => {
    const fx = await createFixture();
    const product = await m.Product.create({
      sku: `SKU-${key()}`, name: 'Bột', manufacturerCode: 'TEST', categoryId: fx.product.categoryId,
      color: 'White', baseUnit: 'Hộp', wholeBaseUnits: false, lengthMm: '50', widthMm: '50', heightMm: '50', unitWeightKg: '1',
    });
    const carton = { productId: String(product._id), manufacturerLot: 'BASE-BOX', tone: 'T1',
      identificationStatus: 'VERIFIED', cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' };
    const invalid = await api('POST', '/lots', { ...carton, piecesPerCarton: 10 }, fx.worker);
    assert.equal(invalid.status, 400);
    assert.match(invalid.body.message, /1 đơn vị gốc/);
    const created = await api('POST', '/lots', { ...carton, piecesPerCarton: 1 }, fx.worker);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const lot = await m.ProductBatch.findById(created.body.data.id).orFail();
    assert.equal(await m.Conversion.countDocuments({ productBatchId: lot._id }), 0);
  });

  describe('Phase 5 — nháp mới và xuất phiếu nhập kho', () => {
    const closeRemainder = (po, actor) => api('POST', `/purchase-orders/${enc(po._id)}/close-remainder`, {
      operationKey: key(), expectedVersion: po.version, reason: 'NCC ngừng giao',
      lines: [{ poLineId: String(po.items[0]._id), qty: '40', unit: 'Viên' }],
    }, actor);
    const read = (actor, filters, path = '/goods-receipts/export') =>
      api('GET', `${path}?${new URLSearchParams(filters)}`, undefined, actor);
    const exported = async (actor, filters) => {
      const res = await read(actor, filters);
      assert.equal(res.status, 200, res.body.message);
      assert.deepEqual(Object.keys(res.body.data).sort(), ['items', 'total']);
      assert.equal(res.body.data.total, res.body.data.items.length);
      return res.body.data.items;
    };

    test('PO-01 còn nháp thì chặn chốt thiếu, sau hủy cả cặp chứng từ có thể chốt mà không tăng tồn', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const before = await m.PurchaseOrder.findById(po._id).lean();
      const blocked = await closeRemainder(before, fx.accountant);
      assert.equal(blocked.status, 400);
      assert.match(blocked.body.message, /nháp/);
      assert.deepEqual(await m.PurchaseOrder.findById(po._id).lean(), before);
      assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
      const cancel = await api('POST', `/goods-inspections/${enc(draft._id)}/cancel`, {
        operationKey: key(), expectedVersion: draft.version, reason: 'Không giao hàng',
      }, fx.worker);
      assert.ok(okStatus(cancel), cancel.body.message);
      assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'CANCELLED');
      assert.equal((await m.GoodsArrival.findById(draft.header.arrivalId)).workflowStatus, 'CANCELLED');
      const closed = await closeRemainder(await m.PurchaseOrder.findById(po._id), fx.accountant);
      assert.ok(okStatus(closed), closed.body.message);
      assert.equal((await m.PurchaseOrder.findById(po._id)).workflowStatus, 'CLOSED');
      assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 0);
    });

    test('PO-02 Nhập kho đồng thời chốt thiếu và gửi lại operationKey chỉ ghi nhận một lần', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const body = await receiveBody(draft);
      const post = () => api('POST', `/goods-inspections/${enc(draft._id)}/receive`, body, fx.worker);
      const [received, closed] = await Promise.all([post(), closeRemainder(po, fx.accountant)]);
      assert.ok(okStatus(received), received.body.message);
      assert.ok([400, 409].includes(closed.status), closed.body.message);
      const replay = await post();
      assert.ok(okStatus(replay), replay.body.message);
      assert.equal(grOf(replay).documentId, grOf(received).documentId);
      assert.equal((await m.PurchaseOrder.findById(po._id)).workflowStatus, 'PARTIAL');
      assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 1);
      assert.equal((await stockAt(fx.locations[0], fx.lot)).quantity, 20);
    });

    for (const replace of [false, true]) {
      test(`P2-01 nhập kho giữa hai batch xuất 11 nháp, tổng sau đó ${replace ? 'giữ nguyên' : 'giảm'}`, async t => {
        const fx = await createFixture();
        const po = await createPurchaseOrder(fx, { pieces: [400] });
        const filters = { includePurchaseDrafts: 'true', status: 'DRAFT', kind: 'PURCHASE', q: 'EX-',
          warehouseId: String(fx.warehouse._id), purchaseOrderId: String(po._id) };
        const drafts = [];
        for (let i = 0; i < 11; i++) drafts.push(await createDraft(api, fx, po, { deliveryReference: `EX-${i}` }));
        const before = await exported(fx.worker, filters);
        assert.equal(before.length, 11);
        // Force a real MongoDB getMore after the first batch and commit the change before it runs.
        const collection = m.GoodsReceipt.collection;
        const aggregate = collection.aggregate.bind(collection);
        let replacement;
        const hook = t.mock.method(collection, 'aggregate', async function* (pipeline, options) {
          const cursor = aggregate(pipeline, { ...options, batchSize: 3 });
          let seen = 0;
          for await (const row of cursor) {
            yield row;
            if (++seen === 3) {
              const result = await receive(api, drafts.at(-1), fx.worker);
              assert.ok(okStatus(result), result.body.message);
              if (replace) replacement = await createDraft(api, fx, po, { deliveryReference: 'EX-NEW' });
            }
          }
        });
        const during = await exported(fx.worker, filters);
        assert.equal(hook.mock.callCount(), 1);
        hook.mock.restore();
        assert.deepEqual(during, before);
        const expected = drafts.slice(0, -1);
        if (replace) expected.push(replacement);
        const after = await exported(fx.worker, filters);
        assert.equal(after.length, expected.length);
        assert.deepEqual(new Set(after.map(row => row._id)), new Set(expected.map(row => String(row._id))));
      });
    }

    test('P2-02 xuất đúng tổng theo đơn vị, không có kết quả và từ chối phân trang hoặc bộ lọc sai', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx, { pieces: [40, 40] });
      const product = await m.Product.create({
        sku: `SKU-${key()}`, name: 'Gạch tính diện tích', manufacturerCode: 'TEST', categoryId: fx.product.categoryId,
        color: 'White', baseUnit: 'Mét vuông', wholeBaseUnits: false, lengthMm: '50', widthMm: '50', heightMm: '50', unitWeightKg: '1',
      });
      const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
      Object.assign(po.items[1], {
        productId: product._id, productNameSnapshot: product.name, enteredUnit: 'Mét vuông', baseUnitSnapshot: 'Mét vuông', priceUnit: 'Mét vuông',
      });
      await po.save();
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx), line(po, fx, {
        poLineId: String(po.items[1]._id), lotId: String(lot._id), enteredUnit: 'Mét vuông', enteredQty: '3',
      })] });
      const filters = { includePurchaseDrafts: 'true', q: draft.documentNo };
      const result = await exported(fx.worker, filters);
      assert.equal(result.length, 1);
      assert.deepEqual(result[0].totalsByBaseUnit, [{ unit: 'Viên', quantity: '20' }, { unit: 'Mét vuông', quantity: '3' }]);
      const filtered = await api('GET', '/goods-receipts?' + new URLSearchParams({ ...filters, skuOrName: product.sku }), undefined, fx.worker);
      assert.equal(filtered.status, 200, JSON.stringify(filtered.body));
      assert.equal(filtered.body.data.total, 1);
      assert.deepEqual(filtered.body.data.items[0].totalsByBaseUnit, result[0].totalsByBaseUnit);
      assert.deepEqual(await exported(fx.worker, { q: draft.documentNo }), []);
      for (const bad of [{ page: 1 }, { limit: 10 }, { includePurchaseDrafts: '1' }, { skuOrName: product.sku },
        { from: '2026-12-12T00:00:00Z', to: '2026-12-11T00:00:00Z' }]) {
        assert.equal((await read(fx.worker, bad)).status, 400);
      }
    });

    test('P2-03 API xuất và danh sách cùng quyền, kho và điều kiện tìm kiếm trước và sau ghi sổ', async () => {
      const fx = await createFixture();
      const outside = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, { deliveryReference: 'EX-2026', deliveredBy: 'Anh An - 0901234567' });
      const filters = { includePurchaseDrafts: 'true', warehouseId: String(fx.warehouse._id),
        from: new Date(draft.createdAt).toISOString(), purchaseOrderId: String(po._id) };
      const check = async id => {
        for (const [actor, allowed] of [[fx.worker, true], [outside.worker, false], [outside.owner, true],
          [outside.accountant, true], [fx.sales, false]]) {
          for (const q of ['EX-2026', 'Anh An']) {
            const params = { ...filters, q };
            const result = await exported(actor, params);
            const list = await read(actor, params, '/goods-receipts');
            assert.equal(list.status, 200);
            assert.deepEqual(result, list.body.data.items);
            assert.deepEqual(result.map(row => row._id), allowed ? [id] : []);
          }
        }
      };
      await check(String(draft._id));
      assert.deepEqual(await exported(fx.worker, { ...filters, q: '0901234567' }), []);
      assert.deepEqual(await exported(fx.sales, { includePurchaseDrafts: 'true', kind: 'PURCHASE' }), []);
      const received = await receive(api, draft, fx.worker);
      assert.ok(okStatus(received), received.body.message);
      await check(String(grOf(received).documentId));
      const legacyQuery = { q: String(grOf(received).documentId), kind: 'PURCHASE' };
      assert.deepEqual(await exported(fx.worker, legacyQuery), (await read(fx.worker, legacyQuery, '/goods-receipts')).body.data.items);
    });
  });

  describe('Gộp phiếu nhập trên chi tiết PO (receiving-summary & receiving-trips)', () => {
    const getSummary = (poId, actor) => api('GET', `/purchase-orders/${enc(poId)}/receiving-summary`, undefined, actor);
    const getTrips = (poId, actor, query = {}) => {
      const qs = new URLSearchParams(query).toString();
      return api('GET', `/purchase-orders/${enc(poId)}/receiving-trips${qs ? `?${qs}` : ''}`, undefined, actor);
    };

    test('nháp → nhập kho → đảo phiếu: receiving-summary và receiving-trips luôn hiện 1 dòng duy nhất không trùng PKN CONFIRMED', async () => {
      const fx = await createFixture();
      const outside = await createFixture();
      const po = await createPurchaseOrder(fx, { pieces: [60] });
      const draft1 = await createDraft(api, fx, po, { deliveryReference: 'PO-TRIP-01', deliveredBy: 'Anh Bình - 0912345678' });
      const draft2 = await createDraft(api, fx, po, { deliveryReference: 'PO-TRIP-02' });
      const cancelled = await api('POST', `/goods-inspections/${enc(draft2._id)}/cancel`, {
        operationKey: key(), expectedVersion: draft2.version, reason: 'Hủy chuyến trùng',
      }, fx.worker);
      assert.ok(okStatus(cancelled), JSON.stringify(cancelled.body));

      for (const actor of [fx.worker, fx.accountant]) {
        const summary = await getSummary(po._id, actor);
        assert.equal(summary.status, 200, JSON.stringify(summary.body));
        assert.equal(summary.body.data.tripCount, 1, 'tripCount phải loại bỏ chuyến hàng đã hủy');
        assert.equal(summary.body.data.documents.length, 2);
        const byId = new Map(summary.body.data.documents.map((doc) => [doc.id, doc]));
        assert.equal(byId.get(String(draft1._id))?.kind, 'GR_PURCHASE');
        assert.equal(byId.get(String(draft1._id))?.draftSource, 'INSPECTION');
        assert.equal(byId.get(String(draft1._id))?.workflowStatus, 'DRAFT');
        assert.equal(byId.get(String(draft2._id))?.kind, 'GR_PURCHASE');
        assert.equal(byId.get(String(draft2._id))?.draftSource, 'INSPECTION');
        assert.equal(byId.get(String(draft2._id))?.workflowStatus, 'CANCELLED');

        const trips = await getTrips(po._id, actor);
        assert.equal(trips.status, 200, JSON.stringify(trips.body));
        assert.equal(trips.body.data.total, 2);
        const tripById = new Map(trips.body.data.items.map((item) => [item._id, item]));
        assert.equal(tripById.get(String(draft1._id))?.draftSource, 'INSPECTION');
        assert.equal(tripById.get(String(draft1._id))?.header?.deliveryReference, 'PO-TRIP-01');
        assert.equal(tripById.get(String(draft1._id))?.header?.delivererName, 'Anh Bình');
        assert.equal(tripById.get(String(draft2._id))?.workflowStatus, 'CANCELLED');
      }

      const received = await receive(api, draft1, fx.worker);
      assert.ok(okStatus(received), JSON.stringify(received.body));
      const pnmId = String(grOf(received).documentId);

      const summaryAfterPost = await getSummary(po._id, fx.worker);
      assert.equal(summaryAfterPost.status, 200);
      assert.equal(summaryAfterPost.body.data.tripCount, 1);
      assert.equal(summaryAfterPost.body.data.documents.length, 2, 'nhập kho xong không được hiện trùng PKN CONFIRMED và PNM');
      const postDocs = new Map(summaryAfterPost.body.data.documents.map((doc) => [doc.id, doc]));
      assert.equal(postDocs.has(String(draft1._id)), false, 'không còn PKN CONFIRMED trong receiving-summary');
      assert.equal(postDocs.get(pnmId)?.kind, 'GR_PURCHASE');
      assert.equal(postDocs.get(pnmId)?.workflowStatus, 'POSTED');
      assert.equal(postDocs.get(pnmId)?.draftSource, undefined);
      assert.equal(postDocs.get(String(draft2._id))?.draftSource, 'INSPECTION');

      const tripsAfterPost = await getTrips(po._id, fx.worker);
      assert.equal(tripsAfterPost.status, 200);
      assert.equal(tripsAfterPost.body.data.total, 2);
      const postTrips = new Map(tripsAfterPost.body.data.items.map((item) => [item._id, item]));
      assert.equal(postTrips.has(String(draft1._id)), false, 'không còn PKN CONFIRMED trong receiving-trips');
      assert.equal(postTrips.get(pnmId)?.workflowStatus, 'POSTED');
      assert.equal(postTrips.get(pnmId)?.draftSource, undefined);
      assert.equal(postTrips.get(pnmId)?.header?.deliveryReference, 'PO-TRIP-01');
      assert.equal(postTrips.get(pnmId)?.header?.delivererName, 'Anh Bình');
      assert.equal(postTrips.get(pnmId)?.header?.delivererContact, '0912345678');

      const onlyPosted = await getTrips(po._id, fx.worker, { status: 'POSTED' });
      assert.equal(onlyPosted.status, 200, JSON.stringify(onlyPosted.body));
      assert.deepEqual(onlyPosted.body.data.items.map((item) => item._id), [pnmId]);
      const onlyCancelled = await getTrips(po._id, fx.worker, { status: 'CANCELLED' });
      assert.equal(onlyCancelled.status, 200, JSON.stringify(onlyCancelled.body));
      assert.deepEqual(onlyCancelled.body.data.items.map((item) => item._id), [String(draft2._id)]);
      const badStatus = await getTrips(po._id, fx.worker, { status: 'CONFIRMED' });
      assert.equal(badStatus.status, 400);

      const gr = await m.PurchaseReceipt.findById(pnmId).orFail();
      const poNow = await m.PurchaseOrder.findById(po._id).orFail();
      const reversed = await api('POST', `/goods-receipts/purchase/${enc(pnmId)}/reverse`, {
        expectedVersion: gr.version, expectedPoVersion: poNow.version, operationKey: key(), reason: 'Nhập sai số lượng',
      }, fx.worker);
      assert.ok(okStatus(reversed), JSON.stringify(reversed.body));

      const summaryAfterReverse = await getSummary(po._id, fx.worker);
      assert.equal(summaryAfterReverse.body.data.documents.length, 2);
      const revDocs = new Map(summaryAfterReverse.body.data.documents.map((doc) => [doc.id, doc]));
      assert.equal(revDocs.has(String(draft1._id)), false);
      assert.equal(revDocs.get(pnmId)?.workflowStatus, 'REVERSED');

      const onlyReversed = await getTrips(po._id, fx.worker, { status: 'REVERSED' });
      assert.equal(onlyReversed.status, 200, JSON.stringify(onlyReversed.body));
      assert.deepEqual(onlyReversed.body.data.items.map((item) => item._id), [pnmId]);

      assert.ok([403, 404].includes((await getTrips(po._id, outside.worker)).status));
      assert.equal((await getTrips(po._id, fx.sales)).status, 403);
      assert.equal((await getTrips(po._id, outside.owner)).status, 200);
      assert.equal((await getTrips(po._id, outside.accountant)).status, 200);
    });

    test('đọc đồng thời receiving-trips khi đang ghi sổ chỉ thấy PKN hoặc PNM, không bao giờ cả hai', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po);
      const [received, read1, read2] = await Promise.all([
        receive(api, draft, fx.worker),
        getTrips(po._id, fx.worker),
        getTrips(po._id, fx.worker),
      ]);
      assert.ok(okStatus(received), JSON.stringify(received.body));
      const pnmId = String(grOf(received).documentId);
      for (const res of [read1, read2]) {
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.data.total, 1);
        assert.equal(res.body.data.items.length, 1);
        const [item] = res.body.data.items;
        if (item._id === String(draft._id)) {
          assert.equal(item.draftSource, 'INSPECTION');
          assert.equal(item.workflowStatus, 'DRAFT');
        } else {
          assert.equal(item._id, pnmId);
          assert.equal(item.draftSource, undefined);
          assert.equal(item.workflowStatus, 'POSTED');
        }
      }
    });
  });
});
