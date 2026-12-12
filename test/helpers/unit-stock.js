import {
  Conversion, InventoryBalance, Product, ProductBatch, StockHoldingPoint, StocktakeLocationLock,
  StockTransaction, TransferOrder, Uom, Warehouse, WarehouseLocation,
} from '../../src/models/runtime.js';
import { captureSaves, query, read } from './unit-persistence.js';
import { id, product, warehouse } from './unit-purchasing.js';

export const staging = { _id: id(), warehouseId: warehouse._id, code: 'TAP-KET', locationType: 'STAGING', isActive: true };
export const lot = {
  _id: id(), productId: product._id, manufacturerLot: 'L6', identificationStatus: 'VERIFIED',
  piecesPerCarton: 6, cartonLengthMm: '620', cartonWidthMm: '620', cartonHeightMm: '50',
};
export const packagingSnapshot = {
  packageUnit: 'BOX', baseUnitsPerPackage: '6', outerLengthMm: '620', outerWidthMm: '620', outerHeightMm: '50',
};

export function mockIntakeCatalogue(t) {
  const box = { _id: id(), code: 'BOX', name: 'Hộp', isCarton: true, isActive: true };
  t.mock.method(Uom, 'findOne', (filter) => query(filter.code === 'BOX' ? box : { code: 'PIECE', name: 'Viên', isActive: true }));
  read(t, Uom, 'find', [box]);
  read(t, Uom, 'distinct', ['BOX']);
  read(t, Conversion, 'findOne', { productBatchId: lot._id, uomId: box._id, basePerUnit: '6' });
  read(t, Product, 'findById', product);
  read(t, Product, 'findOne', product);
  read(t, ProductBatch, 'findOne', lot);
  read(t, ProductBatch, 'findById', lot);
  t.mock.method(ProductBatch, 'updateOne', async () => ({ matchedCount: 1 }));
}

export function mockStockBalance(t, quantity = '0') {
  const point = { _id: id(), type: 'LOCATION', locationId: staging._id };
  const balance = new InventoryBalance({
    _id: id(), holdingPointId: point._id, batchId: lot._id, ownerType: 'STORE', qualityStatus: 'GOOD',
    version: 0, quantityBase: quantity,
    packagingPortions: quantity === '0' ? [] : [{
      _id: id(), quantityBase: quantity, packagingState: 'LOOSE', measuredVolumeMm3: '21600000', createdBy: id(),
    }],
  });
  read(t, WarehouseLocation, 'findById', staging);
  read(t, WarehouseLocation, 'find', [staging]);
  t.mock.method(WarehouseLocation, 'findOne', (filter) => query(filter.locationType === 'STORAGE' ? null : staging));
  t.mock.method(WarehouseLocation, 'findOneAndUpdate', async () => staging);
  t.mock.method(Warehouse, 'findOneAndUpdate', async () => warehouse);
  read(t, Warehouse, 'exists', { _id: warehouse._id });
  read(t, Warehouse, 'find', [warehouse]);
  read(t, StocktakeLocationLock, 'exists', null);
  read(t, StockHoldingPoint, 'findById', point);
  read(t, StockHoldingPoint, 'findOne', point);
  read(t, StockHoldingPoint, 'find', [point]);
  read(t, InventoryBalance, 'findOne', balance);
  read(t, InventoryBalance, 'findById', balance);
  read(t, InventoryBalance, 'find', [balance]);
  read(t, ProductBatch, 'find', [lot]);
  read(t, Product, 'find', [product]);
  read(t, TransferOrder, 'find', []);
  const writes = t.mock.method(InventoryBalance, 'updateOne', async () => ({ matchedCount: 1 }));
  const postings = captureSaves(t, StockTransaction);
  return { balance, writes, postings };
}
