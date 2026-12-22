import assert from 'node:assert/strict';
import test from 'node:test';
import { AppSetting, Category, Conversion, CustomerRequest, Product, ProductBatch, PurchaseOrder } from '../../../src/models/runtime.js';
import { changeProductStatus, createProduct, getProduct, listProducts, updateProduct } from '../../../src/modules/products/product.service.js';
import { createProductSchema } from '../../../src/modules/products/product.validation.js';
import { captureCatalogueWrites, captureSaves, mockCatalogueAudit, mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, warehouse } from '../../helpers/unit-purchasing.js';

const category = { _id: id(), name: 'Gạch ốp lát', isActive: true };
const updatedAt = new Date('2026-12-11T05:00:00Z');
const fields = {
  sku: product.sku, name: product.name, manufacturerCode: 'WMSD', categoryId: String(category._id),
  baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10', color: 'Xám',
  unitWeightKg: '2',
};

function productDoc(extra = {}) {
  return new Product({ _id: product._id, ...fields, isActive: true, updatedAt, ...extra });
}

function mockProductEdit(t, owner, doc) {
  const audits = mockCatalogueAudit(t, owner);
  read(t, Product, 'findById', doc);
  read(t, Category, 'findOne', category);
  read(t, Category, 'find', [category]);
  return { audits, writes: captureCatalogueWrites(t, doc) };
}

test('UT-MTD-CAT-01 tìm SKU hoặc tên và lọc sản phẩm hoạt động trước phân trang', async (t) => {
  mockTransaction(t);
  const finds = read(t, Product, 'find', [productDoc()]);
  const counts = read(t, Product, 'countDocuments', 1);
  read(t, Category, 'find', [category]);
  const result = await listProducts(actor('OWNER'), { skuOrName: 'P-TEST', isActive: true, page: 1, limit: 10 });
  const [filter] = finds.mock.calls[0].arguments;
  assert.equal(filter.isActive, true);
  const alternatives = filter.$and[0].$or;
  assert.ok(alternatives.some(({ sku }) => sku?.test('P-TEST')));
  assert.ok(alternatives.some(({ name }) => name?.test('P-TEST')));
  assert.deepEqual(counts.mock.calls[0].arguments[0], filter);
  assert.equal(result.items[0].sku, product.sku);
});

test('UT-MTD-CAT-02 chi tiết sản phẩm trả mã, tên và đơn vị gốc', async (t) => {
  mockTransaction(t);
  read(t, Product, 'findById', productDoc());
  read(t, ProductBatch, 'findOne', null);
  t.mock.method(Conversion, 'aggregate', async () => []);
  read(t, Category, 'find', [category]);
  const detail = await getProduct(actor('OWNER'), product._id);
  assert.deepEqual([detail.id, detail.sku, detail.name, detail.baseUnit], [String(product._id), product.sku, product.name, 'Viên']);
});

test('UT-MTD-CAT-03 trả 404 với ID sản phẩm không tồn tại', async (t) => {
  mockTransaction(t);
  read(t, Product, 'findById', null);
  await assert.rejects(getProduct(actor('OWNER'), id()), { statusCode: 404, message: 'Không tìm thấy sản phẩm' });
});

test('UT-MTD-CAT-04 tạo sản phẩm với đúng công dụng, ĐVT và kích thước', async (t) => {
  const owner = actor('OWNER');
  mockCatalogueAudit(t, owner);
  read(t, Category, 'findOne', category);
  read(t, Conversion, 'findOne', null);
  const conversions = captureSaves(t, Conversion);
  t.mock.method(AppSetting, 'findOneAndUpdate', async () => ({ value: { isActive: true } }));
  const saves = captureSaves(t, Product);
  const result = await createProduct(owner, fields);
  assert.equal(saves.length, 1);
  assert.equal(result.categoryId, String(category._id));
  assert.equal(result.baseUnit, 'Viên');
  assert.equal(conversions[0].uomId, 'Mét vuông');
  assert.equal(result.isActive, true);
  assert.deepEqual([result.lengthMm, result.widthMm, result.heightMm], ['600', '600', '10']);
});

test('UT-MTD-CAT-05 từ chối payload tạo SP thiếu baseUnit', () => {
  const { baseUnit, ...missingUnit } = fields;
  const result = createProductSchema.safeParse({ body: missingUnit, query: {}, params: {} });
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues.map(({ path }) => path), [['body', 'baseUnit']]);
});

