// Khả dụng = Tồn thực tế − Dùng cho việc khác − Đang giữ + Sắp nhập; CRQ giữ theo số lượng khi xác nhận,
// chỉ khóa ô khi lập phiếu xuất. Viết từ PLAN_kha_dung_giu_hang_2026-12-09.md (bản 2) và
// TEST_CASES_KhaDung_GiuHang_2026-12-09.md, không viết từ code service. Black-box qua HTTP API; model chỉ để dựng
// dữ liệu đầu vào và đọc kết quả đã lưu.
// Viết trước khi code (TDD): case dùng hợp đồng mới sẽ đỏ cho tới khi làm xong plan.
// Run: RUN_NATIVE_API_TESTS=1 node --test test/product-availability.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/models/runtime.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';
import { remainingReservation } from '../src/shared/utils/stock.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createLot, createPurchaseOrder, createDraft, receive, line, startApi,
} from './helpers/phase4-fixture.js';

const today = () => saigonDateOnly();
const enc = (id) => encodeURIComponent(String(id));
const data = (res) => res.body?.data;
const show = (res) => `${res.status} ${JSON.stringify(res.body)}`;
const ok = (res) => res.status >= 200 && res.status < 300;
const openQty = (rows) => rows.reduce((total, row) => total + Number(String(remainingReservation(row))), 0);
const lineOf = (product, enteredQty, enteredUnit = 'Viên') => ({ productId: String(product._id), enteredUnit, enteredQty: String(enteredQty) });
const orderBody = (lines) => ({
  idempotencyKey: key(), customerName: 'Khách thử', customerPhone: '0900000000',
  deliveryAddress: '1 Lê Lợi, Quận 1', neededOn: today(), note: 'Khả dụng', lines,
});
const commandBody = (doc, fields = {}) => ({ idempotencyKey: key(), expectedVersion: doc.version, ...fields });
const poCmd = (po, fields = {}) => ({ expectedVersion: po.version, operationKey: key(), ...fields });
const load = (id) => m.CustomerRequest.findById(id).orFail();

