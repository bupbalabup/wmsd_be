import { Types } from 'mongoose';
import { PurchaseOrder, ReplenishmentRequest, Uom } from '../../src/models/runtime.js';
import { read } from './unit-persistence.js';

export const id = () => new Types.ObjectId();
export const warehouse = { _id: id(), code: 'KTEST', name: 'Kho thử', isActive: true };
export const supplier = { _id: id(), code: 'NCC-TEST', name: 'NCC thử', status: 'ACTIVE' };
export const product = {
  _id: id(), sku: 'P-TEST', name: 'Gạch thử', baseUnit: 'PIECE',
  isActive: true, wholeBaseUnits: true, stockThresholds: [],
  lengthMm: '600', widthMm: '600', heightMm: '10',
};

export function actor(code = 'WAREHOUSE', warehouseIds = [warehouse._id]) {
  return { _id: id(), username: `unit-${code.toLowerCase()}`, isActive: true, roleId: { code }, warehouseIds };
}

export function baseLine(quantity = '10', overrides = {}) {
  return {
    _id: id(), lineNo: 1, lineKind: 'STANDARD', productId: product._id, productNameSnapshot: product.name,
    enteredUnit: 'PIECE', enteredQty: quantity, qtyBase: quantity,
    baseUnitSnapshot: 'PIECE', baseUnitsPerUnit: '1', ...overrides,
  };
}

export function purchaseOrder(overrides = {}) {
  return new PurchaseOrder({
    _id: 'ĐMH-KTEST-261211-000001', documentNo: 'ĐMH-KTEST-261211-000001',
    workflowStatus: 'OPEN', version: 1, createdBy: id(), currency: 'VND', totalAmount: '10000',
    header: { warehouseId: warehouse._id, supplierId: supplier._id },
    items: [baseLine('10', { priceUnit: 'PIECE', priceUnitsPerBase: '1', unitPurchasePrice: '1000', lineAmount: '10000' })],
    ...overrides,
  });
}

export function replenishment(requester, overrides = {}) {
  return new ReplenishmentRequest({
    _id: 'YCBS-KTEST-261211-000001', documentNo: 'YCBS-KTEST-261211-000001',
    workflowStatus: 'SUBMITTED', version: 1, createdBy: requester._id,
    header: { warehouseId: warehouse._id, neededOn: new Date('2026-12-11'), triggerReason: 'Bổ sung hàng', creationKey: 'rr-fixture' },
    items: [baseLine('10', {
      lineKind: 'REPLENISHMENT',
      details: {
        triggerType: 'MANUAL_OTHER', source: { triggerType: 'MANUAL_OTHER' },
        evaluatedAt: new Date('2026-12-11T05:00:00Z'),
        availableQtySnapshot: '0', pendingRequestCoverageQtySnapshot: '0', incomingCoverageQtySnapshot: '0',
      },
    })],
    ...overrides,
  });
}

export function mockPieceCatalogue(t) {
  read(t, Uom, 'findOne', { code: 'PIECE', name: 'Viên', isActive: true });
  read(t, Uom, 'distinct', ['BOX']);
}
