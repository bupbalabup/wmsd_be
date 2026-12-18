// Report 5.1 — Location Movement (BF03), HieuDT. Normal, Abnormal and Boundary per UC.
// Run from the backend root: node --test test/unit/location-movements/location-movement.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Conversion, DefectReport, InventoryBalance, Product, ProductBatch, StockHoldingPoint,
  StockReservation, StocktakeLocationLock, StockTransaction, TransferOrder, User,
  Warehouse, WarehouseLocation,
} from '../../../src/models/runtime.js';
import {
  cancelLocationMovement, confirmLocationMovement, createLocationMovement,
  editLocationMovement, getLocationMovement, listLocationMovements,
} from '../../../src/modules/location-movements/location-movement.service.js';
import {
  createBody as createMove, listSchema,
} from '../../../src/modules/location-movements/location-movement.validation.js';
import { ERROR_CODES } from '../../../src/shared/utils/ApiError.js';
import {
  captureSaves, captureVersionWrites, mockCommand, mockDocumentNumbers, mockTransaction,
  query, read,
} from '../../helpers/unit-persistence.js';
import { actor, baseLine, id, product, warehouse } from '../../helpers/unit-purchasing.js';
import { lot, packagingSnapshot } from '../../helpers/unit-stock.js';

const hexId = n => n.toString(16).padStart(24, '0');
const scopedUser = (code = 'WAREHOUSE') => ({
  isActive: true,
  warehouseIds: [hexId(1)],
  roleId: { code, isActive: true },
});
const rejectedWith = code => error => error.statusCode === code;

test('UTC-HD-050 | UC-64Normal | listLocationMovements | One open relocation in the assigned warehouse | Returns the scoped relocation with its warehouse and open count', async t => {
  mockTransaction(t);
  const currentActor = scopedUser('WAREHOUSE');
  const currentWarehouse = { _id: hexId(1), code: 'N', name: 'North' };
  const move = { _id: 'M-1', documentNo: 'M-1', workflowStatus: 'OPEN', header: { warehouseId: currentWarehouse._id, taskKind: 'RELOCATE' } };
  t.mock.method(TransferOrder, 'aggregate', async ([{ $match }]) => {
    assert.deepEqual($match, { 'header.taskKind': 'RELOCATE', 'header.warehouseId': { $in: currentActor.warehouseIds } });
    return [{ items: [move], total: [{ value: 1 }], summary: [{ _id: 'OPEN', count: 1 }], warehouses: [currentWarehouse] }];
  });
  read(t, Warehouse, 'find', [currentWarehouse]);
  const result = await listLocationMovements(currentActor, { page: 1, limit: 10 });
  assert.equal(result.total, 1);
  assert.equal(result.summary.incomplete, 1);
  assert.deepEqual(result.items.map(row => [row.id, row.workflowStatus, row.warehouse.name]), [['M-1', 'OPEN', 'North']]);
});

test('UTC-HD-051 | UC-65Normal | getLocationMovement | Relocation of 8 pieces from A1 to B2 for lot LOT-7 | Returns the source, destination, lot and line quantity', async t => {
  mockTransaction(t);
  const currentActor = scopedUser('WAREHOUSE');
  const warehouseId = hexId(1), fromLoc = hexId(2), toLoc = hexId(3), lotId = hexId(4);
  const document = {
    _id: 'M-1',
    header: { taskKind: 'RELOCATE', warehouseId },
    items: [{ _id: 'line-1', qtyBase: '8', lotId, details: { fromLocationId: fromLoc, toLocationId: toLoc } }],
  };
  t.mock.method(TransferOrder, 'findById', value => {
    assert.equal(value, document._id);
    return query(document);
  });
  read(t, StockTransaction, 'find', []);
  read(t, Warehouse, 'find', [{ _id: warehouseId, code: 'N', name: 'North' }]);
  read(t, WarehouseLocation, 'find', [{ _id: toLoc, warehouseId, code: 'B2' }, { _id: fromLoc, warehouseId, code: 'A1' }]);
  read(t, ProductBatch, 'find', [{ _id: lotId, manufacturerLot: 'LOT-7' }]);
  const result = await getLocationMovement(currentActor, document._id);
  assert.equal(result.id, document._id);
  assert.deepEqual(
    result.items.map(line => [line._id, line.fromLocation.code, line.toLocation.code, line.lot.manufacturerLot, line.qtyBase]),
    [['line-1', 'A1', 'B2', 'LOT-7', '8']],
  );
});

test('UTC-HD-013 | UC-66Boundary | Create move for one piece then zero pieces | Validation accepts one and rejects zero', () => {
  const line = {
    sourceBalanceId: hexId(4),
    sourceBalanceVersion: 1,
    toLocationId: hexId(7),
    enteredUnit: 'Viên',
    enteredQty: '1',
  };
  const input = {
    idempotencyKey: 'move',
    warehouseId: hexId(1),
    reason: 'Restock',
    lines: [line],
  };
  assert.equal(createMove.safeParse(input).success, true);
  assert.equal(
    createMove.safeParse({ ...input, lines: [{ ...line, enteredQty: '0' }] }).success,
    false,
  );
});

