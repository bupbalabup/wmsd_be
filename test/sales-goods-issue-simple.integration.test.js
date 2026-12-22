// Lệnh xuất kho cho yêu cầu khách hàng SIMPLE: Sales tạo phiếu Nháp từ CRQ, Kho sửa nguồn và xuất, Sales chốt thiếu.
// Viết từ PLAN_xuat_kho_ban_hang_2026-12-09.md (bản 6) và TEST_CASES_XuatKho_BanHang_2026-12-09.md, không viết từ
// code service. Black-box qua HTTP API; model chỉ để dựng dữ liệu đầu vào và đọc kết quả đã lưu.
// Viết trước khi code (TDD): case dùng hợp đồng mới sẽ đỏ cho tới khi làm xong plan.
// Run: RUN_NATIVE_API_TESTS=1 node --test test/sales-goods-issue-simple.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';
import { remainingReservation } from '../src/shared/utils/stock.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createLot, createPurchaseOrder, startApi,
} from './helpers/phase4-fixture.js';

const today = () => saigonDateOnly();
const enc = (id) => encodeURIComponent(String(id));
const data = (res) => res.body?.data;
const show = (res) => `${res.status} ${JSON.stringify(res.body)}`;
const ok = (res) => res.status >= 200 && res.status < 300;
const openQty = (rows) => rows.reduce((total, row) => total + Number(String(remainingReservation(row))), 0);
const lineOf = (product, enteredQty, enteredUnit = 'Viên') => ({ productId: String(product._id), enteredUnit, enteredQty: String(enteredQty) });
const orderBody = (lines) => ({
  idempotencyKey: key(), customerName: 'Khách lệnh xuất', customerPhone: '0900000000',
  deliveryAddress: '1 Lê Lợi, Quận 1', neededOn: today(), note: 'Lệnh xuất kho', lines,
});
const commandBody = (doc, fields = {}) => ({ idempotencyKey: key(), expectedVersion: doc.version, ...fields });
const load = (id) => m.CustomerRequest.findById(id).orFail();
const issueDoc = (id) => m.SalesGoodsIssue.findById(id).orFail();