describe('Khả dụng và giữ hàng theo số lượng (PLAN_kha_dung_giu_hang bản 2)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;

  const post = (url, body, actor = fx.sales) => api('POST', url, body, actor);
  const expectStatus = (res, status = 200) => { assert.equal(res.status, status, show(res)); return data(res); };
  const expectOk = (res) => { assert.ok(ok(res), show(res)); return data(res); };

  async function createOrder(lines, actor = fx.sales) {
    return load(expectStatus(await post('/customer-requests', orderBody(lines), actor), 201).id);
  }
  const action = async (order, name, fields = {}, actor = fx.sales) =>
    post(`/customer-requests/${enc(order._id)}/${name}`, commandBody(await load(order._id), fields), actor);
  const confirmOrder = async (order) => expectStatus(await action(order, 'confirm'));
  // Simulate an existing commitment made before shelf-only confirmation.
  const legacyCommitment = order => m.CustomerRequest.updateOne({ _id: order._id }, { $set: {
    workflowStatus: 'CONFIRMED', confirmedAt: new Date(), confirmedBy: fx.sales._id,
  } });
  /** One availability row for `product`, ordering `qty` pieces. */
  async function availability(product, qty = 1, extra = {}) {
    const rows = expectStatus(await post('/customer-requests/availability', { lines: [lineOf(product, qty)], ...extra }));
    return rows.find((row) => row.productId === String(product._id));
  }
  const crqHolds = (order) => m.StockReservation.find({ 'demandRef.documentType': 'customer_requests', 'demandRef.documentId': order._id });
  const issueHolds = (issueId) => m.StockReservation.find({ 'executionRef.documentType': 'sales_goods_issues', 'executionRef.documentId': issueId });

  async function newProduct(fields = {}) {
    return m.Product.create({
      sku: `SKU-${key()}`, name: 'Gạch khả dụng', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
      baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', unitWeightKg: '1', ...fields,
    });
  }
  function newLocation(warehouse = fx.warehouse, fields = {}) {
    return m.WarehouseLocation.create({
      warehouseId: warehouse._id, code: `KD-${key().slice(-8)}`, locationType: 'STORAGE', isPickable: true,
      usableLengthMm: '4000', usableWidthMm: '4000', ...fields,
    });
  }
  const staging = (warehouse = fx.warehouse) => newLocation(warehouse, { locationType: 'STAGING', isPickable: false });
  async function seedStock(lot, location, quantity) {
    const point = await m.StockHoldingPoint.findOneAndUpdate({ locationId: location._id }, { $setOnInsert: { type: 'LOCATION' } },
      { returnDocument: 'after', upsert: true });
    return m.InventoryBalance.create({
      holdingPointId: point._id, batchId: lot._id, quantityBase: String(quantity), ownerType: 'STORE', qualityStatus: 'GOOD', version: 1,
      packagingPortions: [{ packagingState: 'LOOSE', quantityBase: String(quantity), volumeUpperBoundMm3: String(quantity * 900_000), createdBy: fx.owner._id }],
    });
  }
  /** New product with one verified lot and `quantity` pieces on a pickable shelf of W1. */
  async function shelfStock(quantity) {
    const product = await newProduct();
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const bin = await newLocation();
    const balance = await seedStock(lot, bin, quantity);
    return { product, lot, bin, balance };
  }
  const openPo = (product, qty, status = 'OPEN') => createPurchaseOrder({ ...fx, product }, { pieces: [qty], status });

  // Sales lập lệnh từ CRQ, Kho ghi sổ.
  // 19/12/2026: Sales Staff release their draft so the warehouse can work on it; `draft: true` keeps it private.
  const releaseDraft = async (id, actor = fx.sales) => {
    const doc = await m.SalesGoodsIssue.findById(id).orFail();
    if (doc.workflowStatus !== 'DRAFT') return;
    const res = await post(`/goods-issues/${encodeURIComponent(String(id))}/release`, { idempotencyKey: key(), expectedVersion: doc.version }, actor);
    assert.ok(res.status >= 200 && res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
  };
  const directIssue = async (order, qtyBase, actor = fx.sales, { draft = false } = {}) => {
    const res = await action(order, 'goods-issues', { lines: [{ customerRequestLineId: String(order.items[0]._id), qtyBase: String(qtyBase) }] }, actor);
    if (!draft && ok(res)) await releaseDraft(data(res).id, actor);
    return res;
  };
  const issueDoc = (id) => m.SalesGoodsIssue.findById(id).orFail();
  const issueAction = async (id, name, fields = {}) => post(`/goods-issues/${enc(id)}/${name}`, commandBody(await issueDoc(id), fields), fx.worker);
  const updateIssue = async (id, qtyBase) => {
    const doc = await issueDoc(id);
    return api('PUT', `/goods-issues/${enc(id)}`, commandBody(doc, { lines: [{ lineId: String(doc.items[0]._id), qtyBase: String(qtyBase) }] }), fx.worker);
  };


  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    fx = await createFixture({ piecesPerCarton: 10 });
  });
  after(async () => {
    try { await stopApi?.(); } finally { await closeDatabase(); }
  });

  test('A1 CRQ thiếu → RR → PO → nhập tập kết → xác nhận CRQ → cất một phần → xuất cả từ tập kết → lệnh cất tự đóng', async () => {
    const rfx = await createFixture({ piecesPerCarton: 10 });
    const product = rfx.product;
    const order = await createOrder([lineOf(product, 30)], rfx.sales);
    const salesPost = (url, body) => post(url, body, rfx.sales);

    let row = await availability(product, 30);
    assert.equal(row.availableBase, '0');
    assert.equal(row.shortageBase, '30');
    const shortage = await action(order, 'confirm', {}, rfx.sales);
    assert.equal(shortage.status, 409, show(shortage));
    assert.equal(shortage.body.code, 'ERR-CRQ-409-001');
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');

    // G3: CRQ Nháp thiếu hàng vẫn tạo được RR liên kết.
    const rr = expectStatus(await salesPost('/replenishments', {
      warehouseId: String(rfx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung cho yêu cầu khách hàng', action: 'SUBMIT', creationKey: key(),
      customerRequestId: String(order._id),
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '40', independentNeedConfirmed: true, independentNeedReason: 'Thiếu cho yêu cầu khách hàng' }],
    }), 201);
    const request = await m.ReplenishmentRequest.findById(rr.id).orFail();
    assert.equal(String(request.header.customerRequestId), String(order._id));

    expectOk(await post(`/replenishments/${enc(rr.id)}/review`, {
      expectedVersion: request.version, operationKey: key(), decision: 'APPROVE', reason: 'Duyệt bổ sung hàng',
      lines: [{ lineId: String(request.items[0]._id), approvedQtyBase: '40' }],
    }, rfx.owner));
    const approved = await m.ReplenishmentRequest.findById(rr.id).orFail();
    const newPo = expectOk(await post('/purchase-orders', {
      warehouseId: String(rfx.warehouse._id), supplierId: String(rfx.supplier._id), currency: 'VND',
      expectedOn: new Date(`${today()}T12:00:00+07:00`).toISOString(), creationKey: key(),
      lines: [{ rrLineId: String(approved.items[0]._id), approvalId: String(approved.header.latestDecisionId),
        enteredQty: '40', uomCode: 'Viên', priceUnit: 'Viên', unitPurchasePrice: '1000' }],
    }, rfx.accountant));
    let po = await m.PurchaseOrder.findById(newPo.id).orFail();
    assert.equal(String(po.replenishmentRequestId), String(rr.id));
    assert.equal((await availability(product, 30)).incomingBase, '0', 'PO Nháp không tính Sắp nhập');
    expectOk(await api('POST', `/purchase-orders/${enc(po._id)}/confirm`, poCmd(po), rfx.accountant));
    row = await availability(product, 30);
    assert.deepEqual([row.incomingBase, row.availableBase, row.replenishmentShortageBase], ['40', '0', '0']);
    expectStatus(await action(order, 'confirm', {}, rfx.sales), 409);

    po = await m.PurchaseOrder.findById(po._id).orFail();
    const inspection = await createDraft(api, rfx, po, { lines: [line(po, rfx, { enteredQty: '4' })] });
    const received = expectOk(await receive(api, inspection, rfx.worker));
    row = await availability(product, 1);
    // 19/12/2026 (user decision): hàng vừa nhập vào ô tập kết đã bán được ngay, nên CRQ xác nhận được trước khi cất.
    assert.deepEqual([row.onHandBase, row.stagingBase, row.availableBase, row.projectedBase], ['40', '40', '40', '40']);
    assert.equal(expectStatus(await action(order, 'confirm', {}, rfx.sales)).workflowStatus, 'CONFIRMED');
    assert.equal(await crqHolds(order).countDocuments(), 0);
    row = await availability(product, 1);
    assert.deepEqual([row.committedBase, row.availableBase], ['30', '10']);

    const receiptId = received.resultRefs.find((ref) => ref.documentType === 'goods_receipts').documentId;
    const gr = await m.PurchaseReceipt.findById(receiptId).orFail();
    const stagedId = (await m.StockTransaction.findById(gr.stockTransactionId).orFail()).movements[0].toBalanceId;
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': gr._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const bin = await newLocation(rfx.warehouse);
    expectStatus(await post(`/putaway/tasks/${enc(task._id)}/confirm`, commandBody(await m.TransferOrder.findById(task._id).orFail(), {
      destinations: [{ receiptLineId: String(gr.items[0]._id), locationId: String(bin._id), qtyBase: '20' }],
    }), rfx.worker));
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.stagingBase, row.storageBase, row.committedBase, row.availableBase],
      ['40', '20', '20', '30', '10'], 'cất hàng chỉ đổi ô, không đổi khả dụng');
    const [lookup] = expectStatus(await api('GET', '/inventory/lookup?productIds=' + product._id, undefined, rfx.sales));
    assert.deepEqual([lookup.onHandBase, lookup.stagingBase, lookup.availableBase], ['40', '20', '10']);

    // Lệnh xuất lấy trước phần ở tập kết (vào kho sớm hơn), phần còn lại trên kệ.
    const shelf = await m.InventoryBalance.findOne({
      holdingPointId: (await m.StockHoldingPoint.findOne({ locationId: bin._id }).orFail())._id, batchId: rfx.lot._id,
    }).orFail();
    const issue = expectStatus(await directIssue(order, 30, rfx.sales), 201);
    const doc = await issueDoc(issue.id);
    assert.deepEqual(doc.items.map((item) => [String(item.sourceBalanceId), String(item.qtyBase)]),
      [[String(stagedId), '20'], [String(shelf._id), '10']]);
    const holds = await issueHolds(doc._id);
    assert.equal(openQty(holds), 30);
    assert.ok(holds.every((hold) => doc.items.some((item) => String(item._id) === String(hold.executionRef.itemId))), 'khóa gắn đúng dòng phiếu (K1)');
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['40', '30', '10'], 'khóa ô không đổi Tồn, Đang giữ, khả dụng (T6)');
    const putaway = expectStatus(await api('GET', `/putaway/tasks/${enc(task._id)}`, undefined, rfx.worker));
    assert.deepEqual([putaway.lines[0].remainingQtyBase, putaway.lines[0].leftStagingQtyBase], ['0', '20'], 'phần tập kết đã giữ cho phiếu xuất không còn để cất');

    expectOk(await post(`/goods-issues/${enc(doc._id)}/post`, commandBody(doc, { recipientName: 'Người nhận' }), rfx.worker));
    assert.equal(String((await m.InventoryBalance.findById(shelf._id)).quantityBase), '10');
    assert.equal(String((await m.InventoryBalance.findById(stagedId)).quantityBase), '0');
    assert.equal(openQty(await issueHolds(doc._id)), 0);
    assert.equal((await m.TransferOrder.findById(task._id)).workflowStatus, 'CONFIRMED', 'tập kết đã xuất hết nên lệnh cất tự đóng');
    assert.equal((await m.InternalTransferRequirement.findById(requirement._id)).workflowStatus, 'COMPLETED');
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['10', '0', '10']);
  });

  test('A1b Hai phiếu nhập cùng lô: hàng bán từ tập kết trừ vào phần còn phải cất của phiếu nhập trước', async () => {
    const rfx = await createFixture({ piecesPerCarton: 10 });
    const receiveLot = async () => {
      const po = await createPurchaseOrder(rfx, { pieces: [100], status: 'OPEN' });
      const inspection = await createDraft(api, rfx, po, { lines: [line(po, rfx, { enteredQty: '10' })] });
      const received = expectOk(await receive(api, inspection, rfx.worker));
      const receipt = await m.PurchaseReceipt.findById(received.resultRefs.find((ref) => ref.documentType === 'goods_receipts').documentId).orFail();
      const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id }).orFail();
      const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
      return { receipt, requirement, task };
    };
    const first = await receiveLot(), second = await receiveLot();
    const view = async ({ task }) => {
      const { status, lines: [row] } = expectStatus(await api('GET', `/putaway/tasks/${enc(task._id)}`, undefined, rfx.worker));
      return [status, row.requestedQtyBase, row.remainingQtyBase, row.leftStagingQtyBase];
    };
    const put = async ({ task, receipt }, qtyBase) => post(`/putaway/tasks/${enc(task._id)}/confirm`,
      commandBody(await m.TransferOrder.findById(task._id).orFail(), {
        destinations: [{ receiptLineId: String(receipt.items[0]._id), locationId: String((await newLocation(rfx.warehouse))._id), qtyBase }],
      }), rfx.worker);
    const sell = async (quantity) => {
      const order = await createOrder([lineOf(rfx.product, quantity)], rfx.sales);
      expectStatus(await action(order, 'confirm', {}, rfx.sales));
      return issueDoc(expectStatus(await directIssue(order, quantity, rfx.sales), 201).id);
    };
    const postIssue = async (issue) => expectOk(await post(`/goods-issues/${enc(issue._id)}/post`, commandBody(issue, { recipientName: 'Người nhận' }), rfx.worker));

    await postIssue(await sell(40));
    assert.deepEqual(await view(first), ['OPEN', '100', '60', '40'], 'phiếu trước giảm phần còn phải cất, số nhập giữ nguyên');
    assert.deepEqual(await view(second), ['OPEN', '100', '100', '0'], 'phiếu sau không bị trừ');

    const held = await sell(60);
    assert.deepEqual(await view(first), ['OPEN', '100', '0', '100'], 'hàng đang giữ còn ở tập kết nên lệnh chưa đóng');
    assert.equal((await put(first, '10')).status, 400, 'không cất hàng của phiếu sau');
    expectStatus(await put(second, '30'));
    assert.deepEqual(await view(second), ['PARTIAL', '100', '70', '0']);

    await postIssue(held);
    assert.equal((await view(first))[0], 'CONFIRMED', 'phần của phiếu trước đã bán hết nên lệnh tự đóng');
    assert.equal((await m.InternalTransferRequirement.findById(first.requirement._id)).workflowStatus, 'COMPLETED');
    assert.deepEqual(await view(second), ['PARTIAL', '100', '70', '0']);
    expectStatus(await put(second, '70'));
    assert.deepEqual(await view(second), ['CONFIRMED', '100', '0', '0'], 'phiếu sau cất đủ hàng của mình');
    for (const { receipt } of [first, second])
      assert.equal(String((await m.PurchaseReceipt.findById(receipt._id)).items[0].qtyBase), '100', 'số lượng nhập không đổi');
  });

  test('A2 Hai phiếu nháp cùng CRQ: khóa riêng từng phiếu, sửa, hủy, ghi sổ từng phần', async () => {
    const { product, balance } = await shelfStock(10);
    await openPo(product, 10);
    let order = await createOrder([lineOf(product, 20)]);
    await legacyCommitment(order);
    order = await load(order._id);

    const first = expectStatus(await directIssue(order, 10), 201);
    assert.equal(openQty(await issueHolds(first.id)), 10);
    let row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['10', '20', '-10']);

    expectStatus(await directIssue(order, 1), 409);
    expectOk(await updateIssue(first.id, 6));
    assert.equal(openQty(await issueHolds(first.id)), 6);

    const second = expectStatus(await directIssue(order, 4), 201);
    assert.equal(openQty(await issueHolds(second.id)), 4);
    expectStatus(await directIssue(order, 1), 409);
    expectOk(await issueAction(second.id, 'cancel', { reason: 'Kho đổi kế hoạch' }));
    assert.equal(openQty(await issueHolds(second.id)), 0);

    expectOk(await issueAction(first.id, 'post', { recipientName: 'Người nhận' }));
    assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase), '4');
    assert.equal(openQty(await issueHolds(first.id)), 0);
    assert.equal((await load(order._id)).workflowStatus, 'PARTIAL');
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.incomingBase, row.availableBase], ['4', '14', '10', '-10'], 'PARTIAL vẫn tính Đang giữ (G2)');
  });

  test('K1 Chuyển vị trí giữ nguyên khóa của phiếu xuất tại ô nguồn', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    await confirmOrder(order);
    const issue = expectStatus(await directIssue(order, 10), 201);
    const current = await m.InventoryBalance.findById(balance._id).orFail();
    const destination = await newLocation();
    const move = await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Chuyển ô',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: current.version,
        toLocationId: String(destination._id), enteredUnit: 'Viên', enteredQty: '1', packagingState: 'LOOSE' }],
    }, fx.worker);
    if (ok(move)) {
      const task = await m.TransferOrder.findById(data(move).id).orFail();
      expectStatus(await post(`/location-movements/${enc(task._id)}/confirm`, commandBody(task, {
        lines: [{ lineId: String(task.items[0]._id), actualQtyBase: '1' }],
      }), fx.worker), 400);
    } else expectStatus(move, 400);
    const holds = await issueHolds(issue.id);
    assert.equal(openQty(holds), 10);
    assert.ok(holds.every(row => String(row.balanceId) === String(balance._id)));
  });

  test('T1 Xuất bán tính kệ và tập kết, dự kiến tính thêm PO; loại RECEIVING, QUARANTINE, PO Nháp, CRQ Nháp', async () => {
    const { product, lot } = await shelfStock(50);
    await seedStock(lot, await staging(), 20);
    await seedStock(lot, await newLocation(fx.warehouse, { locationType: 'RECEIVING', isPickable: false }), 5);
    await seedStock(lot, await newLocation(fx.warehouse, { locationType: 'QUARANTINE', isPickable: false }), 5);
    await openPo(product, 100);
    await openPo(product, 7, 'DRAFT');
    const crqB = await createOrder([lineOf(product, 30)]);
    await confirmOrder(crqB);
    await createOrder([lineOf(product, 40)]);

    const row = await availability(product, 171);
    assert.deepEqual(
      [row.onHandBase, row.otherUseBase, row.committedBase, row.incomingBase, row.availableBase, row.shortageBase],
      ['70', '0', '30', '100', '40', '131'],
    );
    assert.deepEqual([row.stagingBase, row.projectedBase, row.replenishmentShortageBase], ['20', '140', '31']);
    assert.equal((await availability(product, 40)).shortageBase, '0');
    assert.equal((await availability(product, 41)).shortageBase, '1');
    const excluded = await availability(product, 170, { excludeOrderId: String(crqB._id) });
    assert.deepEqual([excluded.committedBase, excluded.availableBase, excluded.shortageBase], ['0', '70', '100']);
  });

  test('T2 Lưu và sửa nháp thiếu hàng được (G3); xác nhận thiếu → 409 không tạo khóa', async () => {
    const { product } = await shelfStock(10);
    let order = await createOrder([lineOf(product, 15)]);
    order = await load(order._id);
    expectStatus(await post(`/customer-requests/${enc(order._id)}/update`, {
      idempotencyKey: key(), expectedVersion: order.version, customerName: order.header.customerName, customerPhone: order.header.customerPhone,
      deliveryAddress: order.header.deliveryAddressSnapshot, neededOn: saigonDateOnly(order.header.neededOn),
      lines: [{ id: String(order.items[0]._id), ...lineOf(product, 20) }],
    }));
    const res = await action(order, 'confirm');
    assert.equal(res.status, 409, show(res));
    assert.equal(res.body.code, 'ERR-CRQ-409-001');
    assert.equal(res.body.details.lines[0].shortageBase, '10');
    assert.equal(await crqHolds(order).countDocuments(), 0);
  });

  test('T3 Xác nhận không khóa ô, đưa về nháp nhả hàng, xác nhận lại giữ hàng ngay và hủy trả lại khả dụng', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 6)]);
    await confirmOrder(order);
    assert.equal(await crqHolds(order).countDocuments(), 0);
    assert.equal(await m.StockReservation.countDocuments({ balanceId: balance._id }), 0, 'ô kệ không bị khóa');
    assert.equal((await availability(product, 1)).availableBase, '4');

    expectStatus(await action(order, 'reopen'));
    assert.equal((await availability(product, 1)).availableBase, '10');
    assert.equal((await confirmOrder(order)).workflowStatus, 'CONFIRMED');
    assert.equal((await load(order._id)).workflowStatus, 'CONFIRMED');
    assert.equal((await availability(product)).availableBase, '4');
    assert.equal(await crqHolds(order).countDocuments(), 0);
    assert.equal(expectStatus(await action(order, 'cancel', { reason: 'Khách hủy' })).workflowStatus, 'CANCELLED');
    assert.equal((await load(order._id)).workflowStatus, 'CANCELLED');
    assert.equal((await availability(product, 1)).availableBase, '10');
  });

  test('T3.1 Không trừ hai lần khoản giữ của phiếu nháp DIRECT; ghi sổ, chốt thiếu, flow dư và hold mồ côi', async () => {
    const { product } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 6)]);
    await confirmOrder(order);
    let row = await availability(product, 1);
    assert.deepEqual([row.storageBase, row.otherUseBase, row.committedBase, row.availableBase], ['10', '0', '6', '4']);

    const issue = await issueDoc(expectStatus(await directIssue(order, 2), 201).id);
    row = await availability(product, 1);
    assert.deepEqual([row.storageBase, row.otherUseBase, row.committedBase, row.availableBase], ['10', '0', '6', '4']);

    expectOk(await issueAction(issue._id, 'post'));
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.storageBase, row.otherUseBase, row.committedBase, row.availableBase], ['8', '8', '0', '4', '4']);

    expectOk(await action(order, 'close-short', { reason: 'Khách chốt phần đã nhận' }));
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.storageBase, row.committedBase, row.availableBase], ['8', '8', '0', '8']);

    const residual = await shelfStock(10);
    const residualOrder = await createOrder([lineOf(residual.product, 6)]);
    await m.CustomerRequest.collection.updateOne({ _id: residualOrder._id }, { $set: { 'header.flow': 'SIMPLE' } });
    await confirmOrder(await load(residualOrder._id));
    await directIssue(await load(residualOrder._id), 2);
    row = await availability(residual.product, 1);
    assert.deepEqual([row.storageBase, row.otherUseBase, row.committedBase, row.availableBase], ['10', '0', '6', '4']);

    const orphan = await shelfStock(10);
    const cancelledOrder = await createOrder([lineOf(orphan.product, 3)]);
    expectStatus(await action(cancelledOrder, 'cancel', { reason: 'Hủy để thử hold mồ côi' }));
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: cancelledOrder._id, itemId: cancelledOrder.items[0]._id },
      balanceId: orphan.balance._id, reservedQty: '3', creationKey: key(), createdBy: fx.sales._id,
    });
    row = await availability(orphan.product, 1);
    assert.deepEqual([row.committedBase, row.otherUseBase, row.availableBase], ['0', '3', '7']);
  });

  test('T5 Chốt thiếu PO sau khi CRQ đã xác nhận: cho làm, khả dụng âm, CRQ hiện thiếu, người tạo nhận thông báo, đưa về nháp được', async () => {
    const product = await newProduct();
    let po = await openPo(product, 10);
    const order = await createOrder([lineOf(product, 10)]);
    await legacyCommitment(order);

    expectOk(await api('POST', `/purchase-orders/${enc(po._id)}/close-remainder`, poCmd(po, {
      reason: 'NCC hết hàng', lines: [{ poLineId: String(po.items[0]._id), qty: '10', unit: 'Viên' }],
    }), fx.accountant));
    po = await m.PurchaseOrder.findById(po._id).orFail();
    assert.equal(po.workflowStatus, 'CLOSED');
    assert.equal((await availability(product, 1)).availableBase, '-10');

    const detail = expectStatus(await api('GET', `/customer-requests/${enc(order._id)}`, undefined, fx.sales));
    assert.deepEqual([detail.lineProgress[0].availableQtyBase, detail.lineProgress[0].shortageQtyBase], ['0', '10']);
    const notice = await m.Notification.findOne({ recipientId: fx.sales._id, sourceType: 'customer_requests', sourceId: order._id }).lean();
    assert.ok(notice, 'người tạo CRQ phải nhận thông báo thiếu nguồn (G8)');
    assert.equal(notice.type, 'SALES_SHORTAGE');

    expectStatus(await action(order, 'reopen'));
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');
  });

  test('T5.2 Hủy PO và thu hồi PO về nháp ghi thông báo thiếu nguồn một lần trong ngày', async () => {
    const product = await newProduct();
    const first = await openPo(product, 10);
    const second = await openPo(product, 5);
    const order = await createOrder([lineOf(product, 15)]);
    await legacyCommitment(order);

    expectOk(await post(`/purchase-orders/${enc(second._id)}/cancel`, poCmd(second, { reason: 'Hủy mua' }), fx.accountant));
    assert.equal((await availability(product)).projectedBase, '-5');
    expectOk(await post(`/purchase-orders/${enc(first._id)}/return-to-draft`, poCmd(first, { reason: 'Thu hồi' }), fx.accountant));
    assert.equal((await availability(product)).availableBase, '-15');
    const notices = await m.Notification.find({ recipientId: fx.sales._id, sourceType: 'customer_requests', sourceId: order._id }).lean();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].type, 'SALES_SHORTAGE');
  });

  const lossNotices = (order) => m.Notification.find({ sourceType: 'customer_requests', sourceId: order._id, eventKey: /^SALES_STOCK_LOSS:/ }).lean();
  /** Counts one shelf through the public stocktake workflow and lets the owner approve the difference. */
  async function stocktakeShelf(bin, countedQtyBase) {
    const slip = expectOk(await post('/stocktakes', { idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Kiểm kê đột xuất',
      scope: { locationIds: [String(bin._id)] } }, fx.owner));
    const id = slip.id;
    const step = async (name, fields = {}, actor = fx.worker) =>
      expectOk(await post(`/stocktakes/${enc(id)}/${name}`, commandBody(await m.Stocktake.findById(id).orFail(), fields), actor));
    await step('activate');
    return { id, finish: async () => {
      const snapshot = await m.StocktakeSnapshot.findOne({ stocktakeId: id }).orFail();
      await step('counts', { targetType: 'STOCK', snapshotId: String(snapshot._id), countedQtyBase: String(countedQtyBase) });
      const count = await m.StocktakeCount.findOne({ stocktakeId: id, snapshotId: snapshot._id }).orFail();
      if (Number(countedQtyBase) !== Number(snapshot.bookQtyBase))
        await step('count-reason', { snapshotId: String(snapshot._id), countId: String(count._id), reasonCode: 'OTHER', reasonNote: 'Thiếu hàng thực tế' });
      await step('reconcile');
      await step('approve-differences', { all: true }, fx.owner);
      assert.equal((await m.Stocktake.findById(id)).workflowStatus, 'COMPLETED');
    } };
  }

  test('T5.3 Kiểm kê làm hụt hàng đã cam kết: báo từng yêu cầu bị ảnh hưởng, kể cả khi đang chờ hàng về; đủ hàng thì không báo', async () => {
    const { product, bin } = await shelfStock(20);
    const first = await createOrder([lineOf(product, 8)]);
    const second = await createOrder([lineOf(product, 7)]);
    await confirmOrder(first); await confirmOrder(second);
    await openPo(product, 50);

    await (await stocktakeShelf(bin, 15)).finish();
    assert.equal((await lossNotices(first)).length, 0, 'còn đủ 15 cho 15 đã cam kết');

    const slip = await stocktakeShelf(bin, 11);
    assert.equal((await lossNotices(first)).length, 0, 'khóa ô chưa phải mất hàng');
    await slip.finish();
    for (const [order, other] of [[first, second], [second, first]]) {
      const [notice, ...rest] = await lossNotices(order);
      assert.equal(rest.length, 0);
      assert.equal(String(notice.recipientId), String(fx.sales._id));
      const slipNo = (await m.Stocktake.findById(slip.id)).documentNo;
      for (const text of [slipNo, 'thiếu 4 Viên', other.documentNo]) assert.ok(notice.message.includes(text), `${text}: ${notice.message}`);
    }
  });

  test('T5.4 Đảo phiếu nhập làm hụt hàng: người lập bị khóa thì báo Sales cùng kho', async () => {
    const rfx = await createFixture({ piecesPerCarton: 10 });
    const colleague = await m.User.create({ username: `sales-${key()}`, fullName: 'SALES 2', passwordHash: 'test-only-unused',
      roleId: rfx.sales.roleId._id, warehouseIds: [rfx.warehouse._id] });
    const po = await createPurchaseOrder(rfx, { pieces: [20] });
    expectOk(await receive(api, await createDraft(api, rfx, po, { lines: [line(po, rfx)] }), rfx.worker));
    const purchase = await m.PurchaseReceipt.findOne({ 'header.purchaseOrderId': po._id }).orFail();
    const order = await createOrder([lineOf(rfx.product, 15)], rfx.sales);
    expectStatus(await action(order, 'confirm', {}, rfx.sales));
    await m.User.updateOne({ _id: rfx.sales._id }, { $set: { isActive: false } });

    const freshPo = await m.PurchaseOrder.findById(po._id).orFail();
    expectOk(await post(`/goods-receipts/purchase/${enc(purchase._id)}/reverse`, {
      operationKey: key(), expectedVersion: purchase.version, expectedPoVersion: freshPo.version, reason: 'Nhập nhầm phiếu',
    }, rfx.worker));
    const [notice, ...rest] = await lossNotices(order);
    assert.equal(rest.length, 0);
    assert.equal(String(notice.recipientId), String(colleague._id));
    assert.ok(notice.message.includes(`Đảo phiếu nhập ${purchase.documentNo}`) && notice.message.includes('thiếu 15 Viên'), notice.message);
  });

  test('T5.4.1 Trả nhà cung cấp lấn vào hàng đã cam kết: ghi sổ xong thì người lập yêu cầu nhận thông báo', async () => {
    const rfx = await createFixture({ piecesPerCarton: 10 });
    const po = await createPurchaseOrder(rfx, { pieces: [20] });
    expectOk(await receive(api, await createDraft(api, rfx, po, { lines: [line(po, rfx)] }), rfx.worker));
    const shelf = await newLocation(rfx.warehouse);
    const balance = await seedStock(rfx.lot, shelf, 10);
    const order = await createOrder([lineOf(rfx.product, 25)], rfx.sales);
    expectStatus(await action(order, 'confirm', {}, rfx.sales));

    const created = expectOk(await post('/supplier-returns', { stockOrder: true, idempotencyKey: key(), warehouseId: String(rfx.warehouse._id),
      supplierId: String(rfx.supplier._id), note: 'Trả hàng dư', lines: [{ productId: String(rfx.product._id), qtyBase: '10', unitReturnPrice: '1000' }] }, rfx.accountant));
    const doc = () => m.SupplierReturn.findById(created.id).orFail();
    const step = async (path, fields, actor) => expectOk(await post(`/supplier-returns/${enc(created.id)}/${path}`, commandBody(await doc(), fields), actor));
    await step('review', { decision: 'APPROVE' }, rfx.owner);
    await step('stock/issue', {}, rfx.worker);
    assert.equal((await lossNotices(order)).length, 0);
    await step('stock/post', { lines: [{ lineId: String((await doc()).items[0]._id), balanceId: String(balance._id), qtyBase: '10' }] }, rfx.worker);
    const [notice, ...rest] = await lossNotices(order);
    assert.equal(rest.length, 0);
    assert.equal(String(notice.recipientId), String(rfx.sales._id));
    assert.ok(notice.message.includes('Trả nhà cung cấp') && notice.message.includes('thiếu 5 Viên'), notice.message);
  });

  test('T5.5 Ô vừa khóa kiểm kê: chuyển vị trí và cất hàng báo tên ô, phiếu kiểm kê và danh sách ô trả kèm phiếu', async () => {
    const { balance, bin } = await shelfStock(10);
    const target = await newLocation();
    await m.WarehouseLocation.updateOne({ _id: target._id }, { $set: { name: 'Kệ A tầng 2' } });
    const move = async () => post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Chuyển ô',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: (await m.InventoryBalance.findById(balance._id)).version,
        toLocationId: String(target._id), enteredUnit: 'Viên', enteredQty: '1', packagingState: 'LOOSE' }],
    }, fx.worker);
    const task = expectOk(await move());
    const po = await createPurchaseOrder(fx, { pieces: [20] });
    await staging();
    expectOk(await receive(api, await createDraft(api, fx, po, { lines: [line(po, fx)] }), fx.worker));
    const purchase = await m.PurchaseReceipt.findOne({ 'header.purchaseOrderId': po._id }).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': purchase._id }).orFail();
    const putaway = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
    const slip = await stocktakeShelf(target, 0);
    const slipNo = (await m.Stocktake.findById(slip.id)).documentNo;
    const doc = await m.TransferOrder.findById(task.id).orFail();
    const confirm = await post(`/location-movements/${enc(doc._id)}/confirm`, commandBody(doc, {
      lines: [{ lineId: String(doc.items[0]._id), actualQtyBase: '1' }],
    }), fx.worker);
    const destinations = [{ receiptLineId: String(purchase.items[0]._id), locationId: String(target._id), qtyBase: '10' }];
    const store = await post(`/putaway/tasks/${enc(putaway._id)}/confirm`, commandBody(putaway, { destinations }), fx.worker);
    const hold = await post(`/putaway/tasks/${enc(putaway._id)}/destination-reservations`, commandBody(putaway, { destinations }), fx.worker);
    for (const res of [confirm, await move(), store, hold]) {
      assert.equal(res.status, 400, show(res));
      assert.equal(res.body.code, 'ERR-STK-400-001');
      assert.ok(res.body.message.includes('Kệ A tầng 2') && res.body.message.includes(slipNo), res.body.message);
      assert.deepEqual(res.body.details.locations, [{ locationId: String(target._id), locationName: 'Kệ A tầng 2', stocktakeId: String(slip.id), stocktakeNo: slipNo }]);
    }
    const options = expectStatus(await api('GET', `/location-movements/options?warehouseId=${fx.warehouse._id}`, undefined, fx.worker));
    assert.deepEqual(options.locations.find(row => row.id === String(target._id)).stocktakeLock, { stocktakeId: String(slip.id), stocktakeNo: slipNo });
    assert.equal(options.locations.find(row => row.id === String(bin._id)).stocktakeLock, undefined);
  });

  test('T9 Cảnh báo lô tính trong một kho; phần chờ hàng về không cộng Đang giữ của đơn khác vào dòng mới', async () => {
    const second = await createFixture();
    const { product, lot } = await shelfStock(20);
    await seedStock(lot, await newLocation(second.warehouse), 20);
    let row = await availability(product, 40);
    assert.deepEqual([row.availableBase, row.maxSingleLotBase], ['40', '20']);

    const two = await shelfStock(25);
    const otherLot = await createLot({ product: two.product, owner: fx.owner, piecesPerCarton: 10 });
    await seedStock(otherLot, await newLocation(), 30);
    assert.equal((await availability(two.product, 40)).maxSingleLotBase, '30');

    const incomingOnly = await newProduct();
    await openPo(incomingOnly, 50);
    await legacyCommitment(await createOrder([lineOf(incomingOnly, 30)]));
    assert.equal((await availability(incomingOnly, 20)).incomingNeededBase, '20');

    const partial = await shelfStock(25);
    await openPo(partial.product, 50);
    assert.equal((await availability(partial.product, 40)).incomingNeededBase, '15');
  });

  test('T9.5 Gợi ý ưu tiên lô đủ và báo ghép khi mỗi lô chỉ đủ một phần', async () => {
    const { product, balance: older } = await shelfStock(4);
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const newer = await seedStock(lot, await newLocation(), 10);
    const first = await createOrder([lineOf(product, 8)]);
    await confirmOrder(first);
    const progress = async (order) => expectStatus(await api('GET', `/customer-requests/${enc(order._id)}`, undefined, fx.sales)).lineProgress[0];
    const single = await issueDoc(expectStatus(await directIssue(first, 8), 201).id);
    assert.equal(String(single.items[0].sourceBalanceId), String(newer._id));
    assert.equal((await progress(first)).draftLotCount, 1);

    expectOk(await issueAction(single._id, 'cancel', { reason: 'Thử hướng cấp từ hai lô' }));
    expectStatus(await action(first, 'reopen'));
    const second = await createOrder([lineOf(product, 12)]);
    await confirmOrder(second);
    const mixed = await issueDoc(expectStatus(await directIssue(second, 12), 201).id);
    assert.equal((await progress(second)).draftLotCount, 2);
    assert.deepEqual(new Set(mixed.items.map(row => String(row.sourceBalanceId))), new Set([String(older._id), String(newer._id)]));
  });

  test('T10 Script nhả khóa CRQ cũ không có executionRef; khả dụng không đổi', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    // Dựng CRQ đã xác nhận theo cách cũ: trạng thái CONFIRMED kèm khóa ô không gắn phiếu.
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $set: { workflowStatus: 'CONFIRMED', confirmedAt: new Date(), confirmedBy: fx.sales._id } });
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });
    const before = await availability(product, 1);
    assert.equal(before.availableBase, '0');

    const { releaseLegacyCustomerRequestHolds } = await import('../scripts/release-legacy-customer-request-holds.mjs');
    await releaseLegacyCustomerRequestHolds();
    assert.equal(openQty(await crqHolds(order)), 0);
    const after = await availability(product, 1);
    assert.equal(after.availableBase, before.availableBase);
    assert.equal(after.maxSingleLotBase, '10', 'nhả khóa cũ làm lượng tự do theo lô tăng');
  });

  test('T10.2 Script tạo lại khóa đúng dòng cho phiếu nháp cũ và có thể chạy lại', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    await confirmOrder(order);
    const issue = await issueDoc(expectStatus(await directIssue(order, 6, fx.sales, { draft: true }), 201).id);
    await m.StockReservation.deleteMany({ 'executionRef.documentId': issue._id });
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });

    const { releaseLegacyCustomerRequestHolds } = await import('../scripts/release-legacy-customer-request-holds.mjs');
    const preview = await releaseLegacyCustomerRequestHolds({ apply: false });
    assert.equal(preview.backfilledIssues, 1);
    assert.equal(openQty(await issueHolds(issue._id)), 0);
    const report = await releaseLegacyCustomerRequestHolds();
    assert.deepEqual([report.releasedHolds, report.backfilledIssues, report.blockedOrders.length], [1, 1, 0]);
    const holds = await issueHolds(issue._id);
    assert.equal(openQty(holds), 6);
    assert.equal(String(holds[0].executionRef.itemId), String(issue.items[0]._id));
    assert.equal((await releaseLegacyCustomerRequestHolds()).processedOrders, 0);
    assert.equal((await availability(product, 1)).availableBase, '0');
    // The old draft goes to the warehouse once Sales releases it.
    await releaseDraft(issue._id);
    expectOk(await issueAction(issue._id, 'post', { recipientName: 'Người nhận' }));
  });
});
