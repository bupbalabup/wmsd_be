// Khả dụng = Tồn thực tế − Dùng cho việc khác − Đang giữ + Sắp nhập; SO giữ theo số lượng khi xác nhận,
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
const lineOf = (product, enteredQty, enteredUnit = 'PIECE') => ({ productId: String(product._id), enteredUnit, enteredQty: String(enteredQty) });
const orderBody = (lines) => ({
  idempotencyKey: key(), customerName: 'Khách thử', customerPhone: '0900000000',
  deliveryAddress: '1 Lê Lợi, Quận 1', neededOn: today(), note: 'Khả dụng', lines,
});
const commandBody = (doc, fields = {}) => ({ idempotencyKey: key(), expectedVersion: doc.version, ...fields });
const poCmd = (po, fields = {}) => ({ expectedVersion: po.version, operationKey: key(), ...fields });
const load = (id) => m.SalesOrder.findById(id).orFail();

describe('Khả dụng và giữ hàng theo số lượng (PLAN_kha_dung_giu_hang bản 2)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;

  const post = (url, body, actor = fx.sales) => api('POST', url, body, actor);
  const expectStatus = (res, status = 200) => { assert.equal(res.status, status, show(res)); return data(res); };
  const expectOk = (res) => { assert.ok(ok(res), show(res)); return data(res); };

  async function createOrder(lines, actor = fx.sales) {
    return load(expectStatus(await post('/sales-orders', orderBody(lines), actor), 201).id);
  }
  const action = async (order, name, fields = {}, actor = fx.sales) =>
    post(`/sales-orders/${enc(order._id)}/${name}`, commandBody(await load(order._id), fields), actor);
  const confirmOrder = async (order) => expectStatus(await action(order, 'confirm'));
  /** One availability row for `product`, ordering `qty` pieces. */
  async function availability(product, qty = 1, extra = {}) {
    const rows = expectStatus(await post('/sales-orders/availability', { lines: [lineOf(product, qty)], ...extra }));
    return rows.find((row) => row.productId === String(product._id));
  }
  const soHolds = (order) => m.StockReservation.find({ 'demandRef.documentType': 'sales_orders', 'demandRef.documentId': order._id });
  const issueHolds = (issueId) => m.StockReservation.find({ 'executionRef.documentType': 'sales_goods_issues', 'executionRef.documentId': issueId });

  async function newProduct(fields = {}) {
    return m.Product.create({
      sku: `SKU-${key()}`, name: 'Gạch khả dụng', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
      baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', ...fields,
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

  // Sales lập lệnh từ SO, Kho ghi sổ.
  const directIssue = (order, qtyBase, actor = fx.sales) =>
    action(order, 'goods-issues', { lines: [{ salesOrderLineId: String(order.items[0]._id), qtyBase: String(qtyBase) }] }, actor);
  const issueDoc = (id) => m.SalesGoodsIssue.findById(id).orFail();
  const issueAction = async (id, name, fields = {}) => post(`/goods-issues/${enc(id)}/${name}`, commandBody(await issueDoc(id), fields), fx.worker);
  const updateIssue = async (id, qtyBase) => {
    const doc = await issueDoc(id);
    return api('PUT', `/goods-issues/${enc(id)}`, commandBody(doc, { lines: [{ lineId: String(doc.items[0]._id), qtyBase: String(qtyBase) }] }), fx.worker);
  };

  // Phiếu xuất độc lập (OTHER / SALE) do Kho lập, rồi lập lệnh soạn: đây là lúc giữ hàng.
  async function manualIssue(product, qty, issueKind = 'OTHER') {
    const created = expectStatus(await post('/goods-issues', {
      idempotencyKey: key(), expectedVersion: 1, issueKind, warehouseId: String(fx.warehouse._id), referenceNo: `REF-${key().slice(-6)}`,
      ...(issueKind === 'OTHER' ? { reasonText: 'Xuất mẫu' } : { customerName: 'Khách lẻ' }),
      lines: [{ productId: String(product._id), qtyBase: String(qty) }],
    }, fx.worker), 201);
    return issueDoc(created.id);
  }
  async function pickManual(issue, balance, qty) {
    const target = await staging();
    return post(`/goods-issues/${enc(issue._id)}/picking-tasks`, commandBody(issue, {
      allocations: [{ lineId: String(issue.items[0]._id), sourceBalanceId: String(balance._id), locationId: String(target._id), qtyBase: String(qty) }],
    }), fx.worker);
  }

  /** Approved transfer request of `qty`; returns the call that creates its DRAFT dispatch from `balance`. */
  async function approvedTransfer({ product, lot, balance }, qty, destination, dispatchQty = qty) {
    destination ??= await createFixture();
    const target = await staging();
    const created = expectOk(await post('/warehouse-transfers', {
      idempotencyKey: key(), sourceWarehouseId: String(fx.warehouse._id), destinationWarehouseId: String(destination.warehouse._id),
      reason: 'Chuyển kho thử', lines: [{ productId: String(product._id), lotId: String(lot._id), enteredUnit: 'PIECE', enteredQty: String(qty) }],
    }, fx.worker));
    const reviewed = expectOk(await post(`/warehouse-transfers/${enc(created.id)}/review`, {
      idempotencyKey: key(), expectedVersion: created.version, decision: 'APPROVE', reason: 'Duyệt',
    }, fx.owner));
    const request = expectOk(await api('GET', `/warehouse-transfers/${enc(created.id)}`, undefined, fx.owner));
    const requestLine = request.items[0];
    return () => post(`/warehouse-transfers/${enc(created.id)}/outbound-deliveries`, {
      idempotencyKey: key(), expectedVersion: reviewed.version,
      lines: [{ requestLineId: String(requestLine._id ?? requestLine.id), sourceBalanceId: String(balance._id),
        stagingLocationId: String(target._id), qtyBase: String(dispatchQty) }],
    }, fx.worker);
  }

  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    fx = await createFixture({ piecesPerCarton: 10 });
  });
  after(async () => {
    try { await stopApi?.(); } finally { await closeDatabase(); }
  });

  test('A1 SO thiếu → RR liên kết → PO → xác nhận SO → nhập STAGING → cất (không bị chặn) → xuất', async () => {
    const rfx = await createFixture({ piecesPerCarton: 10 });
    const product = rfx.product;
    const order = await createOrder([lineOf(product, 30)], rfx.sales);
    const salesPost = (url, body) => post(url, body, rfx.sales);

    let row = await availability(product, 30);
    assert.equal(row.availableBase, '0');
    assert.equal(row.shortageBase, '30');
    const shortage = await action(order, 'confirm', {}, rfx.sales);
    assert.equal(shortage.status, 409, show(shortage));
    assert.equal(shortage.body.code, 'ERR-SO-409-001');
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');

    // G3: SO Nháp thiếu hàng vẫn tạo được RR liên kết.
    const rr = expectStatus(await salesPost('/replenishments', {
      warehouseId: String(rfx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung cho đơn bán', action: 'SUBMIT', creationKey: key(),
      salesOrderId: String(order._id),
      lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '40', independentNeedConfirmed: true, independentNeedReason: 'Thiếu cho đơn bán' }],
    }), 201);
    const request = await m.ReplenishmentRequest.findById(rr.id).orFail();
    assert.equal(String(request.header.salesOrderId), String(order._id));

    expectOk(await post(`/replenishments/${enc(rr.id)}/review`, {
      expectedVersion: request.version, operationKey: key(), decision: 'APPROVE', reason: 'Duyệt bổ sung hàng',
      lines: [{ lineId: String(request.items[0]._id), approvedQtyBase: '40' }],
    }, rfx.owner));
    const approved = await m.ReplenishmentRequest.findById(rr.id).orFail();
    const newPo = expectOk(await post('/purchase-orders', {
      warehouseId: String(rfx.warehouse._id), supplierId: String(rfx.supplier._id), currency: 'VND',
      expectedOn: new Date(`${today()}T12:00:00+07:00`).toISOString(), creationKey: key(),
      lines: [{ rrLineId: String(approved.items[0]._id), approvalId: String(approved.header.latestDecisionId),
        enteredQty: '40', uomCode: 'PIECE', priceUnit: 'PIECE', unitPurchasePrice: '1000' }],
    }, rfx.accountant));
    let po = await m.PurchaseOrder.findById(newPo.id).orFail();
    assert.equal(String(po.replenishmentRequestId), String(rr.id));
    assert.equal((await availability(product, 30)).incomingBase, '0', 'PO Nháp không tính Sắp nhập');
    expectOk(await api('POST', `/purchase-orders/${enc(po._id)}/confirm`, poCmd(po), rfx.accountant));
    row = await availability(product, 30);
    assert.deepEqual([row.incomingBase, row.availableBase], ['40', '40']);

    assert.equal(expectStatus(await action(order, 'confirm', {}, rfx.sales)).workflowStatus, 'CONFIRMED');
    assert.equal(await soHolds(order).countDocuments(), 0, 'xác nhận không khóa ô tồn (G1)');
    row = await availability(product, 1);
    assert.deepEqual([row.committedBase, row.availableBase], ['30', '10']);

    po = await m.PurchaseOrder.findById(po._id).orFail();
    const inspection = await createDraft(api, rfx, po, { lines: [line(po, rfx, { enteredQty: '4' })] });
    const received = expectOk(await receive(api, inspection, rfx.worker));
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.incomingBase, row.availableBase], ['40', '0', '10'], 'nhập vào STAGING chỉ chuyển cột');

    const receiptId = received.resultRefs.find((ref) => ref.documentType === 'goods_receipts').documentId;
    const gr = await m.PurchaseReceipt.findById(receiptId).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': gr._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const bin = await newLocation(rfx.warehouse);
    expectStatus(await post(`/warehouse-transfers/tasks/${enc(task._id)}/confirm`, commandBody(task, {
      destinations: [{ receiptLineId: String(gr.items[0]._id), locationId: String(bin._id) }],
    }), rfx.worker));
    assert.equal((await availability(product, 1)).availableBase, '10', 'cất hàng không đổi khả dụng');

    const shelf = await m.InventoryBalance.findOne({
      holdingPointId: (await m.StockHoldingPoint.findOne({ locationId: bin._id }).orFail())._id, batchId: rfx.lot._id,
    }).orFail();
    const issue = expectStatus(await directIssue(order, 30, rfx.sales), 201);
    const doc = await issueDoc(issue.id);
    const holds = await issueHolds(doc._id);
    assert.equal(openQty(holds), 30);
    assert.ok(holds.every((hold) => String(hold.executionRef.itemId) === String(doc.items[0]._id)), 'khóa gắn đúng dòng phiếu (K1)');
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['40', '30', '10'], 'khóa ô không đổi Tồn, Đang giữ, khả dụng (T6)');

    expectOk(await post(`/goods-issues/${enc(doc._id)}/post`, commandBody(doc, { recipientName: 'Người nhận' }), rfx.worker));
    assert.equal(String((await m.InventoryBalance.findById(shelf._id)).quantityBase), '10');
    assert.equal(openQty(await issueHolds(doc._id)), 0);
    row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['10', '0', '10']);
  });

  test('A2 Hai phiếu nháp cùng SO: khóa riêng từng phiếu, sửa, hủy, ghi sổ từng phần', async () => {
    const { product, balance } = await shelfStock(10);
    await openPo(product, 10);
    let order = await createOrder([lineOf(product, 20)]);
    await confirmOrder(order);
    order = await load(order._id);

    const first = expectStatus(await directIssue(order, 10), 201);
    assert.equal(openQty(await issueHolds(first.id)), 10);
    let row = await availability(product, 1);
    assert.deepEqual([row.onHandBase, row.committedBase, row.availableBase], ['10', '20', '0']);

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
    assert.deepEqual([row.onHandBase, row.committedBase, row.incomingBase, row.availableBase], ['4', '14', '10', '0'], 'PARTIAL vẫn tính Đang giữ (G2)');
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
        toLocationId: String(destination._id), enteredUnit: 'PIECE', enteredQty: '1', packagingState: 'LOOSE' }],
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

  test('A3.1 Xác nhận SO song song với lập lệnh soạn Xuất khác trên cùng tồn: không bán vượt', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    const issue = await manualIssue(product, 10);
    const [confirm, pick] = await Promise.all([action(order, 'confirm'), pickManual(issue, balance, 10)]);
    const won = [confirm, pick].filter(ok);
    assert.equal(won.length, 1, `${show(confirm)}\n${show(pick)}`);
    assert.ok(![confirm, pick].some((res) => res.status >= 500), 'bên thua không được 500');
    assert.equal((await availability(product, 1)).availableBase, '0');
  });

  test('A3.2 Xác nhận SO song song với tạo phiếu chuyển kho trên cùng tồn: không bán vượt', async () => {
    const stock = await shelfStock(10);
    const order = await createOrder([lineOf(stock.product, 10)]);
    const createDispatch = await approvedTransfer(stock, 10);
    const [confirm, dispatch] = await Promise.all([action(order, 'confirm'), createDispatch()]);
    const won = [confirm, dispatch].filter(ok);
    assert.equal(won.length, 1, `${show(confirm)}\n${show(dispatch)}`);
    assert.ok(![confirm, dispatch].some((res) => res.status >= 500), 'bên thua không được 500');
    assert.equal((await availability(stock.product, 1)).availableBase, '0');
  });

  test('T1 Công thức: kệ + tập kết − Đang giữ + PO đang mở; loại RECEIVING, QUARANTINE, PO Nháp, SO Nháp', async () => {
    const { product, lot } = await shelfStock(50);
    await seedStock(lot, await staging(), 20);
    await seedStock(lot, await newLocation(fx.warehouse, { locationType: 'RECEIVING', isPickable: false }), 5);
    await seedStock(lot, await newLocation(fx.warehouse, { locationType: 'QUARANTINE', isPickable: false }), 5);
    await openPo(product, 100);
    await openPo(product, 7, 'DRAFT');
    const soB = await createOrder([lineOf(product, 30)]);
    await confirmOrder(soB);
    await createOrder([lineOf(product, 40)]);

    const row = await availability(product, 171);
    assert.deepEqual(
      [row.onHandBase, row.otherUseBase, row.committedBase, row.incomingBase, row.availableBase, row.shortageBase],
      ['70', '0', '30', '100', '140', '31'],
    );
    assert.equal((await availability(product, 140)).shortageBase, '0');
    assert.equal((await availability(product, 141)).shortageBase, '1');
    const excluded = await availability(product, 170, { excludeOrderId: String(soB._id) });
    assert.deepEqual([excluded.committedBase, excluded.availableBase, excluded.shortageBase], ['0', '170', '0']);
  });

  test('T2 Lưu và sửa nháp thiếu hàng được (G3); xác nhận thiếu → 409 không tạo khóa', async () => {
    const { product } = await shelfStock(10);
    let order = await createOrder([lineOf(product, 15)]);
    order = await load(order._id);
    expectStatus(await post(`/sales-orders/${enc(order._id)}/update`, {
      idempotencyKey: key(), expectedVersion: order.version, customerName: order.header.customerName, customerPhone: order.header.customerPhone,
      deliveryAddress: order.header.deliveryAddressSnapshot, neededOn: saigonDateOnly(order.header.neededOn),
      lines: [{ id: String(order.items[0]._id), ...lineOf(product, 20) }],
    }));
    const res = await action(order, 'confirm');
    assert.equal(res.status, 409, show(res));
    assert.equal(res.body.code, 'ERR-SO-409-001');
    assert.equal(res.body.details.lines[0].shortageBase, '10');
    assert.equal(await soHolds(order).countDocuments(), 0);
  });

  test('T3 Xác nhận không khóa ô; đưa về nháp và hủy trả lại khả dụng', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 6)]);
    await confirmOrder(order);
    assert.equal(await soHolds(order).countDocuments(), 0);
    assert.equal(await m.StockReservation.countDocuments({ balanceId: balance._id }), 0, 'ô kệ không bị khóa');
    assert.equal((await availability(product, 1)).availableBase, '4');

    expectStatus(await action(order, 'reopen'));
    assert.equal((await availability(product, 1)).availableBase, '10');
    await confirmOrder(order);
    expectStatus(await action(order, 'cancel', { reason: 'Khách hủy' }));
    assert.equal((await availability(product, 1)).availableBase, '10');
  });

  test('T5 Chốt thiếu PO sau khi SO đã xác nhận: cho làm, khả dụng âm, SO hiện thiếu, người tạo nhận thông báo, đưa về nháp được', async () => {
    const product = await newProduct();
    let po = await openPo(product, 10);
    const order = await createOrder([lineOf(product, 10)]);
    await confirmOrder(order);

    expectOk(await api('POST', `/purchase-orders/${enc(po._id)}/close-remainder`, poCmd(po, {
      reason: 'NCC hết hàng', lines: [{ poLineId: String(po.items[0]._id), qty: '10', unit: 'PIECE' }],
    }), fx.accountant));
    po = await m.PurchaseOrder.findById(po._id).orFail();
    assert.equal(po.workflowStatus, 'CLOSED');
    assert.equal((await availability(product, 1)).availableBase, '-10');

    const detail = expectStatus(await api('GET', `/sales-orders/${enc(order._id)}`, undefined, fx.sales));
    assert.deepEqual([detail.lineProgress[0].availableQtyBase, detail.lineProgress[0].shortageQtyBase], ['0', '10']);
    assert.ok(await m.Notification.exists({ recipientId: fx.sales._id, sourceType: 'sales_orders', sourceId: order._id }),
      'người tạo SO phải nhận thông báo thiếu nguồn (G8)');

    expectStatus(await action(order, 'reopen'));
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');
  });

  test('T5.2 Hủy PO và thu hồi PO về nháp ghi thông báo thiếu nguồn một lần trong ngày', async () => {
    const product = await newProduct();
    const first = await openPo(product, 10);
    const second = await openPo(product, 5);
    const order = await createOrder([lineOf(product, 15)]);
    await confirmOrder(order);

    expectOk(await post(`/purchase-orders/${enc(second._id)}/cancel`, poCmd(second, { reason: 'Hủy mua' }), fx.accountant));
    assert.equal((await availability(product)).availableBase, '-5');
    expectOk(await post(`/purchase-orders/${enc(first._id)}/return-to-draft`, poCmd(first, { reason: 'Thu hồi' }), fx.accountant));
    assert.equal((await availability(product)).availableBase, '-15');
    assert.equal(await m.Notification.countDocuments({ recipientId: fx.sales._id, sourceType: 'sales_orders', sourceId: order._id }), 1);
  });

  test('T7 Xuất khác / SALE độc lập: lệnh soạn làm khả dụng âm → 409, đúng bằng khả dụng thì qua', async () => {
    const { product, balance } = await shelfStock(10);
    await confirmOrder(await createOrder([lineOf(product, 6)]));

    const other = await manualIssue(product, 5);
    expectStatus(await pickManual(other, balance, 5), 409);
    assert.equal(await m.StockReservation.countDocuments({ 'demandRef.documentId': other._id }), 0);
    const sale = await manualIssue(product, 5, 'SALE');
    expectStatus(await pickManual(sale, balance, 5), 409);

    const fits = await manualIssue(product, 4);
    const picked = expectOk(await pickManual(fits, balance, 4));
    assert.equal((await availability(product, 1)).availableBase, '0');
    const task = await m.TransferOrder.findById(picked.id).orFail();
    expectOk(await post(`/picking-tasks/${enc(task._id)}/confirm`, commandBody(task, {
      lines: [{ lineId: String(task.items[0]._id), qtyBase: '4' }],
    }), fx.worker));
    assert.equal((await availability(product, 1)).availableBase, '0');
    expectOk(await issueAction(fits._id, 'post', { recipientName: 'Người nhận' }));
    assert.equal((await availability(product, 1)).availableBase, '0');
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
    await confirmOrder(await createOrder([lineOf(incomingOnly, 30)]));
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
    const progress = async (order) => expectStatus(await api('GET', `/sales-orders/${enc(order._id)}`, undefined, fx.sales)).lineProgress[0];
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

  test('T10 Script nhả khóa SO cũ không có executionRef; khả dụng không đổi', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    // Dựng SO đã xác nhận theo cách cũ: trạng thái CONFIRMED kèm khóa ô không gắn phiếu.
    await m.SalesOrder.collection.updateOne({ _id: order._id }, { $set: { workflowStatus: 'CONFIRMED', confirmedAt: new Date(), confirmedBy: fx.sales._id } });
    await m.StockReservation.create({
      demandRef: { documentType: 'sales_orders', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });
    const before = await availability(product, 1);
    assert.equal(before.availableBase, '0');

    const { releaseLegacySoHolds } = await import('../scripts/release-legacy-so-holds.mjs');
    await releaseLegacySoHolds();
    assert.equal(openQty(await soHolds(order)), 0);
    const after = await availability(product, 1);
    assert.equal(after.availableBase, before.availableBase);
    assert.equal(after.maxSingleLotBase, '10', 'nhả khóa cũ làm lượng tự do theo lô tăng');
  });

  test('T10.2 Script tạo lại khóa đúng dòng cho phiếu nháp cũ và có thể chạy lại', async () => {
    const { product, balance } = await shelfStock(10);
    const order = await createOrder([lineOf(product, 10)]);
    await confirmOrder(order);
    const issue = await issueDoc(expectStatus(await directIssue(order, 6), 201).id);
    await m.StockReservation.deleteMany({ 'executionRef.documentId': issue._id });
    await m.StockReservation.create({
      demandRef: { documentType: 'sales_orders', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });

    const { releaseLegacySoHolds } = await import('../scripts/release-legacy-so-holds.mjs');
    const preview = await releaseLegacySoHolds({ apply: false });
    assert.equal(preview.backfilledIssues, 1);
    assert.equal(openQty(await issueHolds(issue._id)), 0);
    const report = await releaseLegacySoHolds();
    assert.deepEqual([report.releasedHolds, report.backfilledIssues, report.blockedOrders.length], [1, 1, 0]);
    const holds = await issueHolds(issue._id);
    assert.equal(openQty(holds), 6);
    assert.equal(String(holds[0].executionRef.itemId), String(issue.items[0]._id));
    assert.equal((await releaseLegacySoHolds()).processedOrders, 0);
    assert.equal((await availability(product, 1)).availableBase, '0');
    expectOk(await issueAction(issue._id, 'post', { recipientName: 'Người nhận' }));
  });

  test('T11 Chuyển kho làm khả dụng âm → 409; đúng bằng khả dụng thì tạo được', async () => {
    const stock = await shelfStock(10);
    await confirmOrder(await createOrder([lineOf(stock.product, 8)]));
    expectStatus(await (await approvedTransfer(stock, 3))(), 409);
    const destination = await createFixture();
    await newLocation(destination.warehouse);
    let dispatch = await m.TransferDispatch.findById(expectOk(await (await approvedTransfer(stock, 3, destination, 2))()).id).orFail();
    assert.equal((await availability(stock.product, 1)).availableBase, '0');
    const edit = (qtyBase) => api('PUT', `/warehouse-transfers/dispatches/${enc(dispatch._id)}`, commandBody(dispatch, {
      lines: [{ lineId: String(dispatch.items[0]._id), qtyBase }],
    }), fx.worker);
    expectStatus(await edit('3'), 409);
    expectOk(await edit('2'));
    dispatch = await m.TransferDispatch.findById(dispatch._id).orFail();
    const pick = expectOk(await post(`/warehouse-transfers/documents/${enc(dispatch._id)}/internal-requirements`,
      commandBody(dispatch), fx.worker));
    assert.equal((await availability(stock.product, 1)).availableBase, '0');
    expectOk(await post(`/warehouse-transfers/tasks/${enc(pick.id)}/confirm`,
      commandBody(pick, { recipientName: 'Người nhận' }), fx.worker));
    assert.equal((await availability(stock.product, 1)).availableBase, '0');
    dispatch = await m.TransferDispatch.findById(dispatch._id).orFail();
    expectOk(await post(`/warehouse-transfers/dispatches/${enc(dispatch._id)}/receipts`, commandBody(dispatch, {
      lines: [{ dispatchLineId: String(dispatch.items[0]._id), locationId: String(destination.locations[0]._id),
        qtyBase: '2', qualityCode: 'GOOD' }],
    }), destination.worker));
    assert.equal((await availability(stock.product, 1)).availableBase, '2');
  });

  test('T11.4 Đổi ô soạn chỉ kiểm phần tăng ròng trong tập tồn bán được', async () => {
    const shelf = await shelfStock(10);
    const reserveBin = await newLocation(fx.warehouse, { isPickable: false });
    const reserveBalance = await seedStock(shelf.lot, reserveBin, 10);
    const order = await createOrder([lineOf(shelf.product, 8)]);
    await confirmOrder(order);
    const destination = await createFixture();
    await newLocation(destination.warehouse);
    const dispatch = await m.TransferDispatch.findById(expectOk(
      await (await approvedTransfer({ ...shelf, balance: reserveBalance }, 4, destination))()).id).orFail();
    const pick = expectOk(await post(`/warehouse-transfers/documents/${enc(dispatch._id)}/internal-requirements`,
      commandBody(dispatch), fx.worker));
    const reallocate = (qtyBase, extra = {}) => post(`/warehouse-transfers/tasks/${enc(pick.id)}/confirm`, commandBody(pick, {
      recipientName: 'Người nhận',
      allocations: [{ requestLineId: String(dispatch.items[0].details.requestLineId), sourceBalanceId: String(shelf.balance._id), qtyBase }],
      ...extra,
    }), fx.worker);
    expectStatus(await reallocate('4'), 409);
    expectOk(await reallocate('2', { shortReason: 'Kho lấy một phần trước' }));
    assert.equal((await availability(shelf.product)).availableBase, '0');
  });
});
