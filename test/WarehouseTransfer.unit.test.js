import test, { mock } from "node:test";
import assert from "node:assert/strict";
import * as m from "../src/models/runtime.js";
import { createRequestBody } from "../src/modules/transfers/transfer.validation.js";
import { createRequest, getTransfer, listTransfers, putawayParts } from "../src/modules/transfers/transfer.service.js";
import { id, user, rejectedWith, query, read, commandActor, documentStorage, productUnit } from "./helpers/unit-mocks.js";

test("UTC-HD-052 | UC-79 Normal | listTransfers | One transfer from North to South visible to the receiving warehouse | Returns the transfer with both warehouse labels and its pending count", async () => {
  const actor = user("WAREHOUSE", ["stock_transfer:read"]);
  const north = { _id: id(2), code: "N", name: "North" }, south = { _id: id(1), code: "S", name: "South" };
  const transfer = { _id: "T-1", workflowStatus: "PENDING_APPROVAL", header: { sourceWarehouseId: north._id, destinationWarehouseId: south._id } };
  mock.method(m.WarehouseTransferRequest, "aggregate", async ([{ $match }]) => {
    assert.deepEqual($match, { $or: [
      { "header.sourceWarehouseId": { $in: actor.warehouseIds } }, { "header.destinationWarehouseId": { $in: actor.warehouseIds } },
    ] });
    return [{ items: [transfer], total: [{ value: 1 }], summary: [{ _id: "PENDING_APPROVAL", count: 1 }], warehouses: [south, north] }];
  });
  read(m.Warehouse, "find", [south, north]);
  const result = await listTransfers(actor, { page: 1, limit: 10 });
  assert.equal(result.total, 1);
  assert.equal(result.summary.incomplete, 1);
  assert.deepEqual(result.items.map(row => [row.id, row.workflowStatus, row.sourceWarehouse.name, row.destinationWarehouse.name]),
    [["T-1", "PENDING_APPROVAL", "North", "South"]]);
});

test("UTC-HD-053 | UC-80 Normal | getTransfer | Completed transfer with 8 pieces allocated to source bin A1 | Returns the request line, source allocation and both warehouses", async () => {
  const actor = user("WAREHOUSE", ["stock_transfer:read"]);
  const north = { _id: id(1), code: "N", name: "North" }, south = { _id: id(2), code: "S", name: "South" };
  const transfer = { _id: "T-1", workflowStatus: "COMPLETED", header: { sourceWarehouseId: north._id, destinationWarehouseId: south._id },
    items: [{ _id: "line-1", qtyBase: "8", sourceLocations: [{ locationId: id(3), locationCode: "A1", qtyBase: "8" }] }] };
  mock.method(m.WarehouseTransferRequest, "findOne", filter => {
    assert.deepEqual(filter.$and, [{ $or: [
      { "header.sourceWarehouseId": { $in: actor.warehouseIds } }, { "header.destinationWarehouseId": { $in: actor.warehouseIds } },
    ] }, { _id: transfer._id }]);
    return query(transfer);
  });
  read(m.Warehouse, "find", [south, north]);
  for (const model of [m.TransferDispatch, m.TransferReceipt, m.InternalTransferRequirement, m.ApprovalHistory,
    m.StockDiscrepancy, m.StockHoldingPoint, m.TransferOrder, m.InventoryBalance]) read(model, "find", []);
  const result = await getTransfer(actor, transfer._id);
  assert.deepEqual([result.id, result.sourceWarehouse.name, result.destinationWarehouse.name], ["T-1", "North", "South"]);
  assert.deepEqual(result.items.map(line => [line._id, line.qtyBase, line.sourceLocations]), [
    ["line-1", "8", [{ locationId: id(3), locationCode: "A1", qtyBase: "8" }]],
  ]);
});

test("UC-81 Abnormal | Create request from W1 to W2 then W1 to W1 | Validation accepts distinct warehouses and rejects identical warehouses", () => {
  const input = {
    idempotencyKey: "transfer",
    sourceWarehouseId: id(1),
    destinationWarehouseId: id(2),
    reason: "Restock",
    lines: [{ productId: id(6), enteredUnit: "PIECE", enteredQty: "3" }],
  };
  assert.equal(createRequestBody.safeParse(input).success, true);
  assert.equal(
    createRequestBody.safeParse({ ...input, destinationWarehouseId: id(1) })
      .success,
    false,
  );
});

