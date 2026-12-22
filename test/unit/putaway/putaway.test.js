// Report 5.1 — Put-away (BF03), HieuDT. UC-70 to UC-74.
// Run from the backend root: node --test test/unit/putaway/putaway.test.js
import assert from "node:assert/strict";
import test from "node:test";
import {
  GoodsReceipt,
  InternalTransferRequirement,
  InventoryBalance,
  OperationRecord,
  Product,
  ProductBatch,
  PurchaseReceipt,
  StockHoldingPoint,
  StockReservation,
  StocktakeLocationLock,
  StockTransaction,
  TransferOrder,
  Warehouse,
  WarehouseLocation,
} from "../../../src/models/runtime.js";
import {
  confirmTask,
  createRequirement,
  getPutawayTask,
  listPutaways,
} from "../../../src/modules/putaway/putaway.service.js";
import {
  releaseDestinationReservation,
  reserveDestinations,
} from "../../../src/modules/putaway/destination-reservations.js";
import { splitPortions } from "../../../src/shared/utils/stock.js";
import { putawayListQuery, taskConfirmBody } from "../../../src/modules/putaway/putaway.validation.js";
import { ERROR_CODES } from "../../../src/shared/utils/ApiError.js";
import {
  captureSaves,
  captureVersionWrites,
  mockCommand,
  mockDocumentNumbers,
  mockTransaction,
  query,
  read,
} from "../../helpers/unit-persistence.js";
import {
  actor,
  baseLine,
  id,
  product,
  supplier,
  warehouse,
} from "../../helpers/unit-purchasing.js";
import { lot, packagingSnapshot, staging } from "../../helpers/unit-stock.js";

const receiptId = "PNM-KTEST-261215-000001";
const requirementId = "YCNB-KTEST-261215-000001";
const taskId = "LCV-KTEST-261215-000001";
const bin = {
  _id: id(),
  warehouseId: warehouse._id,
  code: "B01",
  locationType: "STORAGE",
  isActive: true,
  usableLengthMm: 600,
  usableWidthMm: 600,
  rack: { heightMm: 60 },
};
const stagePoint = { _id: id(), type: "LOCATION", locationId: staging._id };
const binPoint = { _id: id(), type: "LOCATION", locationId: bin._id };

test("customer putaway distinguishes four loose pieces from a sealed carton", () => {
  const body = taskConfirmBody.parse({ idempotencyKey: "partial", expectedVersion: 1,
    destinations: [{ receiptLineId: String(id()), locationId: String(id()), qtyBase: "4", cartonQtyBase: "0" }] });
  const stock = [
    { packagingState: "SEALED", quantityBase: "4", sealedPackCount: 1, packagingSnapshot: { baseUnitsPerPackage: "4" } },
    { packagingState: "LOOSE", quantityBase: "4" },
  ];
  const result = splitPortions(stock, "4", id(), body.destinations[0]);
  assert.equal(result.taken[0].packagingState, "LOOSE");
  assert.equal(result.kept[0].packagingState, "SEALED");
  const full = splitPortions(stock, "8", id(), { cartonQtyBase: "4" });
  assert.deepEqual(full.taken.map(row => row.packagingState), ["SEALED", "LOOSE"]);
  assert.equal(full.kept.length, 0);
  const carton = splitPortions([...stock].reverse(), "4", id(), { cartonQtyBase: "4" });
  assert.equal(carton.taken[0].packagingState, "SEALED");
  assert.equal(carton.kept[0].packagingState, "LOOSE");
  assert.throws(() => splitPortions(stock, "4", id(), { cartonQtyBase: "8" }));
  assert.throws(() => splitPortions(stock, "4", id(), { cartonQtyBase: "2" }));
});

