import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/models/runtime.js';
import { enrichLineItems } from '../src/shared/utils/document-items.js';
import { inspectionContext } from '../src/modules/goods-inspections/goods-inspection.service.js';
import { getDispatch } from '../src/modules/transfers/transfer.service.js';
import { decimalStringSchema } from '../src/shared/utils/domain.js';
import { qty as returnQtySchema } from '../src/modules/return-workflows/native.validation.js';
import { receiptBody as transferReceiptBodySchema } from '../src/modules/transfers/transfer.validation.js';

afterEach(() => mock.restoreAll());

// Apply MongoDB inclusion projection so omitted select() fields fail immediately.
function applyProjection(row, fields) {
  if (!fields || !row) return row;
  const fieldList = typeof fields === 'string' ? fields.trim().split(/\s+/) : Object.keys(fields);
  const tree = { _id: {} };
  for (const field of fieldList) {
    let node = tree;
    for (const part of field.split('.')) node = node[part] ??= {};
  }
  const pick = (value, shape) => {
    if (Array.isArray(value)) return value.map((item) => pick(item, shape));
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const key of Object.keys(shape)) {
      if (value[key] === undefined) continue;
      out[key] = Object.keys(shape[key]).length ? pick(value[key], shape[key]) : value[key];
    }
    return out;
  };
  return pick(row, tree);
}

function mockQuery(rows, { single = false, initialFields } = {}) {
  let fields = initialFields;
  return {
    select(value) {
      fields = value;
      return this;
    },
    sort() {
      return this;
    },
    session() {
      return this;
    },
    lean: async () => (single ? applyProjection(rows, fields) : rows.map((row) => applyProjection(row, fields))),
    then(resolve, reject) {
      return Promise.resolve(single ? applyProjection(rows, fields) : rows.map((row) => applyProjection(row, fields))).then(
        resolve,
        reject,
      );
    },
  };
}

const wh = 'a'.repeat(24);
const wholeProductId = 'b'.repeat(24);
const fracProductId = 'c'.repeat(24);
const lotWholeId = 'd'.repeat(24);
const lotFracId = 'e'.repeat(24);

test('enrichLineItems includes wholeBaseUnits in productSpec for PO detail and OTHER receipt drafts', async () => {
  mock.method(m.Product, 'find', (_filter, projection) =>
    mockQuery(
      [
        { _id: wholeProductId, sku: 'TILE-1', name: 'Gạch nguyên', baseUnit: 'PIECE', wholeBaseUnits: true, imageUrls: [] },
        { _id: fracProductId, sku: 'GROUT-1', name: 'Keo lẻ', baseUnit: 'KG', wholeBaseUnits: false, imageUrls: [] },
      ],
      { initialFields: projection },
    ),
  );
  mock.method(m.ProductBatch, 'find', () => mockQuery([]));
  mock.method(m.WarehouseLocation, 'find', () => mockQuery([]));

  const items = [
    { _id: '1', productId: wholeProductId },
    { _id: '2', productId: fracProductId },
  ];

  await enrichLineItems(items);

  assert.equal(items[0].productSpec?.wholeBaseUnits, true);
  assert.equal(items[1].productSpec?.wholeBaseUnits, false);
});

