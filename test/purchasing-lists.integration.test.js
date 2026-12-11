// PLAN_tim_theo_ma_hoac_ten_san_pham_va_tab_RR_2026-12-11.md
// RUN_NATIVE_API_TESTS=1 node --test test/purchasing-lists.integration.test.js
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import * as m from '../src/models/runtime.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';
import {
  enabled, key, openDatabase, closeDatabase, startApi, createFixture,
  createPurchaseOrder, createDraft, receive, okStatus,
} from './helpers/phase4-fixture.js';

const RR = '/replenishments';
const PO = '/purchase-orders';
const GR = '/goods-receipts';
const remaining = { status: 'APPROVED', hasRemainingForPo: true };
const linked = { hasPurchaseOrder: true };
const withDrafts = { includePurchaseDrafts: true };
const id = row => String(row._id ?? row.id);
const path = (url, row, action) => [url, encodeURIComponent(id(row)), action].join('/');
const command = (row, fields) => ({ operationKey: key(), expectedVersion: row.version, ...fields });
const reason = 'Điều chỉnh nhu cầu nhập hàng';
const scope = fx => ({ warehouseId: id(fx.warehouse) });

describe('Mua & nhập hàng — tìm theo sản phẩm và theo dõi RR', {
  skip: !enabled && 'set RUN_NATIVE_API_TESTS=1 (local MongoDB rs0)',
}, () => {
  let api, stop;
  before(async () => {
    await openDatabase();
    ({ api, close: stop } = await startApi());
  });
  after(async () => {
    try { await stop?.(); } finally { await closeDatabase(); }
  });

  async function post(actor, url, body) {
    const result = await api('POST', url, body, actor);
    assert.ok(okStatus(result), url + ' ' + JSON.stringify(result.body));
    return result.body.data;
  }

  async function list(actor, url, filters = {}) {
    const route = url + '?' + new URLSearchParams(filters);
    const result = await api('GET', route, undefined, actor);
    assert.equal(result.status, 200, route + ' ' + JSON.stringify(result.body));
    return result.body.data;
  }

  async function expectRows(actor, url, filters, expected) {
    const { items, total } = await list(actor, url, filters);
    const context = url + ' ' + JSON.stringify(filters);
    assert.equal(total, expected.length, context);
    assert.deepEqual(items.map(id).sort(), expected.map(id).sort(), context);
    return items;
  }

  async function approve(fx, products = [fx.product]) {
    const result = await post(fx.sales, RR, {
      ...scope(fx), neededOn: saigonDateOnly(), triggerReason: 'Bổ sung hàng', action: 'SUBMIT', creationKey: key(),
      lines: products.map(product => ({
        productId: id(product), enteredUnit: 'PIECE', enteredQty: '40',
        independentNeedConfirmed: true, independentNeedReason: 'Nhu cầu riêng của khách hàng',
      })),
    });
    const rr = await m.ReplenishmentRequest.findById(result.id).orFail();
    assert.equal(rr.workflowStatus, 'SUBMITTED');
    await post(fx.owner, path(RR, rr, 'review'), command(rr, {
      decision: 'APPROVE', reason: 'Duyệt đề nghị nhập hàng',
      lines: rr.items.map(item => ({ lineId: id(item), approvedQtyBase: '40' })),
    }));
    return m.ReplenishmentRequest.findById(rr._id).orFail();
  }

  function orderBody(fx, rr, lines) {
    return {
      ...scope(fx), supplierId: id(fx.supplier), currency: 'VND', creationKey: key(),
      expectedOn: new Date(Date.now() + 86_400_000).toISOString(),
      lines: lines.map(({ qty, index }) => ({
        rrLineId: id(rr.items[index]), approvalId: String(rr.header.latestDecisionId),
        enteredQty: String(qty), priceUnit: 'PIECE', uomCode: 'PIECE', unitPurchasePrice: '1000',
      })),
    };
  }

  async function order(fx, rr, quantities) {
    const po = await post(fx.accountant, PO, orderBody(fx, rr, quantities.map((qty, index) => ({ qty, index }))));
    return m.PurchaseOrder.findById(po.id).orFail();
  }

  async function confirm(fx, po) {
    await post(fx.accountant, path(PO, po, 'confirm'), command(po));
    return m.PurchaseOrder.findById(po._id).orFail();
  }

  async function tabs(fx, rr, canOrder, hasPo) {
    await expectRows(fx.accountant, RR, { ...scope(fx), ...remaining }, canOrder ? [rr] : []);
    await expectRows(fx.accountant, RR, { ...scope(fx), ...linked }, hasPo ? [rr] : []);
  }

  test('T01 Sales gửi → Owner duyệt → Kế toán đặt 20 + 20 → Kho nhập, hai tab tính theo lượng đặt', async () => {
    const fx = await createFixture();
    const productFilters = [fx.product.sku, fx.product.name].map(skuOrName => ({ ...scope(fx), skuOrName }));
    const rr = await approve(fx);
    await tabs(fx, rr, true, false);
    for (const filters of productFilters) {
      await expectRows(fx.accountant, RR, { ...filters, ...remaining }, [rr]);
      await expectRows(fx.accountant, RR, { ...filters, ...linked }, []);
      await expectRows(fx.accountant, PO, filters, []);
      await expectRows(fx.worker, GR, { ...filters, ...withDrafts }, []);
    }
    const first = await order(fx, rr, [20]);
    await tabs(fx, rr, true, true);
    const open = await confirm(fx, first);
    await tabs(fx, rr, true, true);
    for (const filters of productFilters) {
      await expectRows(fx.accountant, RR, { ...filters, ...remaining }, [rr]);
      await expectRows(fx.accountant, RR, { ...filters, ...linked }, [rr]);
      await expectRows(fx.accountant, PO, { ...filters, status: 'OPEN' }, [open]);
    }
    const second = await order(fx, rr, [20]);
    await tabs(fx, rr, false, true);
    await confirm(fx, second);
    const draft = await createDraft(api, fx, open);
    for (const filters of productFilters) {
      await expectRows(fx.accountant, RR, { ...filters, ...remaining }, []);
      await expectRows(fx.accountant, RR, { ...filters, ...linked }, [rr]);
      await expectRows(fx.accountant, PO, filters, [first, second]);
      await expectRows(fx.worker, GR, { ...filters, ...withDrafts }, [draft]);
    }
    const result = await receive(api, draft, fx.worker);
    assert.ok(okStatus(result), JSON.stringify(result.body));
    const gr = await m.PurchaseReceipt.findOne({ 'header.purchaseOrderId': open._id }).orFail();
    assert.equal(gr.workflowStatus, 'POSTED');
    for (const filters of productFilters) {
      await expectRows(fx.worker, GR, { ...filters, ...withDrafts }, [gr]);
      await expectRows(fx.accountant, PO, filters, [first, second]);
      await expectRows(fx.accountant, RR, { ...filters, ...linked }, [rr]);
    }
    await tabs(fx, rr, false, true);
    assert.equal((await m.ReplenishmentRequest.findById(rr._id)).workflowStatus, 'APPROVED');
  });

  test('T02 hủy lần lượt hai PO nháp trả lại hạn mức, hủy đơn cuối mới mất khỏi Đã có đơn mua', async () => {
    const fx = await createFixture();
    const rr = await approve(fx);
    const first = await order(fx, rr, [20]);
    const second = await order(fx, rr, [20]);
    await tabs(fx, rr, false, true);
    await post(fx.accountant, path(PO, first, 'cancel'), command(first, { reason }));
    await tabs(fx, rr, true, true);
    await post(fx.accountant, path(PO, second, 'cancel'), command(second, { reason }));
    await tabs(fx, rr, true, false);
  });

  test('T02 đóng RR loại khỏi Lập đơn mua và giữ các PO đã mở', async () => {
    const fx = await createFixture();
    const rr = await approve(fx);
    await confirm(fx, await order(fx, rr, [20]));
    const current = await m.ReplenishmentRequest.findById(rr._id).orFail();
    await post(fx.owner, path(RR, current, 'close'), command(current, { reason }));
    await tabs(fx, rr, false, true);
    await expectRows(fx.accountant, RR, { ...scope(fx), status: 'CLOSED' }, [rr]);
  });

  test('T02 RR đã đóng mà không có PO không nằm trong hai tab', async () => {
    const fx = await createFixture();
    const rr = await approve(fx);
    await post(fx.owner, path(RR, rr, 'close'), command(rr, { reason }));
    await tabs(fx, rr, false, false);
  });

  test('T02 hai tab vẫn đọc liên kết PO dùng ObjectId lịch sử', async () => {
    const fx = await createFixture();
    const rr = await approve(fx);
    const po = await order(fx, rr, [40]);
    const historical = { ...rr.toObject(), _id: new Types.ObjectId(), documentNo: 'RR-LEGACY-' + key() };
    await m.ReplenishmentRequest.collection.insertOne(historical);
    await m.PurchaseOrder.collection.insertOne({
      ...po.toObject(), _id: new Types.ObjectId(), documentNo: 'PO-LEGACY-' + key(),
      replenishmentRequestId: historical._id,
    });
    const filters = { ...scope(fx), search: historical.documentNo };
    await expectRows(fx.accountant, RR, { ...filters, ...linked }, [historical]);
    await expectRows(fx.accountant, RR, { ...filters, ...remaining }, []);
  });

  describe('T13 Sales có quyền đọc mã phiếu nhập chuyển kho và dòng hàng trên phiếu khách trả', () => {
    let fx, transfer, customerReceipt;
    const productName = 'Gạch chuyển kho T13';

    before(async () => {
      fx = await createFixture();
      const origin = await createFixture();
      await m.Product.updateOne({ _id: fx.product._id }, { name: productName });
      // Fixtures for the read API. Use the same Sales ownership chain as BF04:
      // SO → SupplyAllocation → transfer request → dispatch → destination receipt.
      const now = new Date();
      const common = { workflowStatus: 'POSTED', version: 1, createdAt: now, occurredAt: now };
      const warehouses = {
        sourceWarehouseId: origin.warehouse._id, destinationWarehouseId: fx.warehouse._id,
      };
      const soId = (await m.SalesOrder.collection.insertOne({
        ...common, documentNo: 'SO-T13', createdBy: fx.sales._id,
      })).insertedId;
      const requestId = (await m.WarehouseTransferRequest.collection.insertOne({
        ...common, workflowStatus: 'APPROVED', documentNo: 'TR-T13', header: warehouses, createdBy: fx.owner._id,
      })).insertedId;
      await m.SupplyAllocation.collection.insertOne({
        demandRef: { documentType: 'sales_orders', documentId: soId },
        sourceRef: { documentType: 'warehouse_transfer_requests', documentId: requestId },
      });
      const dispatchId = (await m.TransferDispatch.collection.insertOne({
        ...common, documentNo: 'DIS-T13', header: { ...warehouses, requestId }, createdBy: origin.worker._id,
      })).insertedId;
      const returnId = (await m.CustomerReturn.collection.insertOne({
        ...common, documentNo: 'CR-T13', createdBy: fx.sales._id, header: { warehouseId: fx.warehouse._id },
      })).insertedId;
      const receipt = (documentNo, documentKind, source) => ({
        ...common, documentNo, documentKind, createdBy: fx.worker._id,
        header: { warehouseId: fx.warehouse._id, ...source },
        items: [{
          productId: fx.product._id, lotId: fx.lot._id, qtyBase: '10', baseUnitSnapshot: 'PIECE',
          lineKind: documentKind === 'TRANSFER' ? 'TRANSFER_RECEIPT' : 'STANDARD',
        }],
      });
      transfer = receipt('PNT-T13', 'TRANSFER', { dispatchId });
      customerReceipt = receipt('PNK-T13', 'CUSTOMER_RETURN', { returnId });
      await m.GoodsReceipt.collection.insertMany([transfer, customerReceipt]);
    });

    test('đối chứng quyền hiện có: tìm theo mã phiếu và xem mặt hàng trên đúng loại phiếu', async () => {
      const filters = { ...scope(fx), kind: 'TRANSFER', q: transfer.documentNo };
      const [summary] = await expectRows(fx.sales, GR, filters, [transfer]);
      assert.equal(summary.documentNo, transfer.documentNo);
      assert.equal(summary.workflowStatus, 'POSTED');
      for (const field of ['items', 'lineCount', 'totalQtyBase', 'totalsByBaseUnit']) {
        assert.equal(Object.hasOwn(summary, field), false, field);
      }
      await expectRows(fx.sales, GR, scope(fx), [transfer, customerReceipt]);

      const detail = await api('GET', GR + '/' + id(customerReceipt), undefined, fx.sales);
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(String(detail.body.data.items[0].productId), id(fx.product));
    });

    test('Sales lọc riêng TRANSFER luôn trả mảng rỗng và tổng 0 cho mã, tên và từ khóa đối chứng', async () => {
      for (const includePurchaseDrafts of [false, true]) {
        for (const skuOrName of [fx.product.sku, productName, 'KHONG-KHOP-T13']) {
          await expectRows(fx.sales, GR, {
            ...scope(fx), kind: 'TRANSFER', skuOrName, includePurchaseDrafts,
          }, []);
        }
      }
    });

    test('Sales lọc danh sách gộp chỉ đếm phiếu khách trả và loại phiếu chuyển kho khỏi mọi trang', async () => {
      for (const includePurchaseDrafts of [false, true]) {
        for (const skuOrName of [fx.product.sku, productName]) {
          const filters = { ...scope(fx), includePurchaseDrafts, skuOrName, limit: 1 };
          await expectRows(fx.sales, GR, filters, [customerReceipt]);
          const last = await list(fx.sales, GR, { ...filters, page: 2 });
          assert.deepEqual({ items: last.items, total: last.total }, { items: [], total: 1 });
        }
        await expectRows(fx.sales, GR, {
          ...scope(fx), includePurchaseDrafts, skuOrName: 'KHONG-KHOP-T13',
        }, []);
      }
    });

    test('Thủ kho đích đọc được dòng hàng và tìm thấy phiếu nhập chuyển kho', async () => {
      const filters = { ...scope(fx), kind: 'TRANSFER' };
      const [visible] = await expectRows(fx.worker, GR, filters, [transfer]);
      assert.equal(visible.lineCount, 1);
      await expectRows(fx.worker, GR, { ...filters, skuOrName: fx.product.sku }, [transfer]);
    });
  });

  describe('T14 RR còn hạn mức khi sản phẩm ngừng hoạt động', () => {
    let fx, inactive, fullyBlocked, mixed;
    const inactiveIndex = 3;

    before(async () => {
      fx = await createFixture();
      const [second, third, fourth] = await Promise.all([
        // Catalogue creation is lazy, and fx has already initialized it.
        createFixture(), createFixture(), createFixture(),
      ]);
      inactive = fourth.product;
      fullyBlocked = await approve(fx, [fx.product, second.product, third.product, inactive]);
      await order(fx, fullyBlocked, [40, 40, 40]);
      mixed = await approve(fx, [inactive, fx.product]);
      await m.Product.updateOne({ _id: inactive._id }, { isActive: false });
    });

    test('đối chứng: lệnh tạo PO từ chối dòng vừa ngừng, dòng hoạt động vẫn đặt được', async () => {
      for (const [rr, index] of [[fullyBlocked, inactiveIndex], [mixed, 0]]) {
        const result = await api('POST', PO, orderBody(fx, rr, [{ index, qty: 10 }]), fx.accountant);
        assert.equal(result.status, 400, JSON.stringify(result.body));
        assert.match(result.body.message, /ngừng hoạt động/i);
      }

      // Read the line as the form would before preparing the PO body.
      const detail = await api('GET', RR + '/' + encodeURIComponent(id(mixed)), undefined, fx.accountant);
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(detail.body.data.items.find(item => String(item.productId) === id(fx.product)).productIsActive, true);
      const laterInactive = orderBody(fx, mixed, [{ index: 1, qty: 10 }]);
      await m.Product.updateOne({ _id: fx.product._id }, { isActive: false });
      try {
        const result = await api('POST', PO, laterInactive, fx.accountant);
        assert.equal(result.status, 400, JSON.stringify(result.body));
        assert.match(result.body.message, /ngừng hoạt động/i);
      } finally {
        await m.Product.updateOne({ _id: fx.product._id }, { isActive: true });
      }
      const result = await post(fx.accountant, PO, orderBody(fx, mixed, [{ index: 1, qty: 10 }]));
      const saved = await m.PurchaseOrder.findById(result.id).orFail();
      assert.deepEqual(saved.items.map(line => String(line.productId)), [id(fx.product)]);
    });

    test('hai RR vẫn còn hạn mức, cảnh báo đúng dòng ngừng hoạt động ngoài phần xem trước', async () => {
      const listRows = await expectRows(fx.accountant, RR, { ...scope(fx), ...remaining }, [fullyBlocked, mixed]);
      for (const [rr, index, orderable] of [[fullyBlocked, inactiveIndex, false], [mixed, 0, true]]) {
        const row = listRows.find(item => id(item) === id(rr));
        assert.equal(row.hasRemainingForPo, true);
        assert.equal(row.hasOrderableRemainingForPo, orderable, rr.documentNo);
        assert.equal(row.blockedRemainingLines.length, 1);
        const [blocked] = row.blockedRemainingLines;
        assert.equal(blocked.lineId, id(rr.items[index]));
        assert.equal(blocked.productSku, inactive.sku);
        assert.equal(blocked.productName, inactive.name);
        assert.equal(blocked.reason, 'INACTIVE_PRODUCT');
      }
    });

    test('dòng thiếu sản phẩm trong danh mục vẫn còn hạn mức và dùng tên đã lưu', async () => {
      await m.Product.deleteOne({ _id: inactive._id });
      const [row] = await expectRows(fx.accountant, RR, { ...scope(fx), ...remaining, search: fullyBlocked.documentNo }, [fullyBlocked]);
      const line = fullyBlocked.items[inactiveIndex];
      assert.equal(row.hasRemainingForPo, true);
      assert.equal(row.hasOrderableRemainingForPo, false);
      assert.deepEqual(row.blockedRemainingLines, [{
        lineId: id(line), productSku: null, productName: line.productNameSnapshot,
        reason: 'MISSING_PRODUCT',
      }]);
      await expectRows(fx.accountant, RR, { ...scope(fx), skuOrName: inactive.sku }, []);
    });
  });

  describe('Tìm trên dữ liệu thật có cả chứng từ khớp và không khớp', () => {
    let fx, outside, rr, po, draft, other, cancelled, posted;
    const sku = 'GA.[+]-60';
    const title = 'Gạch lát Đá ' + 'x'.repeat(188);
    const nameQuery = '  gAch   lat da  ';
    const docs = {};
    before(async () => {
      fx = await createFixture();
      outside = await createFixture();
      fx.product = await m.Product.findByIdAndUpdate(fx.product._id, { sku, name: title }, { returnDocument: 'after' }).orFail();
      const b = outside.product;
      // A đã đặt đủ, B còn thiếu. Phiếu chỉ nhập A dù PO có cả hai mặt hàng.
      rr = await approve(fx, [fx.product, b]);
      po = await confirm(fx, await order(fx, rr, [40, 10]));
      draft = await createDraft(api, fx, po, { deliveryReference: 'GH-TEST-11', deliveredBy: 'Anh Tài' });
      const cancelledTripPo = await createPurchaseOrder(fx);
      cancelled = await createDraft(api, fx, cancelledTripPo);
      await post(fx.worker, path('/goods-inspections', cancelled, 'cancel'), command(cancelled, { reason }));
      const partialPo = await createPurchaseOrder(fx);
      const toReceive = await createDraft(api, fx, partialPo);
      const received = await receive(api, toReceive, fx.worker);
      assert.ok(okStatus(received), JSON.stringify(received.body));
      posted = await m.PurchaseReceipt.findById(
        received.body.data.resultRefs.find(ref => ref.documentType === 'goods_receipts').documentId,
      ).orFail();
      other = await post(fx.worker, GR + '/other', {
        ...scope(fx), operationKey: key(), reason: 'Hàng tặng kèm',
        lines: [{ productId: id(fx.product), lotId: id(fx.lot), enteredUnit: 'PIECE', enteredQty: '1',
          destinationLocationId: id(fx.locations[0]), qualityCode: 'GOOD' }],
      });
      const unrelated = { ...fx, product: b, lot: outside.lot };
      const unrelatedRr = await approve(unrelated);
      const control = await createPurchaseOrder(unrelated);
      const controlDraft = await createDraft(api, unrelated, control);
      docs[RR] = {
        actor: fx.accountant, expected: [rr], excluded: unrelatedRr, filters: { status: 'APPROVED' },
      };
      docs[PO] = {
        actor: fx.worker, expected: [po, cancelledTripPo], excluded: control,
        filters: { status: 'OPEN', supplierId: id(fx.supplier) },
      };
      docs[GR] = {
        actor: fx.worker, expected: [draft], excluded: controlDraft,
        filters: { ...withDrafts, status: 'DRAFT', kind: 'PURCHASE' },
      };
      // Ngừng hoạt động sau khi lập chứng từ. Tên và mã vẫn phải tra được.
      await m.Product.updateOne({ _id: fx.product._id }, { isActive: false });
    });

    test('T08 bộ lọc cũ trả cả chứng từ đối chứng, tài khoản ngoài kho không thấy chúng', async () => {
      for (const [url, { actor, expected, excluded, filters }] of Object.entries(docs)) {
        await expectRows(actor, url, { ...scope(fx), ...filters }, [...expected, excluded]);
        await expectRows(url === RR ? outside.accountant : outside.worker, url, withDraftsFor(url), []);
      }
      await expectRows(fx.accountant, RR, linked, [rr]);
      await expectRows(fx.worker, GR, { ...withDrafts, purchaseOrderId: id(po) }, [draft]);
    });

    test('T03/T04 danh mục tìm đúng mã có ký tự đặc biệt và tên tiếng Việt dài 200 ký tự', async () => {
      assert.equal(title.length, 200);
      for (const skuOrName of ['ga.[+]', nameQuery, title]) {
        await expectRows(fx.owner, '/products', { skuOrName }, [fx.product]);
      }
    });

    test('T10 search và q cũ vẫn tìm theo số chứng từ, chứng từ giao và người giao', async () => {
      for (const [url, { actor, expected: [row] }] of Object.entries(docs)) {
        const param = url === GR ? 'q' : 'search';
        await expectRows(actor, url, { ...scope(fx), ...withDraftsFor(url), [param]: row.documentNo }, [row]);
      }
      for (const q of ['GH-TEST-11', 'Anh Tài']) await expectRows(fx.worker, GR, { ...withDrafts, q }, [draft]);
    });

    function withDraftsFor(url) {
      return url === GR ? withDrafts : {};
    }

    for (const url of [RR, PO, GR]) {
      test('T01/T03/T04 mã một phần, tên không dấu và sản phẩm ngừng hoạt động ' + url, async () => {
        const { actor, expected, filters } = docs[url];
        for (const skuOrName of ['ga.[+]', nameQuery, title]) {
          const items = await expectRows(actor, url, { ...scope(fx), ...filters, skuOrName }, expected);
          if (url === PO) assert.equal(items.find(item => id(item) === id(po)).items.length, 2);
        }
      });

      test('T03 nhập số chứng từ hoặc chuỗi không tồn tại không trả kết quả ' + url, async () => {
        const { actor, expected: [row] } = docs[url];
        for (const skuOrName of [row.documentNo, 'khong-co-san-pham', 'gaZ[+]']) {
          await expectRows(actor, url, { ...scope(fx), ...withDraftsFor(url), skuOrName }, []);
        }
      });

      test('T08 không lộ chứng từ kho khác khi lọc theo sản phẩm ' + url, async () => {
        const restricted = url === RR ? outside.accountant : outside.worker;
        await expectRows(restricted, url, { ...withDraftsFor(url), skuOrName: sku }, []);
      });

      test('T10 từ chối tham số trống hoặc quá 200 ký tự ' + url, async () => {
        for (const skuOrName of ['   ', 'x'.repeat(201)]) {
          const res = await api('GET', url + '?' + new URLSearchParams({ skuOrName }), undefined, docs[url].actor);
          assert.equal(res.status, 400);
          // Rejection of an unknown parameter does not prove its length was validated.
          assert.ok(res.body.fieldErrors?.some(error => error.path.endsWith('skuOrName')), JSON.stringify(res.body));
        }
      });
    }

    test('T05 tìm A đã đặt đủ vẫn thấy RR còn thiếu B ở cả hai tab', async () => {
      for (const filter of [remaining, linked]) {
        const [found] = await expectRows(fx.accountant, RR, { ...filter, skuOrName: sku }, [rr]);
        assert.equal(found.hasRemainingForPo, true);
        assert.equal(found.items.length, 2);
      }
      await expectRows(fx.accountant, RR, { ...linked, skuOrName: 'khong-khop' }, []);
    });

    test('T06 lọc nháp, đã hủy, đã nhập và nhập khác theo hàng trên phiếu, không suy từ PO', async () => {
      const filters = { ...withDrafts, skuOrName: nameQuery };
      await expectRows(fx.worker, GR, filters, [draft, cancelled, posted, other]);
      await expectRows(fx.worker, GR, { skuOrName: sku }, [posted, other]);
      await expectRows(fx.worker, GR, { ...filters, kind: 'OTHER' }, [other]);
      await expectRows(fx.worker, GR, { ...filters, status: 'CANCELLED' }, [cancelled]);
      await expectRows(fx.worker, GR, { ...filters, purchaseOrderId: id(po), skuOrName: outside.product.sku }, []);
      await expectRows(fx.worker, GR, { ...filters, q: 'GH-TEST-11' }, [draft]);
      await expectRows(fx.worker, GR, { ...filters, q: 'GH-TEST-11', skuOrName: 'khong-khop' }, []);
    });

    test('T07/T08 đếm và phân trang sau lọc, không trùng phiếu, kết hợp khoảng thời gian', async () => {
      const filters = { ...withDrafts, skuOrName: sku, limit: 2 };
      const pages = await Promise.all([1, 2].map(page => list(fx.worker, GR, { ...filters, page })));
      assert.deepEqual(pages.map(page => page.total), [4, 4]);
      assert.deepEqual(pages.flatMap(page => page.items.map(id)).sort(), [draft, cancelled, posted, other].map(id).sort());
      await expectRows(fx.worker, GR, { ...filters, to: '2000-01-01T00:00:00.000Z' }, []);
    });
  });

  test('T04/T08 hai sản phẩm trùng mã khác hãng, lọc tiếp theo NCC và phân trang', async () => {
    const fx = await createFixture();
    const second = await createFixture();
    const variant = await m.Product.findByIdAndUpdate(second.product._id, {
      sku: fx.product.sku, manufacturerCode: 'TEST-B',
    }, { returnDocument: 'after' }).orFail();
    const firstPo = await createPurchaseOrder(fx);
    const secondPo = await createPurchaseOrder({ ...fx, product: variant, supplier: second.supplier });
    const filters = { ...scope(fx), skuOrName: fx.product.sku };
    await expectRows(fx.worker, PO, { ...scope(fx), supplierId: id(second.supplier) }, [secondPo]);
    await expectRows(fx.worker, PO, filters, [firstPo, secondPo]);
    await expectRows(fx.worker, PO, { ...filters, supplierId: id(fx.supplier) }, [firstPo]);
    const pages = await Promise.all([1, 2].map(page => list(fx.worker, PO, { ...filters, limit: 1, page })));
    assert.deepEqual(pages.map(page => page.total), [2, 2]);
    assert.deepEqual(pages.flatMap(page => page.items.map(id)).sort(), [firstPo, secondPo].map(id).sort());
  });

  test('T04/T11 mã của A trùng một phần tên B, PO khớp nhiều dòng vẫn chỉ xuất hiện một lần', async () => {
    const fx = await createFixture();
    const a = fx.product;
    const b = (await createFixture()).product;
    await m.Product.updateOne({ _id: b._id }, { name: 'Gạch ' + a.sku });
    const aOnly = await createPurchaseOrder(fx, { pieces: [10, 20] });
    const bOnly = await createPurchaseOrder({ ...fx, product: b });
    const both = await createPurchaseOrder(fx, { pieces: [5, 6, 7, 8] });
    await m.PurchaseOrder.updateOne({ _id: both._id }, {
      'items.3.productId': b._id, 'items.3.productNameSnapshot': 'Gạch ' + a.sku,
    });
    await expectRows(fx.owner, '/products', { skuOrName: a.sku }, [a, b]);
    const [original] = await expectRows(fx.accountant, PO, { ...scope(fx), search: both.documentNo }, [both]);
    assert.equal(String(original.totalAmount), '26000');
    const filters = { ...scope(fx), skuOrName: a.sku };
    await expectRows(fx.worker, PO, filters, [aOnly, bOnly, both]);
    await expectRows(fx.worker, PO, { ...filters, skuOrName: b.sku }, [bOnly, both]);
    const [row] = await expectRows(fx.accountant, PO, { ...filters, search: both.documentNo }, [both]);
    assert.equal(row.items.length, 4);
    assert.equal(row.totalAmount, original.totalAmount);
    await expectRows(fx.worker, PO, { ...filters, status: 'DRAFT' }, []);
    await expectRows(fx.worker, PO, { ...filters, outstanding: 'NO' }, []);
  });
});
