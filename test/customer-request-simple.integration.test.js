// Phase 1 — Yêu cầu khách hàng (CRQ) nháp: tạo / sửa nháp / tìm sản phẩm / danh sách.
// Viết từ PLAN_ban_hang_2026-12-08.md (bản 11, Phase 1: T1-01..T1-14; S12, S13, S19, S20, K1, K3, K4, K7–K10, G2–G7),
// không viết từ code service. Black-box qua HTTP API; model chỉ dùng để dựng dữ liệu đầu vào và đọc kết quả đã lưu.
// Phase 2 — khả dụng, xác nhận, nhả giữ, hủy và đọc đơn.
// Phase 3 (bản 12) — luồng cũ không nhận CRQ mới: T3-01..05.
// Phase 3b (bản 13) — tách tồn bán được / tìm SP ra shared/utils: T3b-02, T3b-04..06 đặc tả hành vi hiện tại,
// phải xanh cả trước và sau khi tách (không có test cũ nào phủ các đường này).
// Run: RUN_NATIVE_API_TESTS=1 node --test test/customer-request-simple.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';
import { remainingReservation } from '../src/shared/utils/stock.js';
import { productAvailability } from '../src/shared/utils/product-availability.js';
import { availableStock, availableStocks } from '../src/modules/replenishments/replenishment.evaluation.js';
import { processNotificationEvent } from '../src/modules/notifications/worker.js';
import {
  enabled, key, openDatabase, closeDatabase, createFixture, createLot, startApi, rows,
  createPurchaseOrder, createDraft, receive, stockAt,
} from './helpers/phase4-fixture.js';

const DAY = 86_400_000;
const today = () => saigonDateOnly();
const daysAgo = (n) => saigonDateOnly(new Date(Date.now() - n * DAY));
const vnMidnight = (day) => new Date(`${day}T00:00:00+07:00`);
const enc = (id) => encodeURIComponent(String(id));
const data = (res) => res.body?.data;
const show = (res) => `${res.status} ${JSON.stringify(res.body)}`;
const fieldPaths = (res) => (res.body?.fieldErrors ?? []).map((error) => error.path);
const decimal = (value) => Number(String(value));
const ids = (res) => rows(res.body).map((row) => String(row._id ?? row.id));

const lineOf = (product, enteredUnit = 'Viên', enteredQty = '10', fields = {}) => ({
  productId: String(product._id), enteredUnit, enteredQty, ...fields,
});
const orderBody = (lines, fields = {}) => ({
  idempotencyKey: key(), customerName: 'Khách thử', customerPhone: '0900000000',
  deliveryAddress: '1 Lê Lợi, Quận 1', neededOn: today(), note: 'Ghi chú thử', lines, ...fields,
});
const without = (body, field) => {
  const copy = { ...body };
  delete copy[field];
  return copy;
};
/** Lines of a saved CRQ in update form: every line keeps its id (G3). */
const savedLines = (order) => order.items.map((item) => ({
  id: String(item._id), productId: String(item.productId), enteredUnit: item.enteredUnit, enteredQty: String(item.enteredQty),
}));
/** Full-replace update body (mục 5.2): flat header like RR, current version, fresh key. */
const updateBody = (order, fields = {}) => ({
  idempotencyKey: key(), expectedVersion: order.version,
  customerName: order.header.customerName, customerPhone: order.header.customerPhone,
  deliveryAddress: order.header.deliveryAddressSnapshot, neededOn: saigonDateOnly(order.header.neededOn),
  lines: savedLines(order), ...fields,
});
const load = (id) => m.CustomerRequest.findById(id).orFail();

