import assert from 'node:assert/strict';
import test from 'node:test';
import { Conversion, Product } from '../../../src/models/runtime.js';
import { createConversion } from '../../../src/modules/products/product.service.js';
import { findUom, purchasePriceFactorFor, toBaseQuantity } from '../../../src/shared/utils/conversions.js';
import { normalizeCode } from '../../../src/shared/utils/domain.js';
import { captureSaves, mockCatalogueAudit, read } from '../../helpers/unit-persistence.js';
import { actor, product as productFixture } from '../../helpers/unit-purchasing.js';

const product = { baseUnit: 'Viên', wholeBaseUnits: true, lengthMm: '600', widthMm: '600' };
const piece = { code: 'Viên' };
const squareMetre = { code: 'Mét vuông', areaMm2: '1000000' };

test('UT-MTD-CAT-09 toBaseQuantity làm tròn lên theo viên khi nhập diện tích', () => {
  assert.equal(toBaseQuantity('1', '2.777777777778', product, squareMetre).toFixed(), '3');
});

test('UT-MTD-CAT-10 toBaseQuantity giữ lượng chính xác khi quy đổi hộp', () => {
  assert.equal(toBaseQuantity('1.5', '3', product, { code: 'Hộp', isCarton: true }).toFixed(), '4.5');
});

test('UT-MTD-CAT-11 purchasePriceFactorFor tính 0,36 m² trên mỗi viên 600 × 600 mm', () => {
  assert.equal(purchasePriceFactorFor(product, squareMetre, piece).toFixed(), '0.36');
});

test('UT-MTD-CAT-12 thêm phiên bản quy đổi hộp 4 viên đúng ngày hiệu lực', async (t) => {
  const owner = actor('OWNER');
  mockCatalogueAudit(t, owner);
  read(t, Product, 'findById', productFixture);
  read(t, Conversion, 'findOne', null);
  const saves = captureSaves(t, Conversion);
  const validFrom = '2026-12-11T00:00:00.000Z';
  const created = await createConversion(owner, productFixture._id, { uomId: 'Hộp', basePerUnit: '4', validFrom });
  assert.equal(created.basePerUnit, '4');
  assert.equal(saves.length, 1);
  assert.equal(String(saves[0].productId), String(productFixture._id));
  assert.equal(String(saves[0].uomId), 'Hộp');
  assert.equal(saves[0].validFrom.toISOString(), validFrom);
  assert.equal(saves[0].version, 1);
});

test('UT-MTD-CAT-13 lookup từ chối mã ngoài danh mục đơn vị', async () => {
  await assert.rejects(findUom('BOX', null), { statusCode: 400, message: /không tồn tại/ });
});

test('UT-MTD-CAT-29 mã ĐVT được bỏ khoảng trắng và viết hoa', () => {
  assert.equal(normalizeCode(' box '), 'BOX');
});

test('UT-MTD-CAT-30 lookup trả đúng đơn vị đóng gói', async () => {
  const unit = await findUom('Hộp', null);
  assert.equal(unit.code, 'Hộp');
  assert.equal(unit.isCarton, true);
});
