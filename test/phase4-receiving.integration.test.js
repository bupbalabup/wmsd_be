// Phase 4 — Tạo phiếu nhập kho → Nhập kho (PLAN_doi_luong_mua_nhap_hang_2026-12-07.md, bản 15).
// Black-box: every expectation comes from the plan (4.B–4.G, D8, D9, D18, D19, D21, D23, D26),
// exercised through the HTTP API. Run: RUN_NATIVE_API_TESTS=1 node --test test/phase4-receiving.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createPurchaseOrder, createLot, startApi,
  createDraft, receive, receiveBody, detail, line, rows, stockAt, okStatus, arrivedAt,
} from './helpers/phase4-fixture.js';

const enc = (id) => encodeURIComponent(String(id));
const grOf = (res) => res.body?.data?.resultRefs?.find((ref) => ref.documentType === 'goods_receipts');

async function roleUser(fx, { minus = [], name }) {
  const base = await m.Role.findById(fx.worker.roleId._id ?? fx.worker.roleId).populate('permissionIds');
  const role = await m.Role.create({
    code: `${name}_${key().slice(-6)}`, name,
    permissionIds: base.permissionIds.filter((p) => !minus.includes(p.code)).map((p) => p._id),
  });
  const created = await m.User.create({
    username: `${name.toLowerCase()}-${key()}`, fullName: name, passwordHash: 'test-only-unused',
    roleId: role._id, warehouseIds: [fx.warehouse._id],
  });
  return { role, user: await m.User.findById(created._id).populate({ path: 'roleId', populate: { path: 'permissionIds' } }) };
}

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

  test('4.G luồng chính: nháp → Nhập kho → INS CONFIRMED, ARR RECORDED, GR POSTED v2, PO +2, tồn ô RECEIVING tăng', async () => {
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

  test('4.C.2 replay sau khi bị rút goods_receipt_inspection:update (còn :post) → 403', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const { role, user } = await roleUser(fx, { name: 'WH_REVOKE' });
    const draft = await createDraft(api, fx, po, { actor: user });
    const body = await receiveBody(draft);
    const path = `/goods-inspections/${enc(draft._id)}/receive`;
    assert.ok(okStatus(await api('POST', path, body, user)));
    const update = await m.Permission.findOne({ code: 'goods_receipt_inspection:update' });
    await m.Role.updateOne({ _id: role._id }, { $pull: { permissionIds: update._id } });
    const replay = await api('POST', path, body, user);
    assert.equal(replay.status, 403, JSON.stringify(replay.body));
  });

  test('4.C.2 người không có goods_receipt_inspection:post → 403, không sinh GR; capability receive = false', async () => {
    const fx = await createFixture();
    const po = await createPurchaseOrder(fx);
    const { user } = await roleUser(fx, { name: 'WH_NOPOST', minus: ['goods_receipt_inspection:post'] });
    const draft = await createDraft(api, fx, po, { actor: user });
    const shown = await detail(api, draft._id, user);
    assert.equal(Boolean(shown.body.data.capabilities?.receive), false);
    const res = await receive(api, draft, user);
    assert.equal(res.status, 403);
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
    assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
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

  test('D8 kho không có ô RECEIVING đang hoạt động → 400 "khu tiếp nhận", phiếu vẫn nháp', async () => {
    const fx = await createFixture({ receiving: [] });
    await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: 'IN-OFF', locationType: 'RECEIVING', isActive: false, usableLengthMm: '10000', usableWidthMm: '10000',
    });
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    const res = await receive(api, draft, fx.worker);
    assert.equal(res.status, 400);
    assert.match(res.body.message, /khu tiếp nhận/i);
    assert.equal((await m.GoodsInspection.findById(draft._id)).workflowStatus, 'DRAFT');
    assert.equal(await m.PurchaseReceipt.countDocuments({ 'header.purchaseOrderId': po._id }), 0);
  });

  test('D8 nhiều ô RECEIVING: hàng vào ô đang hoạt động có code nhỏ nhất', async () => {
    const fx = await createFixture({ receiving: ['IN-Z', 'IN-B'] });
    await m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: 'IN-A', locationType: 'RECEIVING', isActive: false, usableLengthMm: '10000', usableWidthMm: '10000',
    });
    const po = await createPurchaseOrder(fx);
    const draft = await createDraft(api, fx, po);
    assert.ok(okStatus(await receive(api, draft, fx.worker)));
    const [inZ, inB] = fx.locations;
    assert.equal((await stockAt(inB, fx.lot)).quantity, 20);
    assert.equal((await stockAt(inZ, fx.lot)).quantity, 0);
  });

  test('R4-7 khu tiếp nhận bị khóa kiểm kê → 400, không sinh GR, phiếu vẫn nháp', async () => {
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
    const reversed = await api('POST', `/goods-receipts/purchase/${enc(gr._id)}/reverse`, {
      expectedVersion: gr.version, operationKey: key(), reason: 'Nhập nhầm', expectedPoVersion: poNow.version,
    }, fx.worker);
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
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredUnit: 'BOX', enteredQty: '2' })] });
      assert.equal(draft.items[0].details.packagingCondition, 'SEALED');
      assert.ok(okStatus(await receive(api, draft, fx.worker)));
      assert.deepEqual(await portionsOf(fx), [{ state: 'SEALED', qty: 20, packs: 2 }]);
    });

    test('dòng Viên 20 (lô 10 viên/hộp) → một phần LOOSE 20, không tự tách hộp; dòng ghi LOOSE', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, { lines: [line(po, fx, { enteredUnit: 'PIECE', enteredQty: '20' })] });
      assert.equal(draft.items[0].details.packagingCondition, 'LOOSE');
      assert.ok(okStatus(await receive(api, draft, fx.worker)));
      const portions = await portionsOf(fx);
      assert.deepEqual(portions.map((p) => [p.state, p.qty]), [['LOOSE', 20]]);
    });

    test('hai dòng cùng dòng PO (2 Hộp + 5 Viên) → SEALED 20 + LOOSE 5', async () => {
      const fx = await createFixture();
      const po = await createPurchaseOrder(fx);
      const draft = await createDraft(api, fx, po, {
        lines: [line(po, fx, { enteredUnit: 'BOX', enteredQty: '2' }), line(po, fx, { enteredUnit: 'PIECE', enteredQty: '5' })],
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
        lines: [line(po, fx, { lotId: String(lot._id), enteredUnit: 'BOX', enteredQty: '2' })],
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
});