describe('Phase 1–3 — Yêu cầu khách hàng SIMPLE (PLAN_ban_hang_2026-12-08 bản 12)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;
  let salesB;
  let salesElsewhere;
  let salesNoWarehouse;
  let pieceOnly;
  let looseProduct;

  const create = (body, actor = fx.sales) => api('POST', '/customer-requests', body, actor);
  const update = (order, body, actor = fx.sales) => api('POST', `/customer-requests/${enc(order._id)}/update`, body, actor);
  const createOrder = async (lines, fields = {}, actor = fx.sales) => {
    const res = await create(orderBody(lines, fields), actor);
    assert.equal(res.status, 201, show(res));
    return load(data(res).id);
  };
  const post = (url, body, actor = fx.sales) => api('POST', url, body, actor);
  const available = (lines, actor) => post('/customer-requests/availability', { lines }, actor);
  const commandBody = (order, fields = {}) => ({ idempotencyKey: key(), expectedVersion: order.version, ...fields });
  const action = (order, name, body = commandBody(order), actor) => post(`/customer-requests/${enc(order._id)}/${name}`, body, actor);
  const approve = (order, body = commandBody(order), actor = fx.owner) => action(order, 'approve', body, actor);
  const confirmEdited = async (order) => {
    const submitted = expectStatus(await action(order, 'confirm'));
    assert.equal(submitted.workflowStatus, 'PENDING_APPROVAL');
    assert.equal(expectStatus(await approve(order, commandBody(submitted))).workflowStatus, 'CONFIRMED');
  };
  const getOrder = (order, actor = fx.sales) => api('GET', `/customer-requests/${enc(order._id)}`, undefined, actor);
  const reservations = order => m.StockReservation.find({ 'demandRef.documentId': order._id });
  const openQty = rows => rows.reduce((total, row) => total + decimal(remainingReservation(row)), 0);
  const expectStatus = (res, status = 200) => { assert.equal(res.status, status, show(res)); return data(res); };

  // Process just this scenario's business events with the application's worker.
  async function deliverNotices(cutoff) {
    for (let i = 0; i < 25; i += 1) {
      if (!await processNotificationEvent(cutoff)) return;
    }
    assert.fail('Còn sự kiện thông báo chưa xử lý sau một lượt worker');
  }
  async function expectNotice(actor, document, path, version, pattern, reason) {
    const rows = await m.Notification.find({
      sourceId: document._id, recipientId: actor._id, sourceVersion: version,
    }).lean();
    assert.equal(rows.length, 1, `${document.documentNo} v${version}: ${actor.username}`);
    const bell = expectStatus(await api('GET', '/notifications?view=operational&unread=true&limit=50', undefined, actor));
    const notice = bell.items.find(row => row.id === String(rows[0]._id));
    assert.ok(notice, 'Thông báo nằm trong danh sách chưa đọc trên chuông');
    assert.equal(notice.href, `${path}/${enc(document._id)}`);
    assert.ok(notice.message.includes(document.documentNo), notice.message);
    assert.match(notice.title + ' ' + notice.message, pattern);
    if (reason) assert.ok(notice.message.includes(reason), notice.message);
    return rows[0];
  }

  function newLocation(warehouse = fx.warehouse, fields = {}) {
    return m.WarehouseLocation.create({
      warehouseId: warehouse._id, code: `T2-${key().slice(-8)}`, locationType: 'STORAGE', isPickable: true,
      usableLengthMm: '4000', usableWidthMm: '4000', ...fields,
    });
  }

  // Other Phase 2 cases seed storage directly. T2-09a posts receipt and putaway through HTTP.
  async function seedStock(lot, location, quantityBase, fields = {}) {
    const point = await m.StockHoldingPoint.findOneAndUpdate({ locationId: location._id }, {
      $setOnInsert: { type: 'LOCATION' },
    }, { returnDocument: 'after', upsert: true });
    return m.InventoryBalance.create({
      holdingPointId: point._id, batchId: lot._id, quantityBase: String(quantityBase),
      ownerType: 'STORE', qualityStatus: 'GOOD', version: 1, ...fields,
    });
  }

  async function stockFixture(quantity, productFields = {}) {
    const product = await newProduct(productFields);
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const bin = await newLocation();
    const balance = await seedStock(lot, bin, quantity);
    return { product, lot, bin, balance };
  }

  async function recordEntry(to, occurredAt, from, entrySource = 'goods_receipts') {
    const quantity = String(to.quantityBase);
    const id = new mongoose.Types.ObjectId();
    const sourceId = new mongoose.Types.ObjectId();
    return m.StockTransaction.create({
      _id: id, sourceType: from ? 'transfer_orders' : entrySource, sourceId,
      operation: from ? 'TEST_MOVE' : 'TEST_RECEIVE', eventKey: key(), requestKey: key(),
      requestHash: 'a'.repeat(64), performedBy: fx.owner._id, occurredAt, recordedAt: occurredAt,
      movements: [{ transactionId: id, lineNo: 1, sourceLineId: sourceId,
        toBalanceId: to._id, quantityBase: quantity, toBefore: '0', toAfter: quantity,
        ...(from && { fromBalanceId: from._id, fromBefore: quantity, fromAfter: '0' }),
      }],
    });
  }

  async function newProduct(fields = {}) {
    return m.Product.create({
      sku: `SKU-${key()}`, name: 'Gạch bán thử', manufacturerCode: 'TEST', categoryId: fx.product.categoryId, color: 'Grey',
      baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', unitWeightKg: '1', ...fields,
    });
  }
  async function newUser(roleId, warehouseIds = []) {
    const created = await m.User.create({
      username: `crq-${key()}`, fullName: 'CRQ test', passwordHash: 'test-only-unused', roleId, warehouseIds,
    });
    return m.User.findById(created._id).populate('roleId');
  }
  async function withResidualFlow(order) {
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $set: { 'header.flow': 'SIMPLE' } });
    return load(order._id);
  }

  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    // fx.product: base PIECE, BOX = 10 PIECE through its verified lot.
    fx = await createFixture({ piecesPerCarton: 10 });
    salesB = await newUser(fx.sales.roleId._id, [fx.warehouse._id]);
    salesElsewhere = (await createFixture()).sales;
    salesNoWarehouse = await newUser(fx.sales.roleId._id, []);
    pieceOnly = await newProduct({ name: 'Gạch không thùng' });
    looseProduct = await newProduct({ name: 'Keo lẻ', wholeBaseUnits: false });
  });
  after(async () => {
    try {
      await stopApi?.();
    } finally {
      await closeDatabase();
    }
  });

  test('T2-09a Nhập vào tập kết → xác nhận ngay → nhân viên khác cùng kho cất lên kệ → đưa về nháp', async () => {
    const receiptFx = await createFixture();
    const po = await createPurchaseOrder(receiptFx);
    const inspection = await createDraft(api, receiptFx, po);
    const receipt = expectStatus(await receive(api, inspection, receiptFx.worker));
    const receiptId = receipt.resultRefs.find(row => row.documentType === 'goods_receipts').documentId;
    const gr = await m.PurchaseReceipt.findById(receiptId).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': gr._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    assert.equal(String(task.createdBy), String(receiptFx.worker._id));
    assert.equal(task.header.assignedTo, undefined);
    const colleague = await newUser(receiptFx.worker.roleId._id, [receiptFx.warehouse._id]);
    const openPath = `/putaway/documents/${enc(gr._id)}/internal-requirements`;
    const taskPath = `/putaway/tasks/${enc(task._id)}`;
    assert.equal(expectStatus(await post(openPath, commandBody(gr), colleague)).id, String(task._id));
    const listPath = '/putaway/tasks?status=OPEN&q=' + enc(gr.documentNo);
    const queue = expectStatus(await api('GET', listPath, undefined, colleague));
    assert.ok(queue.items.some(row => row.id === String(task._id)));
    expectStatus(await api('GET', taskPath, undefined, colleague));
    const bin = await newLocation(receiptFx.warehouse);
    const lines = [lineOf(receiptFx.product, 'Hộp', '2')];
    const order = await createOrder(lines);

    assert.equal((await stockAt(receiptFx.locations[0], receiptFx.lot)).quantity, 20);
    // 19/12/2026 (user decision): hàng ở ô tập kết bán được ngay, không chờ cất lên kệ.
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
    const confirmed = expectStatus(await action(order, 'confirm'));
    assert.equal(confirmed.workflowStatus, 'CONFIRMED');
    assert.equal(await reservations(order).countDocuments(), 0);

    expectStatus(await post(`${taskPath}/confirm`, commandBody(task, {
      destinations: [{ receiptLineId: String(gr.items[0]._id), locationId: String(bin._id) }],
    }), colleague));
    const completed = await m.TransferOrder.findById(task._id).orFail();
    assert.equal(String(completed.header.confirmedBy), String(colleague._id));
    assert.equal((await stockAt(bin, receiptFx.lot)).quantity, 20);
    assert.deepEqual(expectStatus(await available(lines)).map(row => [row.onHandBase, row.incomingBase, row.availableBase]), [['20', '20', '0']]);

    const reopened = expectStatus(await action(await load(order._id), 'reopen'));
    assert.equal(reopened.workflowStatus, 'DRAFT');
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
  });

  test('T2-09d Lệnh cất dùng chung theo kho, kể cả khi đã có người nhận trên dữ liệu trước đây', async () => {
    const site = await createFixture();
    const po = await createPurchaseOrder(site);
    const check = await createDraft(api, site, po);
    const posted = expectStatus(await receive(api, check, site.worker));
    const receiptId = posted.resultRefs.find(row => row.documentType === 'goods_receipts').documentId;
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receiptId }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
    const source = await m.GoodsReceipt.findById(receiptId).orFail();
    await m.TransferOrder.updateOne({ _id: task._id }, { $set: { 'header.assignedTo': site.worker._id } });
    const second = await newUser(site.worker.roleId._id, [site.warehouse._id]);
    const taskPath = '/putaway/tasks/' + enc(task._id);
    const bin = await newLocation(site.warehouse);
    const target = { receiptLineId: String(source.items[0]._id), locationId: String(bin._id) };
    const move = (doc, actor) => post(taskPath + '/confirm', commandBody(doc, { destinations: [{ ...target, qtyBase: '10' }] }), actor);
    for (const outsider of [fx.worker, site.sales]) {
      expectStatus(await api('GET', taskPath, undefined, outsider), 403);
      expectStatus(await post('/putaway/documents/' + enc(receiptId) + '/internal-requirements', commandBody(source), outsider), 403);
      expectStatus(await move(task, outsider), 403);
    }
    expectStatus(await move(task, site.worker));
    const partial = await m.TransferOrder.findById(task._id).orFail();
    assert.equal(partial.workflowStatus, 'PARTIAL');
    expectStatus(await move(task, second), 409);
    expectStatus(await move(partial, second));
    const done = await m.TransferOrder.findById(task._id).orFail();
    assert.equal(done.workflowStatus, 'CONFIRMED');
    assert.equal(String(done.header.confirmedBy), String(second._id));
    assert.equal((await stockAt(bin, site.lot)).quantity, 20);
  });

  async function purchaseForMove() {
    const site = await createFixture();
    const check = await createDraft(api, site, await createPurchaseOrder(site));
    const receipt = expectStatus(await receive(api, check, site.worker));
    const id = receipt.resultRefs.find(row => row.documentType === 'goods_receipts').documentId;
    const source = await m.GoodsReceipt.findById(id).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': id }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id }).orFail();
    const taskPath = '/putaway/tasks/' + enc(task._id);
    const destinations = bin => [{ receiptLineId: String(source.items[0]._id), locationId: String(bin._id), qtyBase: '20' }];
    return { site, task, taskPath, destinations, check, source };
  }

  const activeSpace = doc => doc.destinationReservations.filter(row => row.status === 'ACTIVE')
    .map(row => [row.locationId, Number(row.reservedQtyBase) - Number(row.consumedQtyBase)]);

  async function receivedRelocation() {
    const { site, task, taskPath, destinations, check, source: receipt } = await purchaseForMove();
    const { worker, warehouse, lot } = site;
    const source = await newLocation(warehouse), first = await newLocation(warehouse), second = await newLocation(warehouse);
    expectStatus(await post(taskPath + '/confirm', commandBody(task, { destinations: destinations(source) }), worker));
    const point = await m.StockHoldingPoint.findOne({ locationId: source._id }).orFail();
    const balance = await m.InventoryBalance.findOne({ holdingPointId: point._id, batchId: lot._id }).orFail();
    const order = expectStatus(await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(warehouse._id), reason: 'Dồn hàng',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version, packagingState: 'SEALED',
        toLocationId: String(first._id), enteredQty: '20', enteredUnit: 'Viên' }],
    }, worker), 201);
    const path = '/location-movements/' + enc(order.id);
    const detail = async () => expectStatus(await api('GET', path, undefined, worker));
    const lineId = String((await detail()).items[0]._id);
    const move = body => post(path + '/confirm', body, worker);
    const quantities = async () => Promise.all([source, first, second].map(async bin => (await stockAt(bin, lot)).quantity));
    return { site, order, source, first, second, balance, path, detail, lineId, move, quantities, check, receipt };
  }

  test('BF03 Tách một dòng cất từ nhập mua sang hai ô trong một lần xác nhận', async () => {
    const { order, first, second, lineId, move, quantities, detail, path, site } = await receivedRelocation();
    const planned = await detail();
    assert.deepEqual(activeSpace(planned), [[String(first._id), 20]]);
    assert.equal(planned.destinationReservations[0].lineId, lineId);
    const body = commandBody(order, { lines: [
      { lineId, actualQtyBase: '10' },
      { lineId, actualQtyBase: '10', toLocationId: String(second._id) },
    ] });
    const result = expectStatus(await move(body));
    assert.equal(result.workflowStatus, 'CONFIRMED');
    assert.equal(result.version, order.version + 1);
    assert.equal(expectStatus(await move(body)).replayed, true);
    assert.deepEqual(await quantities(), [0, 10, 10]);
    const holds = await m.StockReservation.find({ 'demandRef.documentId': order.id });
    assert.equal(holds.length, 1);
    assert.equal(String(holds[0].consumedQty), '20');
    assert.equal(openQty(holds), 0);
    const saved = await detail();
    assert.deepEqual(activeSpace(saved), []);
    assert.equal(saved.items.length, 1);
    assert.equal(saved.transactions.length, 1);
    assert.deepEqual(saved.transactions[0].movements.map(r => [r.sourceLineId, r.toLocation.code, r.quantityBase]),
      [[lineId, first.code, '10'], [lineId, second.code, '10']]);
    const { events } = expectStatus(await api('GET', path + '/activity', undefined, site.worker));
    const confirmation = events.find(e => e.action === 'CONFIRM_RELOCATION' && e.after);
    assert.deepEqual(confirmation.lines.map(r => [r.lineId, r.toLocationCode, r.qtyBase]),
      [[lineId, first.code, '10'], [lineId, second.code, '10']]);
    assert.equal(confirmation.after.lines[0].movedQtyBase, '20');
  });

  test('BF03 Nhập mua, cất hai hộp, chuyển từng hộp sang hai ô và giữ đúng lịch sử', async () => {
    const { order, first, second, lineId, move, quantities, detail, path, site: { worker, warehouse }, balance, check, receipt } = await receivedRelocation();
    const partial = expectStatus(await move(commandBody(order, { lines: [{ lineId, actualQtyBase: '10' }] })));
    assert.equal(partial.workflowStatus, 'PARTIAL');
    assert.deepEqual(await quantities(), [10, 10, 0]);
    assert.deepEqual(activeSpace(await detail()), [[String(first._id), 10]]);
    const options = expectStatus(await api('GET', '/location-movements/options?warehouseId=' + warehouse._id, undefined, worker));
    assert.equal(options.balances.find(row => row.id === String(balance._id)).committedQtyBase, '10');
    assert.equal(openQty(await m.StockReservation.find({ 'demandRef.documentId': order.id })), 10);
    const finish = commandBody(partial, { lines: [{ lineId, actualQtyBase: '10', toLocationId: String(second._id) }] });
    assert.equal(expectStatus(await move(finish)).workflowStatus, 'CONFIRMED');
    assert.deepEqual(await quantities(), [0, 10, 10]);
    const saved = await detail();
    assert.equal(saved.items[0].details.toLocationId, String(second._id));
    assert.deepEqual(saved.transactions.flatMap(t => t.movements.map(r => [r.sourceLineId, r.quantityBase, r.toLocation.code])),
      [[lineId, '10', first.code], [lineId, '10', second.code]]);
    const { events } = expectStatus(await api('GET', path + '/activity', undefined, worker));
    assert.deepEqual(events.filter(e => e.action === 'CONFIRM_RELOCATION').map(e => e.after.lines[0].toLocationCode), [second.code, first.code]);
    const inspection = expectStatus(await api('GET', '/goods-inspections/' + enc(check._id) + '/activity', undefined, worker));
    assert.deepEqual(inspection.events.map(e => e.action), ['RECEIVE_GOODS_INSPECTION', 'CREATE_GOODS_INSPECTION']);
    assert.equal(inspection.events[0].actor.id, String(worker._id));
    assert.equal(inspection.events[0].statusBefore, 'DRAFT');
    assert.equal(inspection.events[0].statusAfter, 'CONFIRMED');
    const receiptPath = '/goods-receipts/' + enc(receipt._id) + '/activity';
    const history = expectStatus(await api('GET', receiptPath, undefined, worker));
    assert.equal(history.id, String(receipt._id));
    assert.ok(history.events.some(e => e.actor?.id === String(worker._id)));
    assert.ok(history.events.every(e => !('changes' in e) && !('actorSnapshot' in e)));
    const outsider = await newUser(worker.roleId._id, []);
    assert.equal((await api('GET', receiptPath, undefined, outsider)).status, 403);
  });

  test('UC-152 Tìm biến động theo sản phẩm, lô, vị trí nguồn hoặc đích trước khi phân trang', async () => {
    const { site, order, source, first, second, lineId, move } = await receivedRelocation();
    const { warehouse, worker, lot } = site;
    expectStatus(await move(commandBody(order, { lines: [
      { lineId, actualQtyBase: '10' },
      { lineId, actualQtyBase: '10', toLocationId: String(second._id) },
    ] })));
    const product = await m.Product.findById(lot.productId).orFail();
    const savedOrder = await m.TransferOrder.findById(order.id).select('documentNo').lean().orFail();
    await m.Product.updateOne({ _id: product._id }, { $set: { name: 'Gạch ốp tường' } });
    await m.WarehouseLocation.updateOne({ _id: source._id }, { $set: { name: 'Kệ nguồn' } });
    await m.WarehouseLocation.updateOne({ _id: second._id }, { $set: { name: 'Kệ phía Đông' } });
    const lookup = async (q, extra = {}) => {
      const params = new URLSearchParams({ q, warehouseId: String(warehouse._id), operation: 'RELOCATE', limit: '1', ...extra });
      return expectStatus(await api('GET', '/stock-movements?' + params, undefined, worker));
    };
    for (const term of [product.sku.toLowerCase(), 'gach op tuong', lot.manufacturerLot.toLowerCase(), source.code.toLowerCase()]) {
      const result = await lookup(term);
      assert.equal(result.total, 2, term);
      assert.equal(result.items.length, 1);
      assert.equal(result.items[0].from.location, source.code);
      assert.equal(result.items[0].from.productId, String(product._id));
      assert.equal(result.items[0].from.batchId, String(lot._id));
      assert.equal(result.items[0].from.locationName, 'Kệ nguồn');
      assert.equal(result.items[0].from.locationId, String(source._id));
      assert.equal(result.items[0].source.type, 'transfer_orders');
      assert.equal(result.items[0].source.id, String(order.id));
      assert.equal(result.items[0].source.documentNo, savedOrder.documentNo);
    }
    for (const [term, destination] of [[first.code, first], [second.code.toLowerCase(), second], ['ke phia dong', second]]) {
      const result = await lookup(term);
      assert.equal(result.total, 1, term);
      assert.equal(result.items[0].to.location, destination.code);
      assert.equal(result.items[0].to.locationId, String(destination._id));
      assert.equal(result.items[0].to.productId, String(product._id));
      assert.equal(result.items[0].to.batchId, String(lot._id));
      if (destination === second) assert.equal(result.items[0].to.locationName, 'Kệ phía Đông');
    }
    assert.equal((await lookup('.*')).total, 0);
    assert.equal((await lookup(source.code, { to: '2000-01-01T00:00:00.000Z' })).total, 0);
  });

  test('BF03 Tách dòng từ chối tổng vượt, trùng đích, hộp lẻ và ô không vừa mà không ghi dở', async () => {
    const { site, order, first, second, lineId, move, quantities, detail } = await receivedRelocation();
    const small = await newLocation(site.warehouse, { usableLengthMm: '500', usableWidthMm: '500' });
    const part = (qty, target) => ({ lineId, actualQtyBase: String(qty), ...(target && { toLocationId: String(target._id) }) });
    for (const lines of [
      [part(10), part(20, second)], [part(10), part(10, first)], [part(10, first), part(10, first)],
      [part(5), part(15, second)], [part(10), part(10, small)],
    ]) {
      expectStatus(await move(commandBody(order, { lines })), 400);
      assert.deepEqual(await quantities(), [20, 0, 0]);
    }
    const unchanged = await detail();
    assert.equal(unchanged.version, order.version);
    assert.equal(unchanged.transactions.length, 0);
  });

  test('BF03 Chia lượng hàng rời qua nhiều ô rồi đổi đích cho lượng chưa chuyển', async () => {
    const { balance, bin, lot } = await stockFixture(20);
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '20', volumeUpperBoundMm3: '18000000', createdBy: fx.owner._id,
    }] } });
    const first = await newLocation(), second = await newLocation(), third = await newLocation();
    const order = expectStatus(await post('/location-movements', {
      warehouseId: String(fx.warehouse._id), idempotencyKey: key(), reason: 'Chia ba ô',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
        toLocationId: String(first._id), enteredQty: '20', enteredUnit: 'Viên', packagingState: 'LOOSE' }],
    }, fx.worker), 201);
    const path = '/location-movements/' + enc(order.id);
    const lineId = expectStatus(await api('GET', path, undefined, fx.worker)).items[0]._id;
    const part = (qty, target) => ({ lineId, actualQtyBase: String(qty), toLocationId: String(target._id) });
    const send = (doc, lines) => post(path + '/confirm', commandBody(doc, { lines }), fx.worker);
    const partial = expectStatus(await send(order, [part(8, first), part(7, second)]));
    assert.deepEqual(activeSpace(expectStatus(await api('GET', path, undefined, fx.worker))), [[String(first._id), 5]]);
    assert.equal(partial.workflowStatus, 'PARTIAL');
    assert.equal((await stockAt(bin, lot)).quantity, 5);
    const options = expectStatus(await api('GET', '/location-movements/options?warehouseId=' + fx.warehouse._id, undefined, fx.worker));
    assert.equal(options.balances.find(row => row.id === String(balance._id)).committedQtyBase, '5');
    expectStatus(await send(partial, [part(4, second), part(2, third)]), 400);
    const done = expectStatus(await send(partial, [part(3, second), part(2, third)]));
    assert.equal(done.workflowStatus, 'CONFIRMED');
    assert.deepEqual(await Promise.all([bin, first, second, third].map(async target => (await stockAt(target, lot)).quantity)), [0, 8, 10, 2]);
  });

  test('UC-59 Tìm tồn kho theo mã hàng, tên không dấu, mã lô, mã hoặc tên vị trí trong cùng ô', async () => {
    const { product, lot, bin, balance } = await stockFixture(20, { name: 'Gạch nền Đá Xanh' });
    await m.WarehouseLocation.updateOne({ _id: bin._id }, { $set: { name: 'Kệ mẫu phía Đông' } });
    const lookup = async q => {
      const params = new URLSearchParams({ q, warehouseId: String(fx.warehouse._id), availableOnly: 'true', view: 'summary', limit: '1' });
      return expectStatus(await api('GET', '/inventory?' + params, undefined, fx.sales));
    };
    for (const term of [product.sku.toLowerCase(), 'nen da xanh', lot.manufacturerLot.toLowerCase(), bin.code.toLowerCase(), 'ke mau phia dong']) {
      const result = await lookup(term);
      assert.equal(result.total, 1, term);
      assert.equal(result.items[0].id, String(balance._id), term);
      assert.equal(result.items[0].batchId, String(lot._id));
      assert.equal(result.items[0].locationName, 'Kệ mẫu phía Đông');
      assert.equal(result.items[0].locationId, String(bin._id));
    }
    const filter = new URLSearchParams({ q: 'ke mau phia dong', warehouseId: String(fx.warehouse._id), availableOnly: 'true' });
    const exportUrl = '/inventory/export?' + filter;
    const exported = expectStatus(await api('GET', exportUrl + '&limit=10000', undefined, fx.sales));
    const list = expectStatus(await api('GET', '/inventory?' + filter, undefined, fx.sales));
    assert.equal(exported.limit, 10000);
    assert.equal(exported.total, 1);
    assert.deepEqual(exported.items, list.items);
    assert.equal(exported.items[0].reservedQtyBase, undefined);
    expectStatus(await api('GET', '/inventory?' + filter + '&limit=101', undefined, fx.sales), 400);
    expectStatus(await api('GET', exportUrl + '&limit=10001', undefined, fx.sales), 400);
    const outsider = await newUser(fx.worker.roleId._id, []);
    expectStatus(await api('GET', exportUrl, undefined, outsider), 403);

    const detail = expectStatus(await api('GET', '/inventory/' + balance._id, undefined, fx.worker));
    assert.equal(detail.batchId, String(lot._id));
    assert.equal(detail.locationName, 'Kệ mẫu phía Đông');
    assert.equal((await lookup('.*')).total, 0);
  });

  test('BF03 Chỉ đổi đích cho phần còn lại, giữ đúng lượng khi thử lại và hủy', async () => {
    const { balance, bin, lot, product } = await stockFixture(20);
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '20', volumeUpperBoundMm3: '18000000', createdBy: fx.owner._id,
    }] } });
    const first = await newLocation(), next = await newLocation();
    const tiny = await newLocation(fx.warehouse, { usableLengthMm: '299', usableWidthMm: '299', maxLoadKg: '500' });
    const target = to => ({ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
      toLocationId: String(to._id), enteredUnit: 'Viên', enteredQty: '20', packagingState: 'LOOSE' });
    const plan = to => ({ idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Chuyển hàng rời', lines: [target(to)] });
    const mismatch = await post('/location-movements', plan(tiny), fx.worker);
    expectStatus(mismatch, 400);
    assert.equal(mismatch.body.code, 'DIMENSION_MISMATCH');
    const planned = plan(first);
    planned.lines[0].enteredQty = '12';
    const created = expectStatus(await post('/location-movements', planned, fx.worker), 201);
    const holds = () => m.StockReservation.find({ 'demandRef.documentId': created.id });
    const inventory = async () => {
      const url = `/inventory?warehouseId=${fx.warehouse._id}&locationId=${bin._id}`;
      return expectStatus(await api('GET', url, undefined, fx.owner)).items.find(row => row.id === String(balance._id));
    };
    assert.equal(openQty(await holds()), 12);
    const source = await inventory();
    assert.deepEqual([source.physicalQtyBase, source.reservedQtyBase, source.pendingQtyBase, source.availableQtyBase], ['20', '12', '0', '8']);
    const stockList = await api('GET', `/inventory?view=summary&availableOnly=true&locationId=${bin._id}`, undefined, fx.sales);
    const summary = expectStatus(stockList).items.find(row => row.id === String(balance._id));
    assert.deepEqual([summary.productId, summary.location, summary.physicalQtyBase, summary.availableQtyBase],
      [String(product._id), bin.code, '20', '8']);
    assert.equal(summary.quality, undefined);
    assert.equal(summary.ownerType, undefined);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].availableBase, '8');
    expectStatus(await post('/location-movements', plan(next), fx.worker), 400);
    const order = expectStatus(await api('PATCH', '/location-movements/' + enc(created.id),
      commandBody(created, { reason: 'Chuyển đủ 20 viên', lines: [target(first)] }), fx.worker));
    assert.equal(openQty(await holds()), 20);
    assert.equal((await holds()).some(row => String(row.releasedQty) === '12'), true);
    const path = '/location-movements/' + enc(order.id);
    const detail = async () => expectStatus(await api('GET', path, undefined, fx.worker));
    const lineId = String((await detail()).items[0]._id);
    const confirm = (body, actor = fx.worker) => post(path + '/confirm', body, actor);
    const trip = (doc, qty, to) => commandBody(doc, { lines: [{ lineId, actualQtyBase: String(qty), ...(to && { toLocationId: String(to._id) }) }] });
    const invalidEdit = await api('PATCH', path, commandBody(order, { reason: 'Đổi ô', lines: [target(tiny)] }), fx.worker);
    assert.equal(invalidEdit.body.code, 'DIMENSION_MISMATCH', show(invalidEdit));
    assert.equal(openQty(await holds()), 20);
    expectStatus(await confirm(trip(order, 1, next)), 400);
    const partial = expectStatus(await confirm(trip(order, 15)));
    const foreign = await newLocation((await createFixture()).warehouse);
    for (const dest of [bin, foreign, await newLocation(fx.warehouse, { isActive: false })]) {
      expectStatus(await confirm(trip(partial, 5, dest)), 400);
    }
    const other = await newUser(fx.worker.roleId._id, [fx.warehouse._id]);
    const outsider = await newUser(fx.worker.roleId._id, [foreign.warehouseId]);
    expectStatus(await confirm(trip(partial, 5, next), outsider), 403);
    expectStatus(await post(path + '/cancel', commandBody(partial, { reason: 'Dừng chuyển' }), other), 403);
    expectStatus(await confirm(trip(order, 5, next)), 409);
    expectStatus(await confirm(trip(partial, 6, next)), 400);
    const oversized = await confirm(trip(partial, 5, tiny));
    assert.equal(oversized.body.code, 'DIMENSION_MISMATCH', show(oversized));
    const unchanged = await detail();
    assert.equal(unchanged.version, partial.version);
    assert.equal(unchanged.items[0].details.toLocationId, String(first._id));
    assert.deepEqual(activeSpace(unchanged), [[String(first._id), 5]]);
    assert.equal(unchanged.destinationReservations[0].closeReason, 'REPLANNED');
    assert.equal(unchanged.transactions.length, 1);
    assert.equal((await stockAt(bin, lot)).quantity, 5);
    assert.equal(openQty(await holds()), 5);
    const second = trip(partial, 2, next);
    const moved = expectStatus(await confirm(second, other));
    assert.equal(expectStatus(await confirm(second, other)).replayed, true);
    assert.equal(openQty(await holds()), 3);
    assert.deepEqual(activeSpace(await detail()), [[String(next._id), 3]]);
    expectStatus(await confirm(second), 409);
    assert.equal(moved.workflowStatus, 'PARTIAL');
    const third = expectStatus(await confirm(trip(moved, 1)));
    expectStatus(await post(path + '/cancel', commandBody(third, { reason: 'Dừng chuyển' }), fx.worker));
    assert.equal((await detail()).workflowStatus, 'CANCELLED');
    assert.deepEqual(activeSpace(await detail()), []);
    assert.equal((await detail()).destinationReservations.at(-1).closeReason, 'CANCELLED');
    assert.equal((await stockAt(first, lot)).quantity, 15);
    assert.equal((await stockAt(next, lot)).quantity, 3);
    assert.equal((await stockAt(bin, lot)).quantity, 2);
    assert.equal(openQty(await holds()), 0);
    assert.equal((await inventory()).availableQtyBase, '2');
    assert.equal(expectStatus(await available([lineOf(product)]))[0].availableBase, '20');
  });

  test('BF03 Kiểm tra lại kích thước khi xác nhận và cho xoay vừa khít ô', async () => {
    const { balance, bin, lot } = await stockFixture(1, { lengthMm: '1200', widthMm: '900', heightMm: '10' });
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '1', volumeUpperBoundMm3: '10800000', createdBy: fx.owner._id,
    }] } });
    const to = await newLocation(fx.warehouse, { usableLengthMm: '900', usableWidthMm: '10', maxLoadKg: '1000' });
    const order = expectStatus(await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Đổi kích thước ô',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
        toLocationId: String(to._id), enteredUnit: 'Viên', enteredQty: '1', packagingState: 'LOOSE' }],
    }, fx.worker), 201);
    const lineId = String((await m.TransferOrder.findById(order.id)).items[0]._id);
    const confirm = () => post('/location-movements/' + enc(order.id) + '/confirm', commandBody(order,
      { lines: [{ lineId, actualQtyBase: '1' }] }), fx.worker);
    const resize = length => m.WarehouseLocation.updateOne({ _id: to._id }, { $set: { usableLengthMm: length } });
    await resize('899');
    const refused = await confirm();
    assert.equal(refused.body.code, 'DIMENSION_MISMATCH', show(refused));
    assert.equal((await stockAt(bin, lot)).quantity, 1);
    await resize('900');
    assert.equal(expectStatus(await confirm()).workflowStatus, 'CONFIRMED');
    assert.equal((await stockAt(to, lot)).quantity, 1);
  });

  test('BF03 Cất hàng nhập mua chặn sai kích thước và vượt thể tích khi giữ chỗ hoặc xác nhận', async () => {
    const { site, task, taskPath, destinations } = await purchaseForMove();
    const small = await newLocation(site.warehouse, { usableLengthMm: '500', usableWidthMm: '500', maxLoadKg: '1000' });
    // One 600 × 600 × 10 tile fits, but 20 need 72,000,000 mm³ (600 × 30 × 4000).
    const tight = await newLocation(site.warehouse, { usableLengthMm: '600', usableWidthMm: '29', maxLoadKg: '1000' });
    const send = (step, target, extra = {}) => post(taskPath + '/' + step,
      commandBody(task, { destinations: destinations(target), ...extra }), site.worker);
    for (const step of ['destination-reservations', 'confirm']) {
      const result = await send(step, small);
      assert.equal(result.body.code, 'DIMENSION_MISMATCH', show(result));
      const overflow = await send(step, tight);
      expectStatus(overflow, 400);
      assert.equal(overflow.body.code, 'DESTINATION_SPACE_INSUFFICIENT', show(overflow));
      assert.equal(overflow.body.details?.token, undefined);
    }
    await m.WarehouseLocation.updateOne({ _id: tight._id }, { $set: { usableWidthMm: '30' } });
    // Reject the removed override field even when the placement itself is now valid.
    expectStatus(await send('confirm', tight, { acceptedRackFit: 'f'.repeat(64) }), 400);
    assert.equal((await stockAt(small, site.lot)).quantity, 0);
    assert.equal((await stockAt(tight, site.lot)).quantity, 0);
    assert.equal((await stockAt(site.locations[0], site.lot)).quantity, 20);
    assert.equal((await m.TransferOrder.findById(task._id)).version, task.version);
    // At exact capacity, a partial placement uses its own hold only once.
    const held = expectStatus(await send('destination-reservations', tight));
    const placeBox = current => post(taskPath + '/confirm', commandBody(current, {
      destinations: [{ ...destinations(tight)[0], qtyBase: '10' }],
    }), site.worker);
    const partial = expectStatus(await placeBox(held));
    assert.equal(partial.workflowStatus, 'PARTIAL');
    assert.equal((await stockAt(tight, site.lot)).quantity, 10);
    assert.equal(expectStatus(await placeBox(partial)).workflowStatus, 'CONFIRMED');
    assert.equal((await stockAt(tight, site.lot)).quantity, 20);
    assert.equal((await stockAt(site.locations[0], site.lot)).quantity, 0);
  });

  test('BF03 Gộp hai lô khác kích thước, một dòng không lọt ô thì cả lượt bị từ chối', async () => {
    const source = await newLocation(), first = await newLocation();
    const small = await newLocation(fx.warehouse, { usableLengthMm: '400', usableWidthMm: '400' });
    const lots = [], plans = [];
    for (const side of ['300', '600']) {
      const product = await newProduct({ lengthMm: side, widthMm: side });
      const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
      lots.push(lot);
      const balance = await seedStock(lot, source, 5, { packagingPortions: [{
        packagingState: 'LOOSE', quantityBase: '5', volumeUpperBoundMm3: '18000000', createdBy: fx.owner._id,
      }] });
      plans.push({ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
        toLocationId: String(first._id), enteredUnit: 'Viên', enteredQty: '5', packagingState: 'LOOSE' });
    }
    const doc = expectStatus(await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Gộp hai lô', lines: plans,
    }, fx.worker), 201);
    const path = '/location-movements/' + enc(doc.id);
    const detail = expectStatus(await api('GET', path, undefined, fx.worker));
    const [a, b] = detail.items.map(item => item._id);
    const confirm = (version, lines) => post(path + '/confirm', commandBody(version, { lines }), fx.worker);
    const partial = expectStatus(await confirm(doc, [{ lineId: a, actualQtyBase: '2' }]));
    assert.equal(partial.workflowStatus, 'PARTIAL');
    const rest = to => [{ lineId: a, actualQtyBase: '3', toLocationId: String(small._id) },
      { lineId: b, actualQtyBase: '5', toLocationId: String(to._id) }];
    const rejected = await confirm(partial, rest(small));
    assert.equal(rejected.body.code, 'DIMENSION_MISMATCH', show(rejected));
    assert.equal((await stockAt(small, lots[0])).quantity, 0);
    assert.equal((await stockAt(source, lots[0])).quantity, 3);
    assert.equal((await stockAt(source, lots[1])).quantity, 5);
    const warehouse = expectStatus(await api('GET', '/warehouse-catalogue/' + fx.warehouse._id, undefined, fx.worker));
    const entries = warehouse.locations.find(row => row.code === source.code).contents.entries;
    assert.deepEqual(entries.map(row => row.productDimensions.lengthMm).sort(), ['300', '600']);
    assert.equal(expectStatus(await confirm(partial, rest(first))).workflowStatus, 'CONFIRMED');
    assert.equal((await stockAt(first, lots[0])).quantity, 2);
    assert.equal((await stockAt(first, lots[1])).quantity, 5);
    assert.equal((await stockAt(small, lots[0])).quantity, 3);
  });

  test('BF03 Hai lệnh đồng thời và cất hàng dùng chung sức chứa, hết hạn phải kiểm tra lại', async () => {
    const { site, task, taskPath, destinations } = await purchaseForMove();
    const { warehouse, worker, lot } = site;
    const to = await newLocation(warehouse, { usableLengthMm: '600', usableWidthMm: '30', maxLoadKg: '1000' });
    const plans = [];
    for (let i = 0; i < 2; i++) {
      const balance = await seedStock(lot, await newLocation(warehouse), 20, { packagingPortions: [{
        packagingState: 'LOOSE', quantityBase: '20', volumeUpperBoundMm3: '72000000', createdBy: worker._id,
      }] });
      plans.push({ warehouseId: String(warehouse._id), reason: 'Dồn hàng', idempotencyKey: key(),
        lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version, toLocationId: String(to._id),
          enteredUnit: 'Viên', enteredQty: '20', packagingState: 'LOOSE' }] });
    }
    const results = await Promise.all(plans.map(plan => post('/location-movements', plan, worker)));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 400], results.map(show).join(' '));
    const winner = results.findIndex(r => r.status === 201);
    const order = data(results[winner]);
    assert.equal(results[1 - winner].body.code, 'DESTINATION_SPACE_INSUFFICIENT');
    assert.equal(expectStatus(await post('/location-movements', plans[winner], worker)).replayed, true);
    const path = '/location-movements/' + enc(order.id);
    const detail = async () => expectStatus(await api('GET', path, undefined, worker));
    assert.deepEqual(activeSpace(await detail()), [[String(to._id), 20]]);
    const advice = '/location-movements/destination-suggestions?warehouseId=' + warehouse._id +
      '&balanceIds=' + plans[winner].lines[0].sourceBalanceId;
    const offered = async suffix => expectStatus(await api('GET', advice + suffix, undefined, worker))
      .lines[0].candidates.some(row => row.locationId === String(to._id));
    assert.equal(await offered(''), false);
    assert.equal(await offered('&taskId=' + enc(order.id)), true);
    const putaway = () => post(taskPath + '/destination-reservations', commandBody(task, { destinations: destinations(to) }), worker);
    assert.equal((await putaway()).body.code, 'DESTINATION_SPACE_INSUFFICIENT');
    await m.TransferOrder.updateOne({ _id: order.id }, { $set: { 'destinationReservations.0.expiresAt': new Date(0) } });
    const expired = await detail();
    assert.equal(expired.destinationReservations[0].status, 'EXPIRED');
    expectStatus(await putaway());
    const trip = await post(path + '/confirm', commandBody(order,
      { lines: [{ lineId: expired.items[0]._id, actualQtyBase: '20' }] }), worker);
    assert.equal(trip.body.code, 'DESTINATION_SPACE_INSUFFICIENT', show(trip));
    assert.equal((await detail()).workflowStatus, 'OPEN');
    assert.equal((await stockAt(to, lot)).quantity, 0);
  });

  test('BF03 Chuyển vị trí chặn vượt thể tích, không ghi dở và cho phép vừa đủ sức chứa', async () => {
    const { balance, bin, lot } = await stockFixture(20);
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '20', volumeUpperBoundMm3: '18000000', createdBy: fx.owner._id,
    }] } });
    // 20 × 300 × 300 × 10 = 450 × 10 × 4000 mm³. The bin shrinks after planning.
    const to = await newLocation(fx.warehouse, { usableLengthMm: '450', usableWidthMm: '10' });
    const order = expectStatus(await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Kiểm tra thể tích',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: balance.version,
        toLocationId: String(to._id), enteredUnit: 'Viên', enteredQty: '20', packagingState: 'LOOSE' }],
    }, fx.worker), 201);
    const path = '/location-movements/' + enc(order.id);
    const detail = async () => expectStatus(await api('GET', path, undefined, fx.worker));
    const lineId = String((await detail()).items[0]._id);
    const confirm = (extra = {}) => post(path + '/confirm', commandBody(order,
      { lines: [{ lineId, actualQtyBase: '20' }], ...extra }), fx.worker);
    await m.WarehouseLocation.updateOne({ _id: to._id }, { $set: { usableLengthMm: '449' } });
    const overflow = await confirm();
    expectStatus(overflow, 400);
    assert.equal(overflow.body.code, 'DESTINATION_SPACE_INSUFFICIENT', show(overflow));
    assert.match(overflow.body.message, /vượt dung lượng vị trí/i);
    assert.equal(overflow.body.details?.token, undefined);
    await m.WarehouseLocation.updateOne({ _id: to._id }, { $set: { usableLengthMm: '450' } });
    expectStatus(await confirm({ acceptedRackFit: 'a'.repeat(64) }), 400);
    const unchanged = await detail();
    assert.equal(unchanged.workflowStatus, 'OPEN');
    assert.deepEqual(activeSpace(unchanged), [[String(to._id), 20]]);
    assert.equal(unchanged.version, order.version);
    assert.equal(unchanged.transactions.length, 0);
    assert.equal((await stockAt(bin, lot)).quantity, 20);
    assert.equal((await stockAt(to, lot)).quantity, 0);
    assert.equal(expectStatus(await confirm()).workflowStatus, 'CONFIRMED');
    assert.equal((await stockAt(bin, lot)).quantity, 0);
    assert.equal((await stockAt(to, lot)).quantity, 20);
  });

  test('T2-01 Khả dụng trên mọi kho, bộ lọc kệ bán được và kết quả khớp đường xác nhận', async () => {
    const { product, lot, balance } = await stockFixture(8);
    const second = await createFixture();
    await seedStock(lot, await newLocation(second.warehouse), 7);
    for (const locationType of ['RECEIVING', 'STAGING', 'QUARANTINE', 'CUSTODY']) {
      await seedStock(lot, await newLocation(fx.warehouse, { locationType, isPickable: false }), 100);
    }
    await seedStock(lot, await newLocation(fx.warehouse, { isPickable: false }), 100);
    await seedStock(lot, await newLocation(fx.warehouse, { isActive: false }), 100);
    const frozen = await newLocation();
    await seedStock(lot, frozen, 100);
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: frozen._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: fx.owner._id, status: 'LOCKED', version: 1,
    });
    await seedStock(lot, await newLocation(), 100, { qualityStatus: 'DAMAGED' });
    await seedStock(lot, await newLocation(), 100, { ownerType: 'SUPPLIER', ownerId: fx.supplier._id });
    const inactive = await m.Warehouse.create({ code: `T2${key().slice(-7)}`, name: 'Offline', lengthMm: '20000', widthMm: '20000', clearHeightMm: '4000', isActive: false });
    await seedStock(lot, await newLocation(inactive), 100);
    const unverified = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    await m.ProductBatch.collection.updateOne({ _id: unverified._id }, { $set: { identificationStatus: 'UNKNOWN' } });
    await seedStock(unverified, await newLocation(), 100);
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: new mongoose.Types.ObjectId() },
      balanceId: balance._id, reservedQty: '3', creationKey: key(), createdBy: fx.sales._id,
    });

    const lines = [lineOf(product, 'Hộp', '1'), lineOf(product, 'Viên', '5')];
    const [row] = expectStatus(await available(lines, salesNoWarehouse));
    assert.deepEqual([row.productId, row.orderedBase, row.onHandBase, row.otherUseBase, row.availableBase, row.shortageBase],
      // 19/12/2026: hàng tự do ở ô tập kết (100) cũng bán được: 8 + 7 + 100 - 3 đang giữ.
      [String(product._id), '15', '315', '203', '112', '0']);
    expectStatus(await available(lines, fx.worker), 403);
    expectStatus(await available(lines, fx.owner), 403);
    const invalid = await available(Array.from({ length: 101 }, () => lines[0]));
    expectStatus(invalid, 400);
    assert.ok(fieldPaths(invalid).includes('body.lines'), show(invalid));
    assert.equal(expectStatus(await available([lineOf(looseProduct, 'Viên', '2.5')]))[0].shortageInEnteredUnit, '2.5');
  });

  test('T2-02, T2-12 Giữ số lượng qua hai kho, receipt replay và chi tiết hai luồng', async () => {
    const first = await stockFixture(6);
    const second = await createFixture();
    const newerLot = await createLot({ product: first.product, owner: fx.owner, piecesPerCarton: 10 });
    const bin = await newLocation(second.warehouse);
    const secondBalance = await seedStock(newerLot, bin, 15);
    await recordEntry(first.balance, new Date('2026-01-01'));
    await recordEntry(secondBalance, new Date('2026-01-02'));
    const order = await createOrder([lineOf(first.product, 'Hộp', '1')]);
    const input = commandBody(order);
    const confirmed = expectStatus(await action(order, 'confirm', input));
    assert.equal(confirmed.workflowStatus, 'CONFIRMED');
    assert.equal(confirmed.version, 2);
    assert.deepEqual(confirmed.resultRefs, []);
    assert.deepEqual(expectStatus(await action(order, 'confirm', input)), { ...confirmed, replayed: true });
    assert.equal(await reservations(order).countDocuments(), 0);

    const detail = expectStatus(await getOrder(order, fx.owner));
    assert.equal(detail.confirmedBy, String(fx.sales._id));
    assert.ok(detail.confirmedAt);
    assert.equal(detail.items[0].qtyBase, '10');
    assert.equal(detail.items[0].productSkuSnapshot, first.product.sku);
    assert.equal(detail.items[0].unitSellingPrice, undefined);
    assert.equal(detail.orderAmount, undefined);
    assert.equal(detail.currencyCode, undefined);
    assert.deepEqual(detail.items[0].holds, []);
    assert.equal(detail.header.flow, undefined);
    assert.equal(detail.lineProgress[0].remainingQtyBase, '10');
    assert.equal(detail.lineProgress[0].availableQtyBase, '21');
  });

  test('T2-03 Confirm nhiều dòng bị thiếu trả cùng shape với preview, rollback cả đơn', async () => {
    const { product } = await stockFixture(4);
    const lines = [lineOf(product, 'Viên', '4'), lineOf(looseProduct, 'Viên', '1.25')];
    const order = await createOrder(lines);
    const before = expectStatus(await available(lines));
    const res = await action(order, 'confirm');
    expectStatus(res, 409);
    assert.equal(res.body.code, 'ERR-CRQ-409-001');
    assert.deepEqual(res.body.details.lines, before);
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');
    assert.equal(await reservations(order).countDocuments(), 0);
    assert.equal(await m.OperationRecord.countDocuments({ subjectId: order._id, operationCode: 'CONFIRM_CUSTOMER_REQUEST' }), 0);
  });

  test('Chuông yêu cầu khách hàng báo Chủ khi gửi duyệt, báo đúng Sales đã gửi khi duyệt, không lặp sau gửi lại', async () => {
    const cutoff = new Date();
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    const saved = expectStatus(await update(order, updateBody(order, { customerName: 'Khách đã sửa' }), salesB));
    await deliverNotices(cutoff);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id }), 0);

    const body = commandBody(saved);
    const pending = expectStatus(await action(order, 'confirm', body, salesB));
    assert.equal(pending.workflowStatus, 'PENDING_APPROVAL');
    assert.equal(expectStatus(await action(order, 'confirm', body, salesB)).replayed, true);
    const request = await expectNotice(fx.owner, order, '/customer-requests', pending.version, /chờ duyệt/i);
    assert.equal(request.type, 'CONFIRM_CUSTOMER_REQUEST');
    await deliverNotices(cutoff);
    await expectNotice(fx.owner, order, '/customer-requests', pending.version, /chờ duyệt/i);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, recipientId: salesB._id }), 0);

    const unreadCount = async () => expectStatus(await api(
      'GET', '/notifications/unread-count?view=operational&cap=100', undefined, salesB,
    ));
    const before = await unreadCount();
    if (before.count === 0) assert.equal(before.latestUnreadId, null);
    const approval = commandBody(pending);
    const approved = expectStatus(await approve(order, approval));
    assert.equal(expectStatus(await approve(order, approval)).replayed, true);
    const decision = await expectNotice(salesB, order, '/customer-requests', approved.version, /đã được duyệt/i);
    assert.equal(decision.type, 'APPROVE_CUSTOMER_REQUEST');
    const after = await unreadCount();
    assert.equal(after.count, before.count + 1);
    assert.equal(after.latestUnreadId, String(decision._id));
    await deliverNotices(cutoff);
    await expectNotice(salesB, order, '/customer-requests', approved.version, /đã được duyệt/i);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, recipientId: fx.owner._id }), 1);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, recipientId: salesB._id }), 1);
    assert.equal(await m.Notification.countDocuments({
      sourceId: order._id, recipientId: { $in: [fx.sales._id, salesElsewhere._id, fx.worker._id, fx.accountant._id] },
    }), 0);
    expectStatus(await post(`/notifications/${enc(decision._id)}/read`, {}, fx.sales), 404);
    assert.deepEqual(await unreadCount(), after);
    expectStatus(await post(`/notifications/${enc(decision._id)}/read`, {}, salesB));
    assert.deepEqual(await unreadCount(), before);
    const unread = expectStatus(await api('GET', '/notifications?view=operational&unread=true', undefined, salesB));
    assert.ok(!unread.items.some(row => row.id === String(decision._id)));
  });

  test('Xác nhận trực tiếp bản nháp đã sửa gửi Chủ cửa hàng duyệt, chỉ giữ hàng khi duyệt đúng phiên bản', async () => {
    const first = await stockFixture(10);
    const added = await stockFixture(4);
    const order = await createOrder([lineOf(first.product, 'Viên', '15'), lineOf(fx.product)]);
    const draft = without(orderBody([
      { ...savedLines(order)[0], enteredQty: '6' }, lineOf(added.product, 'Viên', '4'),
    ], {
      customerName: 'Khách đổi đơn', customerPhone: '0987654321', deliveryAddress: '8 Nguyễn Huệ',
      neededOn: saigonDateOnly(new Date(Date.now() + 86400000)), note: 'Giao buổi sáng',
    }), 'idempotencyKey');
    const body = commandBody(order, { draft });
    const receipt = expectStatus(await action(order, 'confirm', body, salesB));
    assert.deepEqual([receipt.workflowStatus, receipt.version], ['PENDING_APPROVAL', 2]);
    const saved = await load(order._id);
    assert.ok(!saved.confirmedBy && !saved.confirmedAt);
    assert.equal(String(saved.createdBy), String(fx.sales._id));
    assert.equal(String(saved.header.warehouseId), String(fx.warehouse._id));
    assert.equal(String(saved.items[0]._id), String(order.items[0]._id));
    const detail = expectStatus(await getOrder(order));
    assert.deepEqual([detail.reviewStatus, detail.reviewPurpose], ['PENDING', 'CONFIRM']);
    assert.equal(detail.header.customerName, draft.customerName);
    assert.equal(detail.header.customerPhone, draft.customerPhone);
    assert.deepEqual(detail.items.map(row => [row.productId, row.qtyBase]), [
      [String(first.product._id), '6'], [String(added.product._id), '4'],
    ]);
    assert.equal(expectStatus(await available([lineOf(first.product)]))[0].committedBase, '0');
    assert.equal(expectStatus(await available([lineOf(added.product)]))[0].committedBase, '0');

    const path = `/customer-requests/${enc(order._id)}/activity`;
    const { events } = expectStatus(await api('GET', path, undefined, fx.sales));
    assert.deepEqual(events.map(row => row.action), ['CONFIRM_CUSTOMER_REQUEST', 'CREATE_CUSTOMER_REQUEST']);
    const [event] = events;
    assert.equal(event.actor.id, String(salesB._id));
    assert.deepEqual([event.versionBefore, event.versionAfter], [1, 2]);
    assert.deepEqual([event.statusBefore, event.statusAfter], ['DRAFT', 'PENDING_APPROVAL']);
    assert.equal(event.before.customerName, order.header.customerName);
    assert.deepEqual(event.before.lines.map(row => row.enteredQty), ['15', '10']);
    assert.deepEqual(event.after.lines.map(row => row.enteredQty), ['6', '4']);
    for (const field of ['customerName', 'customerPhone', 'deliveryAddress', 'neededOn', 'note']) {
      assert.equal(event.after[field], draft[field]);
    }

    const replay = expectStatus(await action(order, 'confirm', body, salesB));
    assert.deepEqual(replay, { ...receipt, replayed: true });
    const changed = { draft: { ...draft, note: 'Sửa sau xác nhận' } };
    expectStatus(await action(order, 'confirm', { ...body, ...changed }, salesB), 409);
    expectStatus(await action(saved, 'confirm', commandBody(saved, changed), salesB), 400);
    assert.equal((await load(order._id)).note, draft.note);
    assert.deepEqual(expectStatus(await api('GET', path, undefined, fx.sales)).events, events);

    const pending = await api('GET', '/customer-requests?status=PENDING_APPROVAL', undefined, fx.owner);
    expectStatus(pending);
    assert.ok(ids(pending).includes(String(order._id)));
    const reviewQueue = async () => {
      const queue = expectStatus(await api('GET', '/dashboard/work-queue?view=owner', undefined, fx.owner));
      return queue.items.find(row => row.key === 'customer-requests');
    };
    const waiting = await reviewQueue();
    assert.equal(waiting.href, '/customer-requests?status=pending_approval');
    assert.ok(waiting.count > 0);
    const approval = commandBody(saved);
    const approved = expectStatus(await approve(saved, approval));
    assert.deepEqual([approved.workflowStatus, approved.version], ['CONFIRMED', 3]);
    assert.deepEqual(expectStatus(await approve(saved, approval)), { ...approved, replayed: true });
    assert.equal((await reviewQueue()).count, waiting.count - 1);
    assert.equal(expectStatus(await getOrder(order)).reviewStatus, 'APPROVED');
    assert.equal(expectStatus(await available([lineOf(first.product)]))[0].committedBase, '6');
    assert.equal(expectStatus(await available([lineOf(added.product)]))[0].committedBase, '4');
    const [decision, ...previous] = expectStatus(await api('GET', path, undefined, salesB)).events;
    assert.deepEqual(previous, events);
    assert.equal(decision.action, 'APPROVE_CUSTOMER_REQUEST');
    assert.equal(decision.actor.id, String(fx.owner._id));
    assert.deepEqual([decision.before.status, decision.after.status], ['PENDING_APPROVAL', 'CONFIRMED']);
    assert.deepEqual([decision.versionBefore, decision.versionAfter], [2, 3]);
  });

  test('Bản sửa cần mua thêm hàng được gửi duyệt, liên kết đề nghị mua và xác nhận khi đã đủ hàng', async () => {
    const cutoff = new Date();
    const { product, lot } = await stockFixture(3);
    const order = await createOrder([lineOf(product, 'Viên', '3')]);
    const changes = updateBody(order, {
      submitForPurchase: true, lines: [{ ...savedLines(order)[0], enteredQty: '8' }],
    });
    const submitted = expectStatus(await update(order, changes, salesB));
    assert.deepEqual([submitted.workflowStatus, submitted.version], ['PENDING_APPROVAL', 2]);
    assert.equal(expectStatus(await update(order, changes, salesB)).replayed, true);
    const pending = expectStatus(await getOrder(order, fx.owner));
    assert.deepEqual([pending.reviewPurpose, pending.reviewStatus], ['PURCHASE', 'PENDING']);
    assert.equal(pending.items[0].qtyBase, '8');
    const purchase = {
      action: 'SUBMIT', creationKey: key(), warehouseId: String(fx.warehouse._id), neededOn: today(),
      customerRequestId: String(order._id), triggerReason: 'Khách cần thêm hàng',
      lines: [{
        productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5',
        independentNeedConfirmed: true, independentNeedReason: 'Mua phần còn thiếu',
      }],
    };
    expectStatus(await post('/replenishments', {
      ...purchase, creationKey: key(), warehouseId: String(salesElsewhere.warehouseIds[0]),
    }, salesElsewhere), 404);
    const rr = expectStatus(await post('/replenishments', purchase, salesB), 201);
    assert.equal(rr.workflowStatus, 'SUBMITTED');
    assert.equal(expectStatus(await getOrder(order, salesB)).replenishment.id, rr.id);
    const linked = await m.ReplenishmentRequest.findById(rr.id).orFail();
    await expectNotice(fx.owner, order, '/customer-requests', submitted.version, /chờ duyệt/i);
    await expectNotice(fx.owner, linked, '/replenishments', rr.version, /chờ duyệt/i);
    const approved = expectStatus(await approve(order, commandBody(submitted)));
    assert.deepEqual([approved.workflowStatus, approved.version], ['DRAFT', 3]);
    const draft = expectStatus(await getOrder(order, salesB));
    assert.equal(draft.requiresApproval, false);
    assert.equal(draft.reviewStatus, 'APPROVED');
    assert.equal(draft.replenishment.workflowStatus, 'SUBMITTED', 'Duyệt đơn khách hàng không tự duyệt đề nghị mua');
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '0');
    expectStatus(await action(order, 'confirm', commandBody(approved), salesB), 409);
    await seedStock(lot, await newLocation(), 5);
    const confirmed = expectStatus(await action(order, 'confirm', commandBody(approved), salesB));
    assert.deepEqual([confirmed.workflowStatus, confirmed.version], ['CONFIRMED', 4]);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '8');
    await deliverNotices(cutoff);
    await expectNotice(fx.owner, order, '/customer-requests', submitted.version, /chờ duyệt/i);
    await expectNotice(fx.owner, linked, '/replenishments', rr.version, /chờ duyệt/i);
    await expectNotice(salesB, order, '/customer-requests', approved.version, /đã được duyệt/i);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, sourceVersion: confirmed.version }), 0);
  });

  test('Chủ trả đơn kèm lý do, Sales gửi lại bản sửa, chỉ Chủ được duyệt đúng phiên bản mới', async () => {
    const cutoff = new Date();
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product, 'Viên', '4')]);
    const draft = without(orderBody([{ ...savedLines(order)[0], enteredQty: '5' }]), 'idempotencyKey');
    const submitted = expectStatus(await action(order, 'confirm', commandBody(order, { draft }), salesB));
    assert.equal(submitted.workflowStatus, 'PENDING_APPROVAL');
    const pending = await load(order._id);
    const reason = 'Khách yêu cầu giảm còn ba viên';
    for (const actor of [fx.sales, salesB, fx.accountant, fx.worker]) {
      expectStatus(await approve(pending, commandBody(pending), actor), 403);
      expectStatus(await action(pending, 'request-revision', commandBody(pending, { reason }), actor), 403);
    }
    expectStatus(await getOrder(order, salesElsewhere), 404);
    expectStatus(await update(pending, updateBody(pending)), 400);
    expectStatus(await action(pending, 'request-revision', commandBody(pending, { reason: ' ' }), fx.owner), 400);
    const body = commandBody(pending, { reason });
    const returned = expectStatus(await action(pending, 'request-revision', body, fx.owner));
    assert.deepEqual([returned.workflowStatus, returned.version], ['DRAFT', 3]);
    assert.equal(expectStatus(await action(pending, 'request-revision', body, fx.owner)).replayed, true);
    await expectNotice(salesB, order, '/customer-requests', returned.version, /sửa/i, reason);
    const detail = expectStatus(await getOrder(order));
    assert.deepEqual([detail.reviewStatus, detail.requiresApproval, detail.reviewReason], ['REVISION_REQUIRED', true, reason]);
    const path = `/customer-requests/${enc(order._id)}/activity`;
    const [event] = expectStatus(await api('GET', path, undefined, salesB)).events;
    assert.deepEqual([event.action, event.reason, event.actor.id], ['REQUEST_CUSTOMER_REQUEST_REVISION', reason, String(fx.owner._id)]);
    assert.deepEqual([event.before.status, event.after.status], ['PENDING_APPROVAL', 'DRAFT']);
    const edited = { ...draft, lines: [{ ...draft.lines[0], enteredQty: '3' }] };
    const resubmitted = expectStatus(await action(order, 'confirm', commandBody(returned, { draft: edited }), fx.sales));
    assert.deepEqual([resubmitted.workflowStatus, resubmitted.version], ['PENDING_APPROVAL', 4]);
    expectStatus(await approve(pending), 409);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '0');
    const approved = expectStatus(await approve(order, commandBody(resubmitted)));
    assert.deepEqual([approved.workflowStatus, approved.version], ['CONFIRMED', 5]);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '3');
    await deliverNotices(cutoff);
    await expectNotice(fx.owner, order, '/customer-requests', submitted.version, /chờ duyệt/i);
    await expectNotice(salesB, order, '/customer-requests', returned.version, /sửa/i, reason);
    await expectNotice(fx.owner, order, '/customer-requests', resubmitted.version, /chờ duyệt/i);
    await expectNotice(fx.sales, order, '/customer-requests', approved.version, /đã được duyệt/i);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, recipientId: fx.sales._id }), 1);
    assert.equal(await m.Notification.countDocuments({ sourceId: order._id, recipientId: salesB._id }), 1);
  });

  test('Chủ kiểm tra lại tồn khi duyệt, thiếu hàng do đơn khác đã xác nhận thì giữ nguyên bản chờ duyệt', async () => {
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product, 'Viên', '4')]);
    const draft = without(orderBody([{ ...savedLines(order)[0], enteredQty: '8' }]), 'idempotencyKey');
    const pending = expectStatus(await action(order, 'confirm', commandBody(order, { draft })));
    const next = await createOrder([lineOf(product, 'Viên', '5')], {}, salesB);
    assert.equal(expectStatus(await action(next, 'confirm', commandBody(next), salesB)).workflowStatus, 'CONFIRMED');
    const denied = await approve(order, commandBody(pending));
    expectStatus(denied, 409);
    assert.equal(denied.body.code, 'ERR-CRQ-409-001');
    assert.equal(denied.body.details.lines[0].shortageBase, '3');
    const unchanged = await load(order._id);
    assert.deepEqual([unchanged.workflowStatus, unchanged.version], ['PENDING_APPROVAL', 2]);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '5');
    expectStatus(await action(next, 'cancel', commandBody(await load(next._id), { reason: 'Khách hủy' }), salesB));
    assert.equal(expectStatus(await approve(unchanged)).workflowStatus, 'CONFIRMED');
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '8');
  });

  test('Không tự duyệt đơn vừa gửi kể cả sau khi được đổi vai trò thành Chủ cửa hàng', async () => {
    const sender = await newUser(fx.sales.roleId._id, [fx.warehouse._id]);
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    const draft = without(orderBody([{ ...savedLines(order)[0], enteredQty: '5' }]), 'idempotencyKey');
    const pending = expectStatus(await action(order, 'confirm', commandBody(order, { draft }), sender));
    await m.User.updateOne({ _id: sender._id }, { $set: { roleId: fx.owner.roleId._id } });
    const profile = expectStatus(await api('GET', '/auth/me', undefined, sender));
    assert.ok(profile.permissions.includes('customer_request:approve'));
    expectStatus(await approve(order, commandBody(pending), sender), 403);
    assert.equal((await load(order._id)).workflowStatus, 'PENDING_APPROVAL');
    assert.equal(expectStatus(await approve(order, commandBody(pending))).workflowStatus, 'CONFIRMED');
  });

  test('Xác nhận trực tiếp kiểm tra tồn theo số lượng mới và giữ nguyên nháp khi thiếu hàng', async () => {
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product, 'Viên', '4')]);
    const draft = without(orderBody([{ ...savedLines(order)[0], enteredQty: '12' }], {
      customerName: 'Tên chưa được lưu', note: 'Chưa đủ hàng',
    }), 'idempotencyKey');
    const result = await action(order, 'confirm', commandBody(order, { draft }), salesB);
    expectStatus(result, 409);
    assert.equal(result.body.code, 'ERR-CRQ-409-001');
    const [line] = result.body.details.lines;
    assert.deepEqual([line.orderedBase, line.availableBase, line.shortageBase], ['12', '10', '2']);
    const unchanged = await load(order._id);
    assert.deepEqual([unchanged.workflowStatus, unchanged.version], ['DRAFT', 1]);
    assert.equal(unchanged.header.customerName, order.header.customerName);
    assert.equal(unchanged.note, order.note);
    assert.deepEqual(savedLines(unchanged), savedLines(order));
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '0');
    const history = expectStatus(await api('GET', `/customer-requests/${enc(order._id)}/activity`, undefined, fx.sales));
    assert.deepEqual(history.events.map(event => event.action), ['CREATE_CUSTOMER_REQUEST']);
  });

  test('Xác nhận trực tiếp từ chối nháp sai dữ liệu, phiên bản cũ và Sales ngoài kho', async () => {
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product, 'Viên', '4')]);
    const draft = without(orderBody([{ ...savedLines(order)[0], enteredQty: '5' }]), 'idempotencyKey');
    const confirm = (fields, actor = fx.sales) => action(order, 'confirm', commandBody(order, { draft, ...fields }), actor);
    const invalid = await confirm({ draft: { ...draft, customerName: '', lines: [lineOf(product, 'Viên', 'abc')] } });
    expectStatus(invalid, 400);
    assert.ok(fieldPaths(invalid).includes('body.draft.customerName'), show(invalid));
    assert.ok(fieldPaths(invalid).includes('body.draft.lines.0.enteredQty'), show(invalid));
    const foreignLine = { ...draft.lines[0], id: String(new mongoose.Types.ObjectId()) };
    expectStatus(await confirm({ draft: { ...draft, lines: [foreignLine] } }), 400);
    expectStatus(await confirm({ expectedVersion: 99 }), 409);
    expectStatus(await confirm({}, salesElsewhere), 404);
    expectStatus(await confirm({}, fx.owner), 403);
    const saved = await load(order._id);
    assert.deepEqual([saved.workflowStatus, saved.version], ['DRAFT', 1]);
    assert.deepEqual(savedLines(saved), savedLines(order));
  });

  test('T2-04 Giữ số lượng giảm khả dụng ở CRQ và giữ nguyên tồn tự do theo ô', async () => {
    const { product, bin } = await stockFixture(18);
    const lines = [lineOf(product, 'Viên', '8')];
    const readInventory = async () => {
      const url = `/inventory?warehouseId=${fx.warehouse._id}&locationId=${bin._id}`;
      return expectStatus(await api('GET', url, undefined, fx.owner)).items.find(row => row.productId === String(product._id));
    };
    const before = await readInventory();
    assert.equal(before.availableQtyBase, expectStatus(await available(lines))[0].availableBase);
    expectStatus(await action(await createOrder(lines), 'confirm'));
    const after = await readInventory();
    assert.equal(after.reservedQtyBase, before.reservedQtyBase);
    assert.equal(after.availableQtyBase, before.availableQtyBase);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '10');
  });

  test('T2-05, T2-06 Hai đơn tranh lượng tồn đủ cho một đơn, chỉ một lần xác nhận thành công', async () => {
    for (const concurrent of [false, true]) {
      const { product, balance } = await stockFixture(10);
      const lines = [lineOf(product)];
      const a = await createOrder(lines);
      const b = await createOrder(lines, {}, salesB);
      const confirmA = () => action(a, 'confirm');
      const confirmB = () => action(b, 'confirm', commandBody(b), salesB);
      const result = concurrent ? await Promise.all([confirmA(), confirmB()]) : [await confirmA(), await confirmB()];
      assert.deepEqual(result.map(row => row.status).sort(), [200, 409], result.map(show).join('\n'));
      assert.equal(result.find(row => row.status === 409).body.code, 'ERR-CRQ-409-001');
      assert.equal(await m.StockReservation.countDocuments({ balanceId: balance._id }), 0);
      assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '10');
      assert.equal(await m.CustomerRequest.countDocuments({ _id: { $in: [a._id, b._id] }, workflowStatus: 'CONFIRMED' }), 1);
    }
  });

  test('T2-07, T2-08 Nhả hàng và xóa dấu xác nhận, sửa số lượng rồi tạo lần giữ mới', async () => {
    const { product } = await stockFixture(20);
    const lines = [lineOf(product)];
    const order = await createOrder(lines);
    expectStatus(await action(order, 'confirm'));
    const confirmed = await load(order._id);
    const reopenInput = commandBody(confirmed);
    const reopened = expectStatus(await action(confirmed, 'reopen', reopenInput));
    assert.deepEqual(expectStatus(await action(confirmed, 'reopen', reopenInput)), { ...reopened, replayed: true });
    const draft = await load(order._id);
    assert.equal(draft.confirmedAt, undefined);
    assert.equal(draft.confirmedBy, undefined);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...savedLines(draft)[0], enteredQty: '15' }] })));
    await confirmEdited(await load(order._id));
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '15');
    assert.equal(await reservations(order).countDocuments(), 0);
  });

  test('T2-09b Chuyển một phần lượng giữ qua API, đọc không trùng và nhả cả gốc lẫn con (đưa về nháp hoặc hủy)', async () => {
    for (const finish of ['reopen', 'cancel']) await partialMoveThen(finish);
  });

  /** Moves `qty` loose pieces of `balance` to `destination` through the location-movement API (preserves holds). */
  async function relocate(balance, destination, qty) {
    const actual = await m.InventoryBalance.findById(balance._id).orFail();
    const move = expectStatus(await post('/location-movements', {
      idempotencyKey: key(), warehouseId: String(fx.warehouse._id), reason: 'Chuyển hàng đang giữ',
      lines: [{ sourceBalanceId: String(balance._id), sourceBalanceVersion: actual.version,
        toLocationId: String(destination._id), enteredUnit: 'Viên', enteredQty: String(qty), packagingState: 'LOOSE' }],
    }, fx.worker), 201);
    const movement = await m.TransferOrder.findById(move.id).orFail();
    expectStatus(await post(`/location-movements/${enc(move.id)}/confirm`, commandBody(movement, {
      lines: [{ lineId: String(movement.items[0]._id), actualQtyBase: String(qty) }],
    }), fx.worker));
    const point = await m.StockHoldingPoint.findOne({ locationId: destination._id }).orFail();
    return m.InventoryBalance.findOne({ holdingPointId: point._id, batchId: actual.batchId }).orFail();
  }

  async function partialMoveThen(finish) {
    const { product, balance, bin } = await stockFixture(10);
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '10', volumeUpperBoundMm3: '9000000', createdBy: fx.owner._id,
    }] } });
    const destination = await newLocation();
    const lines = [lineOf(product)];
    const order = await createOrder(lines);
    expectStatus(await action(order, 'confirm'));
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });
    await relocate(balance, destination, 4);
    const detail = expectStatus(await getOrder(order));
    assert.deepEqual(Object.fromEntries(detail.items[0].holds.map(row => [row.locationCode, row.qtyBase])), {
      [bin.code]: '6', [destination.code]: '4',
    });
    assert.equal(detail.items[0].holds.length, 2);
    assert.equal((await reservations(order)).filter(row => row.previousReservationId).length, 1);
    const confirmed = await load(order._id);
    expectStatus(await action(confirmed, finish, commandBody(confirmed, finish === 'cancel' ? { reason: 'Khách hủy' } : {})));
    assert.equal(openQty(await reservations(order)), 0, finish);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '10', finish);
    assert.deepEqual(expectStatus(await getOrder(order)).items[0].holds, [], finish);
  }

  test('T2-10 Hủy đơn Nháp hoặc Đã xác nhận, bắt buộc lý do và nhả hết giữ', async () => {
    for (const confirmed of [false, true]) {
      const { product } = await stockFixture(10);
      const lines = [lineOf(product)];
      let order = await createOrder(lines);
      if (confirmed) {
        expectStatus(await action(order, 'confirm'));
        order = await load(order._id);
      }
      assert.ok(fieldPaths(await action(order, 'cancel')).includes('body.reason'));
      const input = commandBody(order, { reason: 'Khách đổi kế hoạch' });
      const cancelled = expectStatus(await action(order, 'cancel', input));
      assert.equal(cancelled.workflowStatus, 'CANCELLED');
      assert.deepEqual(expectStatus(await action(order, 'cancel', input)), { ...cancelled, replayed: true });
      const detail = expectStatus(await getOrder(order));
      assert.equal(detail.cancelledBy, String(fx.sales._id));
      assert.ok(detail.cancelledAt);
      assert.equal(detail.cancelReason, 'Khách đổi kế hoạch');
      assert.deepEqual(detail.cancellations, []);
      assert.equal(openQty(await reservations(order)), 0);
      assert.equal(expectStatus(await available(lines))[0].availableBase, '10');
    }
  });

  test('T2-11 Sales cùng xử lý yêu cầu, kiểm tra quyền vai trò, phiên bản, trạng thái và DTO', async () => {
    const { product } = await stockFixture(10);
    let order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'reopen', commandBody(order)), 400);
    for (const name of ['confirm', 'reopen', 'cancel']) {
      const body = commandBody(order, name === 'cancel' ? { reason: 'Thử quyền' } : {});
      for (const user of [fx.owner, fx.worker, fx.accountant]) expectStatus(await action(order, name, body, user), 403);
      expectStatus(await action(order, name, { ...body, expectedVersion: 99 }, salesB), 409);
    }
    const confirmInput = commandBody(order);
    expectStatus(await action(order, 'confirm', confirmInput));
    expectStatus(await action(order, 'confirm', { ...confirmInput, expectedVersion: 2 }), 409);
    order = await load(order._id);
    expectStatus(await action(order, 'confirm', commandBody(order)), 400);
    const detail = expectStatus(await getOrder(order));
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].qtyBase, '10');
    assert.deepEqual(detail.items[0].holds, []);
    assert.equal(detail.lineProgress[0].remainingQtyBase, '10');
    assert.equal(expectStatus(await getOrder(order, salesB)).workflowStatus, 'CONFIRMED');
    expectStatus(await getOrder(order, fx.worker), 403);
    expectStatus(await action(order, 'reopen', commandBody(order), salesB));
    order = await load(order._id);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Hủy' }), salesB));
    order = await load(order._id);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Đã hủy' })), 400);
  });

  test('T2-13 Xác nhận dùng lượng gốc đã lưu dù hệ số thùng thay đổi', async () => {
    const { product } = await stockFixture(20);
    const lines = [lineOf(product, 'Hộp', '2')];
    const order = await createOrder(lines);
    await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });
    assert.equal(expectStatus(await available(lines))[0].shortageBase, '4');
    expectStatus(await action(order, 'confirm'));
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '20');
  });

  /** Generated stocktake slip scoped to one bin of `site` (a fixture with warehouse/owner/worker). */
  async function stocktakeSlip(site, bin) {
    const plan = expectStatus(await post('/stocktake-plans', {
      idempotencyKey: key(), warehouseId: String(site.warehouse._id), title: 'Kiểm kê có hàng giữ',
      frequency: 'MONTHLY', startDate: vnMidnight(today()).toISOString(),
      scope: { locationIds: [String(bin._id)] },
    }, site.owner));
    const generated = expectStatus(await post(`/stocktake-plans/${enc(plan.id)}/generate`, commandBody(plan), site.owner));
    const slipId = generated.resultRefs.find(row => row.documentType === 'stocktakes').documentId;
    return m.Stocktake.findById(slipId).orFail();
  }

  async function warehouseAdmin() {
    const role = await m.Role.findOne({ code: 'ADMIN' }) ?? await m.Role.create({ code: 'ADMIN', name: 'ADMIN' });
    return newUser(role._id);
  }

  test('BF03 UC-68 chỉ hủy thay phần còn lại khi người lập mất quyền', async () => {
    const { site, path, order, lineId, move, quantities } = await receivedRelocation();
    const colleague = await newUser(site.worker.roleId._id, [site.warehouse._id]);
    const admin = await warehouseAdmin();
    const partial = expectStatus(await move(commandBody(order, { lines: [{ lineId, actualQtyBase: '10' }] })));
    const allowed = async actor => expectStatus(await api('GET', path, undefined, actor)).canCancel;
    const cancel = actor => post(path + '/cancel', commandBody(partial, { reason: 'Dừng phần còn lại' }), actor);
    const assign = warehouseIds => api('PUT', '/users/' + site.worker._id, { warehouseIds }, admin);
    assert.equal(await allowed(site.worker), true);
    assert.equal(await allowed(colleague), false);
    expectStatus(await assign([]));
    assert.equal(await allowed(colleague), true);
    expectStatus(await cancel(site.owner), 403);
    expectStatus(await cancel(fx.worker), 403);
    expectStatus(await assign([String(site.warehouse._id)]));
    expectStatus(await cancel(colleague), 403);
    expectStatus(await api('PATCH', '/users/' + site.worker._id + '/status', { isActive: false, reason: 'Nghỉ việc' }, admin));
    assert.equal(expectStatus(await cancel(colleague)).workflowStatus, 'CANCELLED');
    const saved = await m.TransferOrder.findById(order.id).orFail();
    assert.equal(String(saved.createdBy), String(site.worker._id));
    assert.equal(String(saved.cancelledBy), String(colleague._id));
    assert.equal(saved.cancelReason, 'Dừng phần còn lại');
    assert.deepEqual(await quantities(), [10, 10, 0]);
    assert.equal(await allowed(colleague), false);
  });

  test('BF03 UC-144 và UC-145 bảo vệ nhân viên cuối cùng khi còn phiếu nhập khác', async () => {
    const { worker, owner, warehouse, product, lot } = await createFixture();
    const admin = await warehouseAdmin();
    const receipt = expectStatus(await post('/goods-receipts/other', {
      operationKey: key(), warehouseId: String(warehouse._id), reason: 'Hàng tặng',
      lines: [{ productId: String(product._id), lotId: String(lot._id), enteredUnit: 'Viên', enteredQty: '2', qualityCode: 'GOOD' }],
    }, worker));
    const path = '/goods-receipts/other/' + enc(receipt.id);
    const account = '/users/' + worker._id;
    const blocked = async response => {
      const r = await response;
      expectStatus(r, 409);
      assert.equal(r.body.code, 'LAST_WAREHOUSE_STAFF');
      assert.ok(r.body.message.includes(receipt.id));
    };
    await blocked(api('PUT', account, { warehouseIds: [] }, admin));
    expectStatus(await post(path + '/submit', { operationKey: key(), expectedVersion: 1 }, worker));
    await blocked(api('PUT', account, { roleCode: 'SALES' }, admin));
    expectStatus(await post(path + '/approve', { operationKey: key(), expectedVersion: 2, decision: 'APPROVE', reason: 'Đã kiểm tra' }, owner));
    await blocked(api('PATCH', account + '/status', { isActive: false, reason: 'Nghỉ việc' }, admin));
    await newUser(worker.roleId._id, [warehouse._id]);
    expectStatus(await api('PUT', account, { warehouseIds: [] }, admin));
  });

  test('BF03 Nhân viên cùng kho tiếp tục lệnh, chặn thu hồi đồng thời người cuối cùng', async () => {
    const { site, path, lineId, order, quantities } = await receivedRelocation();
    const colleague = await newUser(site.worker.roleId._id, [site.warehouse._id]);
    const confirm = (actor, doc) => post(path + '/confirm', commandBody(doc, {
      lines: [{ lineId, actualQtyBase: '10' }],
    }), actor);
    const admin = await warehouseAdmin();
    const remove = worker => api('PUT', '/users/' + worker._id, { warehouseIds: [] }, admin);
    const first = expectStatus(await confirm(colleague, order));
    assert.equal(first.workflowStatus, 'PARTIAL');
    const actors = [site.worker, colleague];
    const results = await Promise.all(actors.map(remove));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409], results.map(show).join(' '));
    const removed = results.findIndex(r => r.status === 200);
    assert.equal(results[1 - removed].body.code, 'LAST_WAREHOUSE_STAFF');
    expectStatus(await confirm(actors[removed], first), 403);
    const remaining = actors[1 - removed];
    const replies = await Promise.all([confirm(remaining, first), confirm(remaining, first)]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 409], replies.map(show).join(' '));
    assert.deepEqual(await quantities(), [0, 20, 0]);
    const saved = await m.TransferOrder.findById(order.id).orFail();
    assert.equal(String(saved.createdBy), String(site.worker._id));
    assert.equal(String(saved.header.confirmedBy), String(remaining._id));
    assert.equal(saved.workflowStatus, 'CONFIRMED');
    expectStatus(await remove(remaining));
  });

  test('BF03 Kiểm kê theo kho, không phụ thuộc danh sách người đếm cũ', async () => {
    const site = await createFixture();
    const bin = await newLocation(site.warehouse);
    await seedStock(site.lot, bin, 10);
    const slip = await stocktakeSlip(site, bin);
    assert.deepEqual([...slip.header.assignedCounterIds], []);
    const admin = await warehouseAdmin();
    const path = '/stocktakes/' + enc(slip._id);
    const colleague = await newUser(site.worker.roleId._id, [site.warehouse._id]);
    const activate = actor => post(path + '/activate', commandBody(slip), actor);
    expectStatus(await activate(fx.worker), 403);
    expectStatus(await activate(site.owner), 403);
    const active = expectStatus(await activate(site.worker));
    // Historical assignments are neither grants nor restrictions.
    await m.Stocktake.updateOne({ _id: slip._id }, { $set: { 'header.assignedCounterIds': [site.worker._id] } });
    expectStatus(await api('GET', path + '/count-sheet', undefined, colleague));
    const snapshot = await m.StocktakeSnapshot.findOne({ stocktakeId: slip._id }).orFail();
    const count = actor => post(path + '/counts', commandBody(active, {
      targetType: 'STOCK', snapshotId: String(snapshot._id), countedQtyBase: '10',
    }), actor);
    expectStatus(await count(fx.worker), 403);
    expectStatus(await count(site.owner), 403);
    const counted = expectStatus(await count(colleague));
    expectStatus(await count(site.worker), 409);
    const saved = await m.StocktakeCount.findOne({ stocktakeId: slip._id }).orFail();
    assert.equal(String(saved.countedBy), String(colleague._id));
    const lock = actor => api('PATCH', '/users/' + actor._id + '/status', { isActive: false, reason: 'Nghỉ việc' }, admin);
    expectStatus(await lock(colleague));
    expectStatus(await lock(site.worker), 409);
    expectStatus(await api('PUT', '/users/' + site.worker._id, { roleCode: 'SALES' }, admin), 409);
    const reconcile = actor => post(path + '/reconcile', commandBody(counted), actor);
    expectStatus(await reconcile(colleague), 401);
    assert.equal(expectStatus(await reconcile(site.worker)).workflowStatus, 'RECONCILING');
    const blocked = await lock(site.worker);
    expectStatus(blocked, 409);
    assert.equal(blocked.body.code, 'LAST_WAREHOUSE_STAFF');
  });

  test('T2-14 Kiểm kê vẫn kích hoạt khi CRQ chỉ giữ theo số lượng', async () => {
    const { product, bin } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'));
    const slip = await stocktakeSlip(fx, bin);
    const activate = () => post(`/stocktakes/${enc(slip._id)}/activate`, commandBody(slip), fx.worker);
    assert.equal(expectStatus(await activate()).workflowStatus, 'COUNTING');
    assert.equal(expectStatus(await available([lineOf(product)]))[0].availableBase, '-10');
  });

  // 19/12/2026: Sales Staff release their draft so the warehouse can work on it; `draft: true` keeps it private.
  const releaseDraft = async (id, actor = fx.sales) => {
    const doc = await m.SalesGoodsIssue.findById(id).orFail();
    if (doc.workflowStatus !== 'DRAFT') return;
    const res = await post(`/goods-issues/${encodeURIComponent(String(id))}/release`, { idempotencyKey: key(), expectedVersion: doc.version }, actor);
    assert.ok(res.status >= 200 && res.status < 300, `${res.status} ${JSON.stringify(res.body)}`);
  };
  const orderIssue = async (order, qtyBase, actor = fx.sales, { draft = false } = {}) => {
    const res = await action(order, 'goods-issues', commandBody(order, {
      lines: [{ customerRequestLineId: String(order.items[0]._id), qtyBase }],
    }), actor);
    if (!draft && res.status >= 200 && res.status < 300) await releaseDraft(data(res).id, actor);
    return res;
  };

  async function firstIssuedBalance(order, actor = fx.sales) {
    const confirmed = await load(order._id);
    const receipt = expectStatus(await orderIssue(confirmed, String(confirmed.items[0].qtyBase), actor), 201);
    const issue = await m.SalesGoodsIssue.findById(receipt.id).orFail();
    return String(issue.items[0].sourceBalanceId);
  }

  test('T2-15 FIFO ưu tiên lần đầu lô vào kho dù balance hiện tại vào kệ muộn hơn', async () => {
    const old = await stockFixture(10);
    const freshLot = await createLot({ product: old.product, owner: fx.owner, piecesPerCarton: 10 });
    const fresh = await seedStock(freshLot, await newLocation(), 10);
    const receiving = await newLocation(fx.warehouse, { locationType: 'RECEIVING', isPickable: false });
    const oldReceipt = await seedStock(old.lot, receiving, 10);
    await recordEntry(oldReceipt, new Date('2026-01-01'));
    await recordEntry(fresh, new Date('2026-01-02'));
    await recordEntry(old.balance, new Date('2026-01-03'), oldReceipt);
    await m.InventoryBalance.updateOne({ _id: oldReceipt._id }, { $set: { quantityBase: '0' } });
    const order = await createOrder([lineOf(old.product)]);
    expectStatus(await action(order, 'confirm'));
    assert.equal(await firstIssuedBalance(order), String(old.balance._id));
  });

  // Bổ sung từ TEST_CASES_Phase2_DonBan.md (09/12/2026): case chưa có ở các test T2 phía trên.

  test('T2-01b Khả dụng: 100 dòng, dữ liệu sai, SP lạ, Sales chưa gán kho và không ghi gì', async () => {
    const { product, balance } = await stockFixture(10);
    const before = await m.StockReservation.countDocuments();
    const hundred = expectStatus(await available(Array.from({ length: 100 }, () => lineOf(product, 'Viên', '1'))));
    assert.deepEqual(hundred.map(row => [row.orderedBase, row.availableBase, row.shortageBase]), [['100', '10', '90']]);
    for (const enteredQty of ['0', '-1', 'abc', '1.1234567']) {
      const res = await available([lineOf(product, 'Viên', enteredQty)]);
      expectStatus(res, 400);
      assert.ok(fieldPaths(res).includes('body.lines.0.enteredQty'), `${enteredQty}: ${show(res)}`);
    }
    const empty = await available([]);
    expectStatus(empty, 400);
    assert.ok(fieldPaths(empty).includes('body.lines'), show(empty));
    const missingUnit = await available([without(lineOf(product), 'enteredUnit')]);
    assert.ok(fieldPaths(missingUnit).includes('body.lines.0.enteredUnit'), show(missingUnit));
    const unknown = await available([lineOf({ _id: new mongoose.Types.ObjectId() })]);
    assert.ok([400, 404].includes(unknown.status), show(unknown));
    expectStatus(await available([lineOf(pieceOnly, 'Hộp', '1')]), 400);
    assert.equal(expectStatus(await available([lineOf(product)], salesNoWarehouse))[0].availableBase, '10');
    assert.equal(await m.StockReservation.countDocuments(), before, '/availability chỉ đọc');
    assert.equal((await m.InventoryBalance.findById(balance._id)).version, 1);
  });

  test('T2-02b Xác nhận đơn hai dòng đúng bằng tồn, ngày giao đã qua; cùng key khác body → 409', async () => {
    const a = await stockFixture(20);
    const b = await stockFixture(5);
    const lines = [lineOf(a.product, 'Hộp', '2'), lineOf(b.product, 'Viên', '5')];
    let order = await createOrder(lines);
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $set: { 'header.neededOn': vnMidnight(daysAgo(3)) } });
    order = await load(order._id);
    const input = commandBody(order);
    expectStatus(await action(order, 'confirm', input));
    assert.equal(await reservations(order).countDocuments(), 0);
    for (const { balance } of [a, b]) assert.equal((await m.InventoryBalance.findById(balance._id)).version, 1);
    assert.deepEqual(expectStatus(await available(lines)).map(row => row.availableBase), ['0', '0']);
    expectStatus(await action(order, 'confirm', { ...input, expectedVersion: input.expectedVersion + 1 }), 409);
    assert.equal(await reservations(order).countDocuments(), 0);
  });

  test('T2-03b Thiếu rồi bổ sung hàng lên kệ, xác nhận lại bằng key mới thành công', async () => {
    const { product, lot } = await stockFixture(4);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'), 409);
    await seedStock(lot, await newLocation(), 6);
    expectStatus(await action(await load(order._id), 'confirm'));
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '10');
  });

  test('T2-05b, T2-06b Đơn sau lấy phần còn lại; hai đơn cùng đủ thì cả hai thành công', async () => {
    const { product, balance } = await stockFixture(10);
    const a = await createOrder([lineOf(product, 'Viên', '6')]);
    const b = await createOrder([lineOf(product, 'Viên', '4')], {}, salesB);
    expectStatus(await action(a, 'confirm'));
    expectStatus(await action(b, 'confirm', commandBody(b), salesB));
    assert.equal(await reservations(b).countDocuments(), 0);
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '10');

    const both = await stockFixture(10);
    const c = await createOrder([lineOf(both.product, 'Viên', '5')]);
    const d = await createOrder([lineOf(both.product, 'Viên', '5')], {}, salesB);
    const result = await Promise.all([action(c, 'confirm'), action(d, 'confirm', commandBody(d), salesB)]);
    assert.deepEqual(result.map(row => row.status), [200, 200], result.map(show).join('\n'));
    assert.equal(expectStatus(await available([lineOf(both.product)]))[0].committedBase, '10');
  });

  test('T2-06c Hai lần xác nhận song song cùng một đơn (hai key) chỉ giữ một lần', async () => {
    const { product } = await stockFixture(30);
    const order = await createOrder([lineOf(product)]);
    const result = await Promise.all([action(order, 'confirm'), action(order, 'confirm')]);
    const statuses = result.map(row => row.status).sort();
    assert.equal(statuses[0], 200, result.map(show).join('\n'));
    assert.ok([400, 409].includes(statuses[1]), result.map(show).join('\n'));
    assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '10');
    assert.equal((await load(order._id)).version, 2);
  });

  test('T2-08b Ba vòng xác nhận/đưa về nháp; sửa vượt tồn → 409; bỏ dòng thì không còn giữ dòng đó', async () => {
    const a = await stockFixture(10);
    const b = await stockFixture(2);
    const order = await createOrder([lineOf(a.product), lineOf(b.product, 'Viên', '2')]);
    for (let round = 0; round < 3; round += 1) {
      if (round === 0) expectStatus(await action(order, 'confirm'));
      else await confirmEdited(await load(order._id));
      expectStatus(await action(await load(order._id), 'reopen'));
    }
    assert.equal(await reservations(order).countDocuments(), 0);

    let draft = await load(order._id);
    const [lineA, lineB] = savedLines(draft);
    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...lineA, enteredQty: '11' }, lineB] })));
    expectStatus(await action(await load(order._id), 'confirm'), 409);
    draft = await load(order._id);
    assert.equal(draft.workflowStatus, 'DRAFT');
    assert.equal(openQty(await reservations(order)), 0);

    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...lineA, enteredQty: '10' }] })));
    await confirmEdited(await load(order._id));
    assert.equal(expectStatus(await available([lineOf(a.product)]))[0].committedBase, '10');
    assert.equal(expectStatus(await available([lineOf(b.product)]))[0].committedBase, '0');
  });

  test('T2-10b Lý do hủy tối đa 2000 ký tự', async () => {
    const order = await createOrder([lineOf(pieceOnly, 'Viên', '1')]);
    const tooLong = await action(order, 'cancel', commandBody(order, { reason: 'x'.repeat(2001) }));
    expectStatus(tooLong, 400);
    assert.ok(fieldPaths(tooLong).includes('body.reason'), show(tooLong));
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'x'.repeat(2000) })));
  });

  test('T2-11b Thứ tự lỗi (phạm vi → version → trạng thái), đơn không tồn tại, Owner đọc đủ dòng và giữ', async () => {
    const { product, bin } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    assert.deepEqual(expectStatus(await getOrder(order)).items[0].holds, [], 'Nháp chưa giữ gì');
    expectStatus(await action(order, 'confirm', commandBody(order, { expectedVersion: 99 }), salesB), 409);
    expectStatus(await action(order, 'reopen', commandBody(order, { expectedVersion: 99 })), 409);
    expectStatus(await action({ _id: new mongoose.Types.ObjectId() }, 'confirm', { idempotencyKey: key(), expectedVersion: 1 }), 404);
    expectStatus(await action(order, 'confirm'));
    const detail = expectStatus(await getOrder(order, fx.owner));
    assert.equal(detail.items.length, 1);
    assert.deepEqual(detail.items[0].holds, []);
    assert.equal(detail.lineProgress[0].availableQtyBase, '10');
  });

  test('T2-13b Thiếu hàng khi xác nhận tính số thùng theo hệ số đã lưu trên dòng', async () => {
    const { product } = await stockFixture(9);
    const order = await createOrder([lineOf(product, 'Hộp', '2')]);
    await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });
    const res = await action(order, 'confirm');
    expectStatus(res, 409);
    const [row] = res.body.details.lines;
    assert.equal(row.orderedBase, '20');
    assert.equal(row.shortageBase, '11');
    assert.equal(row.shortageInEnteredUnit, '2', 'ceil(11 / 10), không phải ceil(11 / 12)');
  });

  test('T2-14b Kiểm kê kệ không có giữ vẫn kích hoạt được khi CRQ giữ ở kệ khác', async () => {
    const site = await createFixture();
    const product = await newProduct();
    const lot = await createLot({ product, owner: site.owner, piecesPerCarton: 10 });
    await seedStock(lot, await newLocation(site.warehouse), 10);
    const other = await newProduct();
    const otherLot = await createLot({ product: other, owner: site.owner, piecesPerCarton: 10 });
    const freeBin = await newLocation(site.warehouse);
    await seedStock(otherLot, freeBin, 5);
    expectStatus(await action(await createOrder([lineOf(product)]), 'confirm'));
    const slip = await stocktakeSlip(site, freeBin);
    assert.equal(expectStatus(await post(`/stocktakes/${enc(slip._id)}/activate`, commandBody(slip), site.worker)).workflowStatus, 'COUNTING');
  });

  test('T2-15b FIFO: cùng lô thì balance vào trước; lô không có dòng nhập xếp cuối; lô nhập lại tính lần đầu', async () => {
    // Cùng lô: q tạo trước nhưng vào kệ sau p.
    const same = await stockFixture(10);
    const later = await seedStock(same.lot, await newLocation(), 10);
    await recordEntry(same.balance, new Date('2026-01-01'));
    await recordEntry(later, new Date('2026-01-04'), same.balance);
    const first = await createOrder([lineOf(same.product, 'Viên', '5')]);
    expectStatus(await action(first, 'confirm'));
    assert.equal(await firstIssuedBalance(first), String(same.balance._id));

    // Lô Y tạo trước, không có movement nhập; lô X có movement nhập → X trước.
    const y = await stockFixture(10);
    const xLot = await createLot({ product: y.product, owner: fx.owner, piecesPerCarton: 10 });
    const x = await seedStock(xLot, await newLocation(), 10);
    await recordEntry(x, new Date('2026-02-01'));
    const second = await createOrder([lineOf(y.product, 'Viên', '5')]);
    expectStatus(await action(second, 'confirm'));
    assert.equal(await firstIssuedBalance(second), String(x._id));

    // Lô A vào kho 01/03 rồi hết; lô B vào 02/03; lô A nhập lại 03/03 → vẫn lấy A trước.
    const a = await stockFixture(10);
    await recordEntry(a.balance, new Date('2026-03-01'));
    await m.InventoryBalance.updateOne({ _id: a.balance._id }, { $set: { quantityBase: '0' } });
    const bLot = await createLot({ product: a.product, owner: fx.owner, piecesPerCarton: 10 });
    const b = await seedStock(bLot, await newLocation(), 10);
    await recordEntry(b, new Date('2026-03-02'));
    const again = await seedStock(a.lot, await newLocation(), 10);
    await recordEntry(again, new Date('2026-03-03'));
    const third = await createOrder([lineOf(a.product, 'Viên', '5')]);
    expectStatus(await action(third, 'confirm'));
    assert.equal(await firstIssuedBalance(third), String(again._id));
  });


  test('T2-01d Thiếu theo ĐVT diện tích giữ số lẻ, không làm tròn lên', async () => {
    const { product } = await stockFixture(10, { lengthMm: '500', widthMm: '500' });
    await m.Conversion.create({
      productId: product._id, uomId: 'Mét vuông', basePerUnit: '4', validFrom: new Date(0), version: 1,
      verificationReference: 'Tự tính từ kích thước sản phẩm', createdBy: fx.owner._id,
    });
    const [row] = expectStatus(await available([lineOf(product, 'Mét vuông', '3')]));
    assert.deepEqual([row.orderedBase, row.availableBase, row.shortageBase, row.shortageInEnteredUnit], ['12', '10', '2', '0.5']);
  });

  test('T2-06d Tranh hàng song song lặp 10 lần: không lần nào giữ vượt tồn', async () => {
    for (let round = 0; round < 10; round += 1) {
      const { product, balance } = await stockFixture(10);
      const a = await createOrder([lineOf(product, 'Viên', '8')]);
      const b = await createOrder([lineOf(product, 'Viên', '8')], {}, salesB);
      const result = await Promise.all([action(a, 'confirm'), action(b, 'confirm', commandBody(b), salesB)]);
      assert.deepEqual(result.map(row => row.status).sort(), [200, 409], `vòng ${round}: ${result.map(show).join('\n')}`);
      assert.equal(expectStatus(await available([lineOf(product)]))[0].committedBase, '8', `vòng ${round}`);
    }
  });

  test('T2-06e Hai đơn khoá hai kho theo thứ tự ngược nhau chạy song song, không treo', { timeout: 30_000 }, async () => {
    const second = await createFixture();
    const site = async (lotOwner, firstWarehouse, secondWarehouse) => {
      const product = await newProduct();
      const lot = await createLot({ product, owner: lotOwner, piecesPerCarton: 10 });
      const early = await seedStock(lot, await newLocation(firstWarehouse), 5);
      const late = await seedStock(lot, await newLocation(secondWarehouse), 5);
      await recordEntry(early, new Date('2026-04-01'));
      await recordEntry(late, new Date('2026-04-02'));
      return product;
    };
    const p = await site(fx.owner, fx.warehouse, second.warehouse);
    const q = await site(fx.owner, second.warehouse, fx.warehouse);
    const a = await createOrder([lineOf(p)]);
    const b = await createOrder([lineOf(q)], {}, salesB);
    const result = await Promise.all([action(a, 'confirm'), action(b, 'confirm', commandBody(b), salesB)]);
    assert.deepEqual(result.map(row => row.status), [200, 200], result.map(show).join('\n'));
    assert.deepEqual(expectStatus(await available([lineOf(p), lineOf(q)])).map(row => row.committedBase), ['10', '10']);
  });

  test('T2-09c Hàng giữ bị chuyển hai lần liên tiếp: holds vẫn đủ 10, nhả hết cả cây', async () => {
    const { product, balance, bin } = await stockFixture(10);
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [{
      packagingState: 'LOOSE', quantityBase: '10', volumeUpperBoundMm3: '9000000', createdBy: fx.owner._id,
    }] } });
    const s2 = await newLocation();
    const s3 = await newLocation();
    const lines = [lineOf(product)];
    const order = await createOrder(lines);
    expectStatus(await action(order, 'confirm'));
    await m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: order._id, itemId: order.items[0]._id },
      balanceId: balance._id, reservedQty: '10', creationKey: key(), createdBy: fx.sales._id,
    });
    const moved = await relocate(balance, s2, 4);
    await relocate(moved, s3, 2);
    const detail = expectStatus(await getOrder(order));
    assert.deepEqual(Object.fromEntries(detail.items[0].holds.map(row => [row.locationCode, row.qtyBase])), {
      [bin.code]: '6', [s2.code]: '2', [s3.code]: '2',
    });
    expectStatus(await action(await load(order._id), 'reopen'));
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '10');
  });

  test('T2-12b Đọc đơn bằng số chứng từ cho kết quả như đọc bằng id', async () => {
    const order = await createOrder([lineOf(pieceOnly, 'Viên', '1')]);
    const byId = expectStatus(await getOrder(order));
    const byNo = expectStatus(await getOrder({ _id: order.documentNo }));
    assert.equal(String(byNo._id ?? byNo.id), String(byId._id ?? byId.id));
  });

  test('T2-14c Kệ đang khoá kiểm kê không được dùng để giữ hàng', async () => {
    const { product, lot, balance } = await stockFixture(10);
    const frozenBin = await newLocation();
    const frozen = await seedStock(lot, frozenBin, 10);
    await recordEntry(frozen, new Date('2026-05-01'));
    await recordEntry(balance, new Date('2026-05-02'));
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: frozenBin._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: fx.owner._id, status: 'LOCKED', version: 1,
    });
    expectStatus(await action(await createOrder([lineOf(product, 'Viên', '11')]), 'confirm'), 409);
    const order = await createOrder([lineOf(product, 'Viên', '10')]);
    expectStatus(await action(order, 'confirm'));
    assert.equal(await reservations(order).countDocuments(), 0);
  });

  test('T2-04b (ghi nhận) /inventory với vị trí khoá kiểm kê so với /availability', async (t) => {
    const { product, bin } = await stockFixture(10);
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: bin._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: fx.owner._id, status: 'LOCKED', version: 1,
    });
    const url = `/inventory?warehouseId=${fx.warehouse._id}&locationId=${bin._id}`;
    const row = expectStatus(await api('GET', url, undefined, fx.owner)).items.find(item => item.productId === String(product._id));
    const availability = expectStatus(await available([lineOf(product)]))[0].availableBase;
    assert.equal(availability, '0');
    const exported = expectStatus(await api('GET', '/inventory/export?locationId=' + bin._id, undefined, fx.owner));
    assert.equal(exported.total, 0);
    assert.deepEqual(exported.items, []);
    t.diagnostic(`/inventory availableQtyBase=${row?.availableQtyBase ?? 'không có dòng'}; /availability=${availability}`);
  });

  test('T2-15c Lập lệnh đúng kho của Sales; tồn đầu kỳ cũng là lần nhập đầu', async () => {
    const second = await createFixture();
    const tie = await stockFixture(10);
    const other = await seedStock(tie.lot, await newLocation(second.warehouse), 10);
    const sameDay = new Date('2026-06-01');
    await recordEntry(tie.balance, sameDay);
    await recordEntry(other, sameDay);
    for (const [actor, balance] of [[fx.sales, tie.balance], [second.sales, other]]) {
      const order = await createOrder([lineOf(tie.product, 'Viên', '1')], {}, actor);
      expectStatus(await action(order, 'confirm', commandBody(order), actor));
      assert.equal(await firstIssuedBalance(order, actor), String(balance._id));
    }

    const opening = await stockFixture(10);
    const receiptLot = await createLot({ product: opening.product, owner: fx.owner, piecesPerCarton: 10 });
    const received = await seedStock(receiptLot, await newLocation(), 10);
    await recordEntry(received, new Date('2026-06-03'));
    await recordEntry(opening.balance, new Date('2026-06-02'), undefined, 'opening_stocks');
    const order = await createOrder([lineOf(opening.product, 'Viên', '5')]);
    expectStatus(await action(order, 'confirm'));
    assert.equal(await firstIssuedBalance(order), String(opening.balance._id));
  });

  test('T1-01 Sales tạo CRQ hợp lệ → 201, trả receipt; CRQ lưu DRAFT không có header.flow, không lô, không giữ hàng; dữ liệu còn flow cũ chạy đồng nhất', async () => {
    const res = await create(orderBody([lineOf(fx.product, 'Hộp', '2')]));
    assert.equal(res.status, 201, show(res));
    const receipt = data(res);
    assert.ok(receipt.id);
    assert.ok(receipt.operationId);
    assert.equal(receipt.version, 1);
    assert.equal(receipt.workflowStatus, 'DRAFT');
    assert.equal(receipt.replayed, false);

    const order = await load(receipt.id);
    const raw = await m.CustomerRequest.collection.findOne({ _id: order._id });
    assert.equal(order.workflowStatus, 'DRAFT');
    assert.equal(String(raw.header.warehouseId), String(fx.warehouse._id));
    assert.equal(raw.header.flow, undefined);
    assert.equal('flow' in raw.header, false);
    assert.equal(order.header.customerName, 'Khách thử');
    assert.equal(order.header.customerPhone, '0900000000');
    assert.equal(order.header.deliveryAddressSnapshot, '1 Lê Lợi, Quận 1');
    assert.equal(order.note, 'Ghi chú thử', 'note ghi vào field gốc (header không có note)');
    assert.equal(order.header.neededOn.getTime(), vnMidnight(today()).getTime(), 'lưu nửa đêm giờ VN (S20)');
    assert.equal(String(order.createdBy), String(fx.sales._id));
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].enteredUnit, 'Hộp');
    assert.equal(decimal(order.items[0].qtyBase), 20);
    assert.ok(!order.items[0].lotId, 'CRQ không chọn lô (S2)');
    assert.equal(await m.DeliverySchedule.countDocuments({ customerRequestId: order._id }), 0);
    assert.equal(await m.StockReservation.countDocuments({ 'demandRef.documentId': order._id }), 0);

    const detail = expectStatus(await getOrder(order));
    assert.equal(detail.header.flow, undefined);
    assert.equal('flow' in detail.header, false);
    const listed = expectStatus(await api('GET', `/customer-requests?q=${encodeURIComponent(order.documentNo)}`, undefined, fx.sales));
    const listedRow = listed.items.find(row => String(row._id ?? row.id) === String(order._id));
    assert.ok(listedRow);
    assert.equal(listedRow.header?.flow, undefined);
    for (const oldField of ['deliveryCount', 'latestPlannedOn', 'hasOnHoldDo']) {
      assert.equal(oldField in listedRow, false, `danh sách CRQ không còn ${oldField}`);
    }

    const { product: stockedProduct } = await stockFixture(10);
    let residual = await withResidualFlow(await createOrder([lineOf(stockedProduct, 'Viên', '4')]));
    const residualDetail = expectStatus(await getOrder(residual));
    assert.equal(residualDetail.header.flow, undefined);
    assert.equal('flow' in residualDetail.header, false);
    const residualList = expectStatus(await api('GET', `/customer-requests?q=${encodeURIComponent(residual.documentNo)}`, undefined, fx.sales));
    const residualRow = residualList.items.find(row => String(row._id ?? row.id) === String(residual._id));
    assert.ok(residualRow);
    assert.equal(residualRow.header?.flow, undefined);
    expectStatus(await api('PUT', `/customer-requests/${enc(residual._id)}`, updateBody(residual, { customerName: 'Khách còn flow cũ' }), fx.sales));
    residual = await load(residual._id);
    await confirmEdited(residual);
    residual = await load(residual._id);
    expectStatus(await action(residual, 'reopen'));
    residual = await load(residual._id);
    expectStatus(await action(residual, 'cancel', commandBody(residual, { reason: 'Hủy dữ liệu cũ' })));
  });

  test('T1-02 Thiếu tên khách / số điện thoại / ngày giao / dòng → 400 có fieldErrors đúng trường', async () => {
    const valid = orderBody([lineOf(fx.product)]);
    for (const [body, path] of [
      [without(valid, 'customerName'), 'body.customerName'],
      [{ ...valid, customerName: '   ' }, 'body.customerName'],
      [without(valid, 'customerPhone'), 'body.customerPhone'],
      [{ ...valid, customerPhone: '   ' }, 'body.customerPhone'],
      [without(valid, 'neededOn'), 'body.neededOn'],
      [{ ...valid, lines: [] }, 'body.lines'],
      [{ ...valid, lines: [lineOf(fx.product, 'Viên', '0')] }, 'body.lines.0.enteredQty'],
      [{ ...valid, lines: [lineOf(fx.product, 'Viên', 'abc')] }, 'body.lines.0.enteredQty'],
    ]) {
      const res = await create(body);
      assert.equal(res.status, 400, show(res));
      assert.ok(fieldPaths(res).includes(path), `cần lỗi ở ${path}: ${show(res)}`);
    }
  });

  test('T1-03 Ngày giao dự kiến: hôm qua → 400, hôm nay → 201, sai dạng → 400; sửa nháp được giữ ngày đã qua (S20)', async () => {
    const yesterday = await create(orderBody([lineOf(fx.product)], { neededOn: daysAgo(1) }));
    assert.equal(yesterday.status, 400, show(yesterday));

    for (const neededOn of ['2026-13-01', `${today()}T10:00:00+07:00`]) {
      const res = await create(orderBody([lineOf(fx.product)], { neededOn }));
      assert.equal(res.status, 400, show(res));
      assert.ok(fieldPaths(res).includes('body.neededOn'), show(res));
    }

    // A draft created on an earlier day: its saved date is now in the past.
    let order = await createOrder([lineOf(fx.product)]);
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $set: { 'header.neededOn': vnMidnight(daysAgo(1)) } });
    order = await load(order._id);

    const keep = await update(order, updateBody(order, { customerName: 'Khách đổi tên' }));
    assert.equal(keep.status, 200, `giữ nguyên ngày đã lưu thì được lưu: ${show(keep)}`);
    order = await load(order._id);
    assert.equal(saigonDateOnly(order.header.neededOn), daysAgo(1));

    const older = await update(order, updateBody(order, { neededOn: daysAgo(2) }));
    assert.equal(older.status, 400, `đổi sang ngày khác đã qua: ${show(older)}`);

    const moved = await update(order, updateBody(order, { neededOn: today() }));
    assert.equal(moved.status, 200, show(moved));
    assert.equal((await load(order._id)).header.neededOn.getTime(), vnMidnight(today()).getTime());
  });

  test('T1-04 Hai dòng cùng SP → 400; sửa nháp theo id dòng (G3): id lạ/trùng → 400, dòng không gửi bị xoá, dòng có id giữ _id', async () => {
    const duplicate = await create(orderBody([lineOf(fx.product), lineOf(fx.product, 'Hộp', '1')]));
    assert.equal(duplicate.status, 400, show(duplicate));

    const order = await createOrder([lineOf(fx.product, 'Viên', '10'), lineOf(pieceOnly, 'Viên', '5')]);
    const [first, second] = savedLines(order);

    const foreign = await update(order, updateBody(order, { lines: [{ ...first, id: key() }] }));
    assert.equal(foreign.status, 400, `id dòng không thuộc CRQ: ${show(foreign)}`);
    const twice = await update(order, updateBody(order, { lines: [first, { ...first }] }));
    assert.equal(twice.status, 400, `cùng id hai lần: ${show(twice)}`);
    assert.equal((await load(order._id)).version, 1, 'lệnh lỗi không đổi CRQ');

    const res = await update(order, updateBody(order, { lines: [{ ...first, enteredQty: '12' }] }));
    assert.equal(res.status, 200, show(res));
    const saved = await load(order._id);
    assert.equal(saved.items.length, 1, `dòng ${second.id} không gửi lên phải bị xoá`);
    assert.equal(String(saved.items[0]._id), first.id);
    assert.equal(decimal(saved.items[0].qtyBase), 12);

    const added = await update(saved, updateBody(saved, { lines: [...savedLines(saved), lineOf(pieceOnly, 'Viên', '3')] }));
    assert.equal(added.status, 200, show(added));
    const withNew = await load(order._id);
    assert.equal(withNew.items.length, 2);
    assert.equal(String(withNew.items[0]._id), first.id);
    assert.notEqual(String(withNew.items[1]._id), second.id, 'dòng mới (không id) có _id mới');
  });

  test('T1-05 SP không có thùng + BOX → 400; số thùng lẻ → 400 như RR (S19); viên lẻ trên SP không bắt viên nguyên → 201', async () => {
    const noCarton = await create(orderBody([lineOf(pieceOnly, 'Hộp', '1')]));
    assert.equal(noCarton.status, 400, show(noCarton));
    assert.equal((await create(orderBody([lineOf(pieceOnly, 'Viên', '4')]))).status, 201);

    const fractional = await create(orderBody([lineOf(fx.product, 'Hộp', '2.5')]));
    assert.equal(fractional.status, 400, show(fractional));
    assert.match(fractional.body.message, /Số hộp phải là số nguyên/);

    const order = await createOrder([lineOf(fx.product, 'Hộp', '2')]);
    assert.equal(decimal(order.items[0].qtyBase), 20);
    const [line] = savedLines(order);
    const edited = await update(order, updateBody(order, { lines: [{ ...line, enteredQty: '2.5' }] }));
    assert.equal(edited.status, 400, show(edited));
    assert.match(edited.body.message, /Số hộp phải là số nguyên/);

    const loose = await create(orderBody([lineOf(looseProduct, 'Viên', '2.5')]));
    assert.equal(loose.status, 201, show(loose));
  });

  test('T1-06 Warehouse, Owner, Accountant và Sales chưa gán kho không tạo được CRQ, Warehouse không đọc được CRQ', async () => {
    for (const actor of [fx.worker, fx.owner, fx.accountant, salesNoWarehouse]) {
      const res = await create(orderBody([lineOf(fx.product)]), actor);
      assert.equal(res.status, 403, show(res));
    }
    const order = await createOrder([lineOf(fx.product)]);
    assert.equal((await api('GET', '/customer-requests', undefined, fx.worker)).status, 403);
    assert.equal((await api('GET', `/customer-requests/${enc(order._id)}`, undefined, fx.worker)).status, 403);
  });

  test('T7-02 Warehouse bị chặn API Yêu cầu khách hàng nhưng đọc được phiếu khách trả có nguồn xuất bán', async () => {
    const { product, lot, balance } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'));
    const item = {
      lineNo: 1, productId: product._id, lotId: lot._id, productNameSnapshot: product.name,
      enteredUnit: 'Viên', baseUnitSnapshot: 'Viên', baseUnitsPerUnit: '1', enteredQty: '1', qtyBase: '1',
    };
    const header = { warehouseId: fx.warehouse._id };
    const issue = await m.SalesGoodsIssue.create({
      documentNo: `PXB-TEST-${key()}`, workflowStatus: 'POSTED', version: 1, createdBy: fx.worker._id,
      header: { ...header, fulfillmentMode: 'DIRECT', customerRequestId: order._id },
      items: [{ ...item, lineKind: 'STANDARD', customerRequestItemId: order.items[0]._id, sourceBalanceId: balance._id }],
    });
    const customerReturn = await m.CustomerReturn.create({
      documentNo: `CR-TEST-${key()}`, workflowStatus: 'OPEN', version: 1, createdBy: fx.sales._id, header,
      items: [{
        ...item, lineKind: 'CUSTOMER_RETURN',
        details: { originalIssueLineId: issue.items[0]._id, reason: 'Khách trả một viên' },
        sources: [{
          subjectCollection: 'sales_goods_issues', relationCode: 'RETURN_SOURCE', documentId: issue._id,
          itemId: issue.items[0]._id, linkedQty: '1',
        }],
      }],
    });

    expectStatus(await api('GET', '/customer-requests', undefined, fx.worker), 403);
    expectStatus(await getOrder(order, fx.worker), 403);
    const url = `/customer-returns/${enc(customerReturn._id)}`;
    const warehouseView = expectStatus(await api('GET', url, undefined, fx.worker));
    const ownerView = expectStatus(await api('GET', url, undefined, fx.owner));

    assert.equal(warehouseView.documentNo, customerReturn.documentNo);
    assert.deepEqual(warehouseView.sourceIssues, [{ id: String(issue._id), documentNo: issue.documentNo }]);
    assert.deepEqual(warehouseView.sourceOrders, []);
    assert.ok(!JSON.stringify(warehouseView).includes(order.documentNo));
    assert.deepEqual(ownerView.sourceOrders, [{ id: String(order._id), documentNo: order.documentNo }]);
  });

  test('Sales cùng xử lý yêu cầu và xem lịch sử riêng của đơn trong cùng kho theo thứ tự mới nhất trước', async () => {
    const { product } = await stockFixture(10);
    const order = await createOrder([lineOf(product, 'Viên', '4')], { customerName: 'Khách ban đầu' });
    const detail = expectStatus(await getOrder(order, salesB));
    assert.equal(detail.header.customerName, 'Khách ban đầu');

    const body = updateBody(order, {
      customerName: 'Khách đã sửa', lines: [{ ...savedLines(order)[0], enteredQty: '5' }],
    });
    expectStatus(await update(order, body, salesB));
    assert.equal(expectStatus(await update(order, body, salesB)).replayed, true);
    const edited = await load(order._id);
    assert.equal(edited.workflowStatus, 'DRAFT');
    assert.equal(expectStatus(await getOrder(order, salesB)).requiresApproval, true);
    assert.equal(expectStatus(await action(edited, 'confirm', commandBody(edited), salesB)).workflowStatus, 'PENDING_APPROVAL');
    const stock = expectStatus(await post('/customer-requests/availability', {
      lines: [lineOf(product)], excludeOrderId: String(order._id),
    }, salesB));
    assert.equal(stock[0].availableBase, '10');

    // A later action on a different request must not appear in this timeline.
    await createOrder([lineOf(product)], {}, salesB);
    const path = `/customer-requests/${enc(order._id)}/activity`;
    const history = expectStatus(await api('GET', path, undefined, salesB));
    assert.equal(history.id, String(order._id));
    assert.deepEqual(history.events.map(event => event.action), [
      'CONFIRM_CUSTOMER_REQUEST', 'UPDATE_CUSTOMER_REQUEST', 'CREATE_CUSTOMER_REQUEST',
    ]);
    const [confirmed, updated, created] = history.events;
    assert.deepEqual([confirmed.actor.id, updated.actor.id, created.actor.id], [String(salesB._id), String(salesB._id), String(fx.sales._id)]);
    assert.deepEqual([confirmed.statusBefore, confirmed.statusAfter], ['DRAFT', 'PENDING_APPROVAL']);
    assert.deepEqual([updated.versionBefore, updated.versionAfter], [1, 2]);
    assert.deepEqual([updated.before.customerName, updated.after.customerName], ['Khách ban đầu', 'Khách đã sửa']);
    assert.deepEqual([updated.before.lines[0].enteredQty, updated.after.lines[0].enteredQty], ['4', '5']);
    assert.deepEqual(expectStatus(await api('GET', path, undefined, fx.sales)), history);
  });

  test('Yêu cầu giữ kho ban đầu khi người lập chuyển kho và chặn Sales ngoài kho ở mọi thao tác', async () => {
    const creator = await newUser(fx.sales.roleId._id, [fx.warehouse._id]);
    const order = await createOrder([lineOf(fx.product)], {}, creator);
    const path = `/customer-requests/${enc(order._id)}`;
    await m.User.updateOne({ _id: creator._id }, { $set: { warehouseIds: salesElsewhere.warehouseIds } });
    for (const actor of [creator, salesElsewhere, salesNoWarehouse]) {
      expectStatus(await getOrder(order, actor), 404);
      expectStatus(await api('GET', path + '/activity', undefined, actor), 404);
      expectStatus(await update(order, updateBody(order), actor), 404);
      expectStatus(await api('PUT', path, updateBody(order), actor), 404);
      expectStatus(await post('/customer-requests/availability', {
        lines: [lineOf(fx.product)], excludeOrderId: String(order._id),
      }, actor), 404);
      for (const command of ['confirm', 'reopen', 'cancel', 'close-short']) {
        const fields = ['cancel', 'close-short'].includes(command) ? { reason: 'Khác kho' } : {};
        expectStatus(await action(order, command, commandBody(order, fields), actor), 404);
      }
      const list = await api('GET', `/customer-requests?q=${enc(order.documentNo)}`, undefined, actor);
      expectStatus(list);
      assert.ok(!ids(list).includes(String(order._id)));
    }
    for (const actor of [fx.sales, fx.owner, fx.accountant]) {
      expectStatus(await getOrder(order, actor));
      assert.equal(expectStatus(await api('GET', path + '/activity', undefined, actor)).events.length, 1);
    }
    expectStatus(await update(order, updateBody(order, { customerName: 'Cùng kho sửa' }), salesB));
    const saved = await load(order._id);
    assert.equal(saved.version, 2);
    assert.equal(String(saved.header.warehouseId), String(fx.warehouse._id));
    expectStatus(await getOrder(saved, creator), 404);
  });

  test('Đơn cũ chưa ghi kho dùng kho người lập để lọc danh sách, đọc lịch sử và sửa đơn', async () => {
    const order = await createOrder([lineOf(fx.product)]);
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $unset: { 'header.warehouseId': 1 } });
    for (const actor of [salesB, salesElsewhere, salesNoWarehouse]) {
      const allowed = actor === salesB;
      const list = await api('GET', `/customer-requests?q=${enc(order.documentNo)}`, undefined, actor);
      expectStatus(list);
      assert.equal(ids(list).includes(String(order._id)), allowed);
      expectStatus(await getOrder(order, actor), allowed ? 200 : 404);
      expectStatus(await api('GET', `/customer-requests/${enc(order._id)}/activity`, undefined, actor), allowed ? 200 : 404);
    }
    expectStatus(await update(order, updateBody(order), salesElsewhere), 404);
    expectStatus(await update(order, updateBody(order, { customerName: 'Đơn cũ đã sửa' }), salesB));
    const saved = await load(order._id);
    assert.equal(saved.header.customerName, 'Đơn cũ đã sửa');
    assert.equal(String(saved.header.warehouseId), String(fx.warehouse._id));
  });

  test('T1-07 Hai Sales sửa cùng bản nháp, tăng version sau mỗi lần sửa, chặn version cũ và đơn đã xác nhận', async () => {
    const order = await createOrder([lineOf(fx.product)]);
    const res = await update(order, updateBody(order, { customerName: 'Khách đã sửa', customerPhone: '0911111111' }));
    assert.equal(res.status, 200, show(res));
    assert.equal(data(res).version, 2);
    assert.equal(data(res).workflowStatus, 'DRAFT');
    const saved = await load(order._id);
    assert.equal(saved.version, 2);
    assert.equal(saved.header.customerName, 'Khách đã sửa');
    assert.equal(saved.header.customerPhone, '0911111111');

    const stale = await update(order, updateBody(order, { customerName: 'Bản cũ' }));
    assert.equal(stale.status, 409, show(stale));

    const other = await update(saved, updateBody(saved, { customerName: 'Người khác' }), salesB);
    assert.equal(expectStatus(other).version, 3);
    const shared = await load(order._id);
    assert.equal(String(shared.createdBy), String(fx.sales._id));
    assert.equal(String(shared.updatedBy), String(salesB._id));

    // Set the state directly to isolate the draft-editing guard.
    await m.CustomerRequest.collection.updateOne({ _id: order._id }, { $set: { workflowStatus: 'CONFIRMED' } });
    const confirmed = await load(order._id);
    const locked = await update(confirmed, updateBody(confirmed, { customerName: 'Sau xác nhận' }));
    assert.equal(locked.status, 400, `sai trạng thái trả 400 như RR (G6): ${show(locked)}`);
    assert.equal((await load(order._id)).header.customerName, 'Người khác');
  });

  test('T1-08 Gửi lại cùng key cùng body → 200 replayed, không tạo CRQ mới; cùng key khác body → 409', async () => {
    const body = orderBody([lineOf(fx.product)]);
    const first = await create(body);
    assert.equal(first.status, 201, show(first));
    const before = await m.CustomerRequest.countDocuments({ createdBy: fx.sales._id });

    const again = await create(body);
    assert.equal(again.status, 200, show(again));
    assert.equal(data(again).replayed, true);
    assert.equal(data(again).id, data(first).id);

    const changed = await create({ ...body, customerName: 'Khách khác' });
    assert.equal(changed.status, 409, show(changed));
    assert.equal(await m.CustomerRequest.countDocuments({ createdBy: fx.sales._id }), before);

    const order = await load(data(first).id);
    const edit = updateBody(order, { customerName: 'Sửa một lần' });
    assert.equal((await update(order, edit)).status, 200);
    const replayed = await update(order, edit);
    assert.equal(replayed.status, 200, show(replayed));
    assert.equal(data(replayed).replayed, true);
    assert.equal((await load(order._id)).version, 2);
  });

  test('T1-09 Tìm SP cho form: Sales (kể cả không được gán kho) → 200; Warehouse → 403', async () => {
    for (const actor of [fx.sales, salesNoWarehouse]) {
      const search = await api('GET', `/customer-requests/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, actor);
      assert.equal(search.status, 200, show(search));
      assert.ok(JSON.stringify(search.body).includes(String(fx.product._id)), 'kết quả có SP cần tìm');
      const detail = await api('GET', `/customer-requests/options/products/${fx.product._id}`, undefined, actor);
      assert.equal(detail.status, 200, show(detail));
      assert.ok(JSON.stringify(detail.body).includes('Hộp'), 'có đơn vị thùng');
      const body = { productIds: [String(fx.product._id), String(fx.product._id)] };
      for (const path of ['/customer-requests/options/products', '/replenishments/options/products']) {
        const products = expectStatus(await api('POST', path, body, actor));
        assert.deepEqual(products, [detail.body.data]);
      }
    }
    expectStatus(await api('POST', '/customer-requests/options/products', { productIds: [String(fx.product._id)] }, fx.worker), 403);
    expectStatus(await api('POST', '/customer-requests/options/products', { productIds: [] }, fx.sales), 400);
    const denied = await api('GET', `/customer-requests/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, fx.worker);
    assert.equal(denied.status, 403, show(denied));
  });

  test('T1-10 Sửa nháp giữ hệ số đã lưu khi cùng SP + ĐVT, kể cả đổi SL; đổi ĐVT mới quy đổi lại; _id dòng không đổi (K3)', async () => {
    const product = await newProduct({ name: 'Gạch đổi quy cách' });
    await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    let order = await createOrder([lineOf(product, 'Hộp', '10')]);
    const lineId = String(order.items[0]._id);
    assert.equal(decimal(order.items[0].qtyBase), 100);

    // A newer lot changes the carton factor to 12 after the draft was saved.
    await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });

    assert.equal((await update(order, updateBody(order, { customerName: 'Chỉ đổi tên' }))).status, 200);
    order = await load(order._id);
    assert.equal(decimal(order.items[0].qtyBase), 100, 'đổi tên khách không quy đổi lại');
    assert.equal(decimal(order.items[0].baseUnitsPerUnit), 10);

    const [line] = savedLines(order);
    assert.equal((await update(order, updateBody(order, { lines: [{ ...line, enteredQty: '5' }] }))).status, 200);
    order = await load(order._id);
    assert.equal(decimal(order.items[0].qtyBase), 50, 'đổi SL vẫn nhân hệ số đã lưu (10)');
    assert.equal(String(order.items[0]._id), lineId);

    const [boxLine] = savedLines(order);
    assert.equal((await update(order, updateBody(order, { lines: [{ ...boxLine, enteredUnit: 'Viên', enteredQty: '7' }] }))).status, 200);
    order = await load(order._id);
    assert.equal(order.items[0].enteredUnit, 'Viên');
    assert.equal(decimal(order.items[0].qtyBase), 7);
    assert.equal(String(order.items[0]._id), lineId);

    const [pieceLine] = savedLines(order);
    assert.equal((await update(order, updateBody(order, { lines: [{ ...pieceLine, enteredUnit: 'Hộp', enteredQty: '1' }] }))).status, 200);
    order = await load(order._id);
    assert.equal(decimal(order.items[0].qtyBase), 12, 'đổi lại sang thùng thì lấy hệ số hiện hành (12)');
  });

  test('T1-11 Tài khoản cũ có role ngoài danh sách cố định bị từ chối', async () => {
    // Insert a historical role that the current schema cannot create.
    const { insertedId } = await m.Role.collection.insertOne({
      code: `SO_${key().slice(-8)}`, name: 'Vai trò cũ', isActive: true,
    });
    const legacyUser = await newUser(insertedId);
    const order = await createOrder([lineOf(fx.product)]);

    expectStatus(await create(orderBody([lineOf(fx.product)]), legacyUser), 401);
    expectStatus(await getOrder(order, legacyUser), 401);
    expectStatus(await api('GET', '/customer-requests', undefined, legacyUser), 401);
  });

  test('T1-12 Thống nhất một đường sửa (PUT /:id và POST /:id/update) và hủy: kiểm tồn tại + quyền trước parse body', async () => {
    const order = await createOrder([lineOf(fx.product)]);
    for (const bad of [
      await api('PUT', `/customer-requests/${enc(order._id)}`, updateBody(order, {
        customerName: '', lines: [{ ...savedLines(order)[0], enteredQty: 'abc' }],
      }), fx.sales),
      await update(order, updateBody(order, {
        customerName: '', lines: [{ ...savedLines(order)[0], enteredQty: 'abc' }],
      })),
    ]) {
      assert.equal(bad.status, 400, show(bad));
      assert.ok(fieldPaths(bad).includes('body.customerName'), show(bad));
      assert.ok(fieldPaths(bad).includes('body.lines.0.enteredQty'), show(bad));
    }

    const putOk = await api('PUT', `/customer-requests/${enc(order._id)}`, updateBody(order, { customerName: 'Sửa qua PUT' }), salesB);
    assert.equal(putOk.status, 200, show(putOk));
    assert.equal(data(putOk).version, 2);
    assert.equal((await load(order._id)).header.customerName, 'Sửa qua PUT');

    const path = `/customer-requests/${enc(order._id)}`;
    expectStatus(await api('PUT', path, {}, salesB), 400);
    expectStatus(await update(order, {}, salesB), 400);
    expectStatus(await action(order, 'cancel', {}, salesB), 400);
    expectStatus(await api('GET', path + '/activity', undefined, fx.worker), 403);
    expectStatus(await api('GET', path + '/activity', undefined, fx.owner));

    const missingId = new mongoose.Types.ObjectId();
    for (const [method, path, actor] of [
      ['GET', `/customer-requests/${enc(missingId)}`, fx.sales],
      ['GET', `/customer-requests/${enc(missingId)}/activity`, salesB],
      ['PUT', `/customer-requests/${enc(missingId)}`, fx.sales],
      ['POST', `/customer-requests/${enc(missingId)}/update`, fx.sales],
      ['POST', `/customer-requests/${enc(missingId)}/cancel`, fx.sales],
    ]) {
      const res = await api(method, path, method === 'GET' ? undefined : {}, actor);
      assert.equal(res.status, 404, `${method} ${path}: ${show(res)}`);
    }

    for (const [method, path, actor] of [
      ['PUT', `/customer-requests/${enc(order._id)}`, fx.worker],
      ['POST', `/customer-requests/${enc(order._id)}/update`, fx.owner],
      ['POST', `/customer-requests/${enc(order._id)}/cancel`, fx.worker],
    ]) {
      const res = await api(method, path, {}, actor);
      assert.equal(res.status, 403, `${method} ${path}: ${show(res)}`);
    }
  });

  test('T1-13 Danh sách: nhiều trạng thái, tìm theo khách, Sales chỉ thấy đơn cùng kho, không còn flow hay field lịch giao', async () => {
    const draft = await createOrder([lineOf(fx.product)], { customerName: 'Nguyễn Văn Lọc', customerPhone: '0987654321' });
    const confirmed = await createOrder([lineOf(fx.product)], { customerName: 'Khách đã xác nhận' });
    await m.CustomerRequest.collection.updateOne({ _id: confirmed._id }, { $set: { workflowStatus: 'CONFIRMED' } });
    const list = (query, actor = fx.sales) => api('GET', `/customer-requests?limit=100&${query}`, undefined, actor);

    const open = await list('status=DRAFT,CONFIRMED');
    assert.equal(open.status, 200, show(open));
    assert.ok(ids(open).includes(String(draft._id)));
    assert.ok(ids(open).includes(String(confirmed._id)));
    assert.ok(rows(open.body).every((row) => ['DRAFT', 'CONFIRMED'].includes(row.workflowStatus)));
    for (const row of rows(open.body)) {
      assert.equal(row.header?.flow, undefined);
      for (const oldField of ['deliveryCount', 'latestPlannedOn', 'hasOnHoldDo']) {
        assert.equal(oldField in row, false, `danh sách CRQ không còn ${oldField}`);
      }
    }

    for (const q of ['Lọc', '0987654321']) {
      const found = await list(`q=${encodeURIComponent(q)}`);
      assert.equal(found.status, 200, show(found));
      assert.ok(ids(found).includes(String(draft._id)), `q=${q}`);
      assert.ok(!ids(found).includes(String(confirmed._id)), `q=${q}`);
    }
    const byNumber = await list(`q=${encodeURIComponent(draft.documentNo)}`);
    assert.ok(ids(byNumber).includes(String(draft._id)), 'q vẫn tìm theo số CRQ');

    const mine = await createOrder([lineOf(fx.product)], { customerName: 'Trần Thị Trùng Tên' }, salesB);
    const theirs = await createOrder([lineOf(fx.product)], { customerName: 'Trần Thị Trùng Tên' });
    const outside = await createOrder([lineOf(fx.product)], { customerName: 'Trần Thị Trùng Tên' }, salesElsewhere);
    const scoped = await list(`q=${encodeURIComponent('Trùng Tên')}`, salesB);
    assert.equal(scoped.status, 200, show(scoped));
    assert.ok(ids(scoped).includes(String(mine._id)));
    assert.ok(ids(scoped).includes(String(theirs._id)), 'Sales thấy đơn cùng kho do Sales khác lập');
    assert.ok(!ids(scoped).includes(String(outside._id)), 'Sales không thấy đơn kho khác');
  });

  test('T1-14 Tiền là giá trị giữ chỗ 0 / VND (S12); gửi đơn giá → 400; 101 dòng → 400 (K9)', async () => {
    const order = await createOrder([lineOf(fx.product, 'Hộp', '3'), lineOf(pieceOnly, 'Viên', '4')]);
    assert.equal(order.items.length, 2);
    for (const item of order.items) {
      assert.equal(decimal(item.unitSellingPrice), 0);
      assert.equal(decimal(item.lineAmount), 0);
    }
    assert.equal(decimal(order.orderAmount), 0);
    assert.equal(order.currencyCode, 'VND');

    const priced = await create(orderBody([lineOf(fx.product, 'Viên', '1', { unitSellingPrice: '1000' })]));
    assert.equal(priced.status, 400, show(priced));

    const tooMany = await create(orderBody(Array.from({ length: 101 }, () => lineOf(fx.product))));
    assert.equal(tooMany.status, 400, show(tooMany));
    assert.ok(fieldPaths(tooMany).includes('body.lines'), show(tooMany));
  });

  // Xuất trực tiếp và hợp đồng sau khi gỡ luồng lịch giao cũ.
  /** CRQ có hàng trên kệ, ở Nháp hoặc Đã xác nhận. */
  async function simpleOrder(status = 'DRAFT', quantity = 10) {
    const stock = await stockFixture(quantity);
    const order = await createOrder([lineOf(stock.product, 'Viên', String(quantity))]);
    if (status === 'CONFIRMED') expectStatus(await action(order, 'confirm'));
    return { ...stock, order: await load(order._id) };
  }
  /** Phần của CRQ mà request bị từ chối không được đổi. */
  async function untouched(order) {
    const saved = await load(order._id);
    return {
      workflowStatus: saved.workflowStatus, version: saved.version, qtyBase: saved.items.map(item => String(item.qtyBase)),
      cancellations: saved.cancellations?.length ?? 0, held: openQty(await reservations(order)),
    };
  }
  const directOptions = () => api('GET', '/goods-issues/direct-options', undefined, fx.worker);
  const directIssue = (order, balance, qtyBase = '1') => post('/goods-issues', {
    idempotencyKey: key(), expectedVersion: order.version, customerRequestId: String(order._id), warehouseId: String(fx.warehouse._id),
    lines: [{ customerRequestLineId: String(order.items[0]._id), sourceBalanceId: String(balance._id), qtyBase }],
  }, fx.worker);
  const legacyCalls = (order) => {
    const lineId = String(order.items[0]._id);
    return {
      'update-remainder': { reason: 'Khách đổi số lượng', lines: [{ lineId, quantity: '12' }] },
      'cancel-remainder': { reason: 'Khách bớt phần còn lại', lines: [{ lineId, qtyBase: '2' }] },
      'issue-requests': { warehouseId: String(fx.warehouse._id), neededOn: new Date().toISOString(), lines: [{ lineId, qtyBase: '1' }] },
    };
  };
  const shortageSource = (order) => ({
    triggerType: 'SALES_SHORTAGE', documentType: 'customer_requests', documentId: String(order._id), itemId: String(order.items[0]._id), version: order.version,
  });
  const evaluateShortage = ({ order, product }) => post('/replenishments/evaluate', {
    warehouseId: String(fx.warehouse._id), neededOn: today(), lines: [{ productId: String(product._id), source: shortageSource(order) }],
  });

  test('T3-01 Hợp đồng HTTP: gỡ /customer-requests/options và các route lịch giao / WIR / picking cũ (404), giữ options sản phẩm và GET failed-deliveries', async () => {
    for (const actor of [fx.sales, fx.owner, fx.worker]) {
      expectStatus(await api('GET', '/customer-requests/options', undefined, actor), 404);
    }
    expectStatus(await api('GET', '/customer-requests/not-an-id', undefined, fx.sales), 400);
    expectStatus(await api('GET', '/customer-requests/not-an-id', undefined, fx.worker), 403);
    expectStatus(await api('GET', `/customer-requests/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, fx.sales), 200);
    expectStatus(await api('GET', `/customer-requests/options/products/${enc(fx.product._id)}`, undefined, fx.sales), 200);
    expectStatus(await api('GET', `/customer-requests/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, fx.worker), 403);

    const { order } = await simpleOrder('CONFIRMED');
    const before = await untouched(order);
    const someId = new mongoose.Types.ObjectId();
    for (const [method, path, body, actor] of [
      ['POST', '/customer-requests/source-evidence', {}, fx.sales],
      ['GET', `/customer-requests/${enc(order._id)}/evidence/${enc(someId)}`, undefined, fx.sales],
      ['POST', `/customer-requests/${enc(order._id)}/update-remainder`, legacyCalls(order)['update-remainder'], fx.sales],
      ['POST', `/customer-requests/${enc(order._id)}/cancel-remainder`, legacyCalls(order)['cancel-remainder'], fx.sales],
      ['POST', `/customer-requests/${enc(order._id)}/issue-requests`, legacyCalls(order)['issue-requests'], fx.sales],
      ['GET', '/outbound-deliveries', undefined, fx.sales],
      ['POST', '/outbound-deliveries', {}, fx.sales],
      ['GET', '/delivery-schedules', undefined, fx.sales],
      ['GET', '/delivery-orders', undefined, fx.sales],
      ['GET', '/picking-tasks', undefined, fx.worker],
      ['GET', `/picking-tasks/${enc(someId)}`, undefined, fx.worker],
      ['POST', '/failed-deliveries', {}, fx.worker],
      ['POST', `/failed-deliveries/${enc(someId)}/inspect`, {}, fx.worker],
      ['POST', `/failed-deliveries/${enc(someId)}/receipt`, {}, fx.worker],
    ]) {
      const res = await api(method, path, body, actor);
      assert.equal(res.status, 404, `${method} ${path}: ${show(res)}`);
    }
    assert.deepEqual(await untouched(order), before);
    expectStatus(await api('GET', '/failed-deliveries', undefined, fx.owner), 200);
  });

  test('T3-02 Từ chối lập phiếu xuất qua POST /goods-issues với customerRequestId và khi CRQ còn Nháp', async () => {
    const { order, balance } = await simpleOrder();
    const before = await untouched(order);
    const res = await directIssue(order, balance);
    expectStatus(res, 404);
    expectStatus(await orderIssue(order, '1'), 400);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 0);
    assert.deepEqual(await untouched(order), before);
  });

  test('T3-02a Kho xuất CRQ hai đợt, khóa và tiêu thụ đúng dòng tại từng nguồn', async () => {
    const { product, lot, balance } = await stockFixture(10);
    const loose = qty => ({
      packagingState: 'LOOSE', quantityBase: qty, volumeUpperBoundMm3: String(Number(qty) * 900_000), createdBy: fx.owner._id,
    });
    await m.InventoryBalance.updateOne({ _id: balance._id }, { $set: { packagingPortions: [loose('10')] } });
    let order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'));
    order = await load(order._id);
    const alternative = await seedStock(lot, await newLocation(), 4, { packagingPortions: [loose('4')] });
    const issueAction = async (issued, name) => {
      const doc = await m.SalesGoodsIssue.findById(issued.id).orFail();
      return expectStatus(await post(`/goods-issues/${enc(doc._id)}/${name}`, commandBody(doc, {
        recipientName: 'Người nhận thử',
      }), fx.worker));
    };
    const first = expectStatus(await orderIssue(order, '4'), 201);
    const saved = await m.SalesGoodsIssue.findById(first.id).orFail();
    assert.equal(saved.workflowStatus, 'RELEASED');
    assert.equal(saved.header.customerRequestId.toString(), String(order._id));
    assert.equal(saved.items[0].salePriceSnapshot, undefined);
    const detail = expectStatus(await api('GET', `/goods-issues/${enc(saved._id)}`, undefined, fx.worker));
    assert.equal(detail.items[0].saleUnit, 'Viên');
    expectStatus(await api('PUT', `/goods-issues/${enc(saved._id)}`, commandBody(saved, {
      lines: [{ lineId: String(saved.items[0]._id), qtyBase: '4', sourceBalanceId: String(alternative._id) }],
    }), fx.worker));

    order = await load(order._id);
    expectStatus(await action(order, 'reopen'), 400);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Đã có phiếu xuất' })), 400);
    await issueAction(first, 'post');
    order = await load(order._id);
    assert.equal(order.workflowStatus, 'PARTIAL');
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(expectStatus(await getOrder(order)).lineProgress[0].orderableQtyBase, '6');
    expectStatus(await orderIssue(order, '7'), 400);

    const second = expectStatus(await orderIssue(order, '6'), 201);
    await issueAction(second, 'post');
    assert.equal((await load(order._id)).workflowStatus, 'COMPLETED');
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase), '4');
    assert.equal(String((await m.InventoryBalance.findById(alternative._id)).quantityBase), '0');
  });

  test('T3-03 Tìm kiếm lọc CRQ theo kho trước phân trang, thông báo không dẫn tới đơn ngoài kho', async () => {
    const tag = key().slice(-6).toUpperCase();
    const mine = await createOrder([lineOf(fx.product)], { customerName: `Khách Search ${tag}` });
    await m.CustomerRequest.collection.updateOne({ _id: mine._id }, {
      $set: { documentNo: `CRQ-SCOPE-${tag}-0`, createdAt: new Date(Date.now() - 10_000) },
    });
    const others = [];
    for (let i = 1; i <= 7; i += 1) {
      const other = await createOrder([lineOf(fx.product)], { customerName: `Khách B ${tag} ${i}` }, salesB);
      await m.CustomerRequest.collection.updateOne({ _id: other._id }, {
        $set: { documentNo: `CRQ-SCOPE-${tag}-${i}`, createdAt: new Date(Date.now() + i * 1000) },
      });
      others.push(other);
    }

    const outside = await createOrder([lineOf(fx.product)], { customerName: `Kho khác ${tag}` }, salesElsewhere);
    await m.CustomerRequest.collection.updateOne({ _id: outside._id }, {
      $set: { documentNo: `CRQ-SCOPE-${tag}-8`, createdAt: new Date(Date.now() + 8_000) },
    });
    const q = encodeURIComponent(`CRQ-SCOPE-${tag}`);
    const salesSearch = expectStatus(await api('GET', `/search?q=${q}&limit=5`, undefined, fx.sales));
    const salesGroup = salesSearch.groups.find(g => g.key === 'customer_requests');
    assert.ok(salesGroup, show({ status: 200, body: salesSearch }));
    assert.equal(salesGroup.items.length, 5);
    assert.ok(salesGroup.items.some(row => others.some(order => row.id === String(order._id))));
    assert.ok(salesGroup.items.every(row => row.id !== String(outside._id)));

    const ownerSearch = expectStatus(await api('GET', `/search?q=${q}&limit=5`, undefined, fx.owner));
    const ownerGroup = ownerSearch.groups.find(g => g.key === 'customer_requests');
    assert.equal(ownerGroup.items.length, 5);
    const outsideSearch = expectStatus(await api('GET', `/search?q=${q}&limit=5`, undefined, salesElsewhere));
    assert.deepEqual(outsideSearch.groups.find(g => g.key === 'customer_requests').items.map(row => row.id), [String(outside._id)]);
    const unassigned = expectStatus(await api('GET', `/search?q=${q}&limit=5`, undefined, salesNoWarehouse));
    assert.ok(!unassigned.groups.find(g => g.key === 'customer_requests')?.items.length);

    const workerSearch = expectStatus(await api('GET', `/search?q=${q}&limit=5`, undefined, fx.worker));
    assert.equal(workerSearch.groups.some(g => g.key === 'customer_requests'), false);

    const missingId = new mongoose.Types.ObjectId();
    await m.Notification.insertMany([
      {
        recipientId: fx.sales._id, type: 'SALES_SHORTAGE', eventKey: `E-${key()}`, dedupKey: `D-${key()}`,
        sourceType: 'customer_requests', sourceId: mine._id, sourceVersion: 1,
        title: `Của mình ${tag}`, message: 'Đơn thuộc quyền', occurredAt: new Date(),
        emailDelivery: { status: 'SKIPPED', attempts: 0 },
      },
      {
        recipientId: fx.sales._id, type: 'SALES_SHORTAGE', eventKey: `E-${key()}`, dedupKey: `D-${key()}`,
        sourceType: 'customer_requests', sourceId: others[0]._id, sourceVersion: 1,
        title: `Cùng nhóm ${tag}`, message: 'Đơn Sales khác', occurredAt: new Date(),
        emailDelivery: { status: 'SKIPPED', attempts: 0 },
      },
      {
        recipientId: fx.sales._id, type: 'SALES_SHORTAGE', eventKey: `E-${key()}`, dedupKey: `D-${key()}`,
        sourceType: 'customer_requests', sourceId: outside._id, sourceVersion: 1,
        title: `Khác kho ${tag}`, message: 'Đơn khác kho', occurredAt: new Date(),
        emailDelivery: { status: 'SKIPPED', attempts: 0 },
      },
      {
        recipientId: fx.sales._id, type: 'SALES_SHORTAGE', eventKey: `E-${key()}`, dedupKey: `D-${key()}`,
        sourceType: 'customer_requests', sourceId: missingId, sourceVersion: 1,
        title: `Không tồn tại ${tag}`, message: 'Đơn đã mất', occurredAt: new Date(),
        emailDelivery: { status: 'SKIPPED', attempts: 0 },
      },
    ]);
    const notices = expectStatus(await api('GET', '/notifications?limit=50', undefined, fx.sales));
    const hrefs = notices.items.map(row => row.href);
    assert.ok(hrefs.includes(`/customer-requests/${enc(mine._id)}`), JSON.stringify(hrefs));
    assert.ok(hrefs.includes(`/customer-requests/${enc(others[0]._id)}`), JSON.stringify(hrefs));
    assert.ok(!hrefs.includes(`/customer-requests/${enc(outside._id)}`), JSON.stringify(hrefs));
    assert.ok(!hrefs.includes(`/customer-requests/${enc(missingId)}`), JSON.stringify(hrefs));
  });

  test('T3-04 Kho không còn API lập phiếu xuất thủ công: payload theo CRQ/DO cũ trả 404, options không còn', async () => {
    const { order, balance } = await simpleOrder('CONFIRMED');
    expectStatus(await directIssue(order, balance, '4'), 404);
    expectStatus(await post('/goods-issues', {
      idempotencyKey: key(), expectedVersion: 1, deliveryOrderId: String(new mongoose.Types.ObjectId()),
      lines: [{ reservationId: String(new mongoose.Types.ObjectId()), qtyBase: '1' }],
    }, fx.worker), 404);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.customerRequestId': order._id }), 0);
    // Route options đã bỏ: đường dẫn rơi vào GET /:id và bị từ chối vì không phải mã phiếu hợp lệ.
    expectStatus(await directOptions(), 400);
    expectStatus(await api('GET', '/goods-issues/options', undefined, fx.worker), 400);
  });

  test('T3-05 Đánh giá RR với nguồn SALES_SHORTAGE từ CRQ hoặc WIR trả 400; RR liên kết CRQ vẫn hoạt động và không trả flow', async () => {
    for (const status of ['DRAFT', 'CONFIRMED']) {
      const res = await evaluateShortage(await simpleOrder(status));
      assert.equal(res.status, 400, `${status}: ${show(res)}`);
    }
    const residual = await simpleOrder('DRAFT');
    residual.order = await withResidualFlow(residual.order);
    assert.equal((await evaluateShortage(residual)).status, 400);

    const wirEval = await post('/replenishments/evaluate', {
      warehouseId: String(fx.warehouse._id), neededOn: today(),
      lines: [{
        productId: String(fx.product._id),
        source: {
          triggerType: 'SALES_SHORTAGE', documentType: 'warehouse_issue_requests',
          documentId: String(new mongoose.Types.ObjectId()), itemId: String(new mongoose.Types.ObjectId()), version: 1,
        },
      }],
    });
    assert.equal(wirEval.status, 400, show(wirEval));

    const { order, product } = await simpleOrder('DRAFT');
    const created = await post('/replenishments', {
      action: 'SAVE_DRAFT', creationKey: key(), warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Thiếu cho yêu cầu khách hàng',
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5', source: shortageSource(order) }],
    });
    assert.equal(created.status, 400, show(created));
    assert.equal(await m.ReplenishmentRequest.countDocuments({ 'items.productId': product._id }), 0);

    for (const [linkedOrder, actor] of [[order, salesB], [residual.order, fx.sales]]) {
      const linkedForm = {
        action: 'SAVE_DRAFT', creationKey: key(), warehouseId: String(fx.warehouse._id), neededOn: today(),
        triggerReason: 'Bổ sung cho yêu cầu khách hàng', customerRequestId: String(linkedOrder._id),
        lines: [{
          productId: String(linkedOrder.items[0].productId), enteredUnit: 'Viên', enteredQty: '5',
          independentNeedConfirmed: true, independentNeedReason: 'Thiếu hàng theo yêu cầu khách hàng',
        }],
      };
      expectStatus(await post('/replenishments', {
        ...linkedForm, creationKey: key(), warehouseId: String(salesElsewhere.warehouseIds[0]),
      }, salesElsewhere), 404);
      const rrRes = expectStatus(await post('/replenishments', linkedForm, actor), 201);
      const rrPath = `/replenishments/${enc(rrRes.id)}`;
      const rrDetail = expectStatus(await api('GET', rrPath, undefined, actor));
      assert.equal(rrDetail.customerRequest.id, String(linkedOrder._id));
      assert.equal(rrDetail.customerRequest.flow, undefined);
      assert.equal('flow' in rrDetail.customerRequest, false);
      // Sharing the CRQ does not expose another salesperson's draft replenishment.
      expectStatus(await api('GET', rrPath, undefined, actor === fx.sales ? salesB : fx.sales), 404);
    }
  });

  test('Chuông yêu cầu mua hàng theo từng lần gửi, trả sửa, duyệt, sửa sau duyệt và từ chối', async () => {
    const cutoff = new Date();
    const product = await newProduct();
    const order = await createOrder([lineOf(product)]);
    const header = { warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Mua cho khách' };
    const line = {
      ...lineOf(product), independentNeedConfirmed: true, independentNeedReason: 'Mua bổ sung cho đơn khách',
    };
    const draft = expectStatus(await post('/replenishments', {
      ...header, lines: [line], action: 'SAVE_DRAFT', creationKey: key(), customerRequestId: String(order._id),
    }, salesB), 201);
    const rr = await m.ReplenishmentRequest.findById(draft.id).orFail();
    const path = `/replenishments/${enc(rr._id)}`;
    const lineId = String(rr.items[0]._id);
    const command = (receipt) => ({ expectedVersion: receipt.version, operationKey: key() });
    const edit = (receipt, enteredQty) => api('PUT', path, {
      ...header, ...command(receipt), lines: [{ ...line, id: lineId, enteredQty }],
    }, salesB);
    const notice = (actor, receipt, pattern, reason) => expectNotice(actor, rr, '/replenishments', receipt.version, pattern, reason);
    const saved = expectStatus(await edit(draft, '11'));
    assert.equal(saved.workflowStatus, 'DRAFT');
    await deliverNotices(cutoff);
    assert.equal(await m.Notification.countDocuments({ sourceId: rr._id }), 0);

    const submitBody = command(saved);
    const sent = expectStatus(await post(path + '/submit', submitBody, salesB));
    assert.equal(expectStatus(await post(path + '/submit', submitBody, salesB)).replayed, true);
    await notice(fx.owner, sent, /chờ duyệt/i);
    const revision = { ...command(sent), decision: 'REVISE', reason: 'Đổi thành tám viên' };
    const returned = expectStatus(await post(path + '/review', revision, fx.owner));
    assert.equal(expectStatus(await post(path + '/review', revision, fx.owner)).replayed, true);
    await notice(salesB, returned, /sửa/i, revision.reason);
    const resent = expectStatus(await edit(returned, '8'));
    assert.equal(resent.workflowStatus, 'SUBMITTED');
    await notice(fx.owner, resent, /chờ duyệt/i);
    const approval = {
      ...command(resent), decision: 'APPROVE', reason: 'Đã đủ thông tin', lines: [{ lineId, approvedQtyBase: '8' }],
    };
    const approved = expectStatus(await post(path + '/review', approval, fx.owner));
    await notice(salesB, approved, /đã được duyệt/i, approval.reason);
    await deliverNotices(cutoff);
    await notice(fx.owner, sent, /chờ duyệt/i);
    await notice(salesB, returned, /sửa/i, revision.reason);
    await notice(fx.owner, resent, /chờ duyệt/i);
    await notice(salesB, approved, /đã được duyệt/i, approval.reason);
    await notice(fx.accountant, approved, /lập đơn mua/i);

    const changed = expectStatus(await edit(approved, '9'));
    assert.equal(changed.workflowStatus, 'SUBMITTED');
    await notice(fx.owner, changed, /chờ duyệt/i);
    const rejection = { ...command(changed), decision: 'REJECT', reason: 'Đã có nguồn cung khác' };
    const rejected = expectStatus(await post(path + '/review', rejection, fx.owner));
    await notice(salesB, rejected, /bị từ chối/i, rejection.reason);
    await deliverNotices(cutoff);
    await notice(fx.owner, changed, /chờ duyệt/i);
    await notice(salesB, rejected, /bị từ chối/i, rejection.reason);
    assert.equal(await m.Notification.countDocuments({ sourceId: rr._id, recipientId: fx.sales._id }), 0);
  });

  test('Chỉ Sales tạo được đề nghị nhập hàng, Owner vẫn xem và duyệt được', async () => {
    const product = await newProduct();
    const form = {
      warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung hàng',
      lines: [{
        productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5',
        independentNeedConfirmed: true, independentNeedReason: 'Kiểm thử hai nhu cầu độc lập',
      }],
    };
    const submitted = expectStatus(await post('/replenishments', {
      ...form, action: 'SUBMIT', creationKey: key(),
    }), 201);
    assert.equal(submitted.workflowStatus, 'SUBMITTED');

    for (const action of ['SAVE_DRAFT', 'SUBMIT']) {
      expectStatus(await post('/replenishments', { ...form, action, creationKey: key() }, fx.owner), 403);
    }
    const ownerProfile = expectStatus(await api('GET', '/auth/me', undefined, fx.owner));
    assert.ok(!ownerProfile.permissions.includes('replenishment_request:create'));

    // 19/12/2026: a draft never sent for approval stays with the Sales Staff who wrote it.
    const draft = expectStatus(await post('/replenishments', { ...form, action: 'SAVE_DRAFT', creationKey: key() }), 201);
    assert.equal(draft.workflowStatus, 'DRAFT');
    expectStatus(await api('GET', `/replenishments/${enc(draft.id)}`, undefined, fx.sales));
    expectStatus(await api('GET', `/replenishments/${enc(draft.id)}`, undefined, fx.owner), 404);
    const ownerList = expectStatus(await api('GET', '/replenishments?limit=100', undefined, fx.owner)).items.map((row) => String(row.id ?? row._id));
    assert.ok(ownerList.includes(String(submitted.id)) && !ownerList.includes(String(draft.id)));

    const url = `/replenishments/${enc(submitted.id)}`;
    expectStatus(await api('GET', url, undefined, fx.owner));
    const request = await m.ReplenishmentRequest.findById(submitted.id).orFail();
    const approved = expectStatus(await post(`${url}/review`, {
      expectedVersion: submitted.version, operationKey: key(), decision: 'APPROVE', reason: 'Đồng ý bổ sung hàng',
      lines: [{ lineId: String(request.items[0]._id), approvedQtyBase: '5' }],
    }, fx.owner));
    assert.equal(approved.workflowStatus, 'APPROVED');
    // The submitted request and the Sales draft; Store Owner attempts created nothing.
    assert.equal(await m.ReplenishmentRequest.countDocuments({ 'items.productId': product._id }), 2);
  });

  test('Chủ cửa hàng thiếu quyền sửa RR kể cả phiếu nháp do mình lập', async () => {
    const product = await newProduct();
    const form = {
      warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung hàng',
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '5' }],
    };
    const draft = expectStatus(await post('/replenishments', {
      ...form, action: 'SAVE_DRAFT', creationKey: key(),
    }), 201);
    await m.ReplenishmentRequest.collection.updateOne({ _id: draft.id }, { $set: { createdBy: fx.owner._id } });
    const url = `/replenishments/${enc(draft.id)}`;
    const command = () => ({ expectedVersion: draft.version, operationKey: key() });

    const profile = expectStatus(await api('GET', '/auth/me', undefined, fx.owner));
    assert.ok(!profile.permissions.includes('replenishment_request:update'));
    expectStatus(await api('GET', url, undefined, fx.owner));
    expectStatus(await api('PUT', url, { ...form, ...command() }, fx.owner), 403);
    expectStatus(await post(`${url}/submit`, command(), fx.owner), 403);
    expectStatus(await post(`${url}/cancel`, { ...command(), reason: 'Rút nháp' }, fx.owner), 403);
    const saved = await m.ReplenishmentRequest.findById(draft.id).orFail();
    assert.equal(String(saved.createdBy), String(fx.owner._id));
    assert.equal(saved.workflowStatus, 'DRAFT');
    assert.equal(saved.version, draft.version);
  });

  // Phase 3b — mọi đường đọc tồn bán được phải ra cùng số trên cùng dữ liệu (R20, R27).
  /**
   * Một SP, hai kho, đủ các trường hợp làm `free` khác `quantityBase`.
   * Dựng lệnh chuyển vị trí và giữ hàng cho lệnh chuyển hoặc đơn bán. Kỳ vọng (đơn vị gốc):
   * kho 1 lô A = 20 + (10 − 4) + (9 − 4) + 0 = 31; kho 1 lô B = max(0, 5 − 8) + (12 − 2 − 3) = 7; kho 2 lô B = 7.
   */
  async function mixedStock() {
    const product = await newProduct({ name: 'Gạch đối chiếu tồn' });
    const lotA = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const lotB = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const second = await createFixture();
    const holdOn = (balance, reservedQty, executionRef) => m.StockReservation.create({
      demandRef: { documentType: 'customer_requests', documentId: new mongoose.Types.ObjectId() }, ...(executionRef && { executionRef }),
      balanceId: balance._id, reservedQty: String(reservedQty), creationKey: key(), createdBy: fx.sales._id,
    });
    const taskOn = (balance, qtyBase) => m.TransferOrder.collection.insertOne({
      documentNo: `TO-T3B-${key()}`, workflowStatus: 'OPEN', items: [{ _id: new mongoose.Types.ObjectId(), qtyBase: String(qtyBase), details: { sourceBalanceId: balance._id } }],
    }).then(row => row.insertedId);

    await seedStock(lotA, await newLocation(), 20);
    await holdOn(await seedStock(lotA, await newLocation(), 10), 4);
    const held = await seedStock(lotA, await newLocation(), 9);
    const movement = { documentType: 'transfer_orders', documentId: await taskOn(held, 4) };
    await m.StockReservation.create({
      demandRef: movement, executionRef: movement, balanceId: held._id,
      reservedQty: '4', creationKey: key(), createdBy: fx.worker._id,
    });
    await seedStock(lotA, await newLocation(), 0);
    await holdOn(await seedStock(lotB, await newLocation(), 5), 8); // giữ vượt tồn: đóng góp 0, không âm
    const tasked = await seedStock(lotB, await newLocation(), 12);
    await taskOn(tasked, 3); // lệnh chưa giữ: trừ 3
    const coveredTask = await taskOn(tasked, 2); // lệnh đã giữ 2: chỉ trừ một lần
    await holdOn(tasked, 2, { documentType: 'transfer_orders', documentId: coveredTask });
    const frozen = await newLocation();
    await seedStock(lotA, frozen, 100);
    await m.StocktakeLocationLock.create({
      stocktakeId: new mongoose.Types.ObjectId(), locationId: frozen._id, scopeVersion: 1,
      lockedAt: new Date(), lockedBy: fx.owner._id, status: 'LOCKED', version: 1,
    });
    await seedStock(lotB, await newLocation(second.warehouse), 7);
    return { product, lotA, second };
  }

  test('T3b-02 So sánh khả dụng bán hàng và tồn bán được của RR', async () => {
    const { product, lotA, second } = await mixedStock();
    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '38');
    assert.equal((await availableStock(product._id, second.warehouse._id)).toFixed(), '7');
    assert.equal((await availableStock(product._id, fx.warehouse._id, lotA._id)).toFixed(), '31');
    const emptyWarehouse = (await createFixture()).warehouse;
    const byPair = await availableStocks([fx.warehouse, second.warehouse, emptyWarehouse].map(w => ({ productId: product._id, warehouseId: w._id })));
    assert.equal(byPair.get(`${product._id}:${fx.warehouse._id}`).toFixed(), '38');
    assert.equal(byPair.get(`${product._id}:${second.warehouse._id}`).toFixed(), '7');
    // T3b-05b: cặp không có hàng vẫn có khoá với số 0 (stock-alerts và RR đọc thẳng `.get(key)`).
    assert.equal(byPair.get(`${product._id}:${emptyWarehouse._id}`)?.toFixed(), '0');

    const sales = (await productAvailability([product._id])).get(String(product._id));
    assert.equal(sales.available.toFixed(), '42');
    assert.equal(expectStatus(await available([lineOf(product, 'Viên', '50')]))[0].availableBase, '42');
  });

  test('T3b-04 /stock-alerts dùng cùng số khả dụng với availableStocks', async () => {
    const { product } = await mixedStock();
    await m.Product.collection.updateOne({ _id: product._id }, {
      $set: { stockThresholds: [{ _id: new mongoose.Types.ObjectId(), warehouseId: fx.warehouse._id, minimumQty: '50', targetQty: '60' }] },
    });
    const alerts = expectStatus(await api('GET', '/stock-alerts', undefined, fx.owner));
    const row = alerts.items.find(item => item.product.id === String(product._id) && item.warehouse.id === String(fx.warehouse._id));
    assert.ok(row, show({ status: 200, body: alerts }));
    assert.equal(row.availableQty, '38');
    assert.equal(row.status, 'BELOW');
    assert.equal(row.shortageQty, '22');
  });

  test('T3b-05 SP ngừng dùng: RR vẫn tính tồn (giữ hành vi RR), đường bán hàng bỏ qua', async () => {
    const { product } = await stockFixture(5);
    await m.Product.updateOne({ _id: product._id }, { $set: { isActive: false } });
    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '5');
    const byPair = await availableStocks([{ productId: product._id, warehouseId: fx.warehouse._id }]);
    assert.equal(byPair.get(`${product._id}:${fx.warehouse._id}`).toFixed(), '5');
    assert.equal((await productAvailability([product._id])).get(String(product._id)).available.toFixed(), '0');
  });

  test('T3b-06 Tìm SP cho form RR / PO / CRQ: đúng quyền từng màn, chi tiết SP của CRQ và RR giống nhau', async () => {
    const product = await newProduct({ name: `Gạch tìm ${key().slice(-6)}` });
    await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const q = `?q=${encodeURIComponent(product.sku)}`;
    const found = (res) => (data(res)?.items ?? []).map(row => String(row._id ?? row.id));
    const screens = [
      ['CRQ', '/customer-requests/options/products', fx.sales, fx.worker],
      ['RR', '/replenishments/options/products', fx.sales, fx.worker],
      ['PO', '/purchase-orders/product-options', fx.accountant, fx.sales],
    ];
    const details = {};
    for (const [name, path, allowed, denied] of screens) {
      const search = await api('GET', path + q, undefined, allowed);
      expectStatus(search);
      assert.ok(found(search).includes(String(product._id)), `${name} tìm thấy SP: ${show(search)}`);
      expectStatus(await api('GET', path + q, undefined, denied), 403);
      details[name] = expectStatus(await api('GET', `${path}/${product._id}`, undefined, allowed));
      expectStatus(await api('GET', `${path}/${product._id}`, undefined, denied), 403);
    }
    assert.deepEqual(details.CRQ, details.RR);
    assert.equal(String(details.PO._id ?? details.PO.id), String(product._id));
  });

  test('T3b-07 RR và /stock-alerts trừ cam kết CRQ CONFIRMED chưa khóa ô, không trừ CRQ DRAFT', async () => {
    const { product } = await stockFixture(100);
    await m.Product.collection.updateOne({ _id: product._id }, {
      $set: { stockThresholds: [{ _id: new mongoose.Types.ObjectId(), warehouseId: fx.warehouse._id, minimumQty: '50', targetQty: '70' }] },
    });
    const order = await createOrder([lineOf(product, 'Viên', '80')]);

    // CRQ DRAFT chưa cam kết: giữ nguyên 100, chưa gợi ý nhập.
    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '100');
    const [draftSuggestion] = expectStatus(await post('/replenishments/suggestions', {
      warehouseId: String(fx.warehouse._id),
      lines: [{ productId: String(product._id) }],
    }));
    assert.equal(draftSuggestion.availableQtyBase, '100');
    assert.equal(draftSuggestion.suggestedQtyBase, '0');

    // Xác nhận CRQ 80 (chưa lập phiếu xuất, chưa khóa ô): còn 20, thiếu 30 so với ngưỡng 50.
    expectStatus(await action(order, 'confirm'));
    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '20');
    const [confirmedSuggestion] = expectStatus(await post('/replenishments/suggestions', {
      warehouseId: String(fx.warehouse._id),
      lines: [{ productId: String(product._id) }],
    }));
    assert.equal(confirmedSuggestion.availableQtyBase, '20');
    assert.equal(confirmedSuggestion.suggestedQtyBase, '30');

    const [evalRow] = expectStatus(await post('/replenishments/evaluate', {
      warehouseId: String(fx.warehouse._id),
      neededOn: today(),
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '30', source: { triggerType: 'MANUAL_OTHER' } }],
    }));
    assert.equal(evalRow.availableQtyBase, '20');
    assert.equal(evalRow.warnings.includes('STOCK_SUFFICIENT'), false);

    const alerts = expectStatus(await api('GET', '/stock-alerts', undefined, fx.owner));
    const row = alerts.items.find(item => item.product.id === String(product._id) && item.warehouse.id === String(fx.warehouse._id));
    assert.ok(row, show({ status: 200, body: alerts }));
    assert.equal(row.availableQty, '20');
    assert.equal(row.status, 'BELOW');
    assert.equal(row.shortageQty, '50');
  });

  test('T3b-08 Chống trừ trùng (TON-02) khi CRQ CONFIRMED đã khóa sạch một ô (free = 0, committedHeld = 30)', async () => {
    const product = await newProduct({ name: 'Gạch chống trừ trùng RR' });
    await m.Product.collection.updateOne({ _id: product._id }, {
      $set: { stockThresholds: [{ _id: new mongoose.Types.ObjectId(), warehouseId: fx.warehouse._id, minimumQty: '50', targetQty: '70' }] },
    });
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const bin1 = await seedStock(lot, await newLocation(), 30);
    const bin2 = await seedStock(lot, await newLocation(), 70);
    await recordEntry(bin1, new Date('2026-01-01'));
    await recordEntry(bin2, new Date('2026-01-02'));

    const order = await createOrder([lineOf(product, 'Viên', '80')]);
    expectStatus(await action(order, 'confirm'));
    const issueReceipt = expectStatus(await orderIssue(await load(order._id), '30'), 201);
    const issue = await m.SalesGoodsIssue.findById(issueReceipt.id).orFail();
    assert.equal(String(issue.items[0].sourceBalanceId), String(bin1._id));

    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '20');
    const [suggestion] = expectStatus(await post('/replenishments/suggestions', {
      warehouseId: String(fx.warehouse._id),
      lines: [{ productId: String(product._id) }],
    }));
    assert.equal(suggestion.availableQtyBase, '20');
    assert.equal(suggestion.suggestedQtyBase, '30');
  });

  test('T3b-09 Khả dụng âm: gợi ý cộng bù phần âm, tạo/gửi RR lưu được snapshot âm, /stock-alerts cộng bù phần âm', async () => {
    const product = await newProduct({ name: 'Gạch hụt cam kết RR' });
    await m.Product.collection.updateOne({ _id: product._id }, {
      $set: { stockThresholds: [{ _id: new mongoose.Types.ObjectId(), warehouseId: fx.warehouse._id, minimumQty: '50', targetQty: '60' }] },
    });
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    await seedStock(lot, await newLocation(), 20);
    const bin2 = await newLocation();
    await seedStock(lot, bin2, 10);

    const order = await createOrder([lineOf(product, 'Viên', '30')]);
    expectStatus(await action(order, 'confirm'));
    const slip = await stocktakeSlip(fx, bin2);
    assert.equal(expectStatus(await post(`/stocktakes/${enc(slip._id)}/activate`, commandBody(slip), fx.worker)).workflowStatus, 'COUNTING');

    assert.equal((await availableStock(product._id, fx.warehouse._id)).toFixed(), '-10');
    const [suggestion] = expectStatus(await post('/replenishments/suggestions', {
      warehouseId: String(fx.warehouse._id),
      lines: [{ productId: String(product._id) }],
    }));
    assert.equal(suggestion.availableQtyBase, '-10');
    assert.equal(suggestion.suggestedQtyBase, '60');

    const rr = expectStatus(await post('/replenishments', {
      action: 'SUBMIT',
      creationKey: key(),
      warehouseId: String(fx.warehouse._id),
      neededOn: today(),
      triggerReason: 'Bù cam kết và tồn tối thiểu',
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '60' }],
    }), 201);
    const saved = await m.ReplenishmentRequest.findById(rr.id).orFail();
    assert.equal(String(saved.items[0].details.availableQtySnapshot), '-10');
    assert.equal(String(saved.submissions[0].lines[0].evaluation.availableQtySnapshot), '-10');

    const alerts = expectStatus(await api('GET', '/stock-alerts', undefined, fx.owner));
    const row = alerts.items.find(item => item.product.id === String(product._id) && item.warehouse.id === String(fx.warehouse._id));
    assert.ok(row, show({ status: 200, body: alerts }));
    assert.equal(row.availableQty, '-10');
    assert.equal(row.status, 'BELOW');
    assert.equal(row.shortageQty, '70');
  });

  test('T3b-10 Lọc theo lotId dùng min(lotFree, productNetAvailable) trên availableStock và /replenishments/evaluate', async () => {
    // Kịch bản A: Lô A 30, Lô B 70, CRQ 40 -> productNet 60, lotFree(A) 30 -> 30.
    const pA = await newProduct({ name: 'Gạch lô A đủ bù' });
    const lotA1 = await createLot({ product: pA, owner: fx.owner, piecesPerCarton: 10 });
    const lotB1 = await createLot({ product: pA, owner: fx.owner, piecesPerCarton: 10 });
    await seedStock(lotA1, await newLocation(), 30);
    await seedStock(lotB1, await newLocation(), 70);
    const orderA = await createOrder([lineOf(pA, 'Viên', '40')]);
    expectStatus(await action(orderA, 'confirm'));
    assert.equal((await availableStock(pA._id, fx.warehouse._id, lotA1._id)).toFixed(), '30');
    const [evalA] = expectStatus(await post('/replenishments/evaluate', {
      warehouseId: String(fx.warehouse._id),
      neededOn: today(),
      lines: [{ productId: String(pA._id), lotId: String(lotA1._id), enteredUnit: 'Viên', enteredQty: '10', source: { triggerType: 'MANUAL_OTHER' } }],
    }));
    assert.equal(evalA.availableQtyBase, '30');

    // Kịch bản B: Lô A 30, Lô B 20, min 10, CRQ 45 -> productNet 5, lotFree(A) 30 -> 5 (không STOCK_SUFFICIENT giả).
    const pB = await newProduct({ name: 'Gạch lô A bị trần SP' });
    await m.Product.collection.updateOne({ _id: pB._id }, {
      $set: { stockThresholds: [{ _id: new mongoose.Types.ObjectId(), warehouseId: fx.warehouse._id, minimumQty: '10', targetQty: '20' }] },
    });
    const lotA2 = await createLot({ product: pB, owner: fx.owner, piecesPerCarton: 10 });
    const lotB2 = await createLot({ product: pB, owner: fx.owner, piecesPerCarton: 10 });
    await seedStock(lotA2, await newLocation(), 30);
    await seedStock(lotB2, await newLocation(), 20);
    const orderB = await createOrder([lineOf(pB, 'Viên', '45')]);
    expectStatus(await action(orderB, 'confirm'));
    assert.equal((await availableStock(pB._id, fx.warehouse._id, lotA2._id)).toFixed(), '5');
    const [evalB] = expectStatus(await post('/replenishments/evaluate', {
      warehouseId: String(fx.warehouse._id),
      neededOn: today(),
      lines: [{ productId: String(pB._id), lotId: String(lotA2._id), enteredUnit: 'Viên', enteredQty: '10', source: { triggerType: 'MANUAL_OTHER' } }],
    }));
    assert.equal(evalB.availableQtyBase, '5');
    assert.equal(evalB.warnings.includes('STOCK_SUFFICIENT'), false);

    // Kịch bản C: Lô A 30 (khóa 10 cho CRQ -> lotFree 20), Lô B 70, CRQ 40 -> productNet 60 -> 20.
    const pC = await newProduct({ name: 'Gạch lô A đã khóa một phần' });
    const lotA3 = await createLot({ product: pC, owner: fx.owner, piecesPerCarton: 10 });
    const lotB3 = await createLot({ product: pC, owner: fx.owner, piecesPerCarton: 10 });
    const balA3 = await seedStock(lotA3, await newLocation(), 30);
    const balB3 = await seedStock(lotB3, await newLocation(), 70);
    await recordEntry(balA3, new Date('2026-01-01'));
    await recordEntry(balB3, new Date('2026-01-02'));
    const orderC = await createOrder([lineOf(pC, 'Viên', '40')]);
    expectStatus(await action(orderC, 'confirm'));
    const issueReceipt = expectStatus(await orderIssue(await load(orderC._id), '10'), 201);
    const issue = await m.SalesGoodsIssue.findById(issueReceipt.id).orFail();
    assert.equal(String(issue.items[0].lotId), String(lotA3._id));
    assert.equal((await availableStock(pC._id, fx.warehouse._id, lotA3._id)).toFixed(), '20');
  });

  test('T3b-11 otherWarehouseOptions không trừ lặp committed vào kho khác', async () => {
    const product = await newProduct({ name: 'Gạch kiểm tra kho khác RR' });
    const lot = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const second = await createFixture();
    await seedStock(lot, await newLocation(fx.warehouse), 50);
    await seedStock(lot, await newLocation(second.warehouse), 25);

    const order = await createOrder([lineOf(product, 'Viên', '40')]);
    expectStatus(await action(order, 'confirm'));

    const [evalRow] = expectStatus(await post('/replenishments/evaluate', {
      warehouseId: String(fx.warehouse._id),
      neededOn: today(),
      lines: [{ productId: String(product._id), enteredUnit: 'Viên', enteredQty: '10', source: { triggerType: 'MANUAL_OTHER' } }],
    }));
    assert.equal(evalRow.availableQtyBase, '10');
    assert.equal(evalRow.otherWarehouseAvailableQtyBase, '25');
  });
});
