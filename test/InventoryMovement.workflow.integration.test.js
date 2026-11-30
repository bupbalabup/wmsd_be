import test from 'node:test';
import assert from "node:assert/strict";
import * as m from "../src/models/runtime.js";
import * as stock from "../src/modules/warehouse-stock/service.js";
import mongoose from "mongoose";
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("warehouse products count sealed cartons per product, stay in warehouse scope and show Sales only sellable stock", { skip: process.env.RUN_HIEUDT_SCOPE_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27018, 'hieudt-test');

  const size = { lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' };
  const [wa, wb] = await m.Warehouse.create([{ code: 'A', name: 'Kho A', ...size }, { code: 'B', name: 'Kho B', ...size }]);
  const [owner, a, b, sales] = await createActors([
    { username: 'owner', role: 'OWNER', warehouse: wa },
    { username: 'source', role: 'WAREHOUSE', warehouse: wa },
    { username: 'destination', role: 'WAREHOUSE', warehouse: wb },
    { username: 'sales', role: 'SALES', warehouse: wa },
  ]);
  const location = (warehouse, code, locationType) => m.WarehouseLocation.create({
    warehouseId: warehouse._id, code, name: code, locationType, isPickable: locationType === 'STORAGE',
    usableLengthMm: '5000', usableWidthMm: '5000',
  });
  const source = await location(wa, 'SRC', 'STORAGE');
  const stage = await location(wa, 'STAGE', 'STAGING');
  const receiving = await location(wb, 'IN', 'RECEIVING');
  const storage = await location(wb, 'STORE', 'STORAGE');
  const quarantine = await location(wb, 'Q', 'QUARANTINE');
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  const category = await m.Category.create({ code: 'TEST', name: 'Test' });
  const product = await m.Product.create({
    sku: 'TILE', name: 'Gạch thử', manufacturerCode: 'TEST', categoryId: category._id, color: 'White',
    baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10',
  });
  const batch = await m.ProductBatch.create({
    productId: product._id, manufacturerLot: 'LOT', identificationStatus: 'VERIFIED', piecesPerCarton: 4,
    cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
  });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: source._id });
  const balance = await m.InventoryBalance.create({
    holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '40', version: 0,
    packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: 10, quantityBase: '40', createdBy: a._id,
      packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' } }],
  });

  const key = () => new mongoose.Types.ObjectId().toString();

  const page = { page: 1, limit: 20 };

  const result = await stock.warehouseProducts(owner, wa._id, {
        page: 1,
        limit: 10,
      });
      assert.equal(result.total, 1);
      assert.equal(result.productCount, 1);
      assert.equal(result.totalCartons, 10);
      assert.deepEqual(result.items[0], {
        productId: String(product._id),
        sku: "TILE",
        product: "Gạch thử",
        unit: "PIECE",
        packageUnit: "BOX",
        cartons: 10,
        looseQtyBase: "0",
        quantityBase: "40",
        custodyQtyBase: "0",
        locationCount: 1,
        lots: [
          {
            batchId: String(batch._id),
            batch: "LOT",
            cartons: 10,
            looseQtyBase: "0",
            quantityBase: "40",
            locations: ["SRC"],
          },
        ],
      });
      assert.equal(
        (
          await stock.warehouseProducts(a, wa._id, {
            page: 1,
            limit: 10,
            q: "khong-co",
          })
        ).total,
        0,
      );
      await assert.rejects(
        stock.warehouseProducts(b, wa._id, { page: 1, limit: 10 }),
      );
      assert.equal(
        (await stock.warehouseProducts(sales, wa._id, { page: 1, limit: 10 }))
          .items[0].cartons,
        10,
      );
      await m.ProductBatch.updateOne(
        { _id: batch._id },
        { identificationStatus: "UNKNOWN" },
      );
      assert.equal(
        (await stock.warehouseProducts(sales, wa._id, { page: 1, limit: 10 }))
          .total,
        0,
      );
      assert.equal(
        (await stock.warehouseProducts(a, wa._id, { page: 1, limit: 10 })).total,
        1,
      );
      await m.ProductBatch.updateOne(
        { _id: batch._id },
        { identificationStatus: "VERIFIED" },
      );
});