function purchaseReceipt(user) {
  return new PurchaseReceipt({
    _id: receiptId,
    documentNo: receiptId,
    createdBy: user._id,
    workflowStatus: "POSTED",
    version: 2,
    stockTransactionId: id(),
    header: {
      warehouseId: warehouse._id,
      purchaseOrderId: "ĐMH-KTEST-261215-000001",
      supplierId: supplier._id,
    },
    items: [
      baseLine("6", {
        lotId: lot._id,
        packagingSnapshot,
        purchaseOrderItemId: id(),
        destinationLocationId: staging._id,
      }),
    ],
  });
}

function openPutaway(creator) {
  const receipt = purchaseReceipt(creator);
  const common = {
    createdBy: creator._id,
    workflowStatus: "OPEN",
    version: 1,
    items: [],
  };
  const header = { taskKind: "PUTAWAY", warehouseId: warehouse._id };
  const requirement = new InternalTransferRequirement({
    ...common,
    _id: requirementId,
    documentNo: requirementId,
    header: {
      ...header,
      sourceDocumentId: receiptId,
      sourceType: "goods_receipts",
    },
  });
  const task = new TransferOrder({
    ...common,
    _id: taskId,
    documentNo: taskId,
    header: { ...header, requirementId },
  });
  return { task, requirement, receipt };
}

function destination(receipt, qtyBase) {
  return {
    receiptLineId: String(receipt.items[0]._id),
    locationId: String(bin._id),
    qtyBase,
  };
}

function holdSpace({ task, receipt }, reserved, consumed = "0") {
  task.version += 1;
  task.destinationReservations ??= [];
  task.destinationReservations.push({
    _id: id(),
    locationId: bin._id,
    receiptLineId: receipt.items[0]._id,
    productId: product._id,
    batchId: lot._id,
    status: "ACTIVE",
    reservedQty: reserved,
    consumedQty: consumed,
    createdBy: task.createdBy,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 30 * 60_000),
  });
  return task.destinationReservations.at(-1);
}

// Prior trips are case inputs. Only a posted movement counts towards progress.
function priorTrip({ task, requirement, receipt }, qty) {
  const item = baseLine(qty, {
    lineKind: "WAREHOUSE_TASK",
    lotId: lot._id,
    packagingSnapshot,
    sources: [
      {
        documentId: receiptId,
        subjectCollection: "goods_receipts",
        relationCode: "SOURCE",
        itemId: receipt.items[0]._id,
        linkedQty: qty,
      },
    ],
    details: {
      fromLocationId: staging._id,
      toLocationId: bin._id,
      qualityCode: "GOOD",
    },
  });
  task.items.push(item);
  requirement.items.push({ ...item, _id: id() });
  task.workflowStatus = "PARTIAL";
  task.version = 2;
  requirement.version = 2;
  task.stockTransactionId = id();
  return {
    _id: task.stockTransactionId,
    sourceType: "transfer_orders",
    sourceId: taskId,
    movements: [
      { sourceLineId: item._id, toBalanceId: id(), quantityBase: qty },
    ],
  };
}

function byId(t, Model, ...rows) {
  return t.mock.method(Model, "findById", (key) =>
    query(rows.find((row) => String(row._id) === String(key)) ?? null),
  );
}

function mockTask(
  t,
  { task, requirement, receipt },
  postings = [],
  history = [],
) {
  byId(t, TransferOrder, task);
  byId(t, InternalTransferRequirement, requirement);
  byId(t, GoodsReceipt, receipt);
  t.mock.method(StockTransaction, "find", (filter) =>
    query(
      [...history, ...postings].filter(
        (row) =>
          row.sourceId === filter.sourceId &&
          row.sourceType === filter.sourceType,
      ),
    ),
  );
}

function mockDetails(t, docs, postings, staged) {
  mockTransaction(t);
  mockTask(t, docs, postings);
  byId(t, Warehouse, warehouse);
  read(t, WarehouseLocation, "find", [staging, bin]);
  read(t, ProductBatch, "find", [lot]);
  read(t, Product, "find", [product]);
  // Remaining putaway is capped at the free stock left on the receipt line's staging balance.
  const source = stock({ _id: docs.task.createdBy }, stagePoint, staged);
  t.mock.method(InventoryBalance, "find", filter => {
    assert.deepEqual(filter._id.$in.map(String), [String(source._id)]);
    return query([source]);
  });
  byId(t, StockTransaction, {
    _id: docs.receipt.stockTransactionId,
    movements: [{ sourceLineId: docs.receipt.items[0]._id, toBalanceId: source._id }],
  });
  for (const Model of [TransferOrder, StockReservation])
    read(t, Model, "find", []);
}

