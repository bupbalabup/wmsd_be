// Plan "Đơn vị tính lấy từ danh mục", Phần 2 (06/12/2026): snapshots store the catalogue code of the carton unit, never a typed "Thùng".
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as models from '../../../src/models/runtime.js';
import * as conversions from '../../../src/shared/utils/conversions.js';
import {
  createCartonLot, createProduct, createPurchasingFixture, purchasingEnabled,
  startPurchasingDatabase, stopPurchasingDatabase,
} from '../../fixtures/purchasing.js';

jest.setTimeout(30_000);
const suite = purchasingEnabled ? describe : describe.skip;

suite('Conversions carton unit code (Report 5.1)', () => {
  let fixture, box, crate, piece;

  beforeAll(async () => {
    await startPurchasingDatabase();
    // A second carton unit tells "the product's carton" apart from "the first carton unit in the catalogue".
    crate = await models.Uom.create({ code: 'CRATE', name: 'Kiện', isCarton: true });
    [box, piece] = await Promise.all([
      models.Uom.findOne({ code: 'BOX' }).orFail(),
      models.Uom.findOne({ code: 'PIECE' }).orFail(),
    ]);
  });
  afterAll(stopPurchasingDatabase);
  beforeEach(async () => { fixture = await createPurchasingFixture(); });

  const productWithCrate = async () => {
    const product = await createProduct();
    await models.Conversion.create({
      productId: product._id, productBatchId: null, uomId: crate._id, basePerUnit: '6',
      validFrom: new Date(0), version: 1, verificationReference: 'Crate fixture', createdBy: fixture.owner._id,
    });
    return product;
  };
  async function withInactive(codes, work) {
    await models.Uom.updateMany({ code: { $in: codes } }, { $set: { isActive: false } });
    try {
      return await work();
    } finally {
      await models.Uom.updateMany({ code: { $in: codes } }, { $set: { isActive: true } });
    }
  }

  test('UTC-CV-001 cartonUnitCode keeps a carton unit the line was entered in', async () => {
    const product = await productWithCrate();
    expect(await conversions.cartonUnitCode(product, null, box, null)).toBe('BOX');
    expect(await conversions.cartonUnitCode(product, null, crate, null)).toBe('CRATE');
  });

  test('UTC-CV-002 cartonUnitCode gives a base-unit line the carton unit converted for its product', async () => {
    const product = await productWithCrate();
    expect(await conversions.cartonUnitCode(product, null, piece, null)).toBe('CRATE');
    // receiveStock has no entered unit and passes null.
    expect(await conversions.cartonUnitCode(product, null, null, null)).toBe('CRATE');
    expect(await conversions.cartonUnitCode(fixture.product, null, piece, null)).toBe('BOX');
  });

  test('UTC-CV-006 cartonUnitCode prefers the carton unit converted for the chosen lot over the product level', async () => {
    const product = await productWithCrate();
    const lot = await createCartonLot(fixture, 'LOT-BOX', 8, { product });
    await models.Conversion.create({
      productId: product._id, productBatchId: lot._id, uomId: box._id, basePerUnit: '8',
      validFrom: new Date(0), version: 1, verificationReference: 'Lot box fixture', createdBy: fixture.owner._id,
    });
    expect(await conversions.cartonUnitCode(product, lot, piece, null)).toBe('BOX');
    expect(await conversions.cartonUnitCode(product, lot, null, null)).toBe('BOX');
    // A lot without its own carton conversion falls back to the product level.
    const plain = await createCartonLot(fixture, 'LOT-PLAIN', 6, { product });
    expect(await conversions.cartonUnitCode(product, plain, piece, null)).toBe('CRATE');
  });

  test('UTC-CV-003 cartonUnitCode falls back to the first active carton unit when the product has no carton conversion', async () => {
    const product = await createProduct();
    await withInactive(['CRATE'], async () => {
      expect(await conversions.cartonUnitCode(product, null, piece, null)).toBe('BOX');
    });
    await withInactive(['BOX'], async () => {
      expect(await conversions.cartonUnitCode(product, null, null, null)).toBe('CRATE');
    });
  });

  test('UTC-CV-004 cartonUnitCode refuses when no active carton unit exists', async () => {
    const product = await createProduct();
    await withInactive(['BOX', 'CRATE'], async () => {
      await expect(conversions.cartonUnitCode(product, null, piece, null))
        .rejects.toMatchObject({ statusCode: 400, message: 'Chưa cấu hình đơn vị thùng' });
      // Read DTOs ask without refusing and then show base units only.
      expect(await conversions.cartonUnitCode(product, null, piece, null, { required: false })).toBeUndefined();
    });
  });

  test('UTC-CV-005 lotPackaging stores the unit code it is given with the lot carton spec', async () => {
    const lot = await createCartonLot(fixture, 'LOT-SPEC', 6);
    const snapshot = conversions.lotPackaging(lot, 'CRATE');
    expect(snapshot.packageUnit).toBe('CRATE');
    expect(['baseUnitsPerPackage', 'outerLengthMm', 'outerWidthMm', 'outerHeightMm']
      .map((field) => String(snapshot[field]))).toEqual(['6', '620', '610', '50']);
  });
});
