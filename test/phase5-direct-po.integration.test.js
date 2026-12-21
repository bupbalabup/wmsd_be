// Phase 5 — PO độc lập, không duyệt (PLAN_doi_luong_mua_nhap_hang_2026-12-07.md, bản 16: 5.B, 5.D, 5.E, D5, D15, D16, D24).
// Black-box: every expectation comes from the plan, exercised through the HTTP API; models are only used to
// build starting data and read persisted results. The full acceptance suite (P05-01..P05-10, including RR → PO
// with a real approval and receiving through Phase 4) is docs/rr-po-nhap-hang/test/doi-luong-2026-12-07/purchase-flow.test.mjs.
// Run: RUN_NATIVE_API_TESTS=1 node --test test/phase5-direct-po.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createPurchaseOrder, startApi, rows, okStatus,
} from './helpers/phase4-fixture.js';

const enc = (id) => encodeURIComponent(String(id));
const poPath = (po) => `/purchase-orders/${enc(po._id ?? po.id)}`;
const reason = 'Kiểm thử Phase 5';
const expectedOn = () => new Date(Date.now() + 2 * 86_400_000).toISOString();
const data = (res) => res.body?.data;

const directLine = (product, fields = {}) => ({
  productId: String(product._id), enteredQty: '8', uomCode: 'Viên', priceUnit: 'Viên', unitPurchasePrice: '1000', ...fields,
});
const form = (fx, lines, fields = {}) => ({
  warehouseId: String(fx.warehouse._id), supplierId: String(fx.supplier._id), currency: 'VND', expectedOn: expectedOn(), lines, ...fields,
});
const cmd = (po, fields = {}) => ({ expectedVersion: po.version, operationKey: key(), ...fields });
const load = (po) => m.PurchaseOrder.findById(po._id ?? po.id).orFail();

async function otherProduct(fx) {
  return m.Product.create({
    sku: `SKU-${key()}`, name: 'Gạch thử 2', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
    baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', unitWeightKg: '1',
  });
}

async function customUser(fx) {
  const { insertedId } = await m.Role.collection.insertOne({ code: `P5_${key().slice(-8)}`, name: 'Legacy role' });
  const created = await m.User.create({
    username: `p5-${key()}`, fullName: 'P5', passwordHash: 'test-only-unused', roleId: insertedId, warehouseIds: [fx.warehouse._id],
  });
  return m.User.findById(created._id).populate('roleId');
}

/**
 * A PO that came from an RR. `header`/`sources`/`line` choose which links it keeps: a cancelled RR PO loses
 * `replenishmentRequestId` but keeps `sources` (R5-6); `line` alone is the line-level link of bản 16 (R5-9).
 */
async function rrPurchaseOrder(fx, { status = 'DRAFT', header = true, sources = true, line = true } = {}) {
  const po = await createPurchaseOrder(fx, { pieces: [8], status });
  const rrId = new mongoose.Types.ObjectId();
  const set = {};
  if (header) set.replenishmentRequestId = rrId;
  if (sources) set.sources = [{ _id: new mongoose.Types.ObjectId(), documentId: rrId, subjectCollection: 'replenishment_requests', relationCode: 'SOURCE' }];
  if (line) set['items.0.requestItemId'] = new mongoose.Types.ObjectId();
  await m.PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: set });
  return load(po);
}

async function createDirect(api, fx, actor, lines = [directLine(fx.product)]) {
  const res = await api('POST', '/purchase-orders', { ...form(fx, lines), creationKey: key() }, actor);
  assert.ok(okStatus(res), `create DIRECT PO: ${res.status} ${JSON.stringify(res.body)}`);
  return load(data(res));
}

async function openDirect(api, fx, actor) {
  const po = await createDirect(api, fx, actor);
  const res = await api('POST', `${poPath(po)}/confirm`, cmd(po), actor);
  assert.ok(okStatus(res), `confirm: ${res.status} ${JSON.stringify(res.body)}`);
  return load(po);
}

