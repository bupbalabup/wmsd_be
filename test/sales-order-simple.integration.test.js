// Phase 1 — Đơn bán (SO) nháp: tạo / sửa nháp / tìm sản phẩm / danh sách.
// Viết từ PLAN_ban_hang_2026-12-08.md (bản 11, Phase 1: T1-01..T1-14; S12, S13, S19, S20, K1, K3, K4, K7–K10, G2–G7),
// không viết từ code service. Black-box qua HTTP API; model chỉ dùng để dựng dữ liệu đầu vào và đọc kết quả đã lưu.
// Phase 2 — khả dụng, xác nhận, nhả giữ, hủy và đọc đơn.
// Phase 3 (bản 12) — luồng cũ không nhận SO mới: T3-01..05.
// Phase 3b (bản 13) — tách tồn bán được / tìm SP ra shared/utils: T3b-02, T3b-04..06 đặc tả hành vi hiện tại,
// phải xanh cả trước và sau khi tách (không có test cũ nào phủ các đường này).
// Run: RUN_NATIVE_API_TESTS=1 node --test test/sales-order-simple.integration.test.js
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';
import { remainingReservation } from '../src/shared/utils/stock.js';
import { sellableCandidates } from '../src/modules/sales-orders/sales-availability.js';
import { availableStock, availableStocks } from '../src/modules/replenishments/replenishment.evaluation.js';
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