function mockCreation(t, user, receipt, existing) {
  mockCommand(t, user);
  mockDocumentNumbers(t, warehouse, [
    InternalTransferRequirement,
    TransferOrder,
  ]);
  byId(t, GoodsReceipt, receipt);
  read(t, StockTransaction, "exists", null);
  t.mock.method(InternalTransferRequirement, "findOne", (filter) => {
    assert.equal(filter["header.sourceDocumentId"], receipt._id);
    return query(existing?.requirement ?? null);
  });
  t.mock.method(TransferOrder, "findOne", (filter) => {
    assert.equal(filter["header.requirementId"], existing.requirement._id);
    return query(existing.task);
  });
  return {
    receiptEdits: captureVersionWrites(t, PurchaseReceipt),
    requirements: captureSaves(t, InternalTransferRequirement),
    tasks: captureSaves(t, TransferOrder),
    postings: captureSaves(t, StockTransaction),
  };
}

function stock(user, point, portions) {
  return new InventoryBalance({
    holdingPointId: point._id,
    batchId: lot._id,
    qualityStatus: "GOOD",
    ownerType: "STORE",
    version: 1,
    quantityBase: String(portions.reduce((sum, n) => sum + n, 0)),
    packagingPortions: portions.map((n) => ({
      _id: id(),
      createdBy: user._id,
      packagingState: "LOOSE",
      quantityBase: String(n),
      volumeUpperBoundMm3: String(
        n * product.lengthMm * product.widthMm * product.heightMm,
      ),
    })),
  });
}

// Only the database/session boundary is replaced. The real services calculate space,
// check locks and versions, post the stock change and build the command receipt.
function mockStorage(
  t,
  user,
  docs,
  { occupied = [], staged = [1, 5], history = [] } = {},
) {
  mockCommand(t, user);
  const postings = captureSaves(t, StockTransaction);
  // No other receipt shares this staging balance.
  read(t, StockTransaction, "distinct", []);
  mockTask(t, docs, postings, history);
  const source = stock(user, stagePoint, staged);
  const target = stock(user, binPoint, occupied);
  const bins = [staging, bin];
  const points = [stagePoint, binPoint];
  const balances = [source, target];
  byId(t, Warehouse, warehouse);
  byId(t, WarehouseLocation, ...bins);
  byId(t, StockHoldingPoint, ...points);
  byId(t, InventoryBalance, ...balances);
  byId(t, Product, product);
  byId(t, ProductBatch, lot);
  byId(t, StockTransaction, {
    _id: docs.receipt.stockTransactionId,
    movements: [
      { sourceLineId: docs.receipt.items[0]._id, toBalanceId: source._id },
    ],
  });
  read(t, Warehouse, "find", [warehouse]);
  read(t, Warehouse, "exists", { _id: warehouse._id });
  read(t, Warehouse, "findOneAndUpdate", warehouse);
  read(t, StocktakeLocationLock, "exists", null);
  read(t, Product, "find", [product]);
  read(t, ProductBatch, "find", [lot]);
  for (const Model of [TransferOrder, StockReservation])
    read(t, Model, "find", []);
  const matches = (ids, value) =>
    ids.some((key) => String(key) === String(value));
  t.mock.method(WarehouseLocation, "find", (f) =>
    query(bins.filter((b) => matches(f._id.$in, b._id))),
  );
  t.mock.method(WarehouseLocation, "findOneAndUpdate", (f) =>
    query(bins.find((b) => String(b._id) === String(f._id))),
  );
  t.mock.method(WarehouseLocation, "findOne", (f) => {
    assert.equal(String(f._id), String(bin._id));
    return query(bin);
  });
  t.mock.method(StockHoldingPoint, "find", (f) =>
    query(points.filter((p) => matches(f.locationId.$in, p.locationId))),
  );
  t.mock.method(StockHoldingPoint, "findOne", (f) => {
    assert.equal(String(f.locationId), String(bin._id));
    return query(binPoint);
  });
  t.mock.method(InventoryBalance, "findOne", (f) => {
    assert.equal(String(f.holdingPointId), String(binPoint._id));
    assert.equal(String(f.batchId), String(lot._id));
    assert.equal(f.qualityStatus, "GOOD");
    return query(target);
  });
  t.mock.method(InventoryBalance, "find", (f) =>
    query(
      f._id ? balances.filter(b => matches(f._id.$in, b._id)) : balances.filter(
        (b) =>
          matches(f.holdingPointId.$in, b.holdingPointId) &&
          Number(b.quantityBase) > 0,
      ),
    ),
  );
  const writes = t.mock.method(InventoryBalance, "updateOne", async () => ({
    matchedCount: 1,
  }));
  t.mock.method(OperationRecord, "findById", () =>
    query({ stockTransactionId: postings.at(-1)?._id }),
  );
  return {
    source,
    target,
    writes,
    postings,
    taskEdits: captureVersionWrites(t, TransferOrder),
    requirementEdits: captureVersionWrites(t, InternalTransferRequirement),
  };
}