describe('Phase 5 — PO độc lập', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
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

  for (const role of ['owner', 'accountant']) {
    test(`5.E luồng chính (${role}): options → Lưu nháp → thêm/xóa dòng → Mở đơn, không có RR`, async () => {
      const fx = await createFixture();
      const actor = fx[role];

      const search = await api('GET', `/purchase-orders/product-options?${new URLSearchParams({ q: fx.product.sku })}`, undefined, actor);
      assert.equal(search.status, 200, JSON.stringify(search.body));
      assert.ok(rows(search.body).some((item) => String(item.id ?? item._id) === String(fx.product._id)));
      const options = await api('GET', `/purchase-orders/product-options/${enc(fx.product._id)}`, undefined, actor);
      assert.equal(options.status, 200, JSON.stringify(options.body));
      assert.ok(data(options).priceUnits?.length, 'product-options/:id phải trả priceUnits (5.B.1)');
      assert.ok(data(options).defaultPriceUnit, 'product-options/:id phải trả defaultPriceUnit (5.B.1)');
      const warehouses = await api('GET', '/purchase-orders/warehouse-options', undefined, actor);
      assert.equal(warehouses.status, 200, JSON.stringify(warehouses.body));
      const warehouseRows = data(warehouses)?.warehouses ?? rows(warehouses.body);
      assert.ok(warehouseRows.some((w) => String(w.id ?? w._id) === String(fx.warehouse._id)));

      let po = await createDirect(api, fx, actor);
      assert.equal(po.workflowStatus, 'DRAFT');
      assert.equal(po.replenishmentRequestId ?? null, null);
      assert.equal(po.header.approvedRequestRevision ?? null, null);
      assert.equal(po.items[0].requestItemId ?? null, null);
      assert.equal(po.sources?.length ?? 0, 0);
      assert.equal(String(po.items[0].qtyBase), '8');
      assert.equal(String(po.totalAmount), '8000');

      const shown = data(await api('GET', poPath(po), undefined, actor));
      assert.equal(shown.sourceMode, 'DIRECT');
      assert.equal(shown.canManage, true);
      assert.equal(String(shown.draftEdit.lines[0].productId), String(fx.product._id));
      assert.ok(shown.draftEdit.products?.some((p) => String(p.id ?? p._id) === String(fx.product._id) && p.priceUnits?.length),
        'draftEdit.products nạp sẵn đơn vị và priceUnits (5.B.8)');

      const extra = await otherProduct(fx);
      const kept = directLine(fx.product, { id: String(po.items[0]._id) });
      const added = await api('PUT', poPath(po), cmd(po, form(fx, [kept, directLine(extra, { enteredQty: '4' })])), actor);
      assert.ok(okStatus(added), JSON.stringify(added.body));
      po = await load(po);
      assert.equal(po.items.length, 2);
      assert.equal(String(po.items[0]._id), kept.id, 'dòng đã lưu giữ nguyên id');

      const removed = await api('PUT', poPath(po), cmd(po, form(fx, [kept])), actor);
      assert.ok(okStatus(removed), JSON.stringify(removed.body));
      po = await load(po);
      assert.deepEqual(po.items.map((i) => String(i._id)), [kept.id]);

      const opened = await api('POST', `${poPath(po)}/confirm`, cmd(po), actor);
      assert.ok(okStatus(opened), JSON.stringify(opened.body));
      assert.equal((await load(po)).workflowStatus, 'OPEN');

      const history = data(await api('GET', poPath(po) + '/activity', undefined, actor));
      assert.deepEqual(history.events.map(event => event.action),
        ['CONFIRM_PURCHASE_ORDER', 'UPDATE_PURCHASE_ORDER', 'UPDATE_PURCHASE_ORDER', 'CREATE_PURCHASE_ORDER']);
      assert.equal(history.events[0].actor.id, String(actor._id));
      assert.equal(history.events[0].statusAfter, 'OPEN');

      const list = await api('GET', `/purchase-orders?${new URLSearchParams({ search: po.documentNo })}`, undefined, actor);
      const row = rows(list.body).find((item) => item.documentNo === po.documentNo);
      assert.equal(row?.sourceMode, 'DIRECT');
      assert.equal(row?.canManage, true);
    });
  }

  test('5.B.6–7 PO DIRECT: đổi ngày, thu hồi đơn, chốt thiếu, hủy nháp đều không cần RR', async () => {
    const fx = await createFixture();
    let po = await openDirect(api, fx, fx.owner);

    const moved = await api('POST', `${poPath(po)}/expected-on`, cmd(po, { expectedOn: expectedOn(), reason }), fx.owner);
    assert.ok(okStatus(moved), JSON.stringify(moved.body));
    po = await load(po);

    // Before Phase 5 returnToDraftBlocker always answered "Đề nghị nhập hàng nguồn không còn ở trạng thái Đã duyệt".
    const shown = data(await api('GET', poPath(po), undefined, fx.owner));
    assert.equal(shown.returnableToDraft, true);
    const [change] = data(await api('GET', poPath(po) + '/activity', undefined, fx.owner)).events;
    assert.equal(change.reason, reason);
    assert.equal(change.expectedOnAfter, po.header.expectedOn.toISOString());
    const returned = await api('POST', `${poPath(po)}/return-to-draft`, cmd(po, { reason }), fx.owner);
    assert.ok(okStatus(returned), JSON.stringify(returned.body));
    po = await load(po);
    assert.equal(po.workflowStatus, 'DRAFT');

    const reopened = await api('POST', `${poPath(po)}/confirm`, cmd(po), fx.owner);
    assert.ok(okStatus(reopened), JSON.stringify(reopened.body));
    po = await load(po);
    const closed = await api('POST', `${poPath(po)}/close-remainder`, cmd(po, {
      reason, lines: [{ poLineId: String(po.items[0]._id), qty: '8', unit: 'Viên' }],
    }), fx.accountant);
    assert.ok(okStatus(closed), JSON.stringify(closed.body));
    assert.equal((await load(po)).workflowStatus, 'CLOSED');

    const draft = await createDirect(api, fx, fx.accountant);
    const cancelled = await api('POST', `${poPath(draft)}/cancel`, cmd(draft, { reason }), fx.accountant);
    assert.ok(okStatus(cancelled), JSON.stringify(cancelled.body));
    const after1 = await load(draft);
    assert.equal(after1.workflowStatus, 'CANCELLED');
    assert.equal(data(await api('GET', poPath(after1), undefined, fx.accountant)).sourceMode, 'DIRECT');
  });

  test('5.B.2–5 dòng và đầu phiếu không hợp lệ → 400, nháp không đổi version', async (t) => {
    const fx = await createFixture();
    const po = await createDirect(api, fx, fx.accountant);
    const extra = await otherProduct(fx);
    const inactive = await otherProduct(fx);
    await m.Product.updateOne({ _id: inactive._id }, { $set: { isActive: false } });
    const saved = directLine(fx.product, { id: String(po.items[0]._id) });
    const { uomCode: _drop, ...noUnit } = directLine(fx.product);
    const rrLine = { rrLineId: key(), approvalId: key(), enteredQty: '8', priceUnit: 'Viên', unitPurchasePrice: '1000' };
    for (const [label, lines] of [
      ['xóa hết dòng (BE bắt ≥ 1 dòng)', []],
      ['2 dòng cùng sản phẩm (D24)', [saved, directLine(fx.product)]],
      ['lặp id dòng', [saved, saved]],
      ['tráo sản phẩm trên id đã lưu', [{ ...saved, productId: String(extra._id) }]],
      ['id dòng không thuộc PO', [{ ...saved, id: key() }]],
      ['0,5 viên với wholeBaseUnits', [directLine(fx.product, { enteredQty: '0.5' })]],
      ['thiếu uomCode', [noUnit]],
      ['sản phẩm ngừng', [directLine(inactive)]],
      ['trộn dòng RR và DIRECT', [saved, rrLine]],
      ['đổi dạng DIRECT → RR', [rrLine]],
    ]) {
      await t.test(label, async () => {
        const res = await api('PUT', poPath(po), cmd(po, form(fx, lines)), fx.accountant);
        assert.equal(res.status, 400, JSON.stringify(res.body));
        assert.equal((await load(po)).version, po.version);
      });
    }

    await t.test('đổi kho khi sửa nháp (5.B.5)', async () => {
      const other = await createFixture();
      const res = await api('PUT', poPath(po), cmd(po, form({ ...fx, warehouse: other.warehouse }, [saved])), fx.owner);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      const stored = await load(po);
      assert.equal(String(stored.header.warehouseId), String(fx.warehouse._id));
      assert.equal(stored.version, po.version);
    });

    await t.test('đổi dạng RR → DIRECT', async () => {
      const rrPo = await rrPurchaseOrder(fx);
      const res = await api('PUT', poPath(rrPo), cmd(rrPo, form(fx, [directLine(fx.product)])), fx.accountant);
      assert.equal(res.status, 400, JSON.stringify(res.body));
    });

    await t.test('tạo mới trộn dòng', async () => {
      const before1 = await m.PurchaseOrder.countDocuments();
      const res = await api('POST', '/purchase-orders', { ...form(fx, [directLine(fx.product), rrLine]), creationKey: key() }, fx.accountant);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(await m.PurchaseOrder.countDocuments(), before1);
    });
  });

  test('D16/R5-4 Chủ cửa hàng và Thủ kho không ghi được PO từ RR; Sales/Thủ kho không lập PO DIRECT', async (t) => {
    const fx = await createFixture();
    const draft = await rrPurchaseOrder(fx, { status: 'DRAFT' });
    const open = await rrPurchaseOrder(fx, { status: 'OPEN' });
    const closed = await rrPurchaseOrder(fx, { status: 'CLOSED' });
    const rrForm = form(fx, [{ rrLineId: key(), approvalId: key(), enteredQty: '8', priceUnit: 'Viên', unitPurchasePrice: '1000' }]);
    for (const [label, method, path, body] of [
      ['tạo PO từ RR', 'POST', '/purchase-orders', { ...rrForm, creationKey: key() }],
      ['sửa nháp', 'PUT', poPath(draft), cmd(draft, rrForm)],
      ['mở đơn', 'POST', `${poPath(draft)}/confirm`, cmd(draft)],
      ['hủy', 'POST', `${poPath(draft)}/cancel`, cmd(draft, { reason })],
      ['đổi ngày', 'POST', `${poPath(open)}/expected-on`, cmd(open, { expectedOn: expectedOn(), reason })],
      ['thu hồi đơn', 'POST', `${poPath(open)}/return-to-draft`, cmd(open, { reason })],
      ['chốt thiếu', 'POST', `${poPath(open)}/close-remainder`, cmd(open, { reason, lines: [{ poLineId: String(open.items[0]._id), qty: '8', unit: 'Viên' }] })],
      ['mở lại', 'POST', `${poPath(closed)}/reopen`, cmd(closed, { reason })],
    ]) {
      await t.test(label, async () => {
        for (const actor of [fx.owner, fx.worker]) {
          const res = await api(method, path, body, actor);
          assert.equal(res.status, 403, JSON.stringify(res.body));
        }
      });
    }
    for (const po of [draft, open, closed]) assert.equal((await load(po)).version, po.version);

    await t.test('Owner chỉ đọc PO từ RR trên cả danh sách và chi tiết', async () => {
      const detail = await api('GET', poPath(draft), undefined, fx.owner);
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(data(detail).sourceMode, 'RR');
      assert.equal(data(detail).canManage, false);
      const list = await api('GET', `/purchase-orders?search=${enc(draft.documentNo)}`, undefined, fx.owner);
      assert.equal(list.status, 200, JSON.stringify(list.body));
      const row = rows(list.body).find((item) => item.documentNo === draft.documentNo);
      assert.equal(row?.sourceMode, 'RR');
      assert.equal(row?.canManage, false);
    });

    for (const actor of ['sales', 'worker']) {
      await t.test(`${actor} bị chặn`, async () => {
        const direct = await createDirect(api, fx, fx.accountant);
        const user = fx[actor];
        assert.equal((await api('POST', '/purchase-orders', { ...form(fx, [directLine(fx.product)]), creationKey: key() }, user)).status, 403);
        assert.equal((await api('PUT', poPath(direct), cmd(direct, form(fx, [directLine(fx.product)])), user)).status, 403);
        assert.equal((await api('GET', `/purchase-orders/product-options?q=${enc(fx.product.sku)}`, undefined, user)).status, 403);
        assert.equal((await api('GET', '/purchase-orders/warehouse-options', undefined, user)).status, 403);
      });
    }
  });

  test('5.B.1 canManage theo kho: Kế toán đọc PO kho khác nhưng không ghi', async () => {
    const fx = await createFixture();
    const other = await createFixture();
    const remote = await createDirect(api, other, other.owner);
    const shown = await api('GET', poPath(remote), undefined, fx.accountant);
    assert.equal(shown.status, 200, JSON.stringify(shown.body));
    assert.equal(data(shown).canManage, false);
    const res = await api('POST', `${poPath(remote)}/confirm`, cmd(remote), fx.accountant);
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal((await load(remote)).workflowStatus, 'DRAFT');
  });

  test('5.B.1 vai trò tùy chỉnh cũ không thể thao tác PO DIRECT', async () => {
    const fx = await createFixture();
    const writer = await customUser(fx);
    const options = await api('GET', '/purchase-orders/warehouse-options', undefined, writer);
    assert.equal(options.status, 401);
    const result = await api('POST', '/purchase-orders', form(fx, [directLine(fx.product)]), writer);
    assert.equal(result.status, 401);
  });

  test('replay tạo PO DIRECT cùng creationKey trả kết quả cũ, không tạo PO thứ hai', async () => {
    const fx = await createFixture();
    const body = { ...form(fx, [directLine(fx.product)]), creationKey: key() };
    const first = await api('POST', '/purchase-orders', body, fx.owner);
    assert.ok(okStatus(first), JSON.stringify(first.body));
    const again = await api('POST', '/purchase-orders', body, fx.owner);
    assert.ok(okStatus(again), JSON.stringify(again.body));
    assert.equal(String(data(again).id), String(data(first).id));
    assert.equal(data(again).replayed, true);
    assert.equal(await m.PurchaseOrder.countDocuments({ createdBy: fx.owner._id }), 1);
  });

  test('R5-6 / bản 16: isRrPo xét đầu phiếu, sources và liên kết ở dòng', async (t) => {
    const fx = await createFixture();
    for (const [label, links] of [
      ['RR đã hủy: mất replenishmentRequestId, còn sources', { header: false, sources: true, line: true }],
      ['chỉ còn liên kết RR ở dòng', { header: false, sources: false, line: true }],
    ]) {
      await t.test(label, async () => {
        const po = await rrPurchaseOrder(fx, links);
        assert.equal(data(await api('GET', poPath(po), undefined, fx.accountant)).sourceMode, 'RR');
        assert.equal(data(await api('GET', poPath(po), undefined, fx.owner)).canManage, false);
        const res = await api('POST', `${poPath(po)}/cancel`, cmd(po, { reason }), fx.worker);
        assert.equal(res.status, 403);
      });
    }
  });

  test('R5-9 PO không có liên kết RR nào được xếp DIRECT và truy vấn đếm trong plan bắt được nó', async () => {
    const fx = await createFixture();
    const orphan = await createPurchaseOrder(fx, { pieces: [8], status: 'DRAFT' });
    const lineOnly = await rrPurchaseOrder(fx, { header: false, sources: false, line: true });
    assert.equal(data(await api('GET', poPath(orphan), undefined, fx.accountant)).sourceMode, 'DIRECT');
    const filter = {
      replenishmentRequestId: { $exists: false },
      'sources.subjectCollection': { $ne: 'replenishment_requests' },
      'items.requestItemId': { $exists: false },
      'items.sources.subjectCollection': { $ne: 'replenishment_requests' },
    };
    assert.equal(await m.PurchaseOrder.countDocuments({ _id: orphan._id, ...filter }), 1);
    assert.equal(await m.PurchaseOrder.countDocuments({ _id: lineOnly._id, ...filter }), 0);
  });

  test('P05-08 / R5-10 xem giá theo quyền update|direct, không theo mã vai trò', async (t) => {
    const fx = await createFixture();
    const rrPo = await rrPurchaseOrder(fx, { status: 'OPEN' });
    const directPo = await createDirect(api, fx, fx.accountant);
    const priced = (doc) => doc?.items?.[0]?.unitPurchasePrice !== undefined && doc?.totalAmount !== undefined;

    for (const [label, actor, po, sees] of [
      ['Owner trên PO từ RR', fx.owner, rrPo, true],
      ['Kế toán (update) trên PO từ RR', fx.accountant, rrPo, true],
      ['Thủ kho', fx.worker, directPo, false],
      ['Thủ kho trên PO từ RR', fx.worker, rrPo, false],
      ['Chủ cửa hàng trên PO trực tiếp', fx.owner, directPo, true],
    ]) {
      await t.test(label, async () => {
        const detail = await api('GET', poPath(po), undefined, actor);
        assert.equal(detail.status, 200, JSON.stringify(detail.body));
        assert.equal(priced(data(detail)), sees, 'chi tiết PO');
        assert.equal(Array.isArray(data(detail).history), sees, 'lịch sử PO đi cùng quyền xem giá');

        const list = await api('GET', `/purchase-orders?${new URLSearchParams({ search: po.documentNo })}`, undefined, actor);
        const row = rows(list.body).find((item) => item.documentNo === po.documentNo);
        assert.ok(row, 'PO phải có trong danh sách');
        assert.equal(priced(row), sees, 'danh sách PO');

        const summary = await api('GET', `${poPath(po)}/receiving-summary`, undefined, actor);
        assert.equal(summary.status, 200, JSON.stringify(summary.body));
        assert.equal(data(summary).quantities[0].snapshot?.unitPurchasePrice !== undefined, sees, 'tổng hợp nhận hàng');
      });
    }
  });
});
