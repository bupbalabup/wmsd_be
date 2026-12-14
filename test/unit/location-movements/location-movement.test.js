import test, { mock } from "node:test";
import assert from "node:assert/strict";
import * as m from "../../../src/models/runtime.js";
import { createBody as createMove } from "../../../src/modules/location-movements/location-movement.validation.js";
import {
createLocationMovement,
getLocationMovement,
listLocationMovements,
} from "../../../src/modules/location-movements/location-movement.service.js";
import { id, user, rejectedWith, query, read, commandActor, documentStorage, productUnit } from "../../helpers/warehouse-unit.js";

test("UTC-HD-050 | UC-68 Normal | listLocationMovements | One open relocation in the assigned warehouse | Returns the scoped relocation with its warehouse and open count", async () => {
  const actor = user("WAREHOUSE");
  const warehouse = { _id: id(1), code: "N", name: "North" };
  const move = { _id: "M-1", documentNo: "M-1", workflowStatus: "OPEN", header: { warehouseId: warehouse._id, taskKind: "RELOCATE" } };
  mock.method(m.TransferOrder, "aggregate", async ([{ $match }]) => {
    assert.deepEqual($match, { "header.taskKind": "RELOCATE", "header.warehouseId": { $in: actor.warehouseIds } });
    return [{ items: [move], total: [{ value: 1 }], summary: [{ _id: "OPEN", count: 1 }], warehouses: [warehouse] }];
  });
  read(m.Warehouse, "find", [warehouse]);
  const result = await listLocationMovements(actor, { page: 1, limit: 10 });
  assert.equal(result.total, 1);
  assert.equal(result.summary.incomplete, 1);
  assert.deepEqual(result.items.map(row => [row.id, row.workflowStatus, row.warehouse.name]), [["M-1", "OPEN", "North"]]);
});

test("UTC-HD-051 | UC-69 Normal | getLocationMovement | Relocation of 8 pieces from A1 to B2 for lot LOT-7 | Returns the source, destination, lot and line quantity", async () => {
  const actor = user("WAREHOUSE");
  const warehouseId = id(1), from = id(2), to = id(3), lot = id(4);
  const document = { _id: "M-1", header: { taskKind: "RELOCATE", warehouseId }, items: [
    { _id: "line-1", qtyBase: "8", lotId: lot, details: { fromLocationId: from, toLocationId: to } },
  ] };
  mock.method(m.TransferOrder, "findById", value => {
    assert.equal(value, document._id);
    return query(document);
  });
  read(m.StockTransaction, "find", []);
  read(m.Warehouse, "find", [{ _id: warehouseId, code: "N", name: "North" }]);
  read(m.WarehouseLocation, "find", [{ _id: to, warehouseId, code: "B2" }, { _id: from, warehouseId, code: "A1" }]);
  read(m.ProductBatch, "find", [{ _id: lot, manufacturerLot: "LOT-7" }]);
  const result = await getLocationMovement(actor, document._id);
  assert.equal(result.id, document._id);
  assert.deepEqual(result.items.map(line => [line._id, line.fromLocation.code, line.toLocation.code, line.lot.manufacturerLot, line.qtyBase]),
    [["line-1", "A1", "B2", "LOT-7", "8"]]);
});

test("UTC-HD-013 | UC-70 Boundary | Create move for one piece then zero pieces | Validation accepts one and rejects zero", () => {
  const line = {
    sourceBalanceId: id(4),
    sourceBalanceVersion: 1,
    toLocationId: id(7),
    enteredUnit: "Viên",
    enteredQty: "1",
  };
  const input = {
    idempotencyKey: "move",
    warehouseId: id(1),
    reason: "Restock",
    lines: [line],
  };
  assert.equal(createMove.safeParse(input).success, true);
  assert.equal(
    createMove.safeParse({ ...input, lines: [{ ...line, enteredQty: "0" }] })
      .success,
    false,
  );
});

test(`UTC-HD-019 | UC-68 Abnormal | Actor lacks the read permission | Service rejects the list with 403`, async () => {
  await assert.rejects(
    listLocationMovements(user("ADMIN"), {}),
    rejectedWith(403),
  );
});