test('UTC-HD-019 | UC-64Abnormal | Actor lacks the read permission | Service rejects the list with 403', async () => {
  await assert.rejects(
    listLocationMovements(scopedUser('ADMIN'), {}),
    rejectedWith(403),
  );
});

test('UTC-HD-039 | UC-64Boundary | No matching documents | List and summary counts are zero', async t => {
  mockTransaction(t);
  read(t, TransferOrder, 'aggregate', [
    { summary: [], total: [], items: [], warehouses: [] },
  ]);
  const result = await listLocationMovements(scopedUser('WAREHOUSE'), {
    page: 1,
    limit: 20,
  });
  assert.equal(result.total, 0);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.summary, {
    total: 0,
    incomplete: 0,
    completed: 0,
    cancelled: 0,
  });
});

test('UTC-HD-041 | UC-65Abnormal | Transfer order belongs to another task type | Relocation detail returns 404', async t => {
  mockTransaction(t);
  read(t, TransferOrder, 'findById', {
    header: { warehouseId: hexId(1), taskKind: 'PUTAWAY' },
  });
  await assert.rejects(
    getLocationMovement(scopedUser('WAREHOUSE'), hexId(7)),
    rejectedWith(404),
  );
});

for (const [caseId, kind, pending] of [
  ['UTC-HD-043', 'Normal', 0],
  ['UTC-HD-044', 'Boundary', 1],
  ['UTC-HD-045', 'Abnormal', 2],
]) {
  test(`${caseId} | UC-66${kind} | Request 4 of 5 pieces with ${pending} already planned | ${pending === 2 ? 'Excess demand rejected without saving a movement' : 'Version 1 OPEN relocation saved for four pieces'}`, async t => {
    const currentWarehouse = { _id: hexId(1), name: 'Warehouse', isActive: true };
    const location = {
      _id: hexId(2),
      warehouseId: hexId(1),
      code: 'A1',
      isActive: true,
      isPickable: true,
    };
    const point = { _id: hexId(3), type: 'LOCATION', locationId: hexId(2) };
    const balanceRow = {
      _id: hexId(4),
      holdingPointId: hexId(3),
      quantityBase: '100.125',
      ownerType: 'STORE',
      qualityStatus: 'GOOD',
      version: 2,
      batch: {
        _id: hexId(5),
        manufacturerLot: 'LOT',
        identificationStatus: 'VERIFIED',
      },
      product: {
        _id: hexId(6),
        name: 'Tile',
        sku: 'SKU',
        baseUnit: 'Viên',
        isActive: true,
        lengthMm: 600,
        widthMm: 600,
        heightMm: 10,
      },
    };
    const currentProduct = { ...balanceRow.product, wholeBaseUnits: true };

    const currentActor = { ...scopedUser('WAREHOUSE'), _id: hexId(10) };
    mockCommand(t, currentActor);
    mockDocumentNumbers(t, { ...currentWarehouse, code: 'W1' }, [TransferOrder]);
    const saved = captureSaves(t, TransferOrder);
    captureSaves(t, StockReservation);
    read(t, User, 'updateMany', { matchedCount: 1 });
    read(t, Product, 'findOne', currentProduct);
    read(t, Conversion, 'findOne', null);
    const currentBatch = { ...balanceRow.batch, productId: currentProduct._id, piecesPerCarton: 1 };
    const target = {
      ...location,
      _id: hexId(7),
      locationType: 'STORAGE',
      usableLengthMm: 1200,
      usableWidthMm: 1000,
      rack: { heightMm: 800 },
    };
    const stock = {
      ...balanceRow,
      batchId: currentBatch._id,
      holdingPointId: point._id,
      quantityBase: '5',
      packagingPortions: [
        { _id: hexId(11), quantityBase: '4', packagingState: 'LOOSE' },
        { _id: hexId(12), quantityBase: '1', packagingState: 'LOOSE' },
      ],
    };
    read(t, InventoryBalance, 'findById', stock);
    read(t, InventoryBalance, 'find', []);
    read(t, StockHoldingPoint, 'find', []);
    read(t, StockHoldingPoint, 'findById', point);
    read(t, ProductBatch, 'findById', currentBatch);
    read(t, ProductBatch, 'find', [currentBatch]);
    read(t, ProductBatch, 'findOne', currentBatch);
    read(t, ProductBatch, 'updateOne', { matchedCount: 1 });
    read(t, Product, 'findById', currentProduct);
    read(t, Product, 'find', [currentProduct]);
    read(t, WarehouseLocation, 'findById', location);
    read(t, WarehouseLocation, 'findOne', target);
    read(
      t,
      TransferOrder,
      'find',
      pending
        ? [
            {
              _id: hexId(15),
              items: [
                {
                  _id: hexId(16),
                  qtyBase: String(pending),
                  details: { sourceBalanceId: balanceRow._id },
                },
              ],
            },
          ]
        : [],
    );
    read(t, StockTransaction, 'find', []);
    read(t, StockReservation, 'find', []);
    read(t, DefectReport, 'find', []);
    read(t, WarehouseLocation, 'find', [location, target]);
    read(t, Warehouse, 'findOneAndUpdate', currentWarehouse);
    read(t, WarehouseLocation, 'findOneAndUpdate', target);
    read(t, Warehouse, 'exists', currentWarehouse);
    read(t, StocktakeLocationLock, 'exists', null);
    const result = createLocationMovement(currentActor, {
      warehouseId: hexId(1),
      idempotencyKey: 'r1-move',
      reason: 'Refill',
      lines: [
        {
          sourceBalanceId: balanceRow._id,
          sourceBalanceVersion: balanceRow.version,
          toLocationId: target._id,
          enteredQty: '4',
          enteredUnit: 'Viên',
        },
      ],
    });
    if (pending === 2) {
      await assert.rejects(result, /Tồn nguồn đã được lập lệnh khác/);
      assert.equal(saved.length, 0);
    } else {
      const receipt = await result;
      assert.equal(receipt.workflowStatus, 'OPEN');
      assert.equal(receipt.version, 1);
      assert.equal(saved.length, 1);
      assert.equal(String(saved[0].items[0].qtyBase), '4');
      assert.equal(saved[0].header.taskKind, 'RELOCATE');
    }
  });
}

