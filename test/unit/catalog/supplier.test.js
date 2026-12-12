import assert from 'node:assert/strict';
import test from 'node:test';
import { Supplier } from '../../../src/models/runtime.js';
import { changeSupplierStatus, createSupplier, getSupplier, listSuppliers, updateSupplier } from '../../../src/modules/suppliers/supplier.service.js';
import { changeSupplierStatusSchema } from '../../../src/modules/suppliers/supplier.validation.js';
import { captureCatalogueWrites, captureSaves, mockCatalogueAudit, mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, supplier } from '../../helpers/unit-purchasing.js';

const updatedAt = new Date('2026-12-11T05:00:00.000Z');

test('UT-MTD-CAT-23 lọc NCC theo mã hoặc tên và trạng thái', async (t) => {
  mockTransaction(t);
  const finds = read(t, Supplier, 'find', [supplier]);
  read(t, Supplier, 'countDocuments', 1);
  const result = await listSuppliers(actor('ACCOUNTANT'), { search: supplier.code, status: 'ACTIVE', page: 1, limit: 10 });
  const [filter] = finds.mock.calls[0].arguments;
  assert.equal(filter.status, 'ACTIVE');
  assert.ok(filter.$or[0].code.test(supplier.code));
  assert.ok(filter.$or[1].name.test(supplier.code));
  assert.equal(result.items[0].id, String(supplier._id));
});

test('UT-MTD-CAT-24 đọc đúng hồ sơ nhà cung cấp', async (t) => {
  mockTransaction(t);
  read(t, Supplier, 'findById', supplier);
  const result = await getSupplier(actor('ACCOUNTANT'), supplier._id);
  assert.equal(result.id, String(supplier._id));
  assert.equal(result.code, supplier.code);
  assert.equal(result.name, supplier.name);
});

test('UT-MTD-CAT-25 tạo NCC ở trạng thái ACTIVE', async (t) => {
  const user = actor('ACCOUNTANT');
  const audits = mockCatalogueAudit(t, user);
  const saves = captureSaves(t, Supplier);
  const result = await createSupplier(user, { code: 'NCC-NEW', name: 'Nhà cung cấp mới', phone: '0900000000' });
  assert.equal(result.status, 'ACTIVE');
  assert.equal(result.code, 'NCC-NEW');
  assert.equal(result.phone, '0900000000');
  assert.equal(saves.length, 1);
  assert.equal(audits[0].action, 'CREATE_SUPPLIER');
});

test('UT-MTD-CAT-26 sửa liên hệ đúng mốc cập nhật, giữ ID NCC', async (t) => {
  const user = actor('ACCOUNTANT');
  const doc = new Supplier({ ...supplier, updatedAt });
  mockCatalogueAudit(t, user);
  read(t, Supplier, 'findById', doc);
  const writes = captureCatalogueWrites(t, doc);
  const result = await updateSupplier(user, doc._id, { expectedUpdatedAt: updatedAt.toISOString(), name: supplier.name, contactName: 'Người liên hệ mới' });
  assert.equal(result.id, String(doc._id));
  assert.equal(result.contactName, 'Người liên hệ mới');
  assert.equal(writes.mock.calls[0].arguments[0].updatedAt.getTime(), updatedAt.getTime());
});

test('UT-MTD-CAT-27 tạm ngừng NCC và ghi lý do', async (t) => {
  const owner = actor('OWNER');
  const doc = new Supplier({ ...supplier, updatedAt });
  const audits = mockCatalogueAudit(t, owner);
  read(t, Supplier, 'findById', doc);
  captureCatalogueWrites(t, doc);
  const result = await changeSupplierStatus(owner, doc._id, { expectedUpdatedAt: updatedAt.toISOString(), status: 'SUSPENDED', reason: 'Tạm ngừng hợp tác' });
  assert.equal(result.status, 'SUSPENDED');
  assert.equal(audits[0].reason, 'Tạm ngừng hợp tác');
});

test('UT-MTD-CAT-28 từ chối trạng thái NCC ngoài danh mục', () => {
  const data = { params: { id: String(supplier._id) }, query: {}, body: {
    expectedUpdatedAt: updatedAt.toISOString(), status: 'DRAFT', reason: 'Kiểm tra trạng thái',
  } };
  const result = changeSupplierStatusSchema.safeParse(data);
  assert.equal(result.success, false);
  assert.deepEqual(result.error.issues[0].path, ['body', 'status']);
});