function saved(edit, key, version) {
  assert.equal(edit.mock.callCount(), 1);
  const [filter, update] = edit.mock.calls[0].arguments;
  assert.deepEqual(filter, { _id: key, version });
  assert.equal(update.$set.version, version + 1);
  return update.$set;
}

function assertStockUnchanged(calls) {
  assert.equal(calls.writes.mock.callCount(), 0);
  assert.equal(calls.postings.length, 0);
}

function assertPlaced(calls, qty, remaining) {
  assert.equal(calls.postings.length, 1);
  const [posting] = calls.postings;
  assert.equal(posting.operation, "PURCHASE_PUTAWAY");
  assert.equal(posting.sourceId, taskId);
  assert.equal(posting.movements.length, 1);
  const [move] = posting.movements;
  assert.equal(String(move.fromBalanceId), String(calls.source._id));
  assert.equal(String(move.toBalanceId), String(calls.target._id));
  assert.equal(String(move.quantityBase), qty);
  assert.equal(calls.writes.mock.callCount(), 2);
  for (const [row, amount] of [
    [calls.source, remaining],
    [calls.target, qty],
  ]) {
    const write = calls.writes.mock.calls.find(
      (c) => String(c.arguments[0]._id) === String(row._id),
    );
    assert.equal(String(write.arguments[1].$set.quantityBase), amount);
  }
}