test('inspectionContext returns wholeBaseUnits on products for FE inspection validation', async () => {
  const poId = 'f'.repeat(24);
  const po = {
    _id: poId,
    documentNo: 'PO-SYNC-1',
    version: 3,
    workflowStatus: 'OPEN',
    header: { warehouseId: wh },
    items: [
      { _id: 'line-whole', productId: wholeProductId, qtyBase: '20', enteredQty: '20', enteredUnit: 'PIECE', baseUnitsPerUnit: '1' },
      { _id: 'line-frac', productId: fracProductId, qtyBase: '10', enteredQty: '10', enteredUnit: 'KG', baseUnitsPerUnit: '1' },
    ],
    toObject() {
      return { ...this };
    },
  };

  mock.method(m.PurchaseOrder, 'findOne', () => ({ session: async () => po }));
  mock.method(m.PurchaseReceipt, 'find', () => mockQuery([]));
  mock.method(m.WarehouseLocation, 'find', () => mockQuery([{ _id: 'loc-1', code: 'RCV-1', locationType: 'RECEIVING' }]));
  mock.method(m.ProductBatch, 'find', () =>
    mockQuery([
      { _id: lotWholeId, productId: wholeProductId, manufacturerLot: 'LOT-1', piecesPerCarton: 4 },
      { _id: lotFracId, productId: fracProductId, manufacturerLot: 'LOT-2', piecesPerCarton: 10 },
    ]),
  );
  mock.method(m.Product, 'find', (_filter, projection) =>
    mockQuery(
      [
        { _id: wholeProductId, sku: 'TILE-1', name: 'Gạch nguyên', baseUnit: 'PIECE', wholeBaseUnits: true, imageUrls: [] },
        { _id: fracProductId, sku: 'GROUT-1', name: 'Keo lẻ', baseUnit: 'KG', wholeBaseUnits: false, imageUrls: [] },
      ],
      { initialFields: projection },
    ),
  );
  mock.method(m.Uom, 'find', (_filter, projection) => mockQuery([{ _id: 'u-box', code: 'BOX' }], { initialFields: projection }));
  // Fallback carton of lines without a snapshot (QĐ-02): no stock in the warehouse, no carton conversion.
  for (const model of [m.WarehouseLocation, m.StockHoldingPoint, m.InventoryBalance])
    mock.method(model, 'distinct', () => mockQuery([]));
  mock.method(m.Conversion, 'findOne', () => mockQuery(null, { single: true }));

  const user = {
    _id: 'u1',
    isActive: true,
    warehouseIds: [wh],
    roleId: { code: 'WAREHOUSE', isActive: true, permissionIds: [{ code: 'goods_receipt_inspection:read' }] },
  };

  const context = await inspectionContext(user, poId);
  const wholeProduct = context.products.find((p) => p.id === wholeProductId);
  const fracProduct = context.products.find((p) => p.id === fracProductId);

  assert.equal(wholeProduct?.wholeBaseUnits, true);
  assert.equal(fracProduct?.wholeBaseUnits, false);
});

test('getDispatch returns wholeBaseUnits on dispatch items so transfer receipt matches moveStock', async () => {
  const dispatchId = '1'.repeat(24);
  const requestId = '2'.repeat(24);
  const lineWholeId = '3'.repeat(24);
  const lineFracId = '4'.repeat(24);

  const request = {
    _id: requestId,
    documentNo: 'TR-1',
    workflowStatus: 'APPROVED',
    header: { sourceWarehouseId: '9'.repeat(24), destinationWarehouseId: wh },
  };
  const dispatch = {
    _id: dispatchId,
    documentNo: 'XDC-1',
    version: 2,
    workflowStatus: 'POSTED',
    header: { requestId, dispatchedBy: 'sender-user' },
    items: [
      { _id: lineWholeId, productId: wholeProductId, lotId: lotWholeId, qtyBase: '12', baseUnitSnapshot: 'PIECE' },
      { _id: lineFracId, productId: fracProductId, lotId: lotFracId, qtyBase: '5.5', baseUnitSnapshot: 'KG' },
    ],
  };

  mock.method(m.TransferDispatch, 'findOne', () => mockQuery(dispatch, { single: true }));
  mock.method(m.WarehouseTransferRequest, 'findOne', () => mockQuery(request, { single: true }));
  mock.method(m.Warehouse, 'find', () =>
    mockQuery([
      { _id: '9'.repeat(24), code: 'WH-SRC', name: 'Kho nguồn' },
      { _id: wh, code: 'WH-DST', name: 'Kho đích' },
    ]),
  );
  mock.method(m.StockHoldingPoint, 'find', () =>
    mockQuery([
      { _id: 'pt-1', dispatchLineId: lineWholeId },
      { _id: 'pt-2', dispatchLineId: lineFracId },
    ]),
  );
  mock.method(m.InventoryBalance, 'find', () =>
    mockQuery([
      { _id: 'bal-1', holdingPointId: 'pt-1', quantityBase: '12' },
      { _id: 'bal-2', holdingPointId: 'pt-2', quantityBase: '5.5' },
    ]),
  );
  mock.method(m.ProductBatch, 'find', () =>
    mockQuery([
      { _id: lotWholeId, manufacturerLot: 'LOT-1', piecesPerCarton: 4 },
      { _id: lotFracId, manufacturerLot: 'LOT-2', piecesPerCarton: 10 },
    ]),
  );
  mock.method(m.Product, 'find', (_filter, projection) =>
    mockQuery(
      [
        { _id: wholeProductId, wholeBaseUnits: true },
        { _id: fracProductId, wholeBaseUnits: false },
      ],
      { initialFields: projection },
    ),
  );
  mock.method(m.WarehouseLocation, 'find', () => mockQuery([]));
  mock.method(m.TransferOrder, 'find', () => mockQuery([]));

  const receiver = {
    _id: 'receiver-user',
    isActive: true,
    warehouseIds: [wh],
    roleId: {
      code: 'WAREHOUSE',
      isActive: true,
      permissionIds: [{ code: 'stock_transfer:read' }, { code: 'stock_transfer:receive' }],
    },
  };

  const result = await getDispatch(receiver, dispatchId);
  const wholeItem = result.items.find((item) => String(item._id) === lineWholeId);
  const fracItem = result.items.find((item) => String(item._id) === lineFracId);

  assert.equal(wholeItem?.wholeBaseUnits, true);
  assert.equal(fracItem?.wholeBaseUnits, false);
});