const testWarehouse = { ...warehouse, code: 'KHO1', weightEnforcement: 'MONITOR' };
const batch = { ...lot, manufacturerLot: 'LOT-01' };
const orderId = 'LCV-KHO1-261215-000001';

function storageBin(code) {
  return {
    _id: id(), code, warehouseId: testWarehouse._id, locationType: 'STORAGE', isActive: true,
    usableLengthMm: 1200, usableWidthMm: 1000, rack: { heightMm: 800 },
  };
}

const from = storageBin('A01');
const to = storageBin('B01');
const sourcePoint = { _id: id(), type: 'LOCATION', locationId: from._id };
const targetPoint = { _id: id(), type: 'LOCATION', locationId: to._id };

function balance(user, point, version, quantities) {
  return new InventoryBalance({
    holdingPointId: point._id, batchId: batch._id, version, ownerType: 'STORE',
    qualityStatus: 'GOOD', quantityBase: String(quantities.reduce((sum, n) => sum + n, 0)),
    packagingPortions: quantities.map(n => ({
      _id: id(), createdBy: user._id, packagingState: 'LOOSE', quantityBase: String(n),
      volumeUpperBoundMm3: String(n * product.lengthMm * product.widthMm * product.heightMm),
    })),
  });
}

function openOrder(user, source) {
  return new TransferOrder({
    _id: orderId, documentNo: orderId, version: 1, workflowStatus: 'OPEN', createdBy: user._id,
    header: {
      taskKind: 'RELOCATE', warehouseId: testWarehouse._id, assignedTo: user._id, reason: 'Free space in A01',
    },
    items: [baseLine('4', {
      lineKind: 'WAREHOUSE_TASK', lotId: batch._id, packagingSnapshot,
      details: {
        sourceBalanceId: source._id, sourceBalanceVersion: source.version,
        fromLocationId: from._id, toLocationId: to._id, qualityCode: 'GOOD',
        ownerType: 'STORE', packagingState: 'LOOSE',
      },
    })],
  });
}

function planLine(source, qty) {
  return {
    sourceBalanceId: String(source._id), sourceBalanceVersion: source.version,
    toLocationId: String(to._id), enteredUnit: 'Viên', enteredQty: qty, packagingState: 'LOOSE',
  };
}

function readById(t, Model, rows) {
  t.mock.method(Model, 'findById', key => query(rows.find(row => String(row._id) === String(key))));
}