test("UTC-HD-PA-070 | UC-70 | listPutaways | Normal: open receipt tasks", async (t) => {
  const user = actor();
  const { receipt, task, requirement } = openPutaway(user);
  const returnId = "PNKT-KTEST-261215-000001";
  const returnRequirementId = "YCNB-KTEST-261215-000002";
  const returnTaskId = "LCV-KTEST-261215-000002";
  const returnReceipt = {
    _id: returnId,
    documentNo: returnId,
    documentKind: "CUSTOMER_RETURN",
    workflowStatus: "POSTED",
    header: { warehouseId: warehouse._id },
  };
  const returnRequirement = {
    _id: returnRequirementId,
    documentNo: returnRequirementId,
    header: { sourceDocumentId: returnId },
  };
  const returnTask = {
    _id: returnTaskId,
    documentNo: returnTaskId,
    workflowStatus: "OPEN",
    header: {
      taskKind: "PUTAWAY",
      warehouseId: warehouse._id,
      requirementId: returnRequirementId,
    },
  };
  const params = { status: "OPEN", page: 1, limit: 20 };
  mockTransaction(t);
  const find = read(t, TransferOrder, "find", [task, returnTask]);
  const count = read(t, TransferOrder, "countDocuments", 2);
  read(t, InternalTransferRequirement, "find", [
    returnRequirement,
    requirement,
  ]);
  read(t, GoodsReceipt, "find", [returnReceipt, receipt]);
  read(t, Warehouse, "find", [warehouse]);

  const result = await listPutaways(user, params);
  const filter = find.mock.calls[0].arguments[0];
  assert.equal(filter["header.taskKind"], "PUTAWAY");
  assert.equal(filter.workflowStatus, "OPEN");
  assert.deepEqual(filter["header.warehouseId"].$in, [warehouse._id]);
  assert.deepEqual(count.mock.calls[0].arguments[0], filter);
  assert.equal(result.total, 2);
  assert.deepEqual(result.items, [
    {
      id: taskId,
      documentNo: taskId,
      status: "OPEN",
      warehouse: warehouse.name,
      requirementNo: requirementId,
      receiptNo: receiptId,
      sourceKind: "PURCHASE",
    },
    {
      id: returnTaskId,
      documentNo: returnTaskId,
      status: "OPEN",
      warehouse: warehouse.name,
      requirementNo: returnRequirementId,
      receiptNo: returnId,
      sourceKind: "CUSTOMER_RETURN",
    },
  ]);
});

test("UTC-HD-PA-071 | UC-71 | getPutawayTask | Normal: placements and active hold", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  const trip = priorTrip(docs, "4");
  holdSpace(docs, "6", "4");
  mockDetails(t, docs, [trip], [2]);

  const result = await getPutawayTask(user, taskId);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.receiptId, receiptId);
  assert.equal(result.lines.length, 1);
  const [line] = result.lines;
  assert.equal(line.fromLocationLabel, staging.code);
  assert.equal(line.requestedQtyBase, "6");
  assert.equal(line.confirmedQtyBase, "4");
  assert.equal(line.remainingQtyBase, "2");
  assert.deepEqual(line.placements, [
    { locationId: String(bin._id), locationLabel: "B01", qtyBase: "4" },
  ]);
  const [hold] = result.destinationReservations;
  assert.equal(hold.status, "ACTIVE");
  assert.equal(hold.reservedQtyBase, "6");
  assert.equal(hold.consumedQtyBase, "4");
});

test("UTC-HD-PA-072 | UC-72 | createRequirement | Normal: posted purchase receipt", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-15T05:00:00Z"),
  });
  const user = actor();
  const receipt = purchaseReceipt(actor());
  const calls = mockCreation(t, user, receipt);
  const input = { expectedVersion: 2, idempotencyKey: "pa-72" };

  const result = await createRequirement(user, receiptId, input);
  assert.equal(result.id, taskId);
  assert.equal(result.workflowStatus, "OPEN");
  assert.equal(result.version, 1);
  assert.equal(calls.requirements.length, 1);
  assert.equal(calls.tasks.length, 1);
  const [requirement] = calls.requirements;
  const [task] = calls.tasks;
  assert.equal(requirement.header.sourceDocumentId, receiptId);
  assert.equal(task.header.requirementId, requirement._id);
  assert.equal(task.header.taskKind, "PUTAWAY");
  assert.equal(String(task.createdBy), String(user._id));
  assert.equal(task.header.assignedTo, undefined);
  assert.equal(task.items.length, 0);
  assert.equal(calls.postings.length, 0);
  assert.equal(result.resultRefs[0].documentId, requirement._id);
});

for (const action of ["reserve", "release", "confirm"]) {
  test(`Owner cannot ${action} customer return putaway`, async (t) => {
    const user = actor("OWNER");
    const docs = openPutaway(actor());
    docs.receipt = { ...docs.receipt.toObject(), documentKind: "CUSTOMER_RETURN" };
    const hold = holdSpace(docs, "6");
    mockStorage(t, user, docs);
    const input = { expectedVersion: 2, idempotencyKey: "return-" + action };
    const command = action === "release"
      ? releaseDestinationReservation(user, taskId, hold._id, { ...input, reasonCode: "PLAN_CHANGED" })
      : action === "reserve"
        ? reserveDestinations(user, taskId, { ...input, destinations: [] })
        : confirmTask(user, taskId, { ...input, destinations: [destination(docs.receipt, "6")] });
    await assert.rejects(command, { statusCode: 403 });
  });
}