for (const [caseIds, offset] of [['UT-MTD-CAT-06 / UT-MTD-CAT-07', 0], ['UT-MTD-CAT-07', -1]]) {
  test(`${caseIds} sửa sản phẩm với mốc cập nhật ${offset === 0 ? 'khớp' : 'cũ 1 ms'}`, async (t) => {
    const owner = actor('OWNER');
    const doc = productDoc();
    const { writes } = mockProductEdit(t, owner, doc);
    const { sku, ...update } = fields;
    const result = updateProduct(owner, doc._id, { ...update, name: 'Gạch đổi tên', expectedUpdatedAt: new Date(+updatedAt + offset).toISOString() });
    if (offset < 0) {
      await assert.rejects(result, { statusCode: 409, message: /đã thay đổi/ });
      assert.equal(writes.mock.callCount(), 0);
      return;
    }
    const updated = await result;
    assert.equal(updated.name, 'Gạch đổi tên');
    assert.equal(updated.id, String(doc._id));
    assert.equal(writes.mock.calls[0].arguments[0].updatedAt.getTime(), updatedAt.getTime());
  });
}

test('UT-MTD-CAT-08 ngừng sản phẩm chỉ đổi trạng thái và ghi audit', async (t) => {
  const owner = actor('OWNER');
  const doc = productDoc();
  const { audits, writes } = mockProductEdit(t, owner, doc);
  read(t, CustomerRequest, 'find', []);
  read(t, PurchaseOrder, 'find', []);
  const result = await changeProductStatus(owner, doc._id, { isActive: false, expectedUpdatedAt: updatedAt.toISOString(), reason: 'Dừng bán' });
  assert.equal(result.isActive, false);
  assert.deepEqual(Object.keys(writes.mock.calls[0].arguments[1].$set).sort(), ['isActive', 'updatedAt']);
  assert.equal(audits[0].reason, 'Dừng bán');
});

for (const [name, Model, documentNo, workflowStatus, kind] of [
  ['yêu cầu khách hàng đã xác nhận', CustomerRequest, 'YCKH-KTEST-261222-000001', 'CONFIRMED', 'CUSTOMER_REQUEST'],
  ['đơn mua đang nhận dở', PurchaseOrder, 'ĐMH-KTEST-261222-000001', 'PARTIAL', 'PURCHASE_ORDER'],
]) {
  test(`changeProductStatus chặn ngừng bán khi còn ${name}`, async (t) => {
    const owner = actor('OWNER');
    const doc = productDoc();
    const { writes } = mockProductEdit(t, owner, doc);
    read(t, CustomerRequest, 'find', []);
    read(t, PurchaseOrder, 'find', []);
    const finds = read(t, Model, 'find', [{ _id: documentNo, documentNo, workflowStatus }]);
    await assert.rejects(
      changeProductStatus(owner, doc._id, { isActive: false, expectedUpdatedAt: updatedAt.toISOString(), reason: 'Dừng bán' }),
      (error) => {
        assert.equal(error.statusCode, 409);
        assert.equal(error.code, 'PRODUCT_HAS_CONFIRMED_ORDERS');
        assert.deepEqual(error.details.orders, [{ kind, id: documentNo, documentNo, status: workflowStatus }]);
        return true;
      },
    );
    assert.ok(finds.mock.calls[0].arguments[0].workflowStatus.$in.includes(workflowStatus));
    assert.equal(writes.mock.callCount(), 0);
  });
}

test('changeProductStatus mở bán lại không phụ thuộc đơn đang mở', async (t) => {
  const owner = actor('OWNER');
  const doc = productDoc({ isActive: false });
  mockProductEdit(t, owner, doc);
  const result = await changeProductStatus(owner, doc._id, { isActive: true, expectedUpdatedAt: updatedAt.toISOString() });
  assert.equal(result.isActive, true);
});

for (const [caseId, minimumQty, targetQty, valid] of [
  ['14', '0', '0', true], ['15', '10', '10', true], ['15', '10', '9', false],
]) {
  test(`UT-MTD-CAT-${caseId} định mức tối thiểu ${minimumQty}, mục tiêu ${targetQty}`, async () => {
    const doc = productDoc({ stockThresholds: [{ warehouseId: warehouse._id, minimumQty, targetQty }] });
    if (valid) await doc.validate();
    else await assert.rejects(doc.validate(), (error) => Boolean(error.errors['stockThresholds.0.targetQty']));
  });
}