const lineOf = (product, enteredUnit = 'PIECE', enteredQty = '10', fields = {}) => ({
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
/** Lines of a saved SO in update form: every line keeps its id (G3). */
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
const load = (id) => m.SalesOrder.findById(id).orFail();

describe('Phase 1–3 — Đơn bán SIMPLE (PLAN_ban_hang_2026-12-08 bản 12)', { skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)' }, () => {
  let api;
  let stopApi;
  let fx;
  let salesB;
  let salesNoWarehouse;
  let pieceOnly;
  let looseProduct;

  const create = (body, actor = fx.sales) => api('POST', '/sales-orders', body, actor);
  const update = (order, body, actor = fx.sales) => api('POST', `/sales-orders/${enc(order._id)}/update`, body, actor);
  const createOrder = async (lines, fields = {}, actor = fx.sales) => {
    const res = await create(orderBody(lines, fields), actor);
    assert.equal(res.status, 201, show(res));
    return load(data(res).id);
  };
  const post = (url, body, actor = fx.sales) => api('POST', url, body, actor);
  const available = (lines, actor) => post('/sales-orders/availability', { lines }, actor);
  const commandBody = (order, fields = {}) => ({ idempotencyKey: key(), expectedVersion: order.version, ...fields });
  const action = (order, name, body = commandBody(order), actor) => post(`/sales-orders/${enc(order._id)}/${name}`, body, actor);
  const getOrder = (order, actor = fx.sales) => api('GET', `/sales-orders/${enc(order._id)}`, undefined, actor);
  const reservations = order => m.StockReservation.find({ 'demandRef.documentId': order._id });
  const openQty = rows => rows.reduce((total, row) => total + decimal(remainingReservation(row)), 0);
  const expectStatus = (res, status = 200) => { assert.equal(res.status, status, show(res)); return data(res); };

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
      baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '300', widthMm: '300', heightMm: '10', ...fields,
    });
  }
  async function newUser(roleId, warehouseIds = []) {
    const created = await m.User.create({
      username: `so-${key()}`, fullName: 'SO test', passwordHash: 'test-only-unused', roleId, warehouseIds,
    });
    return m.User.findById(created._id).populate('roleId');
  }
  /** SO of the old flow: no header.flow (K1). Built directly, the old create body is gone after Phase 1. */
  async function legacyOrder(workflowStatus = 'OPEN') {
    return m.SalesOrder.create({
      documentNo: `SO-LEGACY-${key()}`, workflowStatus, version: 1, createdBy: fx.sales._id, occurredAt: new Date(),
      header: { externalReferenceId: new mongoose.Types.ObjectId(), customerName: 'Khách luồng cũ', neededOn: new Date() },
      items: [], orderAmount: '0', currencyCode: 'VND',
    });
  }

  before(async () => { await openDatabase(); });
  before(async () => {
    ({ api, close: stopApi } = await startApi());
    // fx.product: base PIECE, BOX = 10 PIECE through its verified lot.
    fx = await createFixture({ piecesPerCarton: 10 });
    salesB = await newUser(fx.sales.roleId._id, [fx.warehouse._id]);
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

  test('T2-09a Nhập qua API → chưa bán được → cất lên kệ → xác nhận → đưa về nháp', async () => {
    const receiptFx = await createFixture();
    const po = await createPurchaseOrder(receiptFx);
    const inspection = await createDraft(api, receiptFx, po);
    const receipt = expectStatus(await receive(api, inspection, receiptFx.worker));
    const receiptId = receipt.resultRefs.find(row => row.documentType === 'goods_receipts').documentId;
    const gr = await m.PurchaseReceipt.findById(receiptId).orFail();
    const requirement = await m.InternalTransferRequirement.findOne({ 'header.sourceDocumentId': gr._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const task = await m.TransferOrder.findOne({ 'header.requirementId': requirement._id, 'header.taskKind': 'PUTAWAY' }).orFail();
    const bin = await newLocation(receiptFx.warehouse);
    const lines = [lineOf(receiptFx.product, 'BOX', '2')];
    const order = await createOrder(lines);

    assert.equal((await stockAt(receiptFx.locations[0], receiptFx.lot)).quantity, 20);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '0');
    const shortage = await action(order, 'confirm');
    assert.equal(shortage.status, 409, show(shortage));
    assert.equal(shortage.body.code, 'ERR-SO-409-001');
    assert.equal(await reservations(order).countDocuments(), 0);

    expectStatus(await post(`/warehouse-transfers/tasks/${enc(task._id)}/confirm`, commandBody(task, {
      destinations: [{ receiptLineId: String(gr.items[0]._id), locationId: String(bin._id) }],
    }), receiptFx.worker));
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
    const confirmed = expectStatus(await action(order, 'confirm'));
    assert.equal(confirmed.workflowStatus, 'CONFIRMED');
    assert.equal(openQty(await reservations(order)), 20);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '0');

    const reopened = expectStatus(await action(await load(order._id), 'reopen'));
    assert.equal(reopened.workflowStatus, 'DRAFT');
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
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
      demandRef: { documentType: 'sales_orders', documentId: new mongoose.Types.ObjectId() },
      balanceId: balance._id, reservedQty: '3', creationKey: key(), createdBy: fx.sales._id,
    });

    const lines = [lineOf(product, 'BOX', '1'), lineOf(product, 'PIECE', '5')];
    const [row] = expectStatus(await available(lines, salesNoWarehouse));
    assert.deepEqual(row, { productId: String(product._id), orderedBase: '15', availableBase: '12', shortageBase: '3', shortageInEnteredUnit: '1' });
    const candidates = await sellableCandidates([product._id]);
    assert.equal(candidates.length, 2);
    assert.equal(candidates.reduce((total, row) => total + decimal(row.free), 0), 12);
    expectStatus(await available(lines, fx.worker), 403);
    expectStatus(await available(lines, fx.owner), 403);
    const invalid = await available(Array.from({ length: 101 }, () => lines[0]));
    expectStatus(invalid, 400);
    assert.ok(fieldPaths(invalid).includes('body.lines'), show(invalid));
    assert.equal(expectStatus(await available([lineOf(looseProduct, 'PIECE', '2.5')]))[0].shortageInEnteredUnit, '2.5');
  });

  test('T2-02, T2-12 Giữ FIFO qua hai kho, receipt replay và chi tiết hai luồng', async () => {
    const first = await stockFixture(6);
    const second = await createFixture();
    const newerLot = await createLot({ product: first.product, owner: fx.owner, piecesPerCarton: 10 });
    const bin = await newLocation(second.warehouse);
    const secondBalance = await seedStock(newerLot, bin, 15);
    await recordEntry(first.balance, new Date('2026-01-01'));
    await recordEntry(secondBalance, new Date('2026-01-02'));
    const order = await createOrder([lineOf(first.product, 'BOX', '1')]);
    const input = commandBody(order);
    const confirmed = expectStatus(await action(order, 'confirm', input));
    assert.equal(confirmed.workflowStatus, 'CONFIRMED');
    assert.equal(confirmed.version, 2);
    const holds = await reservations(order);
    const heldByBalance = new Map(holds.map(row => [String(row.balanceId), decimal(row.reservedQty)]));
    assert.equal(heldByBalance.get(String(first.balance._id)), 6);
    assert.equal(heldByBalance.get(String(secondBalance._id)), 4);
    assert.ok(holds.every(row => String(row.demandRef.itemId) === String(order.items[0]._id)));
    assert.deepEqual(confirmed.resultRefs.map(row => row.documentId).sort(), holds.map(row => String(row._id)).sort());
    assert.ok(confirmed.resultRefs.every(row => row.documentType === 'stock_reservations'));
    assert.deepEqual(expectStatus(await action(order, 'confirm', input)), { ...confirmed, replayed: true });
    assert.equal(await reservations(order).countDocuments(), 2);

    const detail = expectStatus(await getOrder(order, fx.owner));
    assert.equal(detail.confirmedBy, String(fx.sales._id));
    assert.ok(detail.confirmedAt);
    assert.equal(detail.items[0].qtyBase, '10');
    assert.equal(detail.items[0].productSkuSnapshot, first.product.sku);
    assert.equal(detail.items[0].unitSellingPrice, undefined);
    assert.equal(detail.orderAmount, undefined);
    assert.equal(detail.currencyCode, undefined);
    assert.equal(detail.lineProgress, undefined);
    assert.deepEqual(detail.items[0].holds.sort((a, b) => Number(b.qtyBase) - Number(a.qtyBase)), [
      { warehouseCode: fx.warehouse.code, locationCode: first.bin.code, lotCode: first.lot.manufacturerLot, qtyBase: '6' },
      { warehouseCode: second.warehouse.code, locationCode: bin.code, lotCode: newerLot.manufacturerLot, qtyBase: '4' },
    ]);
    const scheduled = await legacyOrder();
    const schedule = await m.DeliverySchedule.create({
      documentNo: `DS-LEGACY-${key()}`, version: 1, createdBy: fx.sales._id, salesOrderId: scheduled._id,
    });
    const legacy = expectStatus(await getOrder(scheduled));
    assert.ok(Array.isArray(legacy.lineProgress));
    assert.ok(Array.isArray(legacy.deliveryOrders));
    assert.equal(legacy.header.flow, undefined);
    assert.equal(legacy.deliverySchedule.id, String(schedule._id));
    const cancelled = expectStatus(await action(scheduled, 'cancel', commandBody(scheduled, { reason: 'Hủy lịch giao cũ' })));
    assert.equal(cancelled.workflowStatus, 'CANCELLED');
    assert.equal(cancelled.resultRefs[0].documentId, String(schedule._id));
  });

  test('T2-03 Confirm nhiều dòng bị thiếu trả cùng shape với preview, rollback cả đơn', async () => {
    const { product } = await stockFixture(4);
    const lines = [lineOf(product, 'PIECE', '4'), lineOf(looseProduct, 'PIECE', '1.25')];
    const order = await createOrder(lines);
    const before = expectStatus(await available(lines));
    const res = await action(order, 'confirm');
    expectStatus(res, 409);
    assert.equal(res.body.code, 'ERR-SO-409-001');
    assert.deepEqual(res.body.details.lines, before);
    assert.equal((await load(order._id)).workflowStatus, 'DRAFT');
    assert.equal(await reservations(order).countDocuments(), 0);
    assert.equal(await m.OperationRecord.countDocuments({ subjectId: order._id, operationCode: 'CONFIRM_SALES_ORDER' }), 0);
  });

  test('T2-04 Owner thấy reserved tăng và khả dụng giảm đúng lượng giữ trên inventory', async () => {
    const { product, bin } = await stockFixture(18);
    const lines = [lineOf(product, 'PIECE', '8')];
    const readInventory = async () => {
      const url = `/inventory?warehouseId=${fx.warehouse._id}&locationId=${bin._id}`;
      return expectStatus(await api('GET', url, undefined, fx.owner)).items.find(row => row.productId === String(product._id));
    };
    const before = await readInventory();
    assert.equal(before.availableQtyBase, expectStatus(await available(lines))[0].availableBase);
    expectStatus(await action(await createOrder(lines), 'confirm'));
    const after = await readInventory();
    assert.equal(decimal(after.reservedQtyBase) - decimal(before.reservedQtyBase), 8);
    assert.equal(decimal(before.availableQtyBase) - decimal(after.availableQtyBase), 8);
    assert.equal(after.availableQtyBase, expectStatus(await available(lines))[0].availableBase);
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
      assert.equal(result.find(row => row.status === 409).body.code, 'ERR-SO-409-001');
      assert.equal(openQty(await m.StockReservation.find({ balanceId: balance._id })), 10);
      assert.equal(await m.SalesOrder.countDocuments({ _id: { $in: [a._id, b._id] }, workflowStatus: 'CONFIRMED' }), 1);
    }
  });

  test('T2-07, T2-08 Nhả hàng và xóa dấu xác nhận, sửa số lượng rồi tạo lần giữ mới', async () => {
    const { product } = await stockFixture(20);
    const lines = [lineOf(product)];
    const order = await createOrder(lines);
    expectStatus(await action(order, 'confirm'));
    const first = (await reservations(order))[0];
    const confirmed = await load(order._id);
    const reopenInput = commandBody(confirmed);
    const reopened = expectStatus(await action(confirmed, 'reopen', reopenInput));
    assert.deepEqual(expectStatus(await action(confirmed, 'reopen', reopenInput)), { ...reopened, replayed: true });
    const draft = await load(order._id);
    assert.equal(draft.confirmedAt, undefined);
    assert.equal(draft.confirmedBy, undefined);
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...savedLines(draft)[0], enteredQty: '15' }] })));
    expectStatus(await action(await load(order._id), 'confirm'));
    const holds = await reservations(order);
    assert.equal(holds.length, 2);
    assert.equal(openQty(holds), 15);
    const second = holds.find(row => row.creationKey !== first.creationKey);
    assert.equal(String(second.demandRef.itemId), String(first.demandRef.itemId));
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
        toLocationId: String(destination._id), enteredUnit: 'PIECE', enteredQty: String(qty), packagingState: 'LOOSE' }],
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

  test('T2-11 Quyền của các role cố định, người tạo, phiên bản, trạng thái và DTO', async () => {
    const { product } = await stockFixture(10);
    let order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'reopen', commandBody(order)), 400);
    for (const name of ['confirm', 'reopen', 'cancel']) {
      const body = commandBody(order, name === 'cancel' ? { reason: 'Thử quyền' } : {});
      for (const user of [fx.owner, fx.worker, fx.accountant]) expectStatus(await action(order, name, body, user), 403);
      expectStatus(await action(order, name, body, salesB), 404);
      expectStatus(await action(order, name, { ...body, expectedVersion: 99 }), 409);
    }
    const confirmInput = commandBody(order);
    expectStatus(await action(order, 'confirm', confirmInput));
    expectStatus(await action(order, 'confirm', { ...confirmInput, expectedVersion: 2 }), 409);
    order = await load(order._id);
    expectStatus(await action(order, 'confirm', commandBody(order)), 400);
    const detail = expectStatus(await getOrder(order));
    assert.equal(detail.items.length, 1);
    assert.equal(detail.items[0].qtyBase, '10');
    assert.equal(detail.items[0].holds[0].qtyBase, '10');
    expectStatus(await getOrder(order, salesB), 404);
    expectStatus(await getOrder(order, fx.worker), 403);
    expectStatus(await action(order, 'reopen', commandBody(order)));
    order = await load(order._id);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Hủy' })));
    order = await load(order._id);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Đã hủy' })), 400);
    expectStatus(await action(await legacyOrder(), 'confirm'), 400);
  });

  test('T2-13 Xác nhận dùng lượng gốc đã lưu dù hệ số thùng thay đổi', async () => {
    const { product } = await stockFixture(20);
    const lines = [lineOf(product, 'BOX', '2')];
    const order = await createOrder(lines);
    await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });
    assert.equal(expectStatus(await available(lines))[0].shortageBase, '4');
    expectStatus(await action(order, 'confirm'));
    assert.equal(openQty(await reservations(order)), 20);
  });

  /** Generated stocktake slip scoped to one bin of `site` (a fixture with warehouse/owner/worker). */
  async function stocktakeSlip(site, bin) {
    const plan = expectStatus(await post('/stocktake-plans', {
      idempotencyKey: key(), warehouseId: String(site.warehouse._id), title: 'Kiểm kê có hàng giữ',
      frequency: 'MONTHLY', startDate: vnMidnight(today()).toISOString(), assignedCounterIds: [String(site.worker._id)],
      scope: { locationIds: [String(bin._id)] },
    }, site.owner));
    const generated = expectStatus(await post(`/stocktake-plans/${enc(plan.id)}/generate`, commandBody(plan), site.owner));
    const slipId = generated.resultRefs.find(row => row.documentType === 'stocktakes').documentId;
    return m.Stocktake.findById(slipId).orFail();
  }

  test('T2-14 Kích hoạt kiểm kê bị chặn khi còn giữ SO, thành công sau khi nhả', async () => {
    const { product, bin } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'));
    const slip = await stocktakeSlip(fx, bin);
    const activate = () => post(`/stocktakes/${enc(slip._id)}/activate`, commandBody(slip), fx.worker);
    const blocked = await activate();
    expectStatus(blocked, 400);
    assert.match(blocked.body.message, /Còn lượng giữ hoặc công việc chưa xử lý trong phạm vi/);
    expectStatus(await action(await load(order._id), 'reopen'));
    assert.equal(expectStatus(await activate()).workflowStatus, 'COUNTING');
    assert.equal(expectStatus(await available([lineOf(product)]))[0].availableBase, '0');
  });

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
    assert.equal(String((await reservations(order))[0].balanceId), String(old.balance._id));
  });

  // Bổ sung từ TEST_CASES_Phase2_DonBan.md (09/12/2026): case chưa có ở các test T2 phía trên.

  test('T2-01b Khả dụng: 100 dòng, dữ liệu sai, SP lạ, Sales chưa gán kho và không ghi gì', async () => {
    const { product, balance } = await stockFixture(10);
    const before = await m.StockReservation.countDocuments();
    const hundred = expectStatus(await available(Array.from({ length: 100 }, () => lineOf(product, 'PIECE', '1'))));
    assert.deepEqual(hundred.map(row => [row.orderedBase, row.availableBase, row.shortageBase]), [['100', '10', '90']]);
    for (const enteredQty of ['0', '-1', 'abc', '1.1234567']) {
      const res = await available([lineOf(product, 'PIECE', enteredQty)]);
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
    expectStatus(await available([lineOf(pieceOnly, 'BOX', '1')]), 400);
    assert.equal(expectStatus(await available([lineOf(product)], salesNoWarehouse))[0].availableBase, '10');
    assert.equal(await m.StockReservation.countDocuments(), before, '/availability chỉ đọc');
    assert.equal((await m.InventoryBalance.findById(balance._id)).version, 1);
  });

  test('T2-02b Xác nhận đơn hai dòng đúng bằng tồn, ngày giao đã qua; cùng key khác body → 409', async () => {
    const a = await stockFixture(20);
    const b = await stockFixture(5);
    const lines = [lineOf(a.product, 'BOX', '2'), lineOf(b.product, 'PIECE', '5')];
    let order = await createOrder(lines);
    await m.SalesOrder.collection.updateOne({ _id: order._id }, { $set: { 'header.neededOn': vnMidnight(daysAgo(3)) } });
    order = await load(order._id);
    const input = commandBody(order);
    expectStatus(await action(order, 'confirm', input));
    const holds = await reservations(order);
    for (const item of order.items) {
      const own = holds.filter(row => String(row.demandRef.itemId) === String(item._id));
      assert.equal(openQty(own), decimal(item.qtyBase));
      assert.ok(own.every(row => row.demandRef.documentType === 'sales_orders'));
    }
    for (const { balance } of [a, b]) assert.equal((await m.InventoryBalance.findById(balance._id)).version, 2);
    assert.deepEqual(expectStatus(await available(lines)).map(row => row.availableBase), ['0', '0']);
    expectStatus(await action(order, 'confirm', { ...input, expectedVersion: input.expectedVersion + 1 }), 409);
    assert.equal(holds.length, await reservations(order).countDocuments());
  });

  test('T2-03b Thiếu rồi bổ sung hàng lên kệ, xác nhận lại bằng key mới thành công', async () => {
    const { product, lot } = await stockFixture(4);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'), 409);
    await seedStock(lot, await newLocation(), 6);
    expectStatus(await action(await load(order._id), 'confirm'));
    assert.equal(openQty(await reservations(order)), 10);
  });

  test('T2-05b, T2-06b Đơn sau lấy phần còn lại; hai đơn cùng đủ thì cả hai thành công', async () => {
    const { product, balance } = await stockFixture(10);
    const a = await createOrder([lineOf(product, 'PIECE', '6')]);
    const b = await createOrder([lineOf(product, 'PIECE', '4')], {}, salesB);
    expectStatus(await action(a, 'confirm'));
    expectStatus(await action(b, 'confirm', commandBody(b), salesB));
    assert.equal(openQty(await reservations(b)), 4);
    assert.equal(openQty(await m.StockReservation.find({ balanceId: balance._id })), 10);

    const both = await stockFixture(10);
    const c = await createOrder([lineOf(both.product, 'PIECE', '5')]);
    const d = await createOrder([lineOf(both.product, 'PIECE', '5')], {}, salesB);
    const result = await Promise.all([action(c, 'confirm'), action(d, 'confirm', commandBody(d), salesB)]);
    assert.deepEqual(result.map(row => row.status), [200, 200], result.map(show).join('\n'));
    assert.equal(openQty(await m.StockReservation.find({ balanceId: both.balance._id })), 10);
  });

  test('T2-06c Hai lần xác nhận song song cùng một đơn (hai key) chỉ giữ một lần', async () => {
    const { product } = await stockFixture(30);
    const order = await createOrder([lineOf(product)]);
    const result = await Promise.all([action(order, 'confirm'), action(order, 'confirm')]);
    const statuses = result.map(row => row.status).sort();
    assert.equal(statuses[0], 200, result.map(show).join('\n'));
    assert.ok([400, 409].includes(statuses[1]), result.map(show).join('\n'));
    assert.equal(openQty(await reservations(order)), 10);
    assert.equal((await load(order._id)).version, 2);
  });

  test('T2-08b Ba vòng xác nhận/đưa về nháp; sửa vượt tồn → 409; bỏ dòng thì không còn giữ dòng đó', async () => {
    const a = await stockFixture(10);
    const b = await stockFixture(2);
    const order = await createOrder([lineOf(a.product), lineOf(b.product, 'PIECE', '2')]);
    for (let round = 0; round < 3; round += 1) {
      expectStatus(await action(await load(order._id), 'confirm'));
      expectStatus(await action(await load(order._id), 'reopen'));
    }
    const keys = (await reservations(order)).map(row => row.creationKey);
    assert.equal(new Set(keys).size, keys.length, 'creationKey không trùng giữa các lần xác nhận');
    assert.equal(openQty(await reservations(order)), 0);

    let draft = await load(order._id);
    const [lineA, lineB] = savedLines(draft);
    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...lineA, enteredQty: '11' }, lineB] })));
    expectStatus(await action(await load(order._id), 'confirm'), 409);
    draft = await load(order._id);
    assert.equal(draft.workflowStatus, 'DRAFT');
    assert.equal(openQty(await reservations(order)), 0);

    expectStatus(await update(draft, updateBody(draft, { lines: [{ ...lineA, enteredQty: '10' }] })));
    expectStatus(await action(await load(order._id), 'confirm'));
    const open = (await reservations(order)).filter(row => decimal(remainingReservation(row)) > 0);
    assert.ok(open.every(row => String(row.demandRef.itemId) === lineA.id));
    assert.equal(openQty(open), 10);
  });

  test('T2-10b Lý do hủy tối đa 2000 ký tự', async () => {
    const order = await createOrder([lineOf(pieceOnly, 'PIECE', '1')]);
    const tooLong = await action(order, 'cancel', commandBody(order, { reason: 'x'.repeat(2001) }));
    expectStatus(tooLong, 400);
    assert.ok(fieldPaths(tooLong).includes('body.reason'), show(tooLong));
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'x'.repeat(2000) })));
  });

  test('T2-11b Thứ tự lỗi (phạm vi → version → trạng thái), đơn không tồn tại, Owner đọc đủ dòng và giữ', async () => {
    const { product, bin } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    assert.deepEqual(expectStatus(await getOrder(order)).items[0].holds, [], 'Nháp chưa giữ gì');
    expectStatus(await action(order, 'confirm', commandBody(order, { expectedVersion: 99 }), salesB), 404);
    expectStatus(await action(order, 'reopen', commandBody(order, { expectedVersion: 99 })), 409);
    expectStatus(await action({ _id: new mongoose.Types.ObjectId() }, 'confirm', { idempotencyKey: key(), expectedVersion: 1 }), 404);
    expectStatus(await action(order, 'confirm'));
    const detail = expectStatus(await getOrder(order, fx.owner));
    assert.equal(detail.items.length, 1);
    assert.deepEqual(detail.items[0].holds.map(row => [row.locationCode, row.qtyBase]), [[bin.code, '10']]);
  });

  test('T2-13b Thiếu hàng khi xác nhận tính số thùng theo hệ số đã lưu trên dòng', async () => {
    const { product } = await stockFixture(9);
    const order = await createOrder([lineOf(product, 'BOX', '2')]);
    await createLot({ product, owner: fx.owner, piecesPerCarton: 12 });
    const res = await action(order, 'confirm');
    expectStatus(res, 409);
    const [row] = res.body.details.lines;
    assert.equal(row.orderedBase, '20');
    assert.equal(row.shortageBase, '11');
    assert.equal(row.shortageInEnteredUnit, '2', 'ceil(11 / 10), không phải ceil(11 / 12)');
  });

  test('T2-14b Kiểm kê kệ không có giữ vẫn kích hoạt được khi SO giữ ở kệ khác', async () => {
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
    const first = await createOrder([lineOf(same.product, 'PIECE', '5')]);
    expectStatus(await action(first, 'confirm'));
    assert.equal(String((await reservations(first))[0].balanceId), String(same.balance._id));

    // Lô Y tạo trước, không có movement nhập; lô X có movement nhập → X trước.
    const y = await stockFixture(10);
    const xLot = await createLot({ product: y.product, owner: fx.owner, piecesPerCarton: 10 });
    const x = await seedStock(xLot, await newLocation(), 10);
    await recordEntry(x, new Date('2026-02-01'));
    const second = await createOrder([lineOf(y.product, 'PIECE', '5')]);
    expectStatus(await action(second, 'confirm'));
    assert.equal(String((await reservations(second))[0].balanceId), String(x._id));

    // Lô A vào kho 01/03 rồi hết; lô B vào 02/03; lô A nhập lại 03/03 → vẫn lấy A trước.
    const a = await stockFixture(10);
    await recordEntry(a.balance, new Date('2026-03-01'));
    await m.InventoryBalance.updateOne({ _id: a.balance._id }, { $set: { quantityBase: '0' } });
    const bLot = await createLot({ product: a.product, owner: fx.owner, piecesPerCarton: 10 });
    const b = await seedStock(bLot, await newLocation(), 10);
    await recordEntry(b, new Date('2026-03-02'));
    const again = await seedStock(a.lot, await newLocation(), 10);
    await recordEntry(again, new Date('2026-03-03'));
    const third = await createOrder([lineOf(a.product, 'PIECE', '5')]);
    expectStatus(await action(third, 'confirm'));
    assert.equal(String((await reservations(third))[0].balanceId), String(again._id));
  });

  /** Approved transfer request of `qty`; returns the call that creates its DRAFT dispatch from `balance` (which holds that stock). */
  async function approvedTransfer({ product, lot, balance }, qty) {
    const ok = (res) => { assert.ok(res.status >= 200 && res.status < 300, show(res)); return data(res); };
    const destination = await createFixture();
    const staging = await newLocation(fx.warehouse, { locationType: 'STAGING', isPickable: false });
    const created = ok(await post('/warehouse-transfers', {
      idempotencyKey: key(), sourceWarehouseId: String(fx.warehouse._id), destinationWarehouseId: String(destination.warehouse._id),
      reason: 'Chuyển kho thử', lines: [{ productId: String(product._id), lotId: String(lot._id), enteredUnit: 'PIECE', enteredQty: String(qty) }],
    }, fx.worker));
    const reviewed = ok(await post(`/warehouse-transfers/${enc(created.id)}/review`, {
      idempotencyKey: key(), expectedVersion: created.version, decision: 'APPROVE', reason: 'Duyệt',
    }, fx.owner));
    const request = ok(await api('GET', `/warehouse-transfers/${enc(created.id)}`, undefined, fx.owner));
    const requestLine = request.items[0];
    return () => post(`/warehouse-transfers/${enc(created.id)}/outbound-deliveries`, {
      idempotencyKey: key(), expectedVersion: reviewed.version,
      lines: [{ requestLineId: String(requestLine._id ?? requestLine.id), sourceBalanceId: String(balance._id),
        stagingLocationId: String(staging._id), qtyBase: String(qty) }],
    }, fx.worker);
  }

  test('T2-01c Khả dụng trừ phần phiếu xuất chuyển kho đang chờ; hai đường vẫn khớp', async () => {
    const stock = await stockFixture(30);
    const lines = [lineOf(stock.product)];
    assert.equal(expectStatus(await available(lines))[0].availableBase, '30');
    const dispatch = await (await approvedTransfer(stock, 10))();
    assert.ok(dispatch.status >= 200 && dispatch.status < 300, show(dispatch));
    assert.equal(expectStatus(await available(lines))[0].availableBase, '20');
    const candidates = await sellableCandidates([stock.product._id]);
    assert.equal(candidates.reduce((total, row) => total + decimal(row.free), 0), 20);
    const order = await createOrder([lineOf(stock.product, 'PIECE', '25')]);
    expectStatus(await action(order, 'confirm'), 409);
  });

  test('T2-01d Thiếu theo ĐVT diện tích giữ số lẻ, không làm tròn lên', async () => {
    const m2 = await m.Uom.findOneAndUpdate({ code: 'M2' }, { $setOnInsert: { name: 'm²', areaMm2: '1000000' } }, { upsert: true, returnDocument: 'after' });
    const { product } = await stockFixture(10, { lengthMm: '500', widthMm: '500' });
    await m.Conversion.create({
      productId: product._id, uomId: m2._id, basePerUnit: '4', validFrom: new Date(0), version: 1,
      verificationReference: 'Tự tính từ kích thước sản phẩm', createdBy: fx.owner._id,
    });
    const [row] = expectStatus(await available([lineOf(product, 'M2', '3')]));
    assert.deepEqual([row.orderedBase, row.availableBase, row.shortageBase, row.shortageInEnteredUnit], ['12', '10', '2', '0.5']);
  });

  test('T2-06d Tranh hàng song song lặp 10 lần: không lần nào giữ vượt tồn', async () => {
    for (let round = 0; round < 10; round += 1) {
      const { product, balance } = await stockFixture(10);
      const a = await createOrder([lineOf(product, 'PIECE', '8')]);
      const b = await createOrder([lineOf(product, 'PIECE', '8')], {}, salesB);
      const result = await Promise.all([action(a, 'confirm'), action(b, 'confirm', commandBody(b), salesB)]);
      assert.deepEqual(result.map(row => row.status).sort(), [200, 409], `vòng ${round}: ${result.map(show).join('\n')}`);
      assert.ok(openQty(await m.StockReservation.find({ balanceId: balance._id })) <= 10, `vòng ${round}`);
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
    assert.equal(openQty(await reservations(a)), 10);
    assert.equal(openQty(await reservations(b)), 10);
  });

  test('T2-06f Xác nhận đơn song song với tạo phiếu xuất chuyển kho trên cùng tồn', async () => {
    const stock = await stockFixture(10);
    const order = await createOrder([lineOf(stock.product, 'PIECE', '8')]);
    const createDispatch = await approvedTransfer(stock, 8);
    const [confirm, dispatch] = await Promise.all([action(order, 'confirm'), createDispatch()]);
    const won = [confirm, dispatch].filter(res => res.status >= 200 && res.status < 300);
    assert.equal(won.length, 1, `${show(confirm)}\n${show(dispatch)}`);
    assert.ok([400, 409].includes(confirm.status === 200 ? dispatch.status : confirm.status), `${show(confirm)}\n${show(dispatch)}`);
    assert.ok(![confirm, dispatch].some(res => res.status >= 500), 'bên thua không được 500');
    assert.equal(expectStatus(await available([lineOf(stock.product)]))[0].availableBase, '2');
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
    const order = await createOrder([lineOf(pieceOnly, 'PIECE', '1')]);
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
    expectStatus(await action(await createOrder([lineOf(product, 'PIECE', '11')]), 'confirm'), 409);
    const order = await createOrder([lineOf(product, 'PIECE', '10')]);
    expectStatus(await action(order, 'confirm'));
    assert.ok((await reservations(order)).every(row => String(row.balanceId) === String(balance._id)));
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
    t.diagnostic(`/inventory availableQtyBase=${row?.availableQtyBase ?? 'không có dòng'}; /availability=${availability}`);
  });

  test('T2-15c FIFO: cùng lô, cùng ngày vào kho thì theo warehouseId; tồn đầu kỳ cũng là lần nhập đầu', async () => {
    const second = await createFixture();
    const tie = await stockFixture(10);
    const other = await seedStock(tie.lot, await newLocation(second.warehouse), 10);
    const sameDay = new Date('2026-06-01');
    await recordEntry(tie.balance, sameDay);
    await recordEntry(other, sameDay);
    const expected = String(fx.warehouse._id) < String(second.warehouse._id) ? tie.balance : other;
    for (let round = 0; round < 2; round += 1) {
      const order = await createOrder([lineOf(tie.product, 'PIECE', '1')]);
      expectStatus(await action(order, 'confirm'));
      assert.equal(String((await reservations(order))[0].balanceId), String(expected._id), `lần ${round}`);
    }

    const opening = await stockFixture(10);
    const receiptLot = await createLot({ product: opening.product, owner: fx.owner, piecesPerCarton: 10 });
    const received = await seedStock(receiptLot, await newLocation(), 10);
    await recordEntry(received, new Date('2026-06-03'));
    await recordEntry(opening.balance, new Date('2026-06-02'), undefined, 'opening_stocks');
    const order = await createOrder([lineOf(opening.product, 'PIECE', '5')]);
    expectStatus(await action(order, 'confirm'));
    assert.equal(String((await reservations(order))[0].balanceId), String(opening.balance._id));
  });

  test('T1-01 Sales tạo SO hợp lệ → 201, trả receipt; SO lưu DRAFT + flow SIMPLE, không lô, không lịch giao, không giữ hàng', async () => {
    const res = await create(orderBody([lineOf(fx.product, 'BOX', '2')]));
    assert.equal(res.status, 201, show(res));
    const receipt = data(res);
    assert.ok(receipt.id);
    assert.ok(receipt.operationId);
    assert.equal(receipt.version, 1);
    assert.equal(receipt.workflowStatus, 'DRAFT');
    assert.equal(receipt.replayed, false);

    const order = await load(receipt.id);
    assert.equal(order.workflowStatus, 'DRAFT');
    assert.equal(order.header.flow, 'SIMPLE');
    assert.equal(order.header.customerName, 'Khách thử');
    assert.equal(order.header.customerPhone, '0900000000');
    assert.equal(order.header.deliveryAddressSnapshot, '1 Lê Lợi, Quận 1');
    assert.equal(order.note, 'Ghi chú thử', 'note ghi vào field gốc (header không có note)');
    assert.equal(order.header.neededOn.getTime(), vnMidnight(today()).getTime(), 'lưu nửa đêm giờ VN (S20)');
    assert.equal(String(order.createdBy), String(fx.sales._id));
    assert.equal(order.items.length, 1);
    assert.equal(order.items[0].enteredUnit, 'BOX');
    assert.equal(decimal(order.items[0].qtyBase), 20);
    assert.ok(!order.items[0].lotId, 'SO không chọn lô (S2)');
    assert.equal(await m.DeliverySchedule.countDocuments({ salesOrderId: order._id }), 0);
    assert.equal(await m.StockReservation.countDocuments({ 'demandRef.documentId': order._id }), 0);
  });

  test('T1-02 Thiếu tên khách / ngày giao / dòng → 400 có fieldErrors đúng trường', async () => {
    const valid = orderBody([lineOf(fx.product)]);
    for (const [body, path] of [
      [without(valid, 'customerName'), 'body.customerName'],
      [{ ...valid, customerName: '   ' }, 'body.customerName'],
      [without(valid, 'neededOn'), 'body.neededOn'],
      [{ ...valid, lines: [] }, 'body.lines'],
      [{ ...valid, lines: [lineOf(fx.product, 'PIECE', '0')] }, 'body.lines.0.enteredQty'],
      [{ ...valid, lines: [lineOf(fx.product, 'PIECE', 'abc')] }, 'body.lines.0.enteredQty'],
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
    await m.SalesOrder.collection.updateOne({ _id: order._id }, { $set: { 'header.neededOn': vnMidnight(daysAgo(1)) } });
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
    const duplicate = await create(orderBody([lineOf(fx.product), lineOf(fx.product, 'BOX', '1')]));
    assert.equal(duplicate.status, 400, show(duplicate));

    const order = await createOrder([lineOf(fx.product, 'PIECE', '10'), lineOf(pieceOnly, 'PIECE', '5')]);
    const [first, second] = savedLines(order);

    const foreign = await update(order, updateBody(order, { lines: [{ ...first, id: key() }] }));
    assert.equal(foreign.status, 400, `id dòng không thuộc SO: ${show(foreign)}`);
    const twice = await update(order, updateBody(order, { lines: [first, { ...first }] }));
    assert.equal(twice.status, 400, `cùng id hai lần: ${show(twice)}`);
    assert.equal((await load(order._id)).version, 1, 'lệnh lỗi không đổi SO');

    const res = await update(order, updateBody(order, { lines: [{ ...first, enteredQty: '12' }] }));
    assert.equal(res.status, 200, show(res));
    const saved = await load(order._id);
    assert.equal(saved.items.length, 1, `dòng ${second.id} không gửi lên phải bị xoá`);
    assert.equal(String(saved.items[0]._id), first.id);
    assert.equal(decimal(saved.items[0].qtyBase), 12);

    const added = await update(saved, updateBody(saved, { lines: [...savedLines(saved), lineOf(pieceOnly, 'PIECE', '3')] }));
    assert.equal(added.status, 200, show(added));
    const withNew = await load(order._id);
    assert.equal(withNew.items.length, 2);
    assert.equal(String(withNew.items[0]._id), first.id);
    assert.notEqual(String(withNew.items[1]._id), second.id, 'dòng mới (không id) có _id mới');
  });

  test('T1-05 SP không có thùng + BOX → 400; số thùng lẻ → 400 như RR (S19); viên lẻ trên SP không bắt viên nguyên → 201', async () => {
    const noCarton = await create(orderBody([lineOf(pieceOnly, 'BOX', '1')]));
    assert.equal(noCarton.status, 400, show(noCarton));
    assert.equal((await create(orderBody([lineOf(pieceOnly, 'PIECE', '4')]))).status, 201);

    const fractional = await create(orderBody([lineOf(fx.product, 'BOX', '2.5')]));
    assert.equal(fractional.status, 400, show(fractional));
    assert.match(fractional.body.message, /Số hộp phải là số nguyên/);

    const order = await createOrder([lineOf(fx.product, 'BOX', '2')]);
    assert.equal(decimal(order.items[0].qtyBase), 20);
    const [line] = savedLines(order);
    const edited = await update(order, updateBody(order, { lines: [{ ...line, enteredQty: '2.5' }] }));
    assert.equal(edited.status, 400, show(edited));
    assert.match(edited.body.message, /Số hộp phải là số nguyên/);

    const loose = await create(orderBody([lineOf(looseProduct, 'PIECE', '2.5')]));
    assert.equal(loose.status, 201, show(loose));
  });

  test('T1-06 Warehouse, Owner và Accountant không tạo được SO, Warehouse không đọc được SO', async () => {
    for (const actor of [fx.worker, fx.owner, fx.accountant]) {
      const res = await create(orderBody([lineOf(fx.product)]), actor);
      assert.equal(res.status, 403, show(res));
    }
    const order = await createOrder([lineOf(fx.product)]);
    assert.equal((await api('GET', '/sales-orders', undefined, fx.worker)).status, 403);
    assert.equal((await api('GET', `/sales-orders/${enc(order._id)}`, undefined, fx.worker)).status, 403);
  });

  test('T7-02 Warehouse bị chặn API Đơn bán nhưng đọc được phiếu khách trả có nguồn xuất bán', async () => {
    const { product, lot, balance } = await stockFixture(10);
    const order = await createOrder([lineOf(product)]);
    expectStatus(await action(order, 'confirm'));
    const item = {
      lineNo: 1, productId: product._id, lotId: lot._id, productNameSnapshot: product.name,
      enteredUnit: 'PIECE', baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '1', enteredQty: '1', qtyBase: '1',
    };
    const header = { warehouseId: fx.warehouse._id };
    const issue = await m.SalesGoodsIssue.create({
      documentNo: `PXB-TEST-${key()}`, workflowStatus: 'POSTED', version: 1, createdBy: fx.worker._id,
      header: { ...header, fulfillmentMode: 'DIRECT', salesOrderId: order._id },
      items: [{ ...item, lineKind: 'STANDARD', salesOrderItemId: order.items[0]._id, sourceBalanceId: balance._id }],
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

    expectStatus(await api('GET', '/sales-orders', undefined, fx.worker), 403);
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

  test('T1-07 Sửa nháp: đúng version → 200 và version +1; sai version → 409; Sales B → 404; không còn Nháp → 400', async () => {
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
    assert.equal(other.status, 404, show(other));

    // Set the state directly to isolate the draft-editing guard.
    await m.SalesOrder.collection.updateOne({ _id: order._id }, { $set: { workflowStatus: 'CONFIRMED' } });
    const confirmed = await load(order._id);
    const locked = await update(confirmed, updateBody(confirmed, { customerName: 'Sau xác nhận' }));
    assert.equal(locked.status, 400, `sai trạng thái trả 400 như RR (G6): ${show(locked)}`);
    assert.equal((await load(order._id)).header.customerName, 'Khách đã sửa');
  });

  test('T1-08 Gửi lại cùng key cùng body → 200 replayed, không tạo SO mới; cùng key khác body → 409', async () => {
    const body = orderBody([lineOf(fx.product)]);
    const first = await create(body);
    assert.equal(first.status, 201, show(first));
    const before = await m.SalesOrder.countDocuments({ createdBy: fx.sales._id });

    const again = await create(body);
    assert.equal(again.status, 200, show(again));
    assert.equal(data(again).replayed, true);
    assert.equal(data(again).id, data(first).id);

    const changed = await create({ ...body, customerName: 'Khách khác' });
    assert.equal(changed.status, 409, show(changed));
    assert.equal(await m.SalesOrder.countDocuments({ createdBy: fx.sales._id }), before);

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
      const search = await api('GET', `/sales-orders/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, actor);
      assert.equal(search.status, 200, show(search));
      assert.ok(JSON.stringify(search.body).includes(String(fx.product._id)), 'kết quả có SP cần tìm');
      const detail = await api('GET', `/sales-orders/options/products/${fx.product._id}`, undefined, actor);
      assert.equal(detail.status, 200, show(detail));
      assert.ok(JSON.stringify(detail.body).includes('BOX'), 'có đơn vị thùng');
    }
    const denied = await api('GET', `/sales-orders/options/products?q=${encodeURIComponent(fx.product.sku)}`, undefined, fx.worker);
    assert.equal(denied.status, 403, show(denied));
  });

  test('T1-10 Sửa nháp giữ hệ số đã lưu khi cùng SP + ĐVT, kể cả đổi SL; đổi ĐVT mới quy đổi lại; _id dòng không đổi (K3)', async () => {
    const product = await newProduct({ name: 'Gạch đổi quy cách' });
    await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    let order = await createOrder([lineOf(product, 'BOX', '10')]);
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
    assert.equal((await update(order, updateBody(order, { lines: [{ ...boxLine, enteredUnit: 'PIECE', enteredQty: '7' }] }))).status, 200);
    order = await load(order._id);
    assert.equal(order.items[0].enteredUnit, 'PIECE');
    assert.equal(decimal(order.items[0].qtyBase), 7);
    assert.equal(String(order.items[0]._id), lineId);

    const [pieceLine] = savedLines(order);
    assert.equal((await update(order, updateBody(order, { lines: [{ ...pieceLine, enteredUnit: 'BOX', enteredQty: '1' }] }))).status, 200);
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
    expectStatus(await api('GET', '/sales-orders', undefined, legacyUser), 401);
  });

  test('T1-12 Route update rẽ nhánh: SO mới → fieldErrors theo schema mới; SO cũ → vẫn đi schema cũ', async () => {
    const order = await createOrder([lineOf(fx.product)]);
    const bad = await update(order, updateBody(order, {
      customerName: '', lines: [{ ...savedLines(order)[0], enteredQty: 'abc' }],
    }));
    assert.equal(bad.status, 400, show(bad));
    assert.ok(fieldPaths(bad).includes('body.customerName'), show(bad));
    assert.ok(fieldPaths(bad).includes('body.lines.0.enteredQty'), show(bad));

    const legacy = await legacyOrder();
    const newShape = await update(legacy, updateBody(order));
    assert.equal(newShape.status, 400, show(newShape));
    assert.equal(newShape.body.message, 'ID hoặc bộ lọc không hợp lệ', 'SO cũ vẫn parse bằng updateOrderBody cũ');
    assert.equal(newShape.body.fieldErrors, undefined);

    const oldShape = await update(legacy, { idempotencyKey: key(), expectedVersion: 1, reason: 'Sửa luồng cũ', deliveries: [] });
    assert.ok(!(oldShape.status === 400 && oldShape.body?.fieldErrors), `body cũ không bị schema mới chặn: ${show(oldShape)}`);
    assert.notEqual(oldShape.body?.message, 'ID hoặc bộ lọc không hợp lệ', `body cũ hợp lệ với schema cũ: ${show(oldShape)}`);
  });

  test('T1-13 Danh sách: nhiều trạng thái, tìm theo khách, Sales chỉ thấy đơn của mình', async () => {
    const draft = await createOrder([lineOf(fx.product)], { customerName: 'Nguyễn Văn Lọc', customerPhone: '0987654321' });
    const confirmed = await createOrder([lineOf(fx.product)], { customerName: 'Khách đã xác nhận' });
    await m.SalesOrder.collection.updateOne({ _id: confirmed._id }, { $set: { workflowStatus: 'CONFIRMED' } });
    const legacy = await legacyOrder('OPEN');
    const list = (query, actor = fx.sales) => api('GET', `/sales-orders?limit=100&${query}`, undefined, actor);

    const open = await list('status=DRAFT,CONFIRMED');
    assert.equal(open.status, 200, show(open));
    assert.ok(ids(open).includes(String(draft._id)));
    assert.ok(ids(open).includes(String(confirmed._id)));
    assert.ok(!ids(open).includes(String(legacy._id)));
    assert.ok(rows(open.body).every((row) => ['DRAFT', 'CONFIRMED'].includes(row.workflowStatus)));

    const old = await list('status=OPEN');
    assert.equal(old.status, 200, show(old));
    assert.ok(ids(old).includes(String(legacy._id)));
    assert.ok(!ids(old).includes(String(draft._id)));

    for (const q of ['Lọc', '0987654321']) {
      const found = await list(`q=${encodeURIComponent(q)}`);
      assert.equal(found.status, 200, show(found));
      assert.ok(ids(found).includes(String(draft._id)), `q=${q}`);
      assert.ok(!ids(found).includes(String(confirmed._id)), `q=${q}`);
    }
    const byNumber = await list(`q=${encodeURIComponent(draft.documentNo)}`);
    assert.ok(ids(byNumber).includes(String(draft._id)), 'q vẫn tìm theo số SO');

    const picking = await api('GET', '/picking-tasks?status=DRAFT,CONFIRMED', undefined, fx.sales);
    assert.equal(picking.status, 400, `outboundQuery dùng chung vẫn chỉ nhận một trạng thái: ${show(picking)}`);

    const mine = await createOrder([lineOf(fx.product)], { customerName: 'Trần Thị Trùng Tên' }, salesB);
    const theirs = await createOrder([lineOf(fx.product)], { customerName: 'Trần Thị Trùng Tên' });
    const scoped = await list(`q=${encodeURIComponent('Trùng Tên')}`, salesB);
    assert.equal(scoped.status, 200, show(scoped));
    assert.ok(ids(scoped).includes(String(mine._id)));
    assert.ok(!ids(scoped).includes(String(theirs._id)), 'Sales không thấy đơn do Sales khác lập');
  });

  test('T1-14 Tiền là giá trị giữ chỗ 0 / VND (S12); gửi đơn giá → 400; 101 dòng → 400 (K9)', async () => {
    const order = await createOrder([lineOf(fx.product, 'BOX', '3'), lineOf(pieceOnly, 'PIECE', '4')]);
    assert.equal(order.items.length, 2);
    for (const item of order.items) {
      assert.equal(decimal(item.unitSellingPrice), 0);
      assert.equal(decimal(item.lineAmount), 0);
    }
    assert.equal(decimal(order.orderAmount), 0);
    assert.equal(order.currencyCode, 'VND');

    const priced = await create(orderBody([lineOf(fx.product, 'PIECE', '1', { unitSellingPrice: '1000' })]));
    assert.equal(priced.status, 400, show(priced));

    const tooMany = await create(orderBody(Array.from({ length: 101 }, () => lineOf(fx.product))));
    assert.equal(tooMany.status, 400, show(tooMany));
    assert.ok(fieldPaths(tooMany).includes('body.lines'), show(tooMany));
  });

  // Xuất trực tiếp và các điểm vào cũ liên quan đến SO SIMPLE.
  /** SO mới có hàng trên kệ, ở Nháp hoặc Đã xác nhận (giữ đủ `qtyBase`). */
  async function simpleOrder(status = 'DRAFT', quantity = 10) {
    const stock = await stockFixture(quantity);
    const order = await createOrder([lineOf(stock.product, 'PIECE', String(quantity))]);
    if (status === 'CONFIRMED') expectStatus(await action(order, 'confirm'));
    return { ...stock, order: await load(order._id) };
  }
  /**
   * SO luồng cũ có lô. Dựng dữ liệu: tạo qua API rồi bỏ `header.flow` (K1), vì đường tạo SO cũ đã thay ở Phase 1.
   * Dòng SO cũ có `priceRevision` (phiếu xuất chép vào `salePriceSnapshot.salesOrderRevision`, bắt buộc); dòng SO mới không có.
   */
  async function legacyLotOrder(quantity = 10) {
    const stock = await stockFixture(quantity);
    const created = await createOrder([lineOf(stock.product, 'PIECE', String(quantity))]);
    await m.SalesOrder.collection.updateOne({ _id: created._id }, {
      $unset: { 'header.flow': '' }, $set: { workflowStatus: 'OPEN', 'items.0.lotId': stock.lot._id, 'items.0.priceRevision': 1 },
    });
    return { ...stock, order: await load(created._id) };
  }
  /** Phần của SO mà luồng cũ không được đổi. */
  async function untouched(order) {
    const saved = await load(order._id);
    return {
      workflowStatus: saved.workflowStatus, version: saved.version, qtyBase: saved.items.map(item => String(item.qtyBase)),
      cancellations: saved.cancellations?.length ?? 0, held: openQty(await reservations(order)),
    };
  }
  const directOptions = () => api('GET', '/goods-issues/direct-options', undefined, fx.worker);
  const directIssue = (order, balance, qtyBase = '1') => post('/goods-issues', {
    idempotencyKey: key(), expectedVersion: order.version, salesOrderId: String(order._id), warehouseId: String(fx.warehouse._id),
    lines: [{ salesOrderLineId: String(order.items[0]._id), sourceBalanceId: String(balance._id), qtyBase }],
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
    triggerType: 'SALES_SHORTAGE', documentType: 'sales_orders', documentId: String(order._id), itemId: String(order.items[0]._id), version: order.version,
  });
  const evaluateShortage = ({ order, product }) => post('/replenishments/evaluate', {
    warehouseId: String(fx.warehouse._id), neededOn: today(), lines: [{ productId: String(product._id), source: shortageSource(order) }],
  });

  test('T3-01 direct-options có SO SIMPLE đã xác nhận và SO cũ, loại đơn SIMPLE nháp trước giới hạn 100', async () => {
    const legacy = await legacyLotOrder();
    const draft = await simpleOrder('DRAFT');
    const confirmed = await simpleOrder('CONFIRMED');
    // Dựng dữ liệu: 100 SO mới mới hơn SO cũ, để lọc sau `limit(100)` làm SO cũ rơi khỏi danh sách.
    const start = Date.now() + 60_000;
    const crowd = await m.SalesOrder.collection.insertMany(Array.from({ length: 100 }, (_, index) => ({
      documentNo: `SO-CROWD-${key()}`, documentKind: 'SALES_ORDER', workflowStatus: 'DRAFT', version: 1, createdBy: fx.sales._id,
      header: { flow: 'SIMPLE', externalReferenceId: new mongoose.Types.ObjectId(), customerName: 'Đơn mới chiếm suất', neededOn: new Date() },
      items: [], orderAmount: '0', currencyCode: 'VND', createdAt: new Date(start + index), updatedAt: new Date(start + index),
    })));
    try {
      const listed = expectStatus(await directOptions()).orders.map(row => row.id);
      assert.ok(listed.includes(String(legacy.order._id)), 'SO cũ phải còn trong direct-options');
      assert.ok(!listed.includes(String(draft.order._id)), 'SO mới Nháp không được có trong direct-options');
      assert.ok(listed.includes(String(confirmed.order._id)), 'SO mới Đã xác nhận phải có trong direct-options');
    } finally {
      await m.SalesOrder.collection.deleteMany({ _id: { $in: Object.values(crowd.insertedIds) } });
    }
  });

  test('T3-02 Từ chối lập phiếu xuất từ SO SIMPLE nháp', async () => {
    const { order, balance } = await simpleOrder();
    const before = await untouched(order);
    const res = await directIssue(order, balance);
    expectStatus(res, 400);
    assert.match(res.body.message, /phải được xác nhận/);
    assert.equal(await m.SalesGoodsIssue.countDocuments({ 'header.salesOrderId': order._id }), 0);
    assert.deepEqual(await untouched(order), before);
  });

  test('T3-02a Kho xuất SO SIMPLE hai đợt, nhả và tiêu thụ giữ đúng dòng khi đổi nguồn', async () => {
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
    const first = expectStatus(await directIssue(order, alternative, '4'), 201);
    const saved = await m.SalesGoodsIssue.findById(first.id).orFail();
    assert.equal(saved.workflowStatus, 'DRAFT');
    assert.equal(saved.header.salesOrderId.toString(), String(order._id));
    assert.equal(saved.items[0].salePriceSnapshot, undefined);
    const detail = expectStatus(await api('GET', `/goods-issues/${enc(saved._id)}`, undefined, fx.worker));
    assert.equal(detail.items[0].saleUnit, 'PIECE');

    order = await load(order._id);
    expectStatus(await action(order, 'reopen'), 400);
    expectStatus(await action(order, 'cancel', commandBody(order, { reason: 'Đã có phiếu xuất' })), 400);
    await issueAction(first, 'post');
    await issueAction(first, 'complete');
    order = await load(order._id);
    assert.equal(order.workflowStatus, 'PARTIAL');
    assert.equal(openQty(await reservations(order)), 6);
    const choice = expectStatus(await directOptions()).orders.find(row => row.id === String(order._id));
    assert.equal(choice.lines[0].remainingQtyBase, '6');
    expectStatus(await directIssue(order, balance, '7'), 400);

    const second = expectStatus(await directIssue(order, balance, '6'), 201);
    await issueAction(second, 'post');
    await issueAction(second, 'complete');
    assert.equal((await load(order._id)).workflowStatus, 'DELIVERED');
    assert.equal(openQty(await reservations(order)), 0);
    assert.equal(String((await m.InventoryBalance.findById(balance._id)).quantityBase), '4');
    assert.equal(String((await m.InventoryBalance.findById(alternative._id)).quantityBase), '0');
    assert.equal(expectStatus(await directOptions()).orders.some(row => row.id === String(order._id)), false);
  });

  test('T3-03 update-remainder, cancel-remainder, issue-requests với SO mới → 400; Đã xác nhận giữ nguyên (R23, R24); Sales B → 404', async () => {
    for (const status of ['DRAFT', 'CONFIRMED']) {
      const { order } = await simpleOrder(status);
      const before = await untouched(order);
      for (const [name, body] of Object.entries(legacyCalls(order))) {
        const res = await action(order, name, commandBody(order, body));
        assert.equal(res.status, 400, `${status} ${name}: ${show(res)}`);
        // 400 phải đến từ chốt luồng mới, không phải từ schema body.
        assert.match(res.body.message, /luồng mới/, `${status} ${name}: ${show(res)}`);
        assert.deepEqual(await untouched(order), before, `${status} ${name}`);
      }
      assert.equal(await m.WarehouseIssueRequest.countDocuments({ 'header.salesOrderId': order._id }), 0, status);
      const other = await action(order, 'update-remainder', commandBody(order, legacyCalls(order)['update-remainder']), salesB);
      assert.equal(other.status, 404, `${status}: ${show(other)}`);
    }
  });

  test('T3-04 (dương) SO cũ có lô: có trong direct-options, tạo được phiếu xuất trực tiếp; update/cancel-remainder và issue-requests vẫn chạy', async () => {
    const { order, balance, lot } = await legacyLotOrder();
    const choice = expectStatus(await directOptions()).orders.find(row => row.id === String(order._id));
    assert.ok(choice, 'SO cũ phải có trong direct-options');
    assert.equal(choice.lines[0].lotId, String(lot._id));
    expectStatus(await directIssue(order, balance, '4'), 201);
    const issue = await m.SalesGoodsIssue.findOne({ 'header.salesOrderId': order._id }).orFail();
    assert.equal(issue.workflowStatus, 'DRAFT');
    assert.equal(String(issue.items[0].qtyBase), '4');

    // Cùng body với T3-03 trên SO cũ không có phiếu: chứng minh 400 ở T3-03 không do body sai.
    let current = (await legacyLotOrder()).order;
    const calls = legacyCalls(current);
    expectStatus(await action(current, 'update-remainder', commandBody(current, calls['update-remainder'])));
    current = await load(current._id);
    assert.equal(String(current.items[0].qtyBase), '12');
    expectStatus(await action(current, 'cancel-remainder', commandBody(current, calls['cancel-remainder'])));
    current = await load(current._id);
    assert.equal(current.cancellations.length, 1);
    expectStatus(await action(current, 'issue-requests', commandBody(current, calls['issue-requests'])));
    assert.equal(await m.WarehouseIssueRequest.countDocuments({ 'header.salesOrderId': current._id }), 1);
  });

  test('T3-05 Đánh giá RR với nguồn SALES_SHORTAGE là SO mới → 400, SO cũ vẫn đánh giá được; tạo RR với nguồn đó → 400 (R25)', async () => {
    for (const status of ['DRAFT', 'CONFIRMED']) {
      const res = await evaluateShortage(await simpleOrder(status));
      assert.equal(res.status, 400, `${status}: ${show(res)}`);
    }
    expectStatus(await evaluateShortage(await legacyLotOrder()));

    const { order, product } = await simpleOrder('DRAFT');
    const created = await post('/replenishments', {
      action: 'SAVE_DRAFT', creationKey: key(), warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Thiếu cho đơn bán',
      lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '5', source: shortageSource(order) }],
    });
    assert.equal(created.status, 400, show(created));
    assert.equal(await m.ReplenishmentRequest.countDocuments({ 'items.productId': product._id }), 0);
  });

  test('Chỉ Sales tạo được đề nghị nhập hàng, Owner vẫn xem và duyệt được', async () => {
    const product = await newProduct();
    const form = {
      warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung hàng',
      lines: [{
        productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '5',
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

    const url = `/replenishments/${enc(submitted.id)}`;
    expectStatus(await api('GET', url, undefined, fx.owner));
    const request = await m.ReplenishmentRequest.findById(submitted.id).orFail();
    const approved = expectStatus(await post(`${url}/review`, {
      expectedVersion: submitted.version, operationKey: key(), decision: 'APPROVE', reason: 'Đồng ý bổ sung hàng',
      lines: [{ lineId: String(request.items[0]._id), approvedQtyBase: '5' }],
    }, fx.owner));
    assert.equal(approved.workflowStatus, 'APPROVED');
    assert.equal(await m.ReplenishmentRequest.countDocuments({ 'items.productId': product._id }), 1);
  });

  test('Chủ cửa hàng thiếu quyền sửa RR kể cả phiếu nháp do mình lập', async () => {
    const product = await newProduct();
    const form = {
      warehouseId: String(fx.warehouse._id), neededOn: today(), triggerReason: 'Bổ sung hàng',
      lines: [{ productId: String(product._id), enteredUnit: 'PIECE', enteredQty: '5' }],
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
   * Một SP, hai kho, đủ các trường hợp làm `free` khác `quantityBase`. Dựng dữ liệu: lệnh chuyển kệ, giữ của lệnh,
   * giữ hàng lỗi chèn thẳng (chỉ các field mà phần đọc tồn dùng). Kỳ vọng (đơn vị gốc):
   * kho 1 lô A = 20 + (10 − 4) + (9 − 4) + 0 = 31; kho 1 lô B = max(0, 5 − 8) + (12 − 2 − 3) = 7; kho 2 lô B = 7.
   */
  async function mixedStock() {
    const product = await newProduct({ name: 'Gạch đối chiếu tồn' });
    const lotA = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const lotB = await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const second = await createFixture();
    const holdOn = (balance, reservedQty, executionRef) => m.StockReservation.create({
      demandRef: { documentType: 'sales_orders', documentId: new mongoose.Types.ObjectId() }, ...(executionRef && { executionRef }),
      balanceId: balance._id, reservedQty: String(reservedQty), creationKey: key(), createdBy: fx.sales._id,
    });
    const taskOn = (balance, qtyBase) => m.TransferOrder.collection.insertOne({
      documentNo: `TO-T3B-${key()}`, workflowStatus: 'OPEN', items: [{ _id: new mongoose.Types.ObjectId(), qtyBase: String(qtyBase), details: { sourceBalanceId: balance._id } }],
    }).then(row => row.insertedId);

    await seedStock(lotA, await newLocation(), 20);
    await holdOn(await seedStock(lotA, await newLocation(), 10), 4);
    const held = await seedStock(lotA, await newLocation(), 9);
    await m.DefectReport.collection.insertOne({
      documentNo: `DR-T3B-${key()}`, holds: [{ _id: new mongoose.Types.ObjectId(), status: 'ACTIVE', allocations: [{ balanceId: held._id, quantityBase: '4' }], events: [] }],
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

  test('T3b-02 Một bộ dữ liệu: availableStock, availableStocks, sellableCandidates và /availability ra cùng số', async () => {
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

    const candidates = await sellableCandidates([product._id]);
    assert.equal(candidates.reduce((total, row) => total + decimal(row.free), 0), 45);
    assert.ok(candidates.every(row => row.free.gt(0)), 'không có balance free ≤ 0 trong danh sách xác nhận');
    assert.equal(expectStatus(await available([lineOf(product, 'PIECE', '50')]))[0].availableBase, '45');
    // Trong transaction (đường xác nhận) phải ra cùng số với ngoài transaction.
    const inSession = await mongoose.connection.transaction(session => sellableCandidates([product._id], session));
    assert.equal(inSession.reduce((total, row) => total + decimal(row.free), 0), 45);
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
    assert.deepEqual(await sellableCandidates([product._id]), []);
  });

  test('T3b-06 Tìm SP cho form RR / PO / SO: đúng quyền từng màn, chi tiết SP của SO và RR giống nhau', async () => {
    const product = await newProduct({ name: `Gạch tìm ${key().slice(-6)}` });
    await createLot({ product, owner: fx.owner, piecesPerCarton: 10 });
    const q = `?q=${encodeURIComponent(product.sku)}`;
    const found = (res) => (data(res)?.items ?? []).map(row => String(row._id ?? row.id));
    const screens = [
      ['SO', '/sales-orders/options/products', fx.sales, fx.worker],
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
    assert.deepEqual(details.SO, details.RR);
    assert.equal(String(details.PO._id ?? details.PO.id), String(product._id));
  });
});