test('BE quantity schemas accept FE normalized payloads and reject ceiling/precision/syntax violations', () => {
  const domainPositive = decimalStringSchema({ positive: true });
  const domainNonNegative = decimalStringSchema({ allowZero: true });

  // Normalized FE strings pass all three BE schemas.
  for (const valid of ['1.5', '5', '99999999999999.999999', '0.000001']) {
    assert.equal(domainPositive.safeParse(valid).success, true, `domain.js should accept ${valid}`);
    assert.equal(returnQtySchema.safeParse(valid).success, true, `native.validation.js should accept ${valid}`);
    const transferRes = transferReceiptBodySchema.safeParse({
      idempotencyKey: 'key-1234567890123456',
      expectedVersion: 1,
      lines: [{ dispatchLineId: 'a'.repeat(24), locationId: 'b'.repeat(24), qtyBase: valid, qualityCode: 'GOOD' }],
    });
    assert.equal(transferRes.success, true, `transfer.validation.js should accept ${valid}`);
  }

  // Unit purchase price allows 0.
  assert.equal(domainNonNegative.safeParse('0').success, true);

  // Boundary violations rejected across all three BE schemas.
  // Note: under Zod v4, native.validation.js and transfer.validation.js run .refine(exact(v)) even after regex failure,
  // throwing DecimalError on non-numeric strings like "1,5" (which further reinforces FE pre-validation).
  const isRejected = (schema, value) => {
    try {
      return !schema.safeParse(value).success;
    } catch {
      return true;
    }
  };
  for (const invalid of ['100000000000000', '0.0000001', '-1', '1e3', '1,5', '1.234,56']) {
    assert.equal(isRejected(domainPositive, invalid), true, `domain.js should reject ${invalid}`);
    assert.equal(isRejected(returnQtySchema, invalid), true, `native.validation.js should reject ${invalid}`);
    assert.equal(
      isRejected(transferReceiptBodySchema, {
        idempotencyKey: 'key-1234567890123456',
        expectedVersion: 1,
        lines: [{ dispatchLineId: 'a'.repeat(24), locationId: 'b'.repeat(24), qtyBase: invalid, qualityCode: 'GOOD' }],
      }),
      true,
      `transfer.validation.js should reject ${invalid}`,
    );
  }

  // Transfer receipt enforces max 100 lines.
  const makeTransferLines = (count) =>
    Array.from({ length: count }, () => ({
      dispatchLineId: 'a'.repeat(24),
      locationId: 'b'.repeat(24),
      qtyBase: '1',
      qualityCode: 'GOOD',
    }));
  assert.equal(
    transferReceiptBodySchema.safeParse({ idempotencyKey: 'k-1', expectedVersion: 1, lines: makeTransferLines(100) }).success,
    true,
  );
  assert.equal(
    transferReceiptBodySchema.safeParse({ idempotencyKey: 'k-1', expectedVersion: 1, lines: makeTransferLines(101) }).success,
    false,
  );
});