// Mock only persistence. The service checks permissions, versions, bin fit and quantities.
function mockRelocation(t, user, source, order, { target, destination = to, previous = [] } = {}) {
  const audits = mockCommand(t, user);
  if (order) {
    read(t, Warehouse, 'findById', testWarehouse);
    readById(t, TransferOrder, [order]);
  } else {
    mockDocumentNumbers(t, testWarehouse, [TransferOrder]);
    read(t, User, 'updateMany', { matchedCount: 1 });
  }
  read(t, Warehouse, 'find', [testWarehouse]);
  read(t, Warehouse, 'exists', { _id: testWarehouse._id });
  read(t, Warehouse, 'findOneAndUpdate', testWarehouse);
  const bins = [from, destination];
  read(t, WarehouseLocation, 'find', bins);
  readById(t, WarehouseLocation, bins);
  t.mock.method(WarehouseLocation, 'findOneAndUpdate', ({ _id }) =>
    query(bins.find(bin => String(bin._id) === String(_id))));
  t.mock.method(WarehouseLocation, 'findOne', filter => {
    assert.equal(String(filter._id), String(destination._id));
    return query(destination);
  });
  read(t, StocktakeLocationLock, 'exists', null);
  read(t, StockHoldingPoint, 'find', [sourcePoint, targetPoint]);
  readById(t, StockHoldingPoint, [sourcePoint, targetPoint]);
  read(t, ProductBatch, 'find', [batch]);
  read(t, ProductBatch, 'findOne', batch);
  readById(t, ProductBatch, [batch]);
  read(t, ProductBatch, 'updateOne', { matchedCount: 1 });
  read(t, Product, 'find', [product]);
  read(t, Product, 'findOne', product);
  readById(t, Product, [product]);
  read(t, Conversion, 'findOne', { productBatchId: batch._id, uomId: 'Hộp', basePerUnit: '6' });
  for (const Model of [StockReservation, TransferOrder, DefectReport]) read(t, Model, 'find', []);

  const balances = [source, target].filter(Boolean);
  if (!target) read(t, InventoryBalance, 'find', []);
  readById(t, InventoryBalance, balances);
  const writes = t.mock.method(InventoryBalance, 'updateOne', async (filter, update) => {
    const row = balances.find(b => String(b._id) === String(filter._id));
    assert.equal(filter.version, row.version);
    assert.equal(update.$inc.version, 1);
    row.version += update.$inc.version;
    return { matchedCount: 1 };
  });
  const postings = captureSaves(t, StockTransaction);
  // Earlier queries must not see a posting saved later in the same command.
  t.mock.method(StockTransaction, 'find', ({ sourceId }) =>
    query([...previous, ...postings].filter(row => row.sourceId === sourceId)));
  const creates = captureSaves(t, TransferOrder);
  const holds = captureSaves(t, StockReservation);
  const edits = captureVersionWrites(t, TransferOrder);
  return { writes, postings, creates, edits, audits, holds };
}

function savedChange(edits, version = 1) {
  assert.equal(edits.mock.callCount(), 1);
  const [filter, update] = edits.mock.calls[0].arguments;
  assert.deepEqual(filter, { _id: orderId, version });
  return update.$set;
}

function assertNoStockChange({ writes, postings }) {
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(postings.length, 0);
}

function assertNoOrderOrStockChange(calls) {
  assert.equal(calls.creates.length, 0);
  assert.equal(calls.edits.mock.callCount(), 0);
  assertNoStockChange(calls);
}

function assertPlan(order, qty) {
  assert.equal(order.items.length, 1);
  const [line] = order.items;
  assert.equal(String(line.qtyBase), qty);
  assert.equal(String(line.lotId), String(batch._id));
  assert.equal(String(line.details.fromLocationId), String(from._id));
  assert.equal(String(line.details.toLocationId), String(to._id));
}

test('UTC-HD-LM-064 | UC-64 | listLocationMovements', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const order = openOrder(user, balance(user, sourcePoint, 3, [4, 6]));
  const params = { warehouseId: String(testWarehouse._id), q: 'LOT-01', status: 'OPEN', page: 1, limit: 20 };
  mockTransaction(t);
  read(t, Product, 'find', []);
  read(t, Warehouse, 'find', [testWarehouse]);
  t.mock.method(ProductBatch, 'find', ({ manufacturerLot }) => {
    assert.ok(manufacturerLot.test(batch.manufacturerLot));
    return query([batch]);
  });
  t.mock.method(TransferOrder, 'aggregate', async pipeline => {
    const scope = pipeline[0].$match;
    const filters = pipeline[1].$facet.items[0].$match;
    assert.equal(scope['header.taskKind'], 'RELOCATE');
    assert.deepEqual(scope['header.warehouseId'].$in, [testWarehouse._id]);
    assert.equal(String(filters['header.warehouseId']), String(testWarehouse._id));
    assert.equal(filters.workflowStatus, 'OPEN');
    assert.ok(filters.$or.some(field => field['items.lotId']?.$in.includes(batch._id)));
    return [{
      items: [order.toObject()], total: [{ value: 1 }],
      summary: [{ _id: 'OPEN', count: 1 }], warehouses: [testWarehouse],
    }];
  });

  const result = await listLocationMovements(user, params);
  assert.equal(result.total, 1);
  assert.equal(result.page, 1);
  assert.equal(result.limit, 20);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, orderId);
  assert.equal(result.items[0].workflowStatus, 'OPEN');
  assert.equal(result.items[0].warehouse.code, 'KHO1');
});

