import assert from 'node:assert/strict';
import test from 'node:test';
import { Conversion, Product, Uom } from '../../../src/models/runtime.js';
import { createConversion } from '../../../src/modules/products/product.service.js';
import { findUom, purchasePriceFactorFor, toBaseQuantity } from '../../../src/shared/utils/conversions.js';
import { normalizeCode } from '../../../src/shared/utils/domain.js';
import { captureSaves, mockCatalogueAudit, mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, id, product as productFixture } from '../../helpers/unit-purchasing.js';

const product = { baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600' };
const piece = { code: 'PIECE' };
const squareMetre = { code: 'M2', areaMm2: '1000000' };

test('UT-MTD-CAT-09 toBaseQuantity làm tròn lên theo viên khi nhập diện tích', () => {
  assert.equal(toBaseQuantity('1', '2.777777777778', product, squareMetre).toFixed(), '3');
});

test('UT-MTD-CAT-10 toBaseQuantity giữ lượng chính xác khi quy đổi hộp', () => {
  assert.equal(toBaseQuantity('1.5', '3', product, { code: 'BOX', isCarton: true }).toFixed(), '4.5');
});

test('UT-MTD-CAT-11 purchasePriceFactorFor tính 0,36 m² trên mỗi viên 600 × 600 mm', () => {
  assert.equal(purchasePriceFactorFor(product, squareMetre, piece).toFixed(), '0.36');
});

test('UT-MTD-CAT-12 thêm phiên bản quy đổi hộp 4 viên đúng ngày hiệu lực', async (t) => {
  const owner = actor('OWNER');
  mockCatalogueAudit(t, owner);
  const box = { _id: id(), code: 'BOX', name: 'Hộp', isCarton: true, isActive: true };
  read(t, Product, 'findById', productFixture);
  read(t, Uom, 'findOne', box);
  read(t, Conversion, 'findOne', null);
  const saves = captureSaves(t, Conversion);
  const validFrom = '2026-12-11T00:00:00.000Z';
  const created = await createConversion(owner, productFixture._id, { uomId: String(box._id), basePerUnit: '4', validFrom });
  assert.equal(created.basePerUnit, '4');
  assert.equal(saves.length, 1);
  assert.equal(String(saves[0].productId), String(productFixture._id));
  assert.equal(String(saves[0].uomId), String(box._id));
  assert.equal(saves[0].validFrom.toISOString(), validFrom);
  assert.equal(saves[0].version, 1);
});

test('UT-MTD-CAT-13 lookup yêu cầu ĐVT đang hoạt động', async (t) => {
  mockTransaction(t);
  const readUom = read(t, Uom, 'findOne', null);
  await assert.rejects(findUom('BOX', null), { statusCode: 400, message: /đã ngừng hoạt động/ });
  assert.deepEqual(readUom.mock.calls[0].arguments[0], { code: 'BOX', isActive: true });
});

test('UT-MTD-CAT-29 mã ĐVT được bỏ khoảng trắng và viết hoa', () => {
  assert.equal(normalizeCode(' box '), 'BOX');
});

test('UT-MTD-CAT-30 lookup trả đúng ĐVT hộp hoạt động', async (t) => {
  mockTransaction(t);
  const box = { _id: id(), code: 'BOX', name: 'Hộp', isActive: true };
  const readUom = read(t, Uom, 'findOne', box);
  assert.deepEqual(await findUom('BOX', null), box);
  assert.deepEqual(readUom.mock.calls[0].arguments[0], { code: 'BOX', isActive: true });
});