test(`UTC-HD-039 | UC-68 Boundary | No matching documents | List and summary counts are zero`, async () => {
  read(m.TransferOrder, "aggregate", [
    { summary: [], total: [], items: [], warehouses: [] },
  ]);
  const result = await listLocationMovements(user("WAREHOUSE"), {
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

test("UTC-HD-041 | UC-69 Abnormal | Transfer order belongs to another task type | Relocation detail returns 404", async () => {
  read(m.TransferOrder, "findById", {
    header: { warehouseId: id(1), taskKind: "PUTAWAY" },
  });
  await assert.rejects(
    getLocationMovement(user("WAREHOUSE"), id(7)),
    rejectedWith(404),
  );
});

for (const [caseId, kind, pending] of [
  ["UTC-HD-043", "Normal", 0],
  ["UTC-HD-044", "Boundary", 1],
  ["UTC-HD-045", "Abnormal", 2],
]) {
  test(`${caseId} | UC-70 ${kind} | Request 4 of 5 pieces with ${pending} already planned | ${pending === 2 ? "Excess demand rejected without saving a movement" : "Version 1 OPEN relocation saved for four pieces"}`, async () => {
    const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
    const location = {
      _id: id(2),
      warehouseId: id(1),
      code: "A1",
      isActive: true,
      isPickable: true,
    };
    const point = { _id: id(3), type: "LOCATION", locationId: id(2) };
    const balance = {
      _id: id(4),
      holdingPointId: id(3),
      quantityBase: "100.125",
      ownerType: "STORE",
      qualityStatus: "GOOD",
      version: 2,
      batch: {
        _id: id(5),
        manufacturerLot: "LOT",
        identificationStatus: "VERIFIED",
      },
      product: {
        _id: id(6),
        name: "Tile",
        sku: "SKU",
        baseUnit: "Viên",
        isActive: true,
      },
    };
    const product = { ...balance.product, wholeBaseUnits: true };

    const actor = commandActor("stock_relocation:create"),
      saved = documentStorage(m.TransferOrder, warehouse);
    read(m.User, "updateMany", { matchedCount: 1 });
    productUnit(product);
    read(m.Conversion, "findOne", null);
    const batch = { ...balance.batch, productId: product._id, piecesPerCarton: 1 };
    const target = { ...location, _id: id(7), locationType: "STORAGE" };
    const stock = {
      ...balance,
      batchId: batch._id,
      holdingPointId: point._id,
      quantityBase: "5",
      packagingPortions: [
        { _id: id(11), quantityBase: "4", packagingState: "LOOSE" },
        { _id: id(12), quantityBase: "1", packagingState: "LOOSE" },
      ],
    };
    read(m.InventoryBalance, "findById", stock);
    read(m.StockHoldingPoint, "findById", point);
    read(m.ProductBatch, "findById", batch);
    read(m.ProductBatch, "find", [batch]);
    read(m.ProductBatch, "findOne", batch);
    read(m.ProductBatch, "updateOne", { matchedCount: 1 });
    read(m.Product, "findById", product);
    read(m.Product, "find", [product]);
    read(m.WarehouseLocation, "findById", location);
    read(m.WarehouseLocation, "findOne", target);
    read(
      m.TransferOrder,
      "find",
      pending
        ? [
            {
              _id: id(15),
              items: [
                {
                  _id: id(16),
                  qtyBase: String(pending),
                  details: { sourceBalanceId: balance._id },
                },
              ],
            },
          ]
        : [],
    );
    read(m.StockTransaction, "find", []);
    read(m.StockReservation, "find", []);
    read(m.DefectReport, "find", []);
    read(m.WarehouseLocation, "find", [location, target]);
    read(m.Warehouse, "findOneAndUpdate", warehouse);
    read(m.WarehouseLocation, "findOneAndUpdate", target);
    read(m.Warehouse, "exists", warehouse);
    read(m.StocktakeLocationLock, "exists", null);
    const result = createLocationMovement(actor, {
      warehouseId: id(1),
      idempotencyKey: "r1-move",
      reason: "Refill",
      lines: [
        {
          sourceBalanceId: balance._id,
          sourceBalanceVersion: balance.version,
          toLocationId: target._id,
          enteredQty: "4",
          enteredUnit: "Viên",
        },
      ],
    });
    if (pending === 2) {
      await assert.rejects(result, /Tồn nguồn đã được lập lệnh khác/);
      assert.equal(saved.length, 0);
    } else {
      const receipt = await result;
      assert.equal(receipt.workflowStatus, "OPEN");
      assert.equal(receipt.version, 1);
      assert.equal(saved.length, 1);
      assert.equal(String(saved[0].items[0].qtyBase), "4");
      assert.equal(saved[0].header.taskKind, "RELOCATE");
    }
  });
}
