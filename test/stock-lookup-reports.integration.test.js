import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import * as m from '../src/models/runtime.js';
import {
  closeDatabase, createDraft, createFixture, createLot, createPurchaseOrder, enabled, key, line, openDatabase,
  receive, startApi,
} from './helpers/phase4-fixture.js';

function expectStatus(response, status) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response.body?.data;
}

const id = (doc) => String(doc._id);
const enc = (doc) => encodeURIComponent(id(doc));
const period = { from: '2026-10-01T00:00:00+07:00', to: '2026-10-31T23:59:59.999+07:00' };

async function seedStock(fx, quantity, { location = fx.locations[0], lot = fx.lot, ...fields } = {}) {
  const point = await m.StockHoldingPoint.findOneAndUpdate({ locationId: location._id }, {
    $setOnInsert: { type: 'LOCATION' },
  }, { upsert: true, returnDocument: 'after' });
  return m.InventoryBalance.create({
    holdingPointId: point._id, batchId: lot._id, quantityBase: String(quantity),
    ownerType: 'STORE', qualityStatus: 'GOOD', version: 1, ...fields,
  });
}

function posting(fx, date, operation, movements) {
  const _id = new m.StockTransaction()._id;
  const occurredAt = new Date(date);
  return {
    _id, occurredAt, recordedAt: occurredAt, operation, performedBy: fx.worker._id,
    sourceType: operation === 'ISSUE' ? 'sales_goods_issues' : 'goods_receipts', sourceId: key(),
    eventKey: key(), requestKey: key(), requestHash: 'a'.repeat(64),
    movements: movements.map((movement, index) => ({
      transactionId: _id, lineNo: index + 1, sourceLineId: key(), ...movement,
    })),
  };
}