test('UTC-HD-LM-065 | UC-65 | getLocationMovement', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const target = balance(user, targetPoint, 2, [2, 4]);
  const order = openOrder(user, balance(user, sourcePoint, 3, [4, 6])).toObject();
  // The report uses an existing TO number for lookup. New orders use the LCV prefix.
  const existingId = 'TO-KHO1-261215-000001';
  Object.assign(order, { _id: existingId, documentNo: existingId, workflowStatus: 'CONFIRMED', version: 2 });
  mockTransaction(t);
  readById(t, TransferOrder, [order]);
  read(t, Warehouse, 'find', [testWarehouse]);
  read(t, WarehouseLocation, 'find', [from, to]);
  read(t, ProductBatch, 'find', [batch]);
  read(t, User, 'find', [{ _id: user._id, fullName: 'Staff 1' }]);
  read(t, InventoryBalance, 'find', [target]);
  read(t, StockHoldingPoint, 'find', [targetPoint]);
  t.mock.method(StockTransaction, 'find', filter => {
    assert.deepEqual(filter, { sourceType: 'transfer_orders', sourceId: existingId });
    return query([{
      _id: id(), performedBy: user._id, operation: 'RELOCATE',
      movements: [{ sourceLineId: order.items[0]._id, toBalanceId: target._id, quantityBase: '4' }],
    }]);
  });

  const result = await getLocationMovement(user, existingId);
  assert.equal(result.id, existingId);
  assert.equal(result.workflowStatus, 'CONFIRMED');
  assert.equal(result.items[0].lot.manufacturerLot, 'LOT-01');
  assert.equal(result.items[0].fromLocation.code, 'A01');
  assert.equal(result.items[0].toLocation.code, 'B01');
  assert.equal(result.transactions.length, 1);
  const [posting] = result.transactions;
  assert.equal(posting.performedByName, 'Staff 1');
  assert.equal(posting.movements.length, 1);
  assert.equal(posting.movements[0].sourceLineId, String(order.items[0]._id));
  assert.equal(posting.movements[0].quantityBase, '4');
  assert.equal(posting.movements[0].toLocation.code, 'B01');
});

test('UTC-HD-LM-066 | UC-66 | createLocationMovement', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-15T05:00:00Z') });
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const calls = mockRelocation(t, user, source);
  const input = {
    warehouseId: String(testWarehouse._id), reason: 'Free space in A01',
    lines: [planLine(source, '4')], idempotencyKey: 'ut-66',
  };

  const result = await createLocationMovement(user, input);
  assert.equal(result.id, orderId);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(result.version, 1);
  assert.equal(calls.creates.length, 1);
  const [created] = calls.creates;
  assert.equal(created.header.taskKind, 'RELOCATE');
  assert.equal(String(created.createdBy), String(user._id));
  assert.equal(String(created.header.assignedTo), String(user._id));
  assert.equal(String(created.header.warehouseId), String(testWarehouse._id));
  assert.equal(created.header.reason, input.reason);
  assert.equal(created.items[0].details.sourceBalanceVersion, 3);
  assertPlan(created, '4');
  assert.equal(created.destinationReservations.length, 1);
  const [space] = created.destinationReservations;
  assert.equal(String(space.receiptLineId), String(created.items[0]._id));
  assert.equal(String(space.locationId), String(to._id));
  assert.equal(String(space.reservedQty), '4');
  assert.equal(space.status, 'ACTIVE');
  assert.ok(space.expiresAt > new Date());
  assert.equal(calls.holds.length, 1);
  const [hold] = calls.holds;
  assert.equal(String(hold.balanceId), String(source._id));
  assert.equal(String(hold.reservedQty), '4');
  assert.equal(hold.demandRef.documentId, orderId);
  assert.equal(hold.executionRef.documentType, 'transfer_orders');
  assert.equal(String(hold.executionRef.itemId), String(created.items[0]._id));
  assertNoStockChange(calls);
});

test('UTC-HD-LM-067 | UC-67 | editLocationMovement', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const order = openOrder(user, source);
  const calls = mockRelocation(t, user, source, order);
  const input = {
    expectedVersion: 1, reason: 'Move six tiles',
    lines: [planLine(source, '6')], idempotencyKey: 'ut-67',
  };

  const result = await editLocationMovement(user, orderId, input);
  assert.equal(result.id, orderId);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(result.version, 2);
  const updated = savedChange(calls.edits);
  assert.equal(updated.header.reason, input.reason);
  assertPlan(updated, '6');
  assert.equal(String(calls.holds[0].reservedQty), '6');
  assertNoStockChange(calls);
});

test('UTC-HD-LM-068 | UC-68 | cancelLocationMovement', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const order = openOrder(user, source);
  const calls = mockRelocation(t, user, source, order);
  const input = { expectedVersion: 1, reason: 'Space is no longer needed', idempotencyKey: 'ut-68' };

  const result = await cancelLocationMovement(user, orderId, input);
  assert.equal(result.id, orderId);
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.equal(result.version, 2);
  const cancelled = savedChange(calls.edits);
  assert.equal(cancelled.cancelReason, input.reason);
  assert.equal(String(cancelled.cancelledBy), String(user._id));
  assert.ok(cancelled.cancelledAt instanceof Date);
  assertNoStockChange(calls);
});

