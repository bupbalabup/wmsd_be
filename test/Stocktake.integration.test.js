import test from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/models/runtime.js';
import { approveStocktakeDifferences } from '../src/modules/stocktake-closure/stocktake-reconciliation.service.js';
import { newId } from '../src/shared/utils/document-command.js';
import { openTestDatabase, createActors } from './helpers/integration-db.js';

test("Stocktake integration", { skip: process.env.RUN_HIEUDT_TESTS !== '1' }, async t => {
  await openTestDatabase(t, 27018, 'hieudt-test');

  process.env.JWT_SECRET = 'isolated-hieudt-test-secret';
  const warehouse = await m.Warehouse.create({ code: 'TEST', name: 'Test', lengthMm: '10000', widthMm: '10000', clearHeightMm: '3000' });
  const [owner, worker, seller] = await createActors(['OWNER', 'WAREHOUSE', 'SALES'].map(role => ({ username: role.toLowerCase(), role, warehouse })));
  await m.Uom.create({ code: 'PIECE', name: 'Viên' });
  await m.Uom.create({ code: 'BOX', name: 'Thùng' });
  const category = await m.Category.create({ code: 'TILE', name: 'Tile' });
  const product = await m.Product.create({ sku: 'TEST', name: 'Tile', manufacturerCode: 'TEST', categoryId: category._id, color: 'White', baseUnit: 'PIECE', wholeBaseUnits: true, lengthMm: '600', widthMm: '600', heightMm: '10' });
  const batch = await m.ProductBatch.create({ productId: product._id, manufacturerLot: 'B1', identificationStatus: 'VERIFIED', piecesPerCarton: 4, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50' });
  const storage = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'ST', locationType: 'STORAGE', isPickable: true, usableLengthMm: '5000', usableWidthMm: '5000' });
  const staging = await m.WarehouseLocation.create({ warehouseId: warehouse._id, code: 'OUT', locationType: 'STAGING', usableLengthMm: '5000', usableWidthMm: '5000' });
  const point = await m.StockHoldingPoint.create({ type: 'LOCATION', locationId: storage._id });
  const balance = await m.InventoryBalance.create({ holdingPointId: point._id, batchId: batch._id, qualityStatus: 'GOOD', ownerType: 'STORE', quantityBase: '4', version: 1, packagingPortions: [{ packagingState: 'SEALED', sealedPackCount: 1, quantityBase: '4', packagingSnapshot: { packageUnit: 'BOX', baseUnitsPerPackage: '4', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50' }, createdBy: worker._id }] });
  const customer = await m.Customer.create({ code: 'CUS', name: 'Customer', phone: '0900000000' });

  const key = () => String(newId());

  async function stocktakeFixture(counted, source = balance, location = storage) {
      const b = await m.InventoryBalance.findById(source._id), now = new Date();
      const st = await m.Stocktake.create({ documentNo: 'ST-' + key(), workflowStatus: 'RECONCILING', version: 1, createdBy: owner._id, header: { warehouseId: warehouse._id, scopeLocationIds: [location._id], scopeVersion: 1, cutoffAt: now, assignedCounterIds: [worker._id] } });
      await m.StocktakeLocationLock.create({ stocktakeId: st._id, scopeVersion: 1, locationId: location._id, lockedAt: now, lockedBy: worker._id, status: 'LOCKED', version: 1 });
      const snapshot = await m.StocktakeSnapshot.create({ stocktakeId: st._id, scopeVersion: 1, cutoffAt: now, capturedAt: now, sourceBalanceId: b._id, sourceBalanceVersion: b.version, locationId: location._id, batchId: batch._id, ownerType: 'STORE', qualityStatus: 'GOOD', bookQtyBase: String(b.quantityBase), baseUnitSnapshot: 'PIECE', origin: 'BOOK' });
      const count = await m.StocktakeCount.create({ stocktakeId: st._id, scopeVersion: 1, locationId: location._id, targetType: 'STOCK', snapshotId: snapshot._id, attemptNo: 1, quantityEntries: [{ enteredQty: counted, enteredUnit: 'PIECE', baseUnitsPerUnit: '1', quantityBase: counted }], countedQtyBase: counted, baseUnitSnapshot: 'PIECE', countedBy: worker._id, countedAt: now, recordedAt: now });
      // Approving differences requires a completed reconciliation (RECONCILING), as produced by the reconcile command.
      st.header.selectedCounts = [{ snapshotId: snapshot._id, countId: count._id }];
      st.header.lastReconciledBy = worker._id;
      st.header.lastReconciledAt = now;
      await st.save();
      return { st, snapshot, count, b };
  }

  await t.test('zero-difference approval requires actual counts, writes no zero adjustment and retries safely', async () => {
      const { st } = await stocktakeFixture('4');
      const body = { idempotencyKey: key(), expectedVersion: 1, all: true };
      await assert.rejects(approveStocktakeDifferences(worker, st._id, body));
      await assert.rejects(approveStocktakeDifferences(owner, st._id, { idempotencyKey: key(), expectedVersion: 1 }));
      await approveStocktakeDifferences(owner, st._id, body);
      assert.equal((await approveStocktakeDifferences(owner, st._id, body)).replayed, true);
      assert.equal(await m.StockAdjustment.countDocuments({}), 0);
      assert.equal(await m.StocktakeLocationLock.countDocuments({ stocktakeId: st._id, status: 'LOCKED' }), 0);
  });

  await t.test('approved difference posts the counted quantity atomically and releases locks once every line is settled', async () => {
      const { st, b } = await stocktakeFixture('0');
      const body = { idempotencyKey: key(), expectedVersion: 2, all: true };
      await assert.rejects(approveStocktakeDifferences(owner, st._id, body), /Phiên bản|đã thay đổi/i);
      assert.equal(await m.StocktakeLocationLock.countDocuments({ stocktakeId: st._id, status: 'LOCKED' }), 1);
      assert.equal(String((await m.InventoryBalance.findById(b._id)).quantityBase), '4');
      await approveStocktakeDifferences(owner, st._id, { ...body, expectedVersion: 1 });
      assert.equal(String((await m.InventoryBalance.findById(b._id)).quantityBase), '0');
      assert.equal(await m.StockAdjustment.countDocuments({}), 1);
      assert.equal(await m.StocktakeLocationLock.countDocuments({ stocktakeId: st._id, status: 'LOCKED' }), 0);
  });
});