test("UTC-HD-PA-073 | UC-73 | confirmTask | Normal: store all six tiles", async (t) => {
  const user = actor();
  const docs = openPutaway(actor());
  holdSpace(docs, "6");
  const calls = mockStorage(t, user, docs);
  const input = {
    expectedVersion: 2,
    idempotencyKey: "pa-73",
    destinations: [destination(docs.receipt, "6")],
  };

  const result = await confirmTask(user, taskId, input);
  assert.equal(result.workflowStatus, "CONFIRMED");
  assert.equal(result.version, 3);
  const task = saved(calls.taskEdits, taskId, 2);
  assert.equal(String(task.header.confirmedBy), String(user._id));
  assert.equal(task.destinationReservations[0].status, "CONSUMED");
  assert.equal(String(task.destinationReservations[0].consumedQty), "6");
  assert.equal(
    saved(calls.requirementEdits, requirementId, 1).workflowStatus,
    "COMPLETED",
  );
  assertPlaced(calls, "6", "0");
  assert.equal(result.putaway.confirmedQtyBase, "6");
  assert.equal(result.putaway.remainingQtyBase, "0");
});

test("UTC-HD-PA-074 | UC-74 | reserveDestinations | Normal: hold room for four tiles", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  const calls = mockStorage(t, user, docs);
  const input = {
    expectedVersion: 1,
    idempotencyKey: "pa-74",
    destinations: [destination(docs.receipt, "4")],
  };

  const result = await reserveDestinations(user, taskId, input);
  assert.equal(result.workflowStatus, "OPEN");
  assert.equal(result.version, 2);
  const task = saved(calls.taskEdits, taskId, 1);
  assert.equal(task.destinationReservations.length, 1);
  const [hold] = task.destinationReservations;
  assert.equal(hold.status, "ACTIVE");
  assert.equal(String(hold.locationId), String(bin._id));
  assert.equal(String(hold.receiptLineId), String(docs.receipt.items[0]._id));
  assert.equal(String(hold.reservedQty), "4");
  assert.equal(String(hold.consumedQty), "0");
  assert.ok(hold.expiresAt > hold.createdAt);
  assertStockUnchanged(calls);
});

test("UTC-HD-PA-070-A | UC-70 | listPutaways | Abnormal: sales account", async (t) => {
  const user = actor("SALES");
  const params = { status: "OPEN", page: 1, limit: 20 };
  mockTransaction(t);
  const find = read(t, TransferOrder, "find", []);
  const count = read(t, TransferOrder, "countDocuments", 0);

  await assert.rejects(listPutaways(user, params), {
    statusCode: 403,
    code: ERROR_CODES.FORBIDDEN,
  });
  assert.equal(find.mock.callCount(), 0);
  assert.equal(count.mock.callCount(), 0);
});

test("UTC-HD-PA-071-A | UC-71 | getPutawayTask | Abnormal: warehouse outside scope", async (t) => {
  const user = actor("WAREHOUSE", [id()]);
  const { task } = openPutaway(actor());
  mockTransaction(t);
  byId(t, TransferOrder, task);
  const requirement = read(t, InternalTransferRequirement, "findById", null);
  const receipt = read(t, GoodsReceipt, "findById", null);

  await assert.rejects(getPutawayTask(user, taskId), {
    statusCode: 403,
    code: ERROR_CODES.WAREHOUSE_SCOPE,
  });
  assert.equal(requirement.mock.callCount(), 0);
  assert.equal(receipt.mock.callCount(), 0);
});