test(`UC-79 Abnormal | Actor lacks the read permission | Service rejects the list with 403`, async () => {
  await assert.rejects(
    listTransfers(user("WAREHOUSE", []), {}),
    rejectedWith(403),
  );
});

test(`UC-79 Boundary | No matching documents | List and summary counts are zero`, async () => {
  read(m.WarehouseTransferRequest, "aggregate", [
    { summary: [], total: [], items: [], warehouses: [] },
  ]);
  const result = await listTransfers(user("WAREHOUSE", ["stock_transfer:read"]), {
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

test("UC-80 Abnormal | No transfer matches the scoped detail query | Detail returns 404", async () => {
  read(m.WarehouseTransferRequest, "findOne", null);
  await assert.rejects(
    getTransfer(user("WAREHOUSE", ["stock_transfer:read"]), id(7)),
    rejectedWith(404),
  );
});

for (const [kind, active] of [
  ["Normal", 2],
  ["Boundary", 1],
]) {
  test(`UC-81 ${kind} | ${active} of the two requested warehouses are active | ${active === 2 ? "New transfer is pending approval with 3 pieces" : "Transfer is refused before any request is saved"}`, async () => {
    const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
    const product = { _id: id(6), name: "Tile", sku: "SKU", baseUnit: "PIECE", isActive: true, wholeBaseUnits: true };

    const actor = commandActor("stock_transfer:create"),
      saved = documentStorage(m.WarehouseTransferRequest, warehouse);
    mock.method(m.Warehouse, "countDocuments", (filter) => {
      assert.deepEqual(filter, {
        _id: { $in: [id(1), id(2)] },
        isActive: true,
      });
      return query(active);
    });
    productUnit(product);
    const result = createRequest(actor, {
      idempotencyKey: "r1-transfer",
      sourceWarehouseId: id(1),
      destinationWarehouseId: id(2),
      reason: "Restock",
      lines: [
        { productId: product._id, enteredUnit: "PIECE", enteredQty: "3" },
      ],
    });
    if (active === 1) {
      await assert.rejects(result, /hai kho hoạt động/);
      assert.equal(saved.length, 0);
    } else {
      const receipt = await result;
      assert.equal(receipt.workflowStatus, "PENDING_APPROVAL");
      assert.equal(saved.length, 1);
      assert.equal(String(saved[0].items[0].qtyBase), "3");
      assert.equal(String(saved[0].header.requestedBy), actor._id);
    }
  });
}

// 30/11/2026: putaway may split one received line across several storage bins.
test("UC-56 Normal | putawayParts | Received line of 114 pieces put away as 72 in bin A and 42 in bin B | Returns two parts that add up to the line", () => {
  const line = { _id: id(5), qtyBase: "114", productNameSnapshot: "Gạch", baseUnitSnapshot: "Viên" };
  const [entry] = putawayParts([line], [
    { receiptLineId: String(id(5)), locationId: "A", qtyBase: "72" },
    { receiptLineId: String(id(5)), locationId: "B", qtyBase: "42" },
  ]);
  assert.deepEqual(entry.parts, [{ locationId: "A", qtyBase: "72" }, { locationId: "B", qtyBase: "42" }]);
  assert.deepEqual(putawayParts([line], [{ receiptLineId: String(id(5)), locationId: "A" }])[0].parts, [{ locationId: "A", qtyBase: "114" }]);
});
test("UC-56 Abnormal | putawayParts | Split parts total 110 of 114, a split part without quantity, or a line left out | Refused with a validation error", () => {
  const line = { _id: id(5), qtyBase: "114", productNameSnapshot: "Gạch", baseUnitSnapshot: "Viên" };
  assert.throws(() => putawayParts([line], [
    { receiptLineId: String(id(5)), locationId: "A", qtyBase: "72" },
    { receiptLineId: String(id(5)), locationId: "B", qtyBase: "38" },
  ]), /tổng số lượng cất phải bằng 114 Viên/);
  assert.throws(() => putawayParts([line], [
    { receiptLineId: String(id(5)), locationId: "A", qtyBase: "72" },
    { receiptLineId: String(id(5)), locationId: "B" },
  ]), /Nhập số lượng/);
  assert.throws(() => putawayParts([line, { _id: id(6), qtyBase: "66" }], [{ receiptLineId: String(id(5)), locationId: "A" }]), /tất cả dòng hàng tốt/);
});