describe('Lệnh xuất kho cho yêu cầu khách hàng SIMPLE (PLAN_xuat_kho_ban_hang bản 6)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;

  const post = (url, body, actor = fx.sales) => api('POST', url, body, actor);
  const expectStatus = (res, status = 200) => { assert.equal(res.status, status, show(res)); return data(res); };
  const expectOk = (res) => { assert.ok(ok(res), show(res)); return data(res); };

  // ---- Dữ liệu ----
  async function newProduct() {
    return m.Product.create({
      sku: `SKU-${key()}`, name: 'Gạch lệnh xuất', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
      baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', unitWeightKg: '1',
    });
  }
  function newLocation(fields = {}) {
    return m.WarehouseLocation.create({
      warehouseId: fx.warehouse._id, code: `XK-${key().slice(-8)}`, locationType: 'STORAGE', isPickable: true,
      usableLengthMm: '4000', usableWidthMm: '4000', ...fields,
    });
  }
  async function seedStock(lot, location, quantity) {
    const point = await m.StockHoldingPoint.findOneAndUpdate({ locationId: location._id }, { $setOnInsert: { type: 'LOCATION' } },
      { returnDocument: 'after', upsert: true });
    return m.InventoryBalance.create({
      holdingPointId: point._id, batchId: lot._id, quantityBase: String(quantity), ownerType: 'STORE', qualityStatus: 'GOOD', version: 1,
      packagingPortions: [{ packagingState: 'LOOSE', quantityBase: String(quantity), volumeUpperBoundMm3: String(quantity * 900_000), createdBy: fx.owner._id }],
    });
  }
  /** New product, one verified lot (`perCarton` pieces per BOX) and one shelf cell per entry of `cells`. */
  async function shelfStock(cells, perCarton = 10) {
    const product = await newProduct();
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: perCarton });
    const balances = [];
    for (const quantity of [].concat(cells)) balances.push(await seedStock(lot, await newLocation(), quantity));
    return { product, lot, balance: balances[0], balances };
  }
  const openPo = (product, qty) => createPurchaseOrder({ ...fx, product }, { pieces: [qty], status: 'OPEN' });
  async function salesUser(warehouseIds = [fx.warehouse._id]) {
    const created = await m.User.create({
      username: `sales-${key()}`, fullName: 'Sales khác', passwordHash: 'test-only-unused', roleId: fx.sales.roleId._id, warehouseIds,
    });
    return m.User.findById(created._id).populate('roleId');
  }

  // ---- Yêu cầu khách hàng ----
  async function createOrder(lines, actor = fx.sales) {
    return load(expectStatus(await post('/customer-requests', orderBody(lines), actor), 201).id);
  }
  const action = async (order, name, fields = {}, actor = fx.sales) =>
    post(`/customer-requests/${enc(order._id)}/${name}`, commandBody(await load(order._id), fields), actor);
  // Historical orders could commit against staging or incoming purchases.
  async function legacyConfirmed(lines) {
    const order = await createOrder(lines);
    expectStatus(await action(order, 'confirm'), 409);
    await m.CustomerRequest.updateOne({ _id: order._id }, { $set: {
      workflowStatus: 'CONFIRMED', confirmedAt: new Date(), confirmedBy: fx.sales._id,
    } });
    return load(order._id);
  }
  async function confirmedOrder(lines, actor = fx.sales) {
    const order = await createOrder(lines, actor);
    expectStatus(await action(order, 'confirm', {}, actor));
    return load(order._id);
  }
  const crqDetail = async (order, actor = fx.sales) => expectStatus(await api('GET', `/customer-requests/${enc(order._id)}`, undefined, actor));
  const progress = async (order, index = 0, actor) => {
    const detail = await crqDetail(order, actor);
    return detail.lineProgress.find((row) => row.lineId === String(order.items[index]._id));
  };
  async function availability(product) {
    const rows = expectStatus(await post('/customer-requests/availability', { lines: [lineOf(product, 1)] }));
    return rows.find((row) => row.productId === String(product._id));
  }

  // ---- Lệnh xuất kho (Sales) ----
  /** `quantities`: one qtyBase per order line, by index. */
  // Sales release the draft to the warehouse unless the test requests a draft.
  const releaseDraft = async (id, actor = fx.sales) => {
    const doc = await m.SalesGoodsIssue.findById(id).orFail();
    if (doc.workflowStatus !== 'DRAFT') return;
    const res = await post(`/goods-issues/${encodeURIComponent(String(id))}/release`, { idempotencyKey: key(), expectedVersion: doc.version }, actor);
    assert.ok(res.status >= 200 && res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
  };
  const orderIssue = async (order, quantities, { actor = fx.sales, idempotencyKey = key(), draft = false } = {}) => {
    const res = await post(`/customer-requests/${enc(order._id)}/goods-issues`, {
      idempotencyKey, expectedVersion: (await load(order._id)).version,
      lines: [].concat(quantities).map((qtyBase, index) => ({ customerRequestLineId: String(order.items[index]._id), qtyBase: String(qtyBase) })),
    }, actor);
    if (!draft && ok(res)) await releaseDraft(data(res).id, actor);
    return res;
  };
  async function createdIssue(order, quantities, options) {
    const receipt = expectOk(await orderIssue(order, quantities, options));
    return issueDoc(receipt.id);
  }
  const issueHolds = (issueId) => m.StockReservation.find({ 'executionRef.documentType': 'sales_goods_issues', 'executionRef.documentId': issueId });
  const holdsOn = (balance) => m.StockReservation.find({ balanceId: balance._id });
  const lineHolds = (issue, line) => m.StockReservation.find({ 'executionRef.documentId': issue._id, 'executionRef.itemId': line._id });

  // ---- Phiếu xuất (Kho) ----
  const issueAction = async (id, name, fields = {}, actor = fx.worker) =>
    post(`/goods-issues/${enc(id)}/${name}`, commandBody(await issueDoc(id), fields), actor);
  const editIssue = async (id, lines, actor = fx.worker) =>
    api('PUT', `/goods-issues/${enc(id)}`, commandBody(await issueDoc(id), { lines }), actor);
  const postIssue = (id, fields = {}) => issueAction(id, 'post', fields);

  /** BF03 relocation of `qty` from `balance` to a new shelf; resolves to the response of the step that settled it. */
  async function relocate(balance, qty) {
    const current = await m.InventoryBalance.findById(balance._id).orFail();
    const destination = await newLocation();
    const move = await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Dời ô',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: current.version,
        toLocationId: String(destination._id), enteredUnit: 'Viên', enteredQty: String(qty), packagingState: 'LOOSE' }],
    }, fx.worker);
    if (!ok(move)) return move;
    const task = await m.TransferOrder.findById(data(move).id).orFail();
    return post(`/location-movements/${enc(task._id)}/confirm`, commandBody(task, {
      lines: [{ lineId: String(task.items[0]._id), actualQtyBase: String(qty) }],
    }), fx.worker);
  }

  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    fx = await createFixture({ piecesPerCarton: 10 });
  });
  after(async () => {
    try { await stopApi?.(); } finally { await closeDatabase(); }
  });

  test('X-01 Chọn lô khi tạo lệnh: lô cũ nhất đủ cả dòng, không đủ thì ghép và báo draftLotCount', async () => {
    const { product, lot: older, balance: olderCell } = await shelfStock(4);
    const newer = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const newerCell = await seedStock(newer, await newLocation(), 10);

    const single = await confirmedOrder([lineOf(product, 8)]);
    const first = await createdIssue(single, 8);
    assert.deepEqual(first.items.map((row) => String(row.sourceBalanceId)), [String(newerCell._id)], 'lô cũ chỉ có 4 < 8 nên lấy trọn lô mới');
    assert.equal((await progress(single)).draftLotCount, 1);
    expectOk(await issueAction(first._id, 'cancel', { reason: 'Thử lại' }, fx.sales));
    expectStatus(await action(single, 'reopen'));

    const mixed = await confirmedOrder([lineOf(product, 12)]);
    const issue = await createdIssue(mixed, 12);
    assert.deepEqual(new Set(issue.items.map((row) => String(row.lotId))), new Set([String(older._id), String(newer._id)]));
    assert.ok(issue.items.some((row) => String(row.sourceBalanceId) === String(olderCell._id)));
    assert.equal((await progress(mixed)).draftLotCount, 2, 'ghép lô thì cảnh báo (Y4), không chặn');
  });

  test('X-01b Dòng thùng: chỉ tính nguyên thùng theo từng ô (Y7) — 5 + 7 của lô cũ không thành một thùng 12', async () => {
    const { product, balances: [five, seven] } = await shelfStock([5, 7], 12);
    const newer = await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });
    const twelve = await seedStock(newer, await newLocation(), 12);

    const order = await confirmedOrder([lineOf(product, 1, 'Hộp')]);
    assert.equal(String(order.items[0].qtyBase), '12');
    assert.equal((await progress(order)).pickableQtyBase, '12', 'ô 5 và ô 7 làm tròn xuống 0 thùng');
    const issue = await createdIssue(order, 12);
    assert.deepEqual(issue.items.map((row) => [String(row.sourceBalanceId), String(row.qtyBase)]), [[String(twelve._id), '12']]);
    assert.equal(openQty(await holdsOn(five)) + openQty(await holdsOn(seven)), 0);

    const looseOnly = await shelfStock([5, 7], 12);
    const stuck = await confirmedOrder([lineOf(looseOnly.product, 1, 'Hộp')]);
    assert.equal((await progress(stuck)).pickableQtyBase, '0');
    const res = await orderIssue(stuck, 12);
    assert.equal(res.status, 409, show(res));
    assert.equal(res.body.code, 'ERR-CRQ-409-002');
    assert.equal(res.body.details.lines[0].pickableQtyBase, '0');
  });

  test('X-01c Số lẻ thùng bị chặn khi Sales tạo lệnh và khi Kho sửa SL (Y7)', async () => {
    const { product } = await shelfStock(30, 12);
    const order = await confirmedOrder([lineOf(product, 2, 'Hộp')]);
    expectStatus(await orderIssue(order, 13), 400);
    const issue = await createdIssue(order, 12);
    expectStatus(await editIssue(issue._id, [{ lineId: String(issue.items[0]._id), qtyBase: '13' }]), 400);
    expectOk(await editIssue(issue._id, [{ lineId: String(issue.items[0]._id), qtyBase: '24' }]));
    assert.equal(openQty(await issueHolds(issue._id)), 24);
  });

  test('X-01d Sales tự chọn vị trí lấy: đúng ô đã chọn, chặn ô không có hàng, ô thiếu và tổng lệch; dòng không chọn vẫn phân bổ tự động', async () => {
    const { product, balances: [first, second] } = await shelfStock([10, 10]);
    const other = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 14), lineOf(other.product, 4)]);
    const detail = await crqDetail(order);
    assert.equal(detail.goodsIssueWarehouseId, String(fx.warehouse._id));
    assert.deepEqual(detail.lineProgress[0].pickSources.map((row) => [row.id, row.availableQtyBase]).sort(),
      [[String(first._id), '10'], [String(second._id), '10']].sort());
    const map = expectStatus(await api('GET', `/warehouse-catalogue/${enc(fx.warehouse._id)}`, undefined, fx.sales));
    assert.ok(map.locations.some((row) => row.id === detail.lineProgress[0].pickSources[0].locationId), 'Sales mở được bản đồ kho của mình');

    const create = async (sources, extra = []) => post(`/customer-requests/${enc(order._id)}/goods-issues`, {
      idempotencyKey: key(), expectedVersion: (await load(order._id)).version,
      lines: [...extra, { customerRequestLineId: String(order.items[0]._id), qtyBase: '12',
        sources: sources.map(([balance, qtyBase]) => ({ sourceBalanceId: String(balance._id), qtyBase })) }],
    });
    expectStatus(await create([[second, '10']]), 400);
    expectStatus(await create([[second, '6'], [second, '6']]), 400);
    expectStatus(await create([[second, '12']]), 409);
    expectStatus(await create([[second, '10'], [other.balance, '2']]), 409);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 0);
    assert.equal(openQty(await holdsOn(second)), 0, 'lần lập bị từ chối không giữ hàng');

    const receipt = expectOk(await create([[second, '10'], [first, '2']], [{ customerRequestLineId: String(order.items[1]._id), qtyBase: '4' }]));
    const issue = await issueDoc(receipt.id);
    assert.deepEqual(issue.items.map((row) => [String(row.customerRequestItemId), String(row.sourceBalanceId), String(row.qtyBase)]), [
      [String(order.items[1]._id), String(other.balance._id), '4'],
      [String(order.items[0]._id), String(second._id), '10'],
      [String(order.items[0]._id), String(first._id), '2'],
    ]);
    assert.deepEqual([openQty(await holdsOn(first)), openQty(await holdsOn(second))], [2, 10]);
    await releaseDraft(issue._id);
    expectOk(await postIssue(issue._id));
    assert.deepEqual([String((await m.InventoryBalance.findById(first._id)).quantityBase), String((await m.InventoryBalance.findById(second._id)).quantityBase)], ['8', '0']);
  });

  test('X-01e Yêu cầu theo hộp: mỗi vị trí đã chọn phải lấy nguyên hộp', async () => {
    const { product, balances: [a, b] } = await shelfStock([24, 24], 12);
    const order = await confirmedOrder([lineOf(product, 2, 'Hộp')]);
    const create = async (sources) => post(`/customer-requests/${enc(order._id)}/goods-issues`, {
      idempotencyKey: key(), expectedVersion: (await load(order._id)).version,
      lines: [{ customerRequestLineId: String(order.items[0]._id), qtyBase: '24', sources }],
    });
    expectStatus(await create([{ sourceBalanceId: String(a._id), qtyBase: '14' }, { sourceBalanceId: String(b._id), qtyBase: '10' }]), 400);
    const issue = await issueDoc(expectOk(await create([
      { sourceBalanceId: String(a._id), qtyBase: '12' }, { sourceBalanceId: String(b._id), qtyBase: '12' },
    ])).id);
    assert.deepEqual(issue.items.map((row) => String(row.qtyBase)), ['12', '12']);
  });

  test('X-02 Sales cùng xem và phát hành phiếu Nháp, khóa đúng ô theo dòng (K1), gửi lại cùng key không tạo thêm, phát hành thì kho mới thấy', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 10)]);
    const before = await availability(product);
    const idempotencyKey = key();

    const receipt = expectOk(await orderIssue(order, 6, { idempotencyKey, draft: true }));
    const issue = await issueDoc(receipt.id);
    assert.equal(issue.workflowStatus, 'DRAFT');
    assert.equal(issue.header.plannedDeliveryOn.toISOString(), order.header.neededOn.toISOString(), 'ngày giao mặc định = ngày của yêu cầu');
    assert.equal(issue.header.fulfillmentMode, 'DIRECT');
    assert.equal(String(issue.header.customerRequestId), String(order._id));
    assert.equal(String(issue.header.warehouseId), String(fx.warehouse._id), 'kho của lệnh = kho của Sales (Y9)');
    for (const line of issue.items) {
      const holds = await lineHolds(issue, line);
      assert.equal(openQty(holds), Number(String(line.qtyBase)));
      assert.ok(holds.every((hold) => String(hold.balanceId) === String(line.sourceBalanceId)));
      assert.ok(holds.every((hold) => String(hold.demandRef.itemId) === String(order.items[0]._id)));
    }
    assert.equal(openQty(await holdsOn(balance)), 6);
    assert.equal((await load(order._id)).workflowStatus, 'CONFIRMED');
    const after = await availability(product);
    assert.deepEqual([after.onHandBase, after.committedBase, after.availableBase], [before.onHandBase, before.committedBase, before.availableBase]);

    const replay = await post(`/customer-requests/${enc(order._id)}/goods-issues`, {
      idempotencyKey, expectedVersion: order.version, lines: [{ customerRequestLineId: String(order.items[0]._id), qtyBase: '6' }],
    });
    const replayed = expectOk(replay);
    assert.equal(replayed.id, receipt.id);
    assert.equal(replayed.replayed, true);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 1);
    assert.equal(openQty(await holdsOn(balance)), 6);

    const line = await progress(order);
    assert.deepEqual([line.orderedQtyBase, line.pickingQtyBase, line.outstandingQtyBase, line.orderableQtyBase], ['10', '6', '10', '4']);

    // The warehouse sees the draft only after Sales release it.
    const queue = async () => expectOk(await api('GET', '/goods-issues?status=RELEASED,IN_PROGRESS', undefined, fx.worker)).items.map((row) => row.id);
    const search = async (q, actor = fx.worker, extra = '') =>
      expectOk(await api('GET', `/goods-issues?q=${enc(q)}${extra}`, undefined, actor));
    assert.equal((await search(product.sku)).total, 0, 'Tìm theo SKU không được làm lộ phiếu nháp cho kho');
    expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker), 404);
    const activityPath = `/goods-issues/${enc(issue._id)}/activity`;
    expectStatus(await api('GET', activityPath, undefined, fx.worker), 404);
    assert.ok(!(await queue()).includes(String(issue._id)));
    expectStatus(await issueAction(issue._id, 'post', {}, fx.worker), 404);
    const colleague = await salesUser();
    const peerDraft = (await crqDetail(order, colleague)).goodsIssues.find(row => row.id === String(issue._id));
    assert.equal(peerDraft.canRelease, true);
    const released = expectOk(await issueAction(issue._id, 'release', {}, colleague));
    assert.equal(released.workflowStatus, 'RELEASED');
    const history = expectOk(await api('GET', activityPath, undefined, fx.worker));
    assert.equal(history.events[0].action, 'RELEASE_GOODS_ISSUE');
    assert.equal(history.events[0].actor.id, String(colleague._id));
    assert.ok((await queue()).includes(String(issue._id)));
    for (const term of [issue.documentNo.toLowerCase(), order.documentNo, product.sku.slice(4), 'gach lenh xuat']) {
      const result = await search(term, fx.worker, '&status=RELEASED,IN_PROGRESS&issueKind=SALE');
      assert.ok(result.items.some(row => row.id === String(issue._id)), term);
    }
    assert.equal((await search(product.sku, colleague)).total, 1);
    assert.equal((await search(product.sku, fx.worker, '&status=POSTED')).total, 0);
    assert.equal((await search('.*')).total, 0, 'Ký tự đặc biệt được tìm theo nghĩa đen');
    const seen = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker));
    assert.deepEqual([seen.workflowStatus, seen.capabilities.canPost, seen.capabilities.canEdit], ['RELEASED', true, true]);
    const ownerView = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.owner));
    assert.deepEqual([ownerView.capabilities.canPost, ownerView.capabilities.canEdit, ownerView.capabilities.canCancel], [false, false, false]);
    expectStatus(await issueAction(issue._id, 'post', {}, fx.owner), 403);
    expectStatus(await issueAction(issue._id, 'cancel', { reason: 'Dừng giao' }, fx.owner), 403);
    assert.equal((await issueDoc(issue._id)).workflowStatus, 'RELEASED');
    expectStatus(await issueAction(issue._id, 'release', {}, fx.sales), 400);
    assert.equal(openQty(await holdsOn(balance)), 6, 'phát hành không đổi phần đã giữ');
  });

  test('X-03 Vượt SL còn được lập → 400; hàng ở tập kết lập lệnh được; hàng chỉ ở khu cách ly → 409; lệnh sau chỉ lấy phần tự do', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 10)]);
    await createdIssue(order, 6);
    expectStatus(await orderIssue(order, 5), 400);
    const second = await createdIssue(order, 4);
    assert.equal(String(second.items[0].sourceBalanceId), String(balance._id));
    assert.equal(openQty(await holdsOn(balance)), 10, 'hai phiếu cộng lại không vượt tồn ô');
    expectStatus(await orderIssue(order, 1), 400);

    // 19/12/2026 (user decision): hàng vừa nhập ở ô tập kết xác nhận và xuất được ngay.
    const staged = await newProduct();
    const stagedLot = await createLot({ product: staged, owner: fx.owner, piecesPerCarton: 10 });
    const stagedBalance = await seedStock(stagedLot, await newLocation({ locationType: 'STAGING', isPickable: false }), 10);
    const ready = await confirmedOrder([lineOf(staged, 10)]);
    assert.equal((await progress(ready)).pickableQtyBase, '10');
    const fromStaging = await createdIssue(ready, 10);
    assert.equal(String(fromStaging.items[0].sourceBalanceId), String(stagedBalance._id));
    assert.equal(openQty(await holdsOn(stagedBalance)), 10);

    const quarantined = await newProduct();
    const lot = await createLot({ product: quarantined, owner: fx.owner, piecesPerCarton: 10 });
    await seedStock(lot, await newLocation({ locationType: 'QUARANTINE', isPickable: false }), 10);
    const waiting = await legacyConfirmed([lineOf(quarantined, 10)]);
    assert.equal((await progress(waiting)).pickableQtyBase, '0');
    const res = await orderIssue(waiting, 10);
    assert.equal(res.status, 409, show(res));
    assert.equal(res.body.code, 'ERR-CRQ-409-002');
    assert.equal(res.body.details.lines[0].pickableQtyBase, '0');
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': waiting._id }), 0);
  });

  test('X-04 Kho đổi nguồn: khóa chuyển ô, đổi qua lại, đổi kèm tăng SL, ô thiếu tự do thì không đổi gì', async () => {
    const { product, lot, balances: [a, b] } = await shelfStock([10, 10]);
    const otherLot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const c = await seedStock(otherLot, await newLocation(), 2);
    const order = await confirmedOrder([lineOf(product, 10)]);
    let issue = await createdIssue(order, 6);
    const lineId = String(issue.items[0]._id);
    const [from, to] = String(issue.items[0].sourceBalanceId) === String(a._id) ? [a, b] : [b, a];

    expectOk(await editIssue(issue._id, [{ lineId, qtyBase: '6', sourceBalanceId: String(to._id) }]));
    issue = await issueDoc(issue._id);
    assert.equal(String(issue.items[0].sourceBalanceId), String(to._id));
    // 19/12/2026: once the warehouse saves a change the issue is "Đang xuất" and Sales no longer edits it.
    assert.equal(issue.workflowStatus, 'IN_PROGRESS');
    const started = expectOk(await api('GET', '/goods-issues?status=IN_PROGRESS', undefined, fx.worker)).items.map((row) => row.id);
    assert.ok(started.includes(String(issue._id)));
    expectStatus(await editIssue(issue._id, [{ lineId, qtyBase: '6' }], fx.sales), 400);
    assert.deepEqual([openQty(await holdsOn(from)), openQty(await holdsOn(to))], [0, 6]);

    expectOk(await editIssue(issue._id, [{ lineId, qtyBase: '6', sourceBalanceId: String(from._id) }]));
    assert.deepEqual([openQty(await holdsOn(from)), openQty(await holdsOn(to))], [6, 0]);

    expectOk(await editIssue(issue._id, [{ lineId, qtyBase: '8', sourceBalanceId: String(to._id) }]));
    assert.deepEqual([openQty(await holdsOn(from)), openQty(await holdsOn(to))], [0, 8]);

    expectStatus(await editIssue(issue._id, [{ lineId, qtyBase: '8', sourceBalanceId: String(c._id) }]), 400);
    issue = await issueDoc(issue._id);
    assert.deepEqual([String(issue.items[0].sourceBalanceId), String(issue.items[0].lotId)], [String(to._id), String(lot._id)]);
    assert.deepEqual([openQty(await holdsOn(to)), openQty(await holdsOn(c))], [8, 0]);

    expectOk(await editIssue(issue._id, [{ lineId, qtyBase: '2', sourceBalanceId: String(c._id) }]));
    issue = await issueDoc(issue._id);
    assert.equal(String(issue.items[0].lotId), String(otherLot._id), 'đổi ô sang lô khác được (không ràng lô)');
    assert.equal(openQty(await holdsOn(c)), 2);
    expectOk(await postIssue(issue._id));
  });

  test('X-04b Gộp hai dòng cùng ô: giữ ID dòng đã ở ô đó, khóa trỏ về dòng giữ lại, ghi sổ được', async () => {
    const product = await newProduct();
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const x = await seedStock(lot, await newLocation(), 4);
    const y = await seedStock(lot, await newLocation(), 10);
    const order = await confirmedOrder([lineOf(product, 10)]);
    let issue = await createdIssue(order, 10);
    const lineX = issue.items.find((row) => String(row.sourceBalanceId) === String(x._id));
    const lineY = issue.items.find((row) => String(row.sourceBalanceId) === String(y._id));
    assert.ok(lineX && lineY, `cần hai dòng ở hai ô: ${JSON.stringify(issue.items.map((row) => [String(row.sourceBalanceId), String(row.qtyBase)]))}`);
    assert.deepEqual([String(lineX.qtyBase), String(lineY.qtyBase)], ['4', '6']);

    expectOk(await editIssue(issue._id, [{ lineId: String(lineX._id), qtyBase: '4', sourceBalanceId: String(y._id) }]));
    issue = await issueDoc(issue._id);
    assert.deepEqual(issue.items.map((row) => [String(row._id), String(row.sourceBalanceId), String(row.qtyBase)]),
      [[String(lineY._id), String(y._id), '10']]);
    const kept = await lineHolds(issue, lineY);
    assert.equal(openQty(kept), 10);
    assert.ok(kept.filter((hold) => remainingReservation(hold).gt(0)).every((hold) => String(hold.balanceId) === String(y._id)));
    assert.equal(openQty(await lineHolds(issue, lineX)), 0);
    assert.equal(openQty(await holdsOn(x)), 0);

    expectOk(await postIssue(issue._id));
    assert.equal(String((await m.InventoryBalance.findById(y._id)).quantityBase), '0');
    assert.equal(openQty(await issueHolds(issue._id)), 0);
  });

  test('X-05 Kho tăng SL chỉ lấy tồn tự do; khóa của phiếu CRQ khác trên cùng ô giữ nguyên', async () => {
    const { product, balance } = await shelfStock(10);
    await openPo(product, 2);
    const crqA = await confirmedOrder([lineOf(product, 8)]);
    const crqB = await legacyConfirmed([lineOf(product, 4)]);
    const issueA = await createdIssue(crqA, 6);
    const issueB = await createdIssue(crqB, 4);
    expectStatus(await editIssue(issueA._id, [{ lineId: String(issueA.items[0]._id), qtyBase: '7' }]), 400);
    assert.deepEqual([openQty(await issueHolds(issueA._id)), openQty(await issueHolds(issueB._id))], [6, 4]);
    expectOk(await issueAction(issueB._id, 'cancel', { reason: 'Đổi kế hoạch' }, fx.sales));
    expectOk(await editIssue(issueA._id, [{ lineId: String(issueA.items[0]._id), qtyBase: '8' }]));
    assert.equal(openQty(await issueHolds(issueA._id)), 8);
  });

  test('X-06 Xuất từng phần → PARTIAL, xuất nốt → COMPLETED; khóa và Đang giữ về 0; khách trả hàng lập được', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 10)]);
    const first = await createdIssue(order, 4);
    expectOk(await postIssue(first._id), 'không cần tên tài xế với phiếu SIMPLE');
    assert.equal((await load(order._id)).workflowStatus, 'PARTIAL');
    const byPhone = async (phone, actor = fx.sales) => expectOk(await api('GET',
      '/return-workflows/lookup?kind=return-orders&customerPhone=' + enc(phone), undefined, actor));
    const containsOrder = rows => (rows.items ?? rows).some(row => String(row._id) === String(order._id));
    assert.equal(containsOrder(await byPhone('+84 900 000 000')), false);
    let line = await progress(order);
    assert.deepEqual([line.issuedQtyBase, line.outstandingQtyBase, line.orderableQtyBase], ['4', '6', '6']);

    const second = await createdIssue(order, 6);
    expectOk(await postIssue(second._id));
    assert.equal((await load(order._id)).workflowStatus, 'COMPLETED');
    assert.equal(containsOrder(await byPhone('+84 900 000 000')), true);
    assert.equal(containsOrder(await byPhone('0900000001')), false);
    assert.equal(containsOrder(await byPhone('0900000000', await salesUser())), false);
    assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase), '0');
    assert.equal(openQty(await issueHolds(first._id)) + openQty(await issueHolds(second._id)), 0);
    assert.equal((await availability(product)).committedBase, '0');
    for (const id of [first._id, second._id]) {
      const posted = await issueDoc(id);
      assert.ok(posted.header.completedAt, 'phiếu SIMPLE hoàn tất khi xuất');
      const received = posted.customerReceipts.reduce((total, row) => total + Number(String(row.quantityBase)), 0);
      assert.equal(received, posted.items.reduce((total, row) => total + Number(String(row.qtyBase)), 0));
    }
    line = await progress(order);
    assert.deepEqual([line.issuedQtyBase, line.outstandingQtyBase], ['10', '0']);

    // Y9: Sales có kho tìm phiếu nguồn và lập phiếu trả trong hạn mức.
    const issueDetail = expectStatus(await api('GET', `/goods-issues/${enc(second._id)}`, undefined, fx.worker));
    assert.equal(issueDetail.customerRequest?.flow, undefined);
    const sources = expectOk(await api('GET', `/return-workflows/lookup?kind=sources&purpose=customer-returns&warehouseId=${fx.warehouse._id}&documentId=${enc(second._id)}`, undefined, fx.sales));
    const sourceLine = (sources.items ?? sources).find((row) => String(row._id) === String(second.items[0]._id));
    assert.ok(sourceLine, `phiếu phải có trong nguồn trả hàng: ${JSON.stringify(sources)}`);
    assert.equal(sourceLine.returnAllowance?.basis, 'ISSUE');
    assert.equal(sourceLine.salePrice, undefined, 'không rò giá giữ chỗ 0 thành giá trả hàng');
    const returnLine = (qtyBase) => ({ salesIssueLineId: String(second.items[0]._id), qtyBase: String(qtyBase), reason: 'Khách trả' });
    expectStatus(await post('/customer-returns', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), lines: [returnLine(7)] }), 400);
    const returned = expectOk(await post('/customer-returns', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), lines: [returnLine(2)] }));
    const approvals = expectOk(await api('GET', '/customer-returns?status=PENDING_APPROVAL&unresolvedOnly=yes', undefined, fx.owner));
    assert.ok(approvals.some(row => String(row._id) === returned.id));
    assert.ok(approvals.every(row => row.workflowStatus === 'PENDING_APPROVAL'));
    const searchReturns = async (term, status = 'PENDING_APPROVAL') =>
      expectOk(await api('GET', `/customer-returns?search=${enc(term)}&status=${status}`, undefined, fx.sales));
    assert.deepEqual((await searchReturns(second.documentNo.toLowerCase())).map(row => row._id), [returned.id]);
    assert.ok((await searchReturns('Khách trả')).some(row => row._id === returned.id));
    assert.deepEqual(await searchReturns(second.documentNo, 'COMPLETED'), []);
    assert.deepEqual(await searchReturns('PXB-.*'), []);
  });

  test('X-07 Chốt thiếu: còn phiếu Nháp hoặc CRQ chưa giao thì 400; chốt xong COMPLETED và CRQ vẫn giải thích 7/3/0', async () => {
    const { product } = await shelfStock(10);
    const unstarted = await confirmedOrder([lineOf(product, 1)]);
    expectStatus(await action(unstarted, 'close-short', { reason: 'Khách đổi ý' }), 400);
    expectStatus(await action(unstarted, 'reopen'));

    const order = await confirmedOrder([lineOf(product, 10)]);
    expectOk(await postIssue((await createdIssue(order, 7))._id));
    const draft = await createdIssue(order, 1);
    expectStatus(await action(order, 'close-short', { reason: 'Hết hàng' }), 400);
    expectOk(await issueAction(draft._id, 'cancel', { reason: 'Không giao nữa' }, fx.sales));
    const before = await availability(product);

    expectOk(await action(order, 'close-short', { reason: 'Hết hàng' }));
    const closed = await load(order._id);
    assert.equal(closed.workflowStatus, 'COMPLETED');
    assert.equal(closed.shortCloseReason, 'Hết hàng');
    assert.ok(closed.shortClosedAt && closed.shortClosedBy);
    const line = await progress(closed);
    assert.deepEqual([line.orderedQtyBase, line.issuedQtyBase, line.closedShortQtyBase, line.outstandingQtyBase], ['10', '7', '3', '0']);
    const after = await availability(product);
    assert.equal(Number(after.availableBase) - Number(before.availableBase), 3, 'chốt thiếu trả lại phần Đang giữ');
    expectStatus(await orderIssue(closed, 1), 400);
  });

  test('X-08 Phiếu từ CRQ không đi bước giao hàng cũ (404); không trả flow hay 4 cờ hậu xuất; Kho không còn lập phiếu xuất thủ công (404)', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 6)]);
    const issue = await createdIssue(order, 3);

    const view = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker));
    assert.equal(view.header.fulfillmentMode, 'DIRECT');
    assert.equal(view.customerRequest?.id, String(order._id));
    assert.equal(view.customerRequest?.flow, undefined);
    assert.equal('flow' in (view.customerRequest ?? {}), false);
    assert.equal(view.simpleCustomerRequest, undefined);
    const caps = view.capabilities;
    for (const removedCap of ['canSetDelivered', 'canComplete', 'canConfirmCustomer', 'canReceiveUndelivered']) {
      assert.equal(caps[removedCap], undefined, `capabilities không còn ${removedCap}`);
    }
    assert.equal(caps.canCreatePicking, undefined, 'không còn quyền tạo lệnh soạn');
    assert.equal(caps.canPost, true);
    assert.equal(caps.canEdit, true);
    assert.equal(caps.canCancel, true);
    assert.equal(view.items[0].sourceOptions.find(option => option.id === String(balance._id))?.availableQtyBase, '10');
    const salesView = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.sales));
    assert.equal(salesView.items[0].sourceOptions, undefined);

    expectOk(await postIssue(issue._id));
    const lines = [{ lineId: String(issue.items[0]._id), qtyBase: '3' }];
    const evidenceIds = [key()];
    for (const response of [
      await issueAction(issue._id, 'complete'),
      await issueAction(issue._id, 'customer-receipt', { recipientName: 'Khách', receivedAt: new Date().toISOString(), evidenceIds, lines }, fx.sales),
      await issueAction(issue._id, 'delivered-quantities', { lines }),
      await issueAction(issue._id, 'receive-undelivered', { reason: 'Trả lại', evidenceIds,
        lines: [{ ...lines[0], locationId: String((await newLocation())._id), qualityCode: 'GOOD' }] }),
    ]) {
      expectStatus(response, 404);
    }
    assert.equal((await load(order._id)).workflowStatus, 'PARTIAL', 'trạng thái CRQ không đổi');

    const fresh = await load(order._id);
    expectStatus(await post('/goods-issues', {
      idempotencyKey: key(), expectedVersion: fresh.version, customerRequestId: String(order._id), warehouseId: String(fx.warehouse._id),
      lines: [{ customerRequestLineId: String(order.items[0]._id), sourceBalanceId: String(balance._id), qtyBase: '1' }],
    }, fx.worker), 404);
    expectStatus(await post('/goods-issues', {
      idempotencyKey: key(), expectedVersion: 1, deliveryOrderId: String(new mongoose.Types.ObjectId()),
      lines: [{ reservationId: String(new mongoose.Types.ObjectId()), qtyBase: '1' }],
    }, fx.worker), 404);
    // Route direct-options đã bỏ: đường dẫn rơi vào GET /:id và bị từ chối vì không phải mã phiếu hợp lệ.
    expectStatus(await api('GET', `/goods-issues/direct-options?warehouseId=${fx.warehouse._id}`, undefined, fx.worker), 400);
  });

  test('X-08b Chặn tạo lệnh soạn (POST /goods-issues/:id/picking-tasks) trên phiếu DIRECT từ CRQ, không đổi giữ hàng và vẫn ghi sổ được', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 6)]);
    const issue = await createdIssue(order, 4);
    const staging = await newLocation({ locationType: 'STAGING', isPickable: false });

    const beforeVersion = issue.version;
    const beforeHolds = openQty(await issueHolds(issue._id));
    const beforeBalance = await m.InventoryBalance.findById(balance._id).orFail();
    const beforeLedger = await m.StockTransaction.countDocuments();

    expectStatus(await post(`/goods-issues/${enc(issue._id)}/picking-tasks`, commandBody(issue, {
      destinations: [{ lineId: String(issue.items[0]._id), locationId: String(staging._id) }],
    }), fx.worker), 404);
    expectStatus(await post(`/goods-issues/${enc(issue._id)}/picking-tasks`, commandBody(issue, {
      allocations: [{ lineId: String(issue.items[0]._id), sourceBalanceId: String(balance._id), locationId: String(staging._id), qtyBase: '4' }],
    }), fx.worker), 404);

    const afterIssue = await issueDoc(issue._id);
    assert.equal(afterIssue.workflowStatus, 'RELEASED');
    assert.equal(afterIssue.version, beforeVersion);
    assert.equal(openQty(await issueHolds(issue._id)), beforeHolds);
    assert.equal(await m.TransferOrder.countDocuments({ 'header.taskKind': 'PICK', 'sources.documentId': issue._id }), 0);
    const afterBalance = await m.InventoryBalance.findById(balance._id).orFail();
    assert.equal(String(afterBalance.quantityBase), String(beforeBalance.quantityBase));
    assert.equal(afterBalance.version, beforeBalance.version);
    assert.equal(await m.StockTransaction.countDocuments(), beforeLedger);

    expectOk(await postIssue(issue._id));
    assert.equal((await issueDoc(issue._id)).workflowStatus, 'POSTED');
  });

  test('X-08c Chặn xác nhận soạn (POST /picking-tasks/:id/confirm) khi tác vụ gắn phiếu DIRECT từ CRQ', async () => {
    const { product, lot, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 6)]);
    const issue = await createdIssue(order, 4);
    const staging = await newLocation({ locationType: 'STAGING', isPickable: false });
    const point = await m.StockHoldingPoint.findById(balance.holdingPointId).orFail();
    const issueItem = issue.items[0];
    const taskItemId = new mongoose.Types.ObjectId();

    const task = await m.TransferOrder.create({
      documentNo: `PICK-BAD-${key()}`, workflowStatus: 'OPEN', version: 1, createdBy: fx.worker._id,
      header: { warehouseId: fx.warehouse._id, taskKind: 'PICK', assignedTo: fx.worker._id },
      sources: [{ subjectCollection: 'sales_goods_issues', relationCode: 'SOURCE', documentId: issue._id, itemId: issueItem._id, linkedQty: '4' }],
      items: [{
        _id: taskItemId, lineNo: 1, lineKind: 'WAREHOUSE_TASK', productId: product._id, lotId: lot._id,
        enteredUnit: 'Viên', baseUnitSnapshot: 'Viên', baseUnitsPerUnit: '1', enteredQty: '4', qtyBase: '4',
        productNameSnapshot: product.name,
        sources: [{ subjectCollection: 'sales_goods_issues', relationCode: 'SOURCE', documentId: issue._id, itemId: issueItem._id, linkedQty: '4' }],
        details: {
          sourceBalanceId: balance._id, sourceBalanceVersion: balance.version,
          fromLocationId: point.locationId, toLocationId: staging._id, qualityCode: 'GOOD',
        },
      }],
    });
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: order._id, itemId: order.items[0]._id },
      executionRef: { documentType: 'transfer_orders', documentId: task._id, itemId: taskItemId },
      balanceId: balance._id, reservedQty: '4', creationKey: key(), createdBy: fx.worker._id,
    });

    const beforePickLedger = await m.StockTransaction.countDocuments({ operation: 'SALES_PICK' });
    expectStatus(await post(`/picking-tasks/${enc(task._id)}/confirm`, commandBody(task, {
      lines: [{ lineId: String(taskItemId), qtyBase: '4' }],
    }), fx.worker), 400);

    const savedTask = await m.TransferOrder.findById(task._id).orFail();
    assert.equal(savedTask.workflowStatus, 'OPEN');
    assert.equal(savedTask.version, 1);
    assert.equal((await issueDoc(issue._id)).workflowStatus, 'RELEASED');
    assert.equal(openQty(await m.StockReservation.find({ 'executionRef.documentId': task._id })), 4);
    assert.equal(await m.StockTransaction.countDocuments({ operation: 'SALES_PICK' }), beforePickLedger);
  });

  test('X-08d CRQ còn dư header.flow: SIMPLE trong DB vẫn lập, xem, ghi sổ phiếu DIRECT và tra cứu trả hàng bình thường', async () => {
    const { product } = await shelfStock(6);
    const created = await createOrder([lineOf(product, 6)]);
    await m.CustomerRequest.collection.updateOne({ _id: created._id }, { $set: { 'header.flow': 'SIMPLE' } });
    const order = await load(created._id);
    expectStatus(await action(order, 'confirm'));
    const issue = await createdIssue(await load(order._id), 6);

    const detail = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker));
    assert.equal(detail.customerRequest?.flow, undefined);
    assert.equal('flow' in (detail.customerRequest ?? {}), false);

    expectOk(await postIssue(issue._id));
    assert.equal((await load(order._id)).workflowStatus, 'COMPLETED');
    const found = expectOk(await api('GET', `/return-workflows/lookup?kind=return-orders&customerPhone=${enc('0900000000')}`, undefined, fx.sales));
    assert.ok((found.items ?? found).some(row => String(row._id) === String(order._id)));
  });

  test('X-09 Sales cùng kho sửa và hủy phiếu Nháp của nhau, chặn phiên bản cũ và Sales ngoài kho, tự hủy phiếu chưa xử lý khi sửa hoặc hủy đơn', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 6)]);
    const issue = await createdIssue(order, 6, { draft: true });

    const stale = await issueDoc(issue._id);
    expectStatus(await editIssue(issue._id, [{ lineId: String(issue.items[0]._id), qtyBase: '5' }]), 404);
    const other = await salesUser();
    expectOk(await editIssue(issue._id, [{ lineId: String(issue.items[0]._id), qtyBase: '5' }], other));
    // The creator sets this delivery's own date; a past day is refused.
    const dated = async (plannedDeliveryOn) => api('PUT', `/goods-issues/${enc(issue._id)}`, commandBody(await issueDoc(issue._id), {
      lines: [{ lineId: String(issue.items[0]._id), qtyBase: '5' }], plannedDeliveryOn }), fx.sales);
    expectStatus(await dated('2020-01-01'), 400);
    const nextWeek = saigonDateOnly(new Date(Date.now() + 7 * 86400000));
    expectOk(await dated(nextWeek));
    assert.equal(saigonDateOnly((await issueDoc(issue._id)).header.plannedDeliveryOn), nextWeek);
    const conflict = await post(`/goods-issues/${enc(issue._id)}/cancel`, commandBody(stale, { reason: 'Hủy' }));
    assert.equal(conflict.status, 409, show(conflict));

    const detail = await crqDetail(order);
    const listed = detail.goodsIssues.find((row) => row.id === String(issue._id));
    assert.deepEqual([listed.workflowStatus, listed.version, listed.canCancel], ['DRAFT', (await issueDoc(issue._id)).version, true]);

    const body = commandBody(await issueDoc(issue._id), { reason: 'Khách đổi ngày' });
    expectOk(await post(`/goods-issues/${enc(issue._id)}/cancel`, body, other));
    const replayed = expectOk(await post(`/goods-issues/${enc(issue._id)}/cancel`, body, other));
    assert.equal(replayed.replayed, true);
    assert.equal((await issueDoc(issue._id)).workflowStatus, 'CANCELLED');
    assert.equal(openQty(await holdsOn(balance)), 0);
    assert.equal((await crqDetail(order)).goodsIssues.find((row) => row.id === String(issue._id)).canCancel, false);

    // 19/12/2026: editing the request (reopen) cancels its Waiting and Draft issues with it and frees their holds.
    const waiting = await createdIssue(order, 3);
    const pendingDraft = await createdIssue(order, 3, { draft: true });
    const noWarehouse = await salesUser([]);
    const otherWarehouse = await m.Warehouse.create({ code: `XK-${key().slice(-8)}`, name: 'Kho thứ hai' });
    const outsider = await salesUser([otherWarehouse._id]);
    assert.ok((await crqDetail(order, other)).items[0].holds.length > 0);
    const path = `/customer-requests/${enc(order._id)}/activity`;
    for (const actor of [noWarehouse, outsider]) {
      expectStatus(await api('GET', `/customer-requests/${enc(order._id)}`, undefined, actor), 404);
      expectStatus(await api('GET', path, undefined, actor), 404);
      expectStatus(await action(order, 'reopen', {}, actor), 404);
      expectStatus(await orderIssue(order, 1, { actor, draft: true }), 404);
      expectStatus(await api('GET', `/goods-issues/${enc(pendingDraft._id)}`, undefined, actor), 404);
      expectStatus(await issueAction(pendingDraft._id, 'release', {}, actor), 404);
    }
    assert.equal((await issueDoc(pendingDraft._id)).workflowStatus, 'DRAFT');
    expectStatus(await action(order, 'reopen', {}, other));
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');
    const history = expectStatus(await api('GET', path, undefined, fx.sales));
    for (const previous of [waiting, pendingDraft]) {
      const cancelled = await issueDoc(previous._id);
      assert.equal(cancelled.workflowStatus, 'CANCELLED');
      assert.equal(cancelled.cancelReason, `Sửa yêu cầu khách hàng ${order.documentNo}`);
      const event = history.events.find(row => row.action === 'CANCEL_GOODS_ISSUE' && row.issue?.id === String(previous._id));
      assert.deepEqual([event.issue.statusBefore, event.issue.statusAfter], [previous.workflowStatus, 'CANCELLED']);
      assert.equal(event.actor.id, String(other._id));
      assert.equal(event.reason, cancelled.cancelReason);
      assert.equal(String(cancelled.cancelledBy), String(other._id));
      assert.ok(await m.AuditLog.exists({ subjectId: previous._id, action: 'CANCEL_GOODS_ISSUE' }));
    }
    assert.equal(openQty(await holdsOn(balance)), 0);

    expectStatus(await orderIssue(order, 4, { draft: true }), 400);
    assert.equal(expectStatus(await action(order, 'confirm')).workflowStatus, 'CONFIRMED');

    // Once the warehouse has saved an issue (Đang xuất), the request can be neither edited nor cancelled.
    const started = await createdIssue(await load(order._id), 4);
    expectOk(await editIssue(started._id, [{ lineId: String(started.items[0]._id), qtyBase: '4' }]));
    assert.equal((await issueDoc(started._id)).workflowStatus, 'IN_PROGRESS');
    expectStatus(await action(order, 'reopen'), 400);
    expectStatus(await action(order, 'cancel', { reason: 'Khách hủy' }), 400);
    assert.equal((await issueDoc(started._id)).workflowStatus, 'IN_PROGRESS');
    expectOk(await issueAction(started._id, 'cancel', { reason: 'Kho trả lại' }));
    // Cancelling the request cancels the remaining Waiting issue with it.
    const last = await createdIssue(await load(order._id), 2);
    expectStatus(await action(order, 'cancel', { reason: 'Khách hủy' }));
    assert.equal((await issueDoc(last._id)).workflowStatus, 'CANCELLED');
    assert.equal((await issueDoc(last._id)).cancelReason, `Hủy yêu cầu khách hàng ${order.documentNo}: Khách hủy`);
    assert.equal(openQty(await holdsOn(balance)), 0);

    const multiple = await salesUser([fx.warehouse._id, otherWarehouse._id]);
    const multiOrder = await confirmedOrder([lineOf(product, 1)]);
    expectStatus(await orderIssue(multiOrder, 1, { actor: multiple }), 400);
  });

  test('X-10 Đồng thời: hai lệnh tranh một ô; đổi nguồn tranh với lệnh của CRQ khác', async () => {
    const { product, balance } = await shelfStock(10);
    await openPo(product, 10);
    const crqA = await confirmedOrder([lineOf(product, 10)]);
    const crqB = await legacyConfirmed([lineOf(product, 10)]);
    const results = await Promise.all([orderIssue(crqA, 10), orderIssue(crqB, 10)]);
    assert.equal(results.filter(ok).length, 1, results.map(show).join('\n'));
    assert.ok(!results.some((res) => res.status >= 500), results.map(show).join('\n'));
    assert.equal(openQty(await holdsOn(balance)), 10);

    const target = await shelfStock(10);
    const source = await seedStock(target.lot, await newLocation(), 10);
    await openPo(target.product, 10);
    const crqC = await confirmedOrder([lineOf(target.product, 10)]);
    const issueC = await createdIssue(crqC, 10);
    const cell = String(issueC.items[0].sourceBalanceId) === String(source._id) ? target.balance : source;
    // Mọi tồn tự do còn lại nằm ở `cell`: CRQ D lấy nó trong khi Kho chuyển phiếu C sang đó. Thứ tự nào cũng
    // được (C chuyển trước thì ô cũ trống cho D), nhưng không ô nào bị khóa quá tồn và mỗi phiếu giữ đúng K1.
    const crqD = await confirmedOrder([lineOf(target.product, 10)]);
    const [moved, created] = await Promise.all([
      editIssue(issueC._id, [{ lineId: String(issueC.items[0]._id), qtyBase: '10', sourceBalanceId: String(cell._id) }]),
      orderIssue(crqD, 10),
    ]);
    assert.ok([moved, created].some(ok), `${show(moved)}\n${show(created)}`);
    assert.ok(![moved, created].some((res) => res.status >= 500), `${show(moved)}\n${show(created)}`);
    for (const row of [target.balance, source]) assert.ok(openQty(await holdsOn(row)) <= 10);
    assert.equal(openQty(await issueHolds(issueC._id)), 10);
    if (ok(created)) assert.equal(openQty(await issueHolds(data(created).id)), 10);
  });

  test('X-11 Chuyển vị trí không dời phần đã khóa; Kho đổi nguồn phiếu rồi mới dời được hết', async () => {
    const { product, balances: [a, b] } = await shelfStock([10, 10]);
    const order = await confirmedOrder([lineOf(product, 6)]);
    const issue = await createdIssue(order, 6);
    const [locked, spare] = String(issue.items[0].sourceBalanceId) === String(a._id) ? [a, b] : [b, a];

    assert.ok(!ok(await relocate(locked, 10)), 'không dời được phần đang khóa');
    expectOk(await relocate(locked, 4));
    assert.equal(openQty(await holdsOn(locked)), 6);

    expectOk(await editIssue(issue._id, [{ lineId: String(issue.items[0]._id), qtyBase: '6', sourceBalanceId: String(spare._id) }]));
    expectOk(await relocate(locked, 6));
    expectOk(await postIssue(issue._id));
    assert.equal(String((await m.InventoryBalance.findById(spare._id)).quantityBase), '4');
  });

  test('X-13 Sales khác lập phiếu và chốt thiếu, lịch sử đơn ghi đúng người thực hiện, Kho không được lập phiếu hay chốt thiếu', async () => {
    const { product } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 5)]);
    const colleague = await salesUser();
    const issue = await createdIssue(order, 1, { actor: colleague });
    assert.equal(String(issue.createdBy), String(colleague._id));
    expectOk(await postIssue(issue._id));
    expectStatus(await orderIssue(order, 1, { actor: fx.worker }), 403);
    expectStatus(await action(order, 'close-short', { reason: 'x' }, fx.worker), 403);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 1);
    expectOk(await action(order, 'close-short', { reason: 'Khách nhận một phần' }, colleague));
    const closed = await load(order._id);
    assert.equal(closed.workflowStatus, 'COMPLETED');
    assert.equal(String(closed.shortClosedBy), String(colleague._id));

    const history = expectStatus(await api('GET', `/customer-requests/${enc(order._id)}/activity`, undefined, fx.sales));
    const [latest] = history.events;
    assert.deepEqual([latest.action, latest.reason, latest.actor.id], ['CLOSE_SHORT_CUSTOMER_REQUEST', 'Khách nhận một phần', String(colleague._id)]);
    const linked = history.events.filter(event => event.issue);
    assert.deepEqual(linked.map(event => event.action), ['POST_GOODS_ISSUE', 'RELEASE_GOODS_ISSUE', 'CREATE_CUSTOMER_REQUEST_GOODS_ISSUE']);
    assert.deepEqual(linked.map(event => event.actor.id), [String(fx.worker._id), String(colleague._id), String(colleague._id)]);
    assert.ok(linked.every(event => event.issue.id === String(issue._id) && event.issue.documentNo === issue.documentNo));
  });

  test('Báo lỗi phân công khi có hai kho hoạt động, lập lệnh khi chỉ còn một kho hoạt động', async () => {
    const { product, balance } = await shelfStock(4, 4);
    const code = `WH-${key().slice(-8)}`;
    const other = await m.Warehouse.create({ code, name: code, lengthMm: '1000', widthMm: '1000', clearHeightMm: '1000' });
    const actor = await salesUser([fx.warehouse._id, other._id]);
    const lines = [lineOf(product, 1, 'Hộp')];
    expectStatus(await post('/customer-requests', orderBody(lines), actor), 400);
    const order = await confirmedOrder(lines);

    const blocked = await crqDetail(order, actor);
    assert.match(blocked.goodsIssueWarehouseError, /nhiều kho hoạt động/);
    assert.equal(blocked.lineProgress[0].pickableQtyBase, undefined);
    const rejected = await orderIssue(order, 4, { actor });
    expectStatus(rejected, 400);
    assert.equal(rejected.body.message, blocked.goodsIssueWarehouseError);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 0);

    await m.Warehouse.updateOne({ _id: other._id }, { $set: { isActive: false } });
    const newOrder = await createOrder(lines, actor);
    assert.equal(String(newOrder.header.warehouseId), String(fx.warehouse._id));
    const ready = await crqDetail(order, actor);
    assert.equal(ready.goodsIssueWarehouseError, undefined);
    assert.equal(ready.lineProgress[0].pickableQtyBase, '4');
    const issue = await createdIssue(order, 4, { actor });
    assert.equal(String(issue.header.warehouseId), String(fx.warehouse._id));
    assert.equal(String(issue.items[0].sourceBalanceId), String(balance._id));
  });

  test('Phiếu SIMPLE trả thông tin khách/địa chỉ, gán occurredAt khi post, lọc ngày from/to', async () => {
    const { product } = await shelfStock(10);
    const order = await confirmedOrder([lineOf(product, 4)]);
    const issue = await createdIssue(order, 4);

    assert.equal(issue.header.customerName, 'Khách lệnh xuất');
    assert.equal(issue.header.customerPhone, '0900000000');

    const draftDetail = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker));
    assert.equal(draftDetail.header.customerName, 'Khách lệnh xuất');
    assert.equal(draftDetail.customerRequest.customerName, 'Khách lệnh xuất');
    assert.equal(draftDetail.customerRequest.customerPhone, '0900000000');
    assert.equal(draftDetail.customerRequest.deliveryAddress, '1 Lê Lợi, Quận 1');

    expectOk(await postIssue(issue._id));
    const postedDoc = await issueDoc(issue._id);
    assert.ok(postedDoc.occurredAt, 'post đơn SIMPLE phải gán occurredAt');

    const postedDetail = expectStatus(await api('GET', `/goods-issues/${enc(issue._id)}`, undefined, fx.worker));
    assert.ok(postedDetail.occurredAt);

    const from = new Date(Date.now() - 60_000).toISOString();
    const to = new Date(Date.now() + 60_000).toISOString();
    const listRes = expectStatus(await api('GET', `/goods-issues?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&q=${encodeURIComponent(issue.documentNo)}`, undefined, fx.worker));
    assert.ok(listRes.items.some((row) => row.id === String(issue._id)), 'lọc ngày from/to phải thấy phiếu SIMPLE đã post');

  });
});