function mockBalanceLookups(t, source, target) {
  t.mock.method(StockHoldingPoint, 'findOne', filter => {
    assert.equal(filter.type, 'LOCATION');
    assert.equal(String(filter.locationId), String(to._id));
    return query(targetPoint);
  });
  t.mock.method(InventoryBalance, 'findOne', filter => {
    assert.equal(String(filter.holdingPointId), String(targetPoint._id));
    assert.equal(String(filter.batchId), String(batch._id));
    assert.equal(filter.qualityStatus, 'GOOD');
    assert.equal(filter.ownerType, 'STORE');
    return query(target);
  });
  t.mock.method(InventoryBalance, 'find', filter => query(
    filter._id ? [{ _id: source._id, version: source.version }] : [source, target],
  ));
}

test('UTC-HD-LM-069 | UC-69 | confirmLocationMovement', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const target = balance(user, targetPoint, 1, [2]);
  const order = openOrder(user, source);
  const calls = mockRelocation(t, user, source, order, { target });
  mockBalanceLookups(t, source, target);
  const lineId = String(order.items[0]._id);
  const input = {
    expectedVersion: 1, idempotencyKey: 'ut-69',
    lines: [{ lineId, actualQtyBase: '4', toLocationId: String(to._id) }],
  };

  const result = await confirmLocationMovement(user, orderId, input);
  assert.equal(result.id, orderId);
  assert.equal(result.workflowStatus, 'CONFIRMED');
  assert.equal(result.version, 2);
  const saved = savedChange(calls.edits);
  assert.equal(String(saved.header.confirmedBy), String(user._id));
  assert.ok(saved.header.confirmedAt instanceof Date);
  assert.equal(saved.items[0].details.sourceBalanceVersion, 4);
  assert.equal(calls.writes.mock.callCount(), 2);
  for (const row of [source, target]) {
    const write = calls.writes.mock.calls.find(call => String(call.arguments[0]._id) === String(row._id));
    assert.equal(String(write.arguments[1].$set.quantityBase), '6');
    assert.equal(String(row.batchId), String(batch._id));
    assert.equal(row.qualityStatus, 'GOOD');
    assert.equal(row.ownerType, 'STORE');
  }
  assert.equal(Number(source.quantityBase) + Number(target.quantityBase), 12);
  assert.equal(calls.postings.length, 1);
  const [posting] = calls.postings;
  assert.equal(posting.operation, 'RELOCATE');
  assert.equal(posting.sourceId, orderId);
  assert.equal(String(posting.performedBy), String(user._id));
  assert.equal(String(saved.stockTransactionId), String(posting._id));
  assert.equal(posting.movements.length, 1);
  const [move] = posting.movements;
  assert.equal(String(move.sourceLineId), lineId);
  assert.equal(String(move.fromBalanceId), String(source._id));
  assert.equal(String(move.toBalanceId), String(target._id));
  assert.equal(String(move.quantityBase), '4');
  assert.deepEqual([move.fromBefore, move.fromAfter].map(String), ['10', '6']);
  assert.deepEqual([move.toBefore, move.toAfter].map(String), ['2', '6']);
});

// UC-68 and UC-69 start from the last tile of a four-tile order.
// The first posting is input data, separate from writes made by the function under test.
function lastTile(t, user) {
  const source = balance(user, sourcePoint, 4, [1, 6]);
  const target = balance(user, targetPoint, 2, [2, 3]);
  const order = openOrder(user, source);
  order.workflowStatus = 'PARTIAL';
  order.version = 2;
  const lineId = String(order.items[0]._id);
  const firstTrip = {
    _id: id(), sourceId: orderId, sourceType: 'transfer_orders', operation: 'RELOCATE',
    performedBy: user._id,
    movements: [{
      sourceLineId: lineId, fromBalanceId: source._id, toBalanceId: target._id, quantityBase: '3',
    }],
  };
  order.stockTransactionId = firstTrip._id;
  const calls = mockRelocation(t, user, source, order, { target, previous: [firstTrip] });
  return { source, target, lineId, firstTrip, calls };
}

test('UTC-HD-LM-064-A | UC-64 | listLocationMovements | Abnormal: unassigned warehouse', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const params = { warehouseId: String(id()), page: 1, limit: 20 };
  mockTransaction(t);
  const aggregate = t.mock.method(TransferOrder, 'aggregate', async () => {
    assert.fail('An out-of-scope request must stop before listing orders');
  });

  await assert.rejects(listLocationMovements(user, params), {
    statusCode: 403, code: ERROR_CODES.WAREHOUSE_SCOPE,
  });
  assert.equal(aggregate.mock.callCount(), 0);
});