// PLAN_bao_cao_va_tra_cuu_ton_2026-12-10.md, mục 6.12.
describe('Báo cáo và tra cứu tồn', {
  skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (needs local MongoDB rs0)',
}, () => {
  let api;
  let stopApi;

  before(async () => {
    await openDatabase();
    ({ api, close: stopApi } = await startApi());
  });

  after(async () => {
    try {
      await stopApi?.();
    } finally {
      await closeDatabase();
    }
  });

  const get = (path, actor) => api('GET', path, undefined, actor);
  const lookup = (productIds, actor) =>
    get('/inventory/lookup?' + new URLSearchParams({ productIds }), actor);
  const report = (query, actor) =>
    get('/reports?' + new URLSearchParams({ group: 'stockBalance', ...period, ...query }), actor);
  const salesLine = (fx, qty) => ({ productId: id(fx.product), enteredUnit: 'Viên', enteredQty: String(qty) });

  async function salesAvailability(fx) {
    const rows = expectStatus(await api('POST', '/customer-requests/availability', {
      lines: [salesLine(fx, 1)],
    }, fx.sales), 200);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].productId, id(fx.product));
    return rows[0];
  }

  async function confirmSale(fx, qty) {
    const created = expectStatus(await api('POST', '/customer-requests', {
      idempotencyKey: key(), customerName: 'Khách thử', customerPhone: '0900000000',
      deliveryAddress: '1 Lê Lợi, Quận 1', neededOn: '2099-01-01', lines: [salesLine(fx, qty)],
    }, fx.sales), 201);
    expectStatus(await api('POST', '/customer-requests/' + encodeURIComponent(created.id) + '/confirm', {
      expectedVersion: created.version, idempotencyKey: key(),
    }, fx.sales), 200);
  }

  async function confirmPo(fx, orderUnit, ordered) {
    const created = expectStatus(await api('POST', '/purchase-orders', {
      creationKey: key(), warehouseId: id(fx.warehouse), supplierId: id(fx.supplier),
      currency: 'VND', expectedOn: new Date(Date.now() + 86_400_000).toISOString(),
      lines: [{
        productId: id(fx.product), enteredQty: String(ordered), uomCode: orderUnit,
        priceUnit: 'Viên', unitPurchasePrice: '1000',
      }],
    }, fx.accountant), 200);
    const po = await m.PurchaseOrder.findById(created.id).orFail();
    expectStatus(await api('POST', `/purchase-orders/${enc(po)}/confirm`, {
      expectedVersion: po.version, operationKey: key(),
    }, fx.accountant), 200);
    return m.PurchaseOrder.findById(po._id).orFail();
  }

  const cases = [
    { orderUnit: 'Hộp', ordered: 10, poCartonSize: 5, received: 4, lotCartonSize: 6, orderedBase: '50', incomingBase: '30' },
    { orderUnit: 'Hộp', ordered: 10, poCartonSize: 5, received: 4, lotCartonSize: 4, orderedBase: '50', incomingBase: '30' },
    { orderUnit: 'Hộp', ordered: 10, poCartonSize: 4, received: 6, lotCartonSize: 6, orderedBase: '40', incomingBase: '16' },
    { orderUnit: 'Viên', ordered: 50, poCartonSize: 5, received: 4, lotCartonSize: 6, orderedBase: '50', incomingBase: '26' },
  ];

  for (const { orderUnit, ordered, poCartonSize, received, lotCartonSize, orderedBase, incomingBase } of cases) {
    const orderLabel = orderUnit === 'Hộp' ? `${ordered} hộp × ${poCartonSize} viên` : `${ordered} viên`;
    const label = `PO ${orderLabel}, nhận ${received} hộp × ${lotCartonSize} viên → sắp nhập ${incomingBase} viên`;
    async function receiveAgainstPo() {
      const fx = await createFixture({ piecesPerCarton: poCartonSize });
      const po = await confirmPo(fx, orderUnit, ordered);
      assert.equal(String(po.items[0].qtyBase), orderedBase);

      // The lot's carton size is known only when the goods arrive.
      const lot = await createLot({ product: fx.product, owner: fx.owner, piecesPerCarton: lotCartonSize });
      const draft = await createDraft(api, fx, po, {
        lines: [line(po, fx, { lotId: String(lot._id), enteredQty: String(received) })],
      });
      const posted = expectStatus(await receive(api, draft, fx.worker), 200);
      const receiptRef = posted.resultRefs.find((ref) => ref.documentType === 'goods_receipts');
      assert.ok(receiptRef, 'Nhập kho phải tạo phiếu nhập');
      const receipt = await m.PurchaseReceipt.findById(receiptRef.documentId).orFail();
      const receivedBase = String(received * lotCartonSize);
      assert.equal(receipt.workflowStatus, 'POSTED');
      assert.equal(String(receipt.items[0].qtyBase), receivedBase);
      assert.equal(String(receipt.items[0].packagingSnapshot.baseUnitsPerPackage), String(lotCartonSize));
      assert.equal((await m.PurchaseOrder.findById(po._id).orFail()).workflowStatus, 'PARTIAL');
      return { fx, po, receivedBase };
    }

    test(`Phase 1 / Ca 1: ${label} qua Yêu cầu khách hàng`, async () => {
      const { fx, po, receivedBase } = await receiveAgainstPo();
      const row = await salesAvailability(fx);
      assert.equal(row.incomingBase, incomingBase);
      assert.deepEqual(row.incomingDocs.map(({ id, quantityBase }) => ({ id, quantityBase })), [
        { id: String(po._id), quantityBase: incomingBase },
      ]);
      assert.equal(row.onHandBase, receivedBase);
      // 19/12/2026 (user decision): hàng vừa nhập ở ô tập kết đã bán được.
      assert.equal(row.availableBase, receivedBase);
      assert.equal(row.stagingBase, receivedBase);
      assert.equal(row.projectedBase, String(Number(receivedBase) + Number(incomingBase)));
    });

    test(`Phase 5 / Ca 1: ${label} qua Tra cứu`, async () => {
      const { fx, receivedBase } = await receiveAgainstPo();
      const rows = expectStatus(await lookup(id(fx.product), fx.sales), 200);
      assert.equal(rows.length, 1);
      assert.deepEqual(
        [rows[0].onHandBase, rows[0].heldBase, rows[0].incomingBase, rows[0].availableBase],
        [receivedBase, '0', incomingBase, receivedBase],
      );
    });
  }

  test('Phase 2: từ chối payload cũ và sai đơn vị, chốt 3 BOX giảm 12 PIECE', async () => {
    const fx = await createFixture({ piecesPerCarton: 4 });
    const po = await confirmPo(fx, 'Hộp', 10);
    const close = (fields) => api('POST', `/purchase-orders/${enc(po)}/close-remainder`, {
      expectedVersion: po.version, operationKey: key(), reason: 'NCC báo thiếu 3 hộp',
      lines: [{ poLineId: id(po.items[0]), ...fields }],
    }, fx.accountant);
    assert.equal((await salesAvailability(fx)).incomingBase, '40');
    for (const [payload, status] of [[{ qtyBase: '4' }, 400], [{ qty: '3', unit: 'Viên' }, 409]]) {
      expectStatus(await close(payload), status);
      const saved = await m.PurchaseOrder.findById(po._id).orFail();
      assert.equal(saved.version, po.version);
      assert.equal(saved.workflowStatus, po.workflowStatus);
      assert.equal(String(saved.items[0].cancelledRemainderQtyBase ?? '0'), '0');
      assert.equal((await salesAvailability(fx)).incomingBase, '40');
    }
    expectStatus(await close({ qty: '3', unit: 'Hộp' }), 200);
    const saved = await m.PurchaseOrder.findById(po._id).orFail();
    assert.equal(String(saved.items[0].cancelledRemainderQtyBase), '12');
    assert.equal((await salesAvailability(fx)).incomingBase, '28');
  });

  test('Phase 5 / Ca 2: tồn 20, yêu cầu khách hàng giữ 15, đặt mua 50 → khả dụng 5, dự kiến 55', async () => {
    const fx = await createFixture({ locationType: 'STORAGE' });
    await m.WarehouseLocation.updateOne({ _id: fx.locations[0]._id }, { isPickable: true });
    const balance = await seedStock(fx, 20);
    await createPurchaseOrder(fx, { pieces: [50] });
    await confirmSale(fx, 15);
    const rows = expectStatus(await lookup(id(fx.product), fx.sales), 200);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.deepEqual([row.onHandBase, row.heldBase, row.incomingBase, row.availableBase], ['20', '15', '50', '5']);

    await m.StockReservation.create({
      demandRef: { documentType: 'sales_goods_issues', documentId: key() },
      balanceId: balance._id, reservedQty: '4', creationKey: key(), createdBy: fx.worker._id,
    });
    const [withIssueHold] = expectStatus(await lookup(id(fx.product), fx.sales), 200);
    assert.deepEqual([withIssueHold.heldBase, withIssueHold.availableBase], ['19', '1']);
    assert.deepEqual(withIssueHold.places, row.places);
  });

  test('Phase 5 / Ca 3: Sales được giao kho A vẫn thấy tồn và vị trí tại cả A, B', async () => {
    const a = await createFixture({ locationType: 'STORAGE' });
    await m.WarehouseLocation.updateOne({ _id: a.locations[0]._id }, { isPickable: true });
    const b = await createFixture();
    const inactive = await createFixture();
    await m.Warehouse.updateOne({ _id: inactive.warehouse._id }, { isActive: false });
    await seedStock(a, 20);
    await seedStock(a, 10, { location: b.locations[0] });
    await seedStock(a, 50, { location: inactive.locations[0] });
    await confirmSale(a, 15);

    const rows = expectStatus(await lookup(id(a.product), a.sales), 200);
    assert.equal(rows.length, 1);
    const [row] = rows;
    // Ô của kho B là ô tập kết: 10 viên ở đó cũng bán được (20 + 10 - 15 đã cam kết).
    assert.deepEqual([row.onHandBase, row.heldBase, row.incomingBase, row.availableBase], ['30', '15', '0', '15']);
    assert.deepEqual(row.places.map(({ warehouseCode, locationCode, batch, quantityBase }) => [warehouseCode, locationCode, batch, quantityBase]).sort(),
      [[a.warehouse.code, a.locations[0].code, a.lot.manufacturerLot, '20'],
       [b.warehouse.code, b.locations[0].code, a.lot.manufacturerLot, '10']].sort());
    assert.equal(row.places.reduce((sum, place) => sum + Number(place.quantityBase), 0), Number(row.onHandBase));
    const sales = await salesAvailability(a);
    assert.deepEqual([row.onHandBase, row.incomingBase, row.availableBase], [sales.onHandBase, sales.incomingBase, sales.availableBase]);
  });

  for (const role of ['owner', 'worker', 'accountant', 'sales']) {
    test(`Phase 5 / Ca 7: ${role} tìm theo SKU và tra cứu sản phẩm`, async () => {
      const fx = await createFixture();
      await seedStock(fx, 8);
      const catalog = expectStatus(await get('/products?' + new URLSearchParams({ search: fx.product.sku }), fx[role]), 200);
      const match = catalog.items.find((item) => item.sku === fx.product.sku);
      assert.ok(match, 'Tìm được SKU qua danh mục sản phẩm');
      const rows = expectStatus(await lookup(match.id ?? match._id, fx[role]), 200);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].onHandBase, '8');
    });
  }

  test('Phase 5: kiểm tra productIds, bỏ trùng và giới hạn 20', async () => {
    const fx = await createFixture();
    const other = await createFixture();
    const product = id(fx.product);
    const otherId = id(other.product);
    const requested = [` ${otherId.toUpperCase()} `, product, otherId, ...Array.from({ length: 18 }, key)].join(',');
    const rows = expectStatus(await lookup(requested, fx.sales), 200);
    assert.deepEqual(rows.map(row => row.productId), [otherId, product]);
    assert.equal(rows[0].onHandBase, '0');
    assert.deepEqual(rows[0].places, []);
    for (const invalid of ['', `${product},abc`, `${product},`, Array.from({ length: 21 }, key).join(',')]) {
      expectStatus(await lookup(invalid, fx.sales), 400);
    }
    expectStatus(await get('/inventory/lookup', fx.sales), 400);
    expectStatus(await get(`/inventory/lookup?productIds=${product}&productIds=${otherId}`, fx.sales), 400);
    expectStatus(await get(`/inventory/lookup?productIds=${product}&warehouseId=${id(fx.warehouse)}`, fx.sales), 400);
  });

  test('Phase 5: dùng hệ số Hộp cấp sản phẩm đang hiệu lực, giữ số lượng gốc', async () => {
    const fx = await createFixture({ piecesPerCarton: 6 });
    await seedStock(fx, 9);
    const read = async () => expectStatus(await lookup(id(fx.product), fx.sales), 200)[0];
    const base = await read();
    assert.deepEqual([base.sku, base.name, base.unit, base.displayUnit, base.displayFactor],
      [fx.product.sku, fx.product.name, 'Viên', 'Viên', '1']);

    await m.Conversion.create([
      ['3', new Date(0)], ['8', new Date('2099-01-01')],
    ].map(([basePerUnit, validFrom], index) => ({
      basePerUnit, validFrom, version: index + 1, productId: fx.product._id, productBatchId: null, uomId: 'Hộp',
      verificationReference: 'Hệ số thử cấp sản phẩm', createdBy: fx.owner._id,
    })));
    const carton = await read();
    assert.deepEqual([carton.unit, carton.displayUnit, carton.displayFactor, carton.onHandBase, carton.places[0].quantityBase],
      ['Viên', 'Hộp', '3', '9', '9']);
  });

  test('Phase 5: trả danh sách rỗng khi toàn hệ thống còn 0 kho hoạt động', async () => {
    const fx = await createFixture();
    await seedStock(fx, 8);
    const active = await m.Warehouse.distinct('_id', { isActive: true });
    const warehouses = { _id: { $in: active } };
    await m.Warehouse.updateMany(warehouses, { isActive: false });
    try {
      assert.deepEqual(expectStatus(await lookup(id(fx.product), fx.sales), 200), []);
    } finally {
      await m.Warehouse.updateMany(warehouses, { isActive: true });
    }
  });

  test('Phase 7 / Ca 4: lùi xuất sau kỳ, giữ riêng từng lô và đối chiếu số dư', async () => {
    const fx = await createFixture();
    const lot2 = await createLot({ product: fx.product, owner: fx.owner, piecesPerCarton: 6 });
    const a = await seedStock(fx, 21);
    const b = await seedStock(fx, 2, { lot: lot2 });
    await m.StockTransaction.create([
      posting(fx, '2026-10-08T08:00:00+07:00', 'RECEIVE', [
        { toBalanceId: a._id, toBefore: '20', toAfter: '26', quantityBase: '6' },
        { toBalanceId: a._id, toBefore: '26', toAfter: '30', quantityBase: '4' },
        { toBalanceId: b._id, toBefore: '0', toAfter: '2', quantityBase: '2' },
      ]),
      posting(fx, '2026-10-20T08:00:00+07:00', 'ISSUE', [
        { fromBalanceId: a._id, fromBefore: '30', fromAfter: '25', quantityBase: '5' },
      ]),
      posting(fx, '2026-11-03T08:00:00+07:00', 'ISSUE', [
        { fromBalanceId: a._id, fromBefore: '25', fromAfter: '21', quantityBase: '4' },
      ]),
    ]);
    const query = { productId: id(fx.product), warehouseIds: id(fx.warehouse) };
    const ledger = expectStatus(await report({ ...query, group: 'stockLedger' }, fx.accountant), 200);
    assert.equal(ledger.rows.length, 5);
    const [opening, receiptA, receiptB, issue, closing] = ledger.rows;
    assert.equal(opening.operation, 'OPENING');
    assert.equal(closing.operation, 'CLOSING');
    assert.ok(!opening.warehouseCode && !closing.warehouseCode);
    assert.equal(opening.balanceQtyBase, '20');
    assert.equal(closing.balanceQtyBase, '27');
    assert.deepEqual([receiptA, receiptB].map((row) => [row.manufacturerLot, row.incomingQtyBase]).sort(),
      [[fx.lot.manufacturerLot, '10'], [lot2.manufacturerLot, '2']].sort());
    let running = 20;
    for (const row of [receiptA, receiptB, issue]) {
      assert.equal(row.warehouseCode, fx.warehouse.code);
      assert.ok(new Date(row.occurredAt) <= new Date(period.to));
      running += Number(row.incomingQtyBase) - Number(row.outgoingQtyBase);
      assert.equal(row.balanceQtyBase, String(running));
    }
    assert.ok(new Date(receiptB.occurredAt) < new Date(issue.occurredAt));
    assert.equal(issue.outgoingQtyBase, '5');
    const summary = expectStatus(await report(query, fx.accountant), 200);
    assert.equal(summary.rows.length, 1);
    const [total] = summary.rows;
    assert.deepEqual([total.openingQtyBase, total.incomingQtyBase, total.outgoingQtyBase, total.closingQtyBase], ['20', '12', '5', '27']);
    assert.equal(closing.balanceQtyBase, total.closingQtyBase);
  });

  test('Phase 7: gộp tồn theo sản phẩm, tách kho khi chuyển kho và bỏ chuyển ô nội kho', async () => {
    const a = await createFixture({ locationCodes: ['IN-A', 'IN-B'] });
    const b = await createFixture();
    const origin = await seedStock(a, 17);
    const sameWarehouse = await seedStock(a, 1, { location: a.locations[1] });
    const otherWarehouse = await seedStock(a, 12, { location: b.locations[0] });
    await seedStock(b, 4);
    const transfer = posting(a, '2026-10-09T08:00:00+07:00', 'TRANSFER', [
      { fromBalanceId: sameWarehouse._id, fromBefore: '3', fromAfter: '1',
        toBalanceId: otherWarehouse._id, toBefore: '10', toAfter: '12', quantityBase: '2' },
    ]);
    await m.StockTransaction.create([
      posting(a, period.from, 'OPENING', [
        { toBalanceId: origin._id, toBefore: '0', toAfter: '20', quantityBase: '20' },
      ]),
      posting(a, '2026-10-08T08:00:00+07:00', 'MOVE', [
        { fromBalanceId: origin._id, fromBefore: '20', fromAfter: '17',
          toBalanceId: sameWarehouse._id, toBefore: '0', toAfter: '3', quantityBase: '3' },
      ]),
      transfer,
    ]);

    const warehouseIds = [id(a.warehouse), id(b.warehouse)].join(',');
    const summary = expectStatus(await get('/reports?' + new URLSearchParams({ ...period, warehouseIds }), a.owner), 200);
    assert.equal(summary.group, 'stockBalance');
    assert.equal(summary.rows.length, 2);
    const total = summary.rows.find(row => row.id === id(a.product));
    assert.deepEqual([total.openingQtyBase, total.incomingQtyBase, total.outgoingQtyBase, total.closingQtyBase],
      ['30', '2', '2', '30']);

    const { rows } = expectStatus(await report({ warehouseIds, group: 'stockLedger' }, a.owner), 200);
    const ledger = rows.filter(row => row.productId === id(a.product));
    assert.deepEqual(ledger.map(row => row.operation), ['OPENING', 'TRANSFER', 'TRANSFER', 'CLOSING']);
    assert.deepEqual(ledger.slice(1, -1).map(row =>
      [row.warehouseCode, row.manufacturerLot, row.incomingQtyBase, row.outgoingQtyBase, row.documentNo],
    ).sort(), [
      [a.warehouse.code, a.lot.manufacturerLot, '0', '2', transfer.sourceId],
      [b.warehouse.code, a.lot.manufacturerLot, '2', '0', transfer.sourceId],
    ].sort());
    assert.equal(ledger.at(-1).balanceQtyBase, '30');
    const balanceOnly = rows.filter(row => row.productId === id(b.product));
    assert.deepEqual(balanceOnly.map(row => [row.operation, row.balanceQtyBase]), [['OPENING', '4'], ['CLOSING', '4']]);
  });

  test('Phase 7 / Ca 5–6: lọc kho hoạt động, phạm vi được giao và hợp đồng query', async () => {
    const a = await createFixture();
    const b = await createFixture();
    const inactive = await createFixture();
    await m.Warehouse.updateOne({ _id: inactive.warehouse._id }, { isActive: false });
    await seedStock(a, 20);
    await seedStock(a, 10, { location: b.locations[0] });
    await seedStock(a, 50, { location: inactive.locations[0] });
    const productId = id(a.product);
    const aId = id(a.warehouse);
    const bId = id(b.warehouse);
    const inactiveId = id(inactive.warehouse);
    const options = expectStatus(await get('/reports/options', a.owner), 200);
    assert.deepEqual([...options.groups].sort(), ['stockBalance', 'stockLedger']);
    const optionIds = options.warehouses.map((row) => row.id ?? row._id);
    assert.ok(optionIds.includes(aId) && optionIds.includes(bId));
    assert.ok(!optionIds.includes(inactiveId));

    for (const [query, actor, closing] of [
      [{}, a.owner, '30'],
      [{ warehouseIds: aId }, a.owner, '20'],
      [{ warehouseIds: `${aId}, ${bId},${aId}` }, a.owner, '30'],
      [{}, a.worker, '20'],
      [{}, a.accountant, '20'],
    ]) {
      const result = expectStatus(await report({ productId, ...query }, actor), 200);
      assert.equal(result.rows.length, 1);
      assert.equal(result.rows[0].closingQtyBase, closing);
    }
    assert.deepEqual(expectStatus(await get('/reports/options', inactive.worker), 200).warehouses, []);
    for (const group of ['stockBalance', 'stockLedger']) {
      assert.deepEqual(expectStatus(await report({ productId, group }, inactive.worker), 200).rows, []);
      expectStatus(await report({ productId, group, warehouseIds: bId }, a.worker), 403);
      expectStatus(await report({ productId, group, warehouseIds: inactiveId }, a.owner), 403);
      expectStatus(await report({ productId, group }, a.sales), 403);
      expectStatus(await get(`/reports?group=${group}`, a.owner), 400);
      expectStatus(await report({ group, from: period.to, to: period.from }, a.owner), 400);
    }
    expectStatus(await get('/reports/options', a.sales), 403);
    for (const warehouseIds of ['', `${aId},bad-id`, Array.from({ length: 21 }, key).join(',')]) {
      expectStatus(await report({ warehouseIds }, a.owner), 400);
    }
    expectStatus(await report({ warehouseId: aId }, a.owner), 400);
    for (const group of ['inventory', 'purchases', 'receipts', 'issues', 'sales', 'transfers',
      'defects', 'returns', 'supplierReturns', 'stocktakes', 'adjustments']) {
      expectStatus(await report({ group }, a.owner), 400);
    }
  });

  test('Phase 7 / Phase 4: chỉ dùng hệ số Hộp cấp sản phẩm mới nhất đang hiệu lực', async () => {
    const fx = await createFixture({ piecesPerCarton: 6 });
    await seedStock(fx, 9);
    const query = { productId: id(fx.product), warehouseIds: id(fx.warehouse) };
    const read = async (group) => {
      const result = expectStatus(await report({ ...query, group }, fx.owner), 200);
      assert.ok(result.rows.length > 0);
      return result.rows.at(-1);
    };
    for (const group of ['stockBalance', 'stockLedger']) {
      const base = await read(group);
      assert.equal(base.displayUnit, 'Viên');
      assert.ok(base.displayFactor == null || String(base.displayFactor) === '1');
    }
    await m.Conversion.create([
      ['4', new Date(0)], ['3', new Date('2025-01-01')], ['8', new Date('2099-01-01')],
    ].map(([basePerUnit, validFrom], index) => ({
      basePerUnit, validFrom, version: index + 1, productId: fx.product._id, productBatchId: null, uomId: 'Hộp',
      verificationReference: 'Hệ số thử cấp sản phẩm', createdBy: fx.owner._id,
    })));
    for (const group of ['stockBalance', 'stockLedger']) {
      const carton = await read(group);
      assert.equal(carton.displayUnit, 'Hộp');
      assert.equal(String(carton.displayFactor), '3');
      assert.equal(group === 'stockBalance' ? carton.closingQtyBase : carton.balanceQtyBase, '9');
    }
  });

  test('Phase 7: giới hạn 20.000 dòng sổ chi tiết tính cả dòng đầu và cuối kỳ', async () => {
    const fx = await createFixture();
    const count = 19_998;
    const balance = await seedStock(fx, count);
    // Keep the fixture history internally consistent without issuing thousands of receipt commands.
    for (let start = 0; start < count; start += 1_000) {
      const entries = Array.from({ length: Math.min(1_000, count - start) }, (_, offset) => {
        const index = start + offset;
        return posting(fx, '2026-10-08T08:00:00+07:00', 'RECEIVE', [
          { toBalanceId: balance._id, toBefore: String(index), toAfter: String(index + 1), quantityBase: '1' },
        ]);
      });
      await m.StockTransaction.insertMany(entries);
    }
    const query = { group: 'stockLedger', warehouseIds: id(fx.warehouse), productId: id(fx.product) };
    const { rows } = expectStatus(await report(query, fx.owner), 200);
    assert.equal(rows.length, 20_000);
    assert.equal(rows.at(-1).balanceQtyBase, String(count));

    await m.StockTransaction.create(posting(fx, '2026-10-08T08:00:00+07:00', 'RECEIVE', [
      { toBalanceId: balance._id, toBefore: String(count), toAfter: String(count + 1), quantityBase: '1' },
    ]));
    await m.InventoryBalance.updateOne({ _id: balance._id }, { quantityBase: String(count + 1) });
    const res = await report(query, fx.owner);
    expectStatus(res, 422);
    assert.match(JSON.stringify(res.body), /Hãy chọn sản phẩm hoặc thu hẹp kỳ/i);
  });
});