test("UTC-HD-PA-072-A | UC-72 | createRequirement | Abnormal: receipt not posted", async (t) => {
  const user = actor();
  const receipt = purchaseReceipt(user);
  receipt.workflowStatus = "DRAFT";
  receipt.stockTransactionId = undefined;
  receipt.version = 1;
  const calls = mockCreation(t, user, receipt);
  const input = { expectedVersion: 1, idempotencyKey: "pa-72-a" };

  await assert.rejects(createRequirement(user, receiptId, input), {
    statusCode: 400,
    code: ERROR_CODES.VALIDATION,
    message: /chưa đủ điều kiện lập phiếu cất/,
  });
  assert.equal(calls.receiptEdits.mock.callCount(), 0);
  assert.equal(calls.requirements.length, 0);
  assert.equal(calls.tasks.length, 0);
  assert.equal(calls.postings.length, 0);
});

test("UTC-HD-PA-073-A | UC-73 | confirmTask | Abnormal: more than the remaining stock", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  const trip = priorTrip(docs, "4");
  const calls = mockStorage(t, user, docs, {
    occupied: [4],
    staged: [2],
    history: [trip],
  });
  const input = {
    expectedVersion: 2,
    idempotencyKey: "pa-73-a",
    destinations: [destination(docs.receipt, "3")],
  };

  await assert.rejects(confirmTask(user, taskId, input), {
    statusCode: 400,
    code: ERROR_CODES.VALIDATION,
    message: /vượt lượng còn chờ cất 2/,
  });
  assert.equal(calls.taskEdits.mock.callCount(), 0);
  assert.equal(calls.requirementEdits.mock.callCount(), 0);
  assert.equal(docs.task.workflowStatus, "PARTIAL");
  assertStockUnchanged(calls);
});

test("UTC-HD-PA-074-A | UC-74 | reserveDestinations | Abnormal: occupied space exceeds capacity", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  // A 600 x 600 x 60 mm bin fits six 600 x 600 x 10 mm tiles. One is already there.
  const calls = mockStorage(t, user, docs, { occupied: [1] });
  const input = {
    expectedVersion: 1,
    idempotencyKey: "pa-74-a",
    destinations: [destination(docs.receipt, "6")],
  };

  await assert.rejects(reserveDestinations(user, taskId, input), {
    statusCode: 400,
    code: "DESTINATION_SPACE_INSUFFICIENT",
    details: {
      locationId: String(bin._id),
      locationCode: "B01",
      capacityVolumeMm3: "21600000",
      occupiedVolumeMm3: "3600000",
      reservedVolumeMm3: "0",
      requestedVolumeMm3: "21600000",
      projectedVolumeMm3: "25200000",
    },
  });
  assert.equal(calls.taskEdits.mock.callCount(), 0);
  assert.equal(docs.task.destinationReservations?.length ?? 0, 0);
  assertStockUnchanged(calls);
});

test("UTC-HD-PA-070-B | UC-70 | listPutaways | Boundary: largest page size, all statuses, unmatched order code", async (t) => {
  const user = actor();
  const code = "LCV-KTEST-261215-000099";
  const params = putawayListQuery.parse({
    page: "1",
    limit: "100",
    status: "ALL",
    q: code,
  });
  mockTransaction(t);
  const cursor = query([]);
  const skip = t.mock.method(cursor, "skip");
  const limit = t.mock.method(cursor, "limit");
  const find = t.mock.method(TransferOrder, "find", () => cursor);
  read(t, TransferOrder, "countDocuments", 0);
  read(t, Product, "distinct", []);
  read(t, GoodsReceipt, "distinct", []);
  const requirements = read(t, InternalTransferRequirement, "distinct", []);
  for (const Model of [InternalTransferRequirement, Warehouse, GoodsReceipt])
    read(t, Model, "find", []);

  const result = await listPutaways(user, params);
  const filter = find.mock.calls[0].arguments[0];
  assert.equal("workflowStatus" in filter, false);
  assert.equal(filter["header.taskKind"], "PUTAWAY");
  assert.equal(filter.$or[1].documentNo.$regex, code);
  assert.equal(requirements.mock.calls[0].arguments[1].$or[1].documentNo.$regex, code);
  assert.equal(skip.mock.calls[0].arguments[0], 0);
  assert.equal(limit.mock.calls[0].arguments[0], 100);
  assert.deepEqual(result, { items: [], total: 0 });
});