test('UTC-HD-LM-065-A | UC-65 | getLocationMovement | Abnormal: missing order', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const missingId = 'LCV-KHO1-261215-999999';
  mockTransaction(t);
  const lookup = read(t, TransferOrder, 'findById', null);
  const history = read(t, StockTransaction, 'find', []);

  await assert.rejects(getLocationMovement(user, missingId), {
    statusCode: 404, code: ERROR_CODES.NOT_FOUND,
  });
  assert.equal(lookup.mock.calls[0].arguments[0], missingId);
  assert.equal(history.mock.callCount(), 0);
});

test('UTC-HD-LM-066-A | UC-66 | createLocationMovement | Abnormal: bin is 1 mm too narrow', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  // A 600 x 600 x 10 mm tile cannot fit in any orientation despite spare volume.
  const destination = { ...to, usableLengthMm: 600, usableWidthMm: 599, rack: { heightMm: 100 } };
  const calls = mockRelocation(t, user, source, null, { destination });
  const input = {
    warehouseId: String(testWarehouse._id), reason: 'Free space in A01',
    lines: [planLine(source, '4')], idempotencyKey: 'ut-66-a',
  };

  await assert.rejects(createLocationMovement(user, input), {
    statusCode: 400, code: 'DIMENSION_MISMATCH',
    details: { locationId: String(to._id), locationCode: 'B01', productId: String(product._id) },
  });
  assertNoOrderOrStockChange(calls);
});

test('UTC-HD-LM-067-A | UC-67 | editLocationMovement | Abnormal: stale version', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const order = openOrder(user, source);
  order.version = 2;
  const calls = mockRelocation(t, user, source, order);
  const input = {
    expectedVersion: 1, reason: 'Move six tiles',
    lines: [planLine(source, '6')], idempotencyKey: 'ut-67-a',
  };

  await assert.rejects(editLocationMovement(user, orderId, input), {
    statusCode: 409, code: ERROR_CODES.VERSION_CONFLICT, details: { currentVersion: 2 },
  });
  assertPlan(order, '4');
  assertNoOrderOrStockChange(calls);
});

test('UTC-HD-LM-068-A | UC-68 | cancelLocationMovement | Abnormal: different creator', async t => {
  const creator = actor('WAREHOUSE', [testWarehouse._id]);
  const colleague = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(creator, sourcePoint, 3, [4, 6]);
  const order = openOrder(creator, source);
  const calls = mockRelocation(t, colleague, source, order);
  const input = { expectedVersion: 1, reason: 'No longer needed', idempotencyKey: 'ut-68-a' };

  await assert.rejects(cancelLocationMovement(colleague, orderId, input), {
    statusCode: 403, code: ERROR_CODES.FORBIDDEN, message: /Chỉ người lập được hủy lệnh/,
  });
  assert.equal(order.workflowStatus, 'OPEN');
  assertNoOrderOrStockChange(calls);
});

test('UTC-HD-LM-069-A | UC-69 | confirmLocationMovement | Abnormal: more than the remainder', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const { source, target, lineId, calls } = lastTile(t, user);
  const input = {
    expectedVersion: 2, idempotencyKey: 'ut-69-a',
    lines: [{ lineId, actualQtyBase: '2', toLocationId: String(to._id) }],
  };

  await assert.rejects(confirmLocationMovement(user, orderId, input), {
    statusCode: 400, code: ERROR_CODES.VALIDATION, message: /vượt phần còn lại/,
  });
  assertNoOrderOrStockChange(calls);
  assert.deepEqual([source.quantityBase, target.quantityBase].map(String), ['7', '5']);
});

test('UTC-HD-LM-064-B | UC-64 | listLocationMovements | Boundary: first page, maximum page size', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const { query: params } = listSchema.parse({
    query: { warehouseId: String(testWarehouse._id), page: '1', limit: '100' },
  });
  mockTransaction(t);
  t.mock.method(TransferOrder, 'aggregate', async pipeline => {
    const items = pipeline[1].$facet.items;
    assert.ok(items.some(stage => stage.$skip === 0));
    assert.ok(items.some(stage => stage.$limit === 100));
    return [{ items: [], total: [], summary: [], warehouses: [] }];
  });

  const result = await listLocationMovements(user, params);
  assert.equal(result.page, 1);
  assert.equal(result.limit, 100);
  assert.equal(result.total, 0);
  assert.deepEqual(result.items, []);
  assert.equal(result.summary.total, 0);
});

