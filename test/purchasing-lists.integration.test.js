// PLAN_tim_theo_ma_hoac_ten_san_pham_va_tab_RR_2026-12-11.md
// PLAN_tim_kiem_po_rr_nhap_kho_va_ui_san_pham_2026-12-20.md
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
        productId: id(product), enteredUnit: 'Viên', enteredQty: '40',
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
        enteredQty: String(qty), priceUnit: 'Viên', uomCode: 'Viên', unitPurchasePrice: '1000',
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
    const activity = await api('GET', path(RR, rr, 'activity'), undefined, fx.sales);
    assert.ok(okStatus(activity), JSON.stringify(activity.body));
    const [review] = activity.body.data.events;
    assert.equal(review.actor.id, String(fx.owner._id));
    assert.equal(review.decision, 'APPROVE');
    assert.equal(review.reason, 'Duyệt đề nghị nhập hàng');
    assert.equal(review.statusBefore, 'SUBMITTED');
    assert.equal(review.statusAfter, 'APPROVED');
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
    await expectRows(fx.accountant, PO, { search: rr.documentNo, status: 'CANCELLED' }, [first, second]);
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
        lines: [{ productId: id(fx.product), lotId: id(fx.lot), enteredUnit: 'Viên', enteredQty: '1',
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
      const poFilters = { ...scope(fx), ...docs[PO].filters };
      for (const search of [po.documentNo.toLowerCase(), rr.documentNo.toLowerCase()]) {
        await expectRows(fx.worker, PO, { ...poFilters, search }, [po]);
      }
      for (const search of ['ga.[+]', nameQuery, title]) {
        await expectRows(fx.worker, PO, { ...poFilters, search }, docs[PO].expected);
      }
      await expectRows(fx.worker, PO, { ...poFilters, search: rr.documentNo, supplierId: id(outside.supplier) }, []);
      await expectRows(outside.worker, PO, { search: rr.documentNo }, []);
    });

    function withDraftsFor(url) {
      return url === GR ? withDrafts : {};
    }

    for (const url of [RR, PO, GR]) {
      const param = url === GR ? 'q' : 'search';

      test(`${param} tìm theo mã phiếu dù không có sản phẩm trùng mã (${url})`, async () => {
        const { actor, expected: [row], filters } = docs[url];
        const keyword = row.documentNo.toLowerCase();
        await expectRows(fx.owner, '/products', { skuOrName: keyword }, []);
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: `  ${keyword}  ` }, [row]);
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: '.*' }, []);
      });

      test(`${param} tìm mã một phần có ký tự đặc biệt của sản phẩm đã ngừng (${url})`, async () => {
        const { actor, expected, filters } = docs[url];
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: 'ga.[+]' }, expected);
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: 'gaZ[+]' }, []);
      });

      test(`${param} tìm tên không dấu và bỏ khoảng trắng thừa (${url})`, async () => {
        const { actor, expected, filters } = docs[url];
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: nameQuery }, expected);
      });

      test(`${param} chấp nhận tên đủ 200 ký tự, từ chối ký tự thứ 201 (${url})`, async () => {
        const { actor, expected, filters } = docs[url];
        const invalid = await api('GET', url + '?' + new URLSearchParams({ [param]: title + 'x' }), undefined, actor);
        assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
        assert.ok(invalid.body.fieldErrors?.some(error => error.path.split('.').at(-1) === param), JSON.stringify(invalid.body));
        await expectRows(actor, url, { ...scope(fx), ...filters, [param]: title }, expected);
      });

      test(`${param} kết hợp AND với skuOrName (${url})`, async () => {
        const { actor, expected, excluded, filters } = docs[url];
        const combined = { ...scope(fx), ...filters, skuOrName: sku };
        await expectRows(actor, url, { ...combined, [param]: expected[0].documentNo }, [expected[0]]);
        await expectRows(actor, url, { ...combined, [param]: excluded.documentNo }, []);
        await expectRows(actor, url, { ...combined, [param]: 'ga.[+]' }, expected);
      });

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
      for (const q of [sku.toLowerCase(), nameQuery, title]) {
        await expectRows(fx.worker, GR, { ...withDrafts, q }, [draft, cancelled, posted, other]);
      }
      for (const q of [draft.documentNo, po.documentNo, 'gh-test-11']) {
        await expectRows(fx.worker, GR, { ...withDrafts, q }, [draft]);
      }
      await expectRows(fx.worker, GR, { q: sku, kind: 'OTHER' }, [other]);
      await expectRows(outside.worker, GR, { ...withDrafts, q: sku }, []);
      await expectRows(fx.worker, GR, { ...withDrafts, purchaseOrderId: id(po), q: outside.product.sku }, []);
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
      const filters = { ...withDrafts, q: sku, limit: 2 };
      const pages = await Promise.all([1, 2].map(page => list(fx.worker, GR, { ...filters, page })));
      assert.deepEqual(pages.map(page => page.total), [4, 4]);
      assert.deepEqual(pages.flatMap(page => page.items.map(id)).sort(), [draft, cancelled, posted, other].map(id).sort());
      await expectRows(fx.worker, GR, { ...filters, to: '2000-01-01T00:00:00.000Z' }, []);
    });

    test('cùng một từ khóa trả cả chứng từ khớp theo mã và chứng từ khác khớp theo tên hàng', async () => {
      const original = fx.product.name;
      try {
        for (const [url, { actor, expected, excluded, filters }] of Object.entries(docs)) {
          const keyword = excluded.documentNo;
          await m.Product.updateOne({ _id: fx.product._id }, { name: `Gạch ${keyword}` });
          const param = url === GR ? 'q' : 'search';
          await expectRows(actor, url, { ...scope(fx), ...filters, [param]: keyword }, [...expected, excluded]);
        }
      } finally {
        await m.Product.updateOne({ _id: fx.product._id }, { name: original });
      }
    });

    test('q gộp phiếu kiểm nháp, đã hủy, đã ghi sổ và nhập khác, đồng nhất với xuất danh sách', async () => {
      const filters = { ...withDrafts, q: nameQuery };
      const expected = [draft, cancelled, posted, other];
      await expectRows(fx.worker, GR, filters, expected);
      await expectRows(fx.worker, GR, { ...filters, kind: 'OTHER' }, [other]);
      await expectRows(fx.worker, GR, { ...filters, status: 'CANCELLED' }, [cancelled]);
      await expectRows(fx.worker, GR, { ...filters, purchaseOrderId: id(po), q: outside.product.sku }, []);
      await expectRows(fx.worker, GR + '/export', filters, expected);
    });

    test('q không gộp nháp vẫn tìm theo mã phiếu hoặc sản phẩm', async () => {
      const filters = { includePurchaseDrafts: false };
      await expectRows(fx.worker, GR, { ...filters, q: posted.documentNo.toLowerCase() }, [posted]);
      await expectRows(fx.worker, GR, { ...filters, q: draft.documentNo }, []);
      await expectRows(outside.worker, GR, { ...filters, q: posted.documentNo }, []);
      await expectRows(outside.worker, GR, { ...filters, q: 'ga.[+]' }, []);
      await expectRows(fx.worker, GR, { ...filters, q: 'ga.[+]' }, [posted, other]);
      await expectRows(fx.worker, GR + '/export', { ...filters, q: 'ga.[+]' }, [posted, other]);
    });

    test('q giữ quyền xem phiếu khách trả của từng Sales trong cùng kho', async () => {
      const otherSales = await m.User.create({
        username: `sales-${key()}`, fullName: 'Sales khác', passwordHash: 'test-only-unused',
        roleId: fx.sales.roleId._id, warehouseIds: [fx.warehouse._id],
      });
      const items = [{
        lineNo: 1, productId: fx.product._id, lotId: fx.lot._id, productNameSnapshot: fx.product.name,
        enteredUnit: 'Viên', baseUnitSnapshot: 'Viên', baseUnitsPerUnit: '1', enteredQty: '1', qtyBase: '1',
      }];
      async function customerReceipt(sales) {
        const customerReturn = await m.CustomerReturn.create({
          documentNo: `CR-TEST-${key()}`, workflowStatus: 'OPEN', version: 1, createdBy: sales._id,
          header: { warehouseId: fx.warehouse._id },
          items: [{
            ...items[0], lineKind: 'CUSTOMER_RETURN',
            details: { originalIssueLineId: new Types.ObjectId(), reason: 'Khách trả một viên' },
          }],
        });
        return m.CustomerReturnReceipt.create({
          documentNo: `PNK-TEST-${key()}`, workflowStatus: 'POSTED', version: 1, createdBy: fx.worker._id,
          header: { warehouseId: fx.warehouse._id, returnId: customerReturn._id },
          items: [{ ...items[0], lineKind: 'STANDARD' }],
        });
      }
      const own = await customerReceipt(fx.sales);
      const hidden = await customerReceipt(otherSales);
      const filters = { includePurchaseDrafts: false };
      await expectRows(fx.sales, GR, { ...filters, q: own.documentNo }, [own]);
      await expectRows(fx.sales, GR, { ...filters, q: hidden.documentNo }, []);
      await expectRows(fx.sales, GR, { ...filters, q: posted.documentNo }, []);
      await expectRows(fx.sales, GR, { ...filters, q: 'ga.[+]' }, [own]);
    });
  });

  test('search chỉ trả đề nghị cùng sản phẩm đã gửi duyệt cho Owner và Accountant', async () => {
    const fx = await createFixture();
    const visible = await approve(fx);
    const saved = await post(fx.sales, RR, {
      ...scope(fx), neededOn: saigonDateOnly(), triggerReason: 'Bổ sung hàng', action: 'SAVE_DRAFT', creationKey: key(),
      lines: [{
        productId: id(fx.product), enteredUnit: 'Viên', enteredQty: '40',
        independentNeedConfirmed: true, independentNeedReason: 'Nhu cầu riêng của khách hàng',
      }],
    });
    const draft = await m.ReplenishmentRequest.findById(saved.id).orFail();
    assert.equal(draft.workflowStatus, 'DRAFT');
    await expectRows(fx.sales, RR, { ...scope(fx), search: draft.documentNo }, [draft]);
    for (const actor of [fx.owner, fx.accountant]) {
      await expectRows(actor, RR, { ...scope(fx), search: draft.documentNo }, []);
      await expectRows(actor, RR, { ...scope(fx), search: fx.product.sku }, [visible]);
    }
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

  describe('Phương án A — Sales cùng kho thao tác RR theo quyền cập nhật', () => {
    async function colleagueOf(fx) {
      const created = await m.User.create({
        username: `sales-b-${key()}`, fullName: 'Sales B', passwordHash: 'test-only-unused',
        roleId: fx.sales.roleId._id, warehouseIds: [fx.warehouse._id],
      });
      return m.User.findById(created._id).populate('roleId');
    }

    function draftBody(fx, overrides = {}) {
      return {
        ...scope(fx), neededOn: saigonDateOnly(), triggerReason: 'Bổ sung hàng', action: 'SAVE_DRAFT', creationKey: key(),
        lines: [{
          productId: id(fx.product), enteredUnit: 'Viên', enteredQty: '20',
          independentNeedConfirmed: true, independentNeedReason: 'Nhu cầu riêng của khách hàng',
        }],
        ...overrides,
      };
    }

    test('nháp chưa gửi: đồng nghiệp cùng kho tìm kiếm nhanh, xem, tải options/lots/evaluate/suggestions, sửa và gửi duyệt', async () => {
      const fx = await createFixture();
      const outside = await createFixture();
      const salesB = await colleagueOf(fx);

      const created = await post(fx.sales, RR, draftBody(fx));
      const rr = await m.ReplenishmentRequest.findById(created.id).orFail();
      const rrUrl = `${RR}/${encodeURIComponent(id(rr))}`;

      await expectRows(salesB, RR, { ...scope(fx), status: 'DRAFT' }, [rr]);
      await expectRows(salesB, RR, { ...scope(fx), search: rr.documentNo }, [rr]);

      const searchQ = encodeURIComponent(rr.documentNo);
      const salesBSearch = await api('GET', `/search?q=${searchQ}&limit=5`, undefined, salesB);
      assert.equal(salesBSearch.status, 200, JSON.stringify(salesBSearch.body));
      const salesBGroup = salesBSearch.body.data.groups.find(g => g.key === 'replenishment_requests');
      assert.deepEqual(salesBGroup?.items.map(item => item.id), [id(rr)]);

      for (const hiddenActor of [outside.sales, fx.owner]) {
        const res = await api('GET', `/search?q=${searchQ}&limit=5`, undefined, hiddenActor);
        assert.equal(res.status, 200, JSON.stringify(res.body));
        const group = res.body.data.groups.find(g => g.key === 'replenishment_requests');
        assert.ok(!group?.items.some(item => item.id === id(rr)), JSON.stringify(res.body));
      }

      const detail = await api('GET', rrUrl, undefined, salesB);
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(detail.body.data.canEdit, true);
      assert.equal(String(detail.body.data.createdBy), id(fx.sales));

      const options = await api('GET', `${RR}/options?mode=CREATE&requestId=${encodeURIComponent(id(rr))}`, undefined, salesB);
      assert.equal(options.status, 200, JSON.stringify(options.body));
      const lots = await api('GET', `${RR}/options/lots?${new URLSearchParams({
        productId: id(fx.product), warehouseId: id(fx.warehouse), requestId: id(rr),
      })}`, undefined, salesB);
      assert.equal(lots.status, 200, JSON.stringify(lots.body));
      const evaluated = await api('POST', `${RR}/evaluate`, {
        ...scope(fx), requestId: id(rr), neededOn: saigonDateOnly(),
        lines: [{ productId: id(fx.product), enteredUnit: 'Viên', enteredQty: '30', source: { triggerType: 'MANUAL_OTHER' } }],
      }, salesB);
      assert.equal(evaluated.status, 200, JSON.stringify(evaluated.body));
      const suggested = await api('POST', `${RR}/suggestions`, {
        ...scope(fx), requestId: id(rr), lines: [{ productId: id(fx.product) }],
      }, salesB);
      assert.equal(suggested.status, 200, JSON.stringify(suggested.body));

      const updated = await api('PUT', rrUrl, {
        ...scope(fx), neededOn: saigonDateOnly(), triggerReason: 'Sales B chỉnh lại',
        expectedVersion: rr.version, operationKey: key(),
        lines: [{
          id: id(rr.items[0]), productId: id(fx.product), enteredUnit: 'Viên', enteredQty: '30',
          independentNeedConfirmed: true, independentNeedReason: 'Cập nhật theo khách hàng',
        }],
      }, salesB);
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.deepEqual([updated.body.data.workflowStatus, updated.body.data.version], ['DRAFT', 2]);
      const afterEdit = await m.ReplenishmentRequest.findById(rr._id).orFail();
      assert.equal(String(afterEdit.createdBy), id(fx.sales));
      assert.equal(String(afterEdit.updatedBy), id(salesB));

      const submitted = await post(salesB, path(RR, afterEdit, 'submit'), command(afterEdit));
      assert.deepEqual([submitted.workflowStatus, submitted.version], ['SUBMITTED', 3]);
      const afterSubmit = await m.ReplenishmentRequest.findById(rr._id).orFail();
      assert.equal(String(afterSubmit.createdBy), id(fx.sales));
      assert.equal(String(afterSubmit.header.submittedBy), id(salesB));
      assert.equal(String(afterSubmit.submissions.at(-1).submittedBy), id(salesB));

      const approved = await post(fx.owner, path(RR, afterSubmit, 'review'), command(afterSubmit, {
        decision: 'APPROVE', reason: 'Đồng ý sau khi Sales B gửi',
        lines: afterSubmit.items.map(item => ({ lineId: id(item), approvedQtyBase: '30' })),
      }));
      assert.equal(approved.workflowStatus, 'APPROVED');
      const history = await m.ApprovalHistory.findOne({ subjectId: rr._id }).sort({ recordedAt: -1 }).orFail();
      assert.equal(String(history.requestedBy), id(salesB));
      const notice = await m.Notification.findOne({ sourceId: rr._id, recipientId: salesB._id, sourceVersion: approved.version });
      assert.ok(notice, 'Thông báo duyệt phải gửi cho người gửi duyệt thực tế (Sales B)');
    });

    test('rút/hủy nháp của đồng nghiệp không bị 404 sau hủy và replay idempotent', async () => {
      const fx = await createFixture();
      const salesB = await colleagueOf(fx);
      const created = await post(fx.sales, RR, draftBody(fx));
      const rr = await m.ReplenishmentRequest.findById(created.id).orFail();
      const cancelBody = command(rr, { reason: 'Hủy nháp trùng' });

      const cancelled = await post(salesB, path(RR, rr, 'cancel'), cancelBody);
      assert.equal(cancelled.workflowStatus, 'CANCELLED');
      const saved = await m.ReplenishmentRequest.findById(rr._id).orFail();
      assert.equal(String(saved.createdBy), id(fx.sales));
      assert.equal(String(saved.cancelledBy), id(salesB));

      const detail = await api('GET', `${RR}/${encodeURIComponent(id(rr))}`, undefined, salesB);
      assert.equal(detail.status, 200, JSON.stringify(detail.body));
      assert.equal(detail.body.data.workflowStatus, 'CANCELLED');
      assert.equal(detail.body.data.canEdit, false);

      const replayed = await post(salesB, path(RR, rr, 'cancel'), cancelBody);
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.workflowStatus, 'CANCELLED');
    });

    test('APPROVED có PO chặn sửa → hủy PO cuối → đồng nghiệp sửa gửi duyệt lại, xung đột 409 và replay PUT', async () => {
      const fx = await createFixture();
      const salesB = await colleagueOf(fx);
      const rr = await approve(fx);
      const rrUrl = `${RR}/${encodeURIComponent(id(rr))}`;
      const po = await order(fx, rr, [20]);

      const blockedDetail = await api('GET', rrUrl, undefined, salesB);
      assert.equal(blockedDetail.status, 200, JSON.stringify(blockedDetail.body));
      assert.equal(blockedDetail.body.data.canEdit, false);

      const editBody = {
        ...scope(fx), neededOn: saigonDateOnly(), triggerReason: 'Điều chỉnh sau hủy PO',
        expectedVersion: rr.version, operationKey: key(),
        lines: [{
          id: id(rr.items[0]), productId: id(fx.product), enteredUnit: 'Viên', enteredQty: '50',
          independentNeedConfirmed: true, independentNeedReason: 'Cập nhật lại số lượng',
        }],
      };
      const blockedUpdate = await api('PUT', rrUrl, editBody, salesB);
      assert.equal(blockedUpdate.status, 400, JSON.stringify(blockedUpdate.body));

      await post(fx.accountant, path(PO, po, 'cancel'), command(po, { reason }));

      const reopenedDetail = await api('GET', rrUrl, undefined, salesB);
      assert.equal(reopenedDetail.status, 200, JSON.stringify(reopenedDetail.body));
      assert.equal(reopenedDetail.body.data.canEdit, true);
      const cancelledPo = reopenedDetail.body.data.purchaseOrders.find(row => id(row) === id(po));
      assert.equal(cancelledPo?.workflowStatus, 'CANCELLED');
      assert.equal(cancelledPo?.replenishmentRequestId, undefined);

      const updated = await api('PUT', rrUrl, editBody, salesB);
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.deepEqual([updated.body.data.workflowStatus, updated.body.data.version], ['SUBMITTED', rr.version + 1]);
      const saved = await m.ReplenishmentRequest.findById(rr._id).orFail();
      assert.equal(saved.header.approvedRevision, undefined);
      assert.equal(String(saved.header.submittedBy), id(salesB));

      const conflict = await api('PUT', rrUrl, { ...editBody, operationKey: key() }, fx.sales);
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));

      const replayed = await api('PUT', rrUrl, editBody, salesB);
      assert.equal(replayed.status, 200, JSON.stringify(replayed.body));
      assert.equal(replayed.body.data.replayed, true);
      assert.equal(replayed.body.data.version, rr.version + 1);
    });
  });
});