test("UTC-HD-PA-071-B | UC-71 | getPutawayTask | Boundary: no placement yet", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  mockDetails(t, docs, [], [6]);

  const result = await getPutawayTask(user, taskId);
  assert.equal(result.status, "OPEN");
  assert.equal(result.lines.length, 1);
  const [line] = result.lines;
  assert.equal(line.requestedQtyBase, "6");
  assert.equal(line.confirmedQtyBase, "0");
  assert.equal(line.remainingQtyBase, "6");
  assert.equal(line.toLocationId, null);
  assert.deepEqual(line.placements, []);
  assert.deepEqual(result.destinationReservations, []);
});

test("UTC-HD-PA-072-B | UC-72 | createRequirement | Boundary: one task already exists", async (t) => {
  const user = actor();
  const docs = openPutaway(actor());
  docs.receipt.version = 3;
  const calls = mockCreation(t, user, docs.receipt, docs);
  const input = { expectedVersion: 3, idempotencyKey: "pa-72-b" };

  const result = await createRequirement(user, receiptId, input);
  assert.equal(result.id, docs.task._id);
  assert.equal(result.version, docs.task.version);
  assert.equal(result.workflowStatus, "OPEN");
  assert.equal(calls.receiptEdits.mock.callCount(), 0);
  assert.equal(calls.requirements.length, 0);
  assert.equal(calls.tasks.length, 0);
  assert.equal(calls.postings.length, 0);
});

test("UTC-HD-PA-073-B | UC-73 | confirmTask | Boundary: one loose tile", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  const calls = mockStorage(t, user, docs, { staged: [1, 5] });
  const input = {
    expectedVersion: 1,
    idempotencyKey: "pa-73-b",
    destinations: [destination(docs.receipt, "1")],
  };

  const result = await confirmTask(user, taskId, input);
  assert.equal(result.workflowStatus, "PARTIAL");
  assert.equal(result.version, 2);
  const task = saved(calls.taskEdits, taskId, 1);
  assert.equal(task.workflowStatus, "PARTIAL");
  assert.equal(task.header.confirmedBy, undefined);
  assert.equal(
    saved(calls.requirementEdits, requirementId, 1).workflowStatus,
    "OPEN",
  );
  assertPlaced(calls, "1", "5");
  assert.equal(result.putaway.requestedQtyBase, "6");
  assert.equal(result.putaway.confirmedQtyBase, "1");
  assert.equal(result.putaway.remainingQtyBase, "5");
});

test("UTC-HD-PA-074-B | UC-74 | releaseDestinationReservation | Boundary: one held tile left", async (t) => {
  const user = actor();
  const docs = openPutaway(user);
  const trip = priorTrip(docs, "5");
  const hold = holdSpace(docs, "6", "5");
  const calls = mockStorage(t, user, docs, {
    occupied: [5],
    staged: [1],
    history: [trip],
  });
  const input = {
    expectedVersion: 3,
    reasonCode: "PLAN_CHANGED",
    idempotencyKey: "pa-74-b",
  };

  const result = await releaseDestinationReservation(
    user,
    taskId,
    String(hold._id),
    input,
  );
  assert.equal(result.workflowStatus, "PARTIAL");
  assert.equal(result.version, 4);
  const [released] = saved(calls.taskEdits, taskId, 3).destinationReservations;
  assert.equal(String(released._id), String(hold._id));
  assert.equal(released.status, "RELEASED");
  assert.equal(released.closeReason, "RELEASED_BY_USER");
  assert.equal(released.releaseReasonCode, "PLAN_CHANGED");
  assert.equal(String(released.releasedBy), String(user._id));
  assert.equal(String(released.consumedQty), "5");
  assert.equal(String(released.reservedQty), "6");
  assertStockUnchanged(calls);
});