test('UTC-HD-LM-065-B | UC-65 | getLocationMovement | Boundary: zero trips', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const order = openOrder(user, balance(user, sourcePoint, 3, [4, 6])).toObject();
  mockTransaction(t);
  readById(t, TransferOrder, [order]);
  read(t, Warehouse, 'find', [testWarehouse]);
  read(t, WarehouseLocation, 'find', [from, to]);
  read(t, ProductBatch, 'find', [batch]);
  const history = read(t, StockTransaction, 'find', []);

  const result = await getLocationMovement(user, orderId);
  assert.equal(result.id, orderId);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].qtyBase, '4');
  assert.equal(result.items[0].fromLocation.code, 'A01');
  assert.equal(result.items[0].toLocation.code, 'B01');
  assert.deepEqual(history.mock.calls[0].arguments[0], { sourceType: 'transfer_orders', sourceId: orderId });
  assert.deepEqual(result.transactions, []);
});

test('UTC-HD-LM-066-B | UC-66 | createLocationMovement | Boundary: exact fit and full available stock', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const destination = { ...to, usableLengthMm: 600, usableWidthMm: 600, rack: { heightMm: 100 } };
  const calls = mockRelocation(t, user, source, null, { destination });
  const input = {
    warehouseId: String(testWarehouse._id), reason: 'Clear A01',
    lines: [planLine(source, '10')], idempotencyKey: 'ut-66-b',
  };

  const result = await createLocationMovement(user, input);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(result.version, 1);
  assert.equal(calls.creates.length, 1);
  assertPlan(calls.creates[0], '10');
  assert.equal(String(source.quantityBase), '10');
  assertNoStockChange(calls);
});

test('UTC-HD-LM-067-B | UC-67 | editLocationMovement | Boundary: minimum quantity', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const source = balance(user, sourcePoint, 3, [4, 6]);
  const order = openOrder(user, source);
  const originalLineId = String(order.items[0]._id);
  const calls = mockRelocation(t, user, source, order);
  const input = {
    expectedVersion: 1, reason: 'Move one tile',
    lines: [planLine(source, '1')], idempotencyKey: 'ut-67-b',
  };

  const result = await editLocationMovement(user, orderId, input);
  assert.equal(result.workflowStatus, 'OPEN');
  assert.equal(result.version, 2);
  const updated = savedChange(calls.edits);
  assertPlan(updated, '1');
  assert.equal(String(updated.items[0]._id), originalLineId);
  assertNoStockChange(calls);
});

test('UTC-HD-LM-068-B | UC-68 | cancelLocationMovement | Boundary: cancel the last tile', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const { source, target, firstTrip, calls } = lastTile(t, user);
  const input = { expectedVersion: 2, reason: 'Keep one tile in A01', idempotencyKey: 'ut-68-b' };

  const result = await cancelLocationMovement(user, orderId, input);
  assert.equal(result.workflowStatus, 'CANCELLED');
  assert.equal(result.version, 3);
  const cancelled = savedChange(calls.edits, 2);
  assert.equal(cancelled.cancelReason, input.reason);
  assert.equal(String(cancelled.stockTransactionId), String(firstTrip._id));
  const snapshot = calls.audits[0].changes.find(change => change.field === 'snapshot');
  assert.equal(snapshot.before.status, 'PARTIAL');
  assert.equal(snapshot.after.lines[0].movedQtyBase, '3');
  assertNoStockChange(calls);
  assert.deepEqual([source.quantityBase, target.quantityBase].map(String), ['7', '5']);
});

test('UTC-HD-LM-069-B | UC-69 | confirmLocationMovement | Boundary: exactly the remaining tile', async t => {
  const user = actor('WAREHOUSE', [testWarehouse._id]);
  const { source, target, lineId, calls } = lastTile(t, user);
  mockBalanceLookups(t, source, target);
  const input = {
    expectedVersion: 2, idempotencyKey: 'ut-69-b',
    lines: [{ lineId, actualQtyBase: '1', toLocationId: String(to._id) }],
  };

  const result = await confirmLocationMovement(user, orderId, input);
  assert.equal(result.workflowStatus, 'CONFIRMED');
  assert.equal(result.version, 3);
  const confirmed = savedChange(calls.edits, 2);
  assert.equal(String(confirmed.header.confirmedBy), String(user._id));
  assert.equal(calls.postings.length, 1);
  const [posting] = calls.postings;
  assert.equal(String(confirmed.stockTransactionId), String(posting._id));
  assert.equal(posting.movements.length, 1);
  const [move] = posting.movements;
  assert.equal(String(move.sourceLineId), lineId);
  assert.equal(String(move.quantityBase), '1');
  assert.deepEqual([move.fromBefore, move.fromAfter].map(String), ['7', '6']);
  assert.deepEqual([move.toBefore, move.toAfter].map(String), ['5', '6']);
  assert.equal(calls.writes.mock.callCount(), 2);
  const snapshot = calls.audits[0].changes.find(change => change.field === 'snapshot');
  assert.equal(snapshot.before.lines[0].movedQtyBase, '3');
  assert.equal(snapshot.after.lines[0].movedQtyBase, '4');
});
