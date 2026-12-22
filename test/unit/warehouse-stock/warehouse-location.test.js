import test, { mock } from "node:test";
import assert from "node:assert/strict";
import * as m from "../../../src/models/runtime.js";
import { warehouseDetail, warehouseList, locationDetail } from "../../../src/modules/warehouse-stock/service.js";
import {
warehouseCreateBody,
warehouseEditBody,
createBody as createLocation,
} from "../../../src/modules/warehouse-stock/validation.js";
import {
  getLayoutFunctions, layoutSchema, saveLayout, saveLayoutFunctions, saveLayoutFunctionsSchema,
} from "../../../src/modules/warehouse-stock/layout.js";
import { saveWarehouse, saveLocation } from "../../../src/modules/warehouse-stock/service.js";
import { applicationIssues } from "../../../src/modules/warehouse-stock/layout-geometry.js";
import { id, user, setup, rejectedWith, query, read, commandActor, captureSaves } from "../../helpers/warehouse-unit.js";
import { mockTransaction } from "../../helpers/unit-persistence.js";

function noLocationContents() {
  for (const model of [m.StockHoldingPoint, m.InventoryBalance, m.ProductBatch, m.Product, m.TransferOrder]) {
    read(model, "find", []);
  }
}

test("UTC-HD-001 | UC-45 Normal | Scoped warehouse with 3 locations and 2 active | List returns 3 total locations and 2 active", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const reader = () => user("WAREHOUSE");

  mock.method(m.Warehouse, "find", (filter) => {
    assert.deepEqual(filter, { _id: { $in: [id(1)] } });
    return {
      select: () => ({ sort: () => ({ lean: async () => [warehouse] }) }),
    };
  });
  mock.method(m.WarehouseLocation, "aggregate", async () => [
    { _id: id(1), count: 3, activeCount: 2 },
  ]);
  const result = await warehouseList(reader());
  assert.equal(result.total, 1);
  assert.equal(result.items[0].locationCount, 3);
  assert.equal(result.items[0].activeLocationCount, 2);
});

test("UTC-HD-002 | UC-46 Normal | Warehouse with assigned location A1 | Detail includes only locations queried for that warehouse", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const location = {
    _id: id(2),
    warehouseId: id(1),
    code: "A1",
    isActive: true,
    isPickable: true,
  };
  const reader = () => user("WAREHOUSE");

  mock.method(m.Warehouse, "findById", () => ({
    session: async () => warehouse,
  }));
  noLocationContents();
  const findLocations = mock.method(m.WarehouseLocation, "find", (filter) =>
    query(filter.warehouseId === warehouse._id ? [location] : []));
  read(m.StocktakeLocationLock, "find", []);
  const result = await warehouseDetail(reader(), warehouse._id);
  assert.deepEqual(findLocations.mock.calls[0].arguments[0], { warehouseId: warehouse._id });
  assert.deepEqual(
    result.locations.map((row) => row.code),
    ["A1"],
  );
});

test("UC-46 | warehouseDetail | 3D groups open holds and uses only free volume for the remaining quantity", async () => {
  const warehouse = { _id: id(1), isActive: true, clearHeightMm: '1000' };
  const bins = [2, 3, 4, 5].map(n => ({ _id: id(n), warehouseId: id(1), locationType: 'STORAGE',
    code: 'A' + n, usableLengthMm: '1000', usableWidthMm: '1000', maxLoadKg: '300' }));
  const product = { _id: id(6), sku: 'T1', baseUnit: 'Viên', lengthMm: '500', widthMm: '500', heightMm: '40', unitWeightKg: '2' };
  const expiresAt = new Date(Date.now() + 60000);
  const hold = (n, qty, used = 0) => ({ locationId: id(n), productId: product._id, status: 'ACTIVE',
    reservedQty: String(qty), consumedQty: String(used), expiresAt });
  read(m.Warehouse, 'findById', warehouse);
  read(m.Warehouse, 'find', [warehouse]);
  read(m.WarehouseLocation, 'find', bins);
  read(m.Supplier, 'find', []);
  read(m.StockHoldingPoint, 'find', [{ _id: id(7), locationId: id(2) }]);
  read(m.InventoryBalance, 'find', [{ _id: id(8), holdingPointId: id(7), batchId: id(9), quantityBase: '40', ownerType: 'STORE' }]);
  read(m.ProductBatch, 'find', [{ _id: id(9), productId: product._id }]);
  read(m.Product, 'find', [product]);
  read(m.TransferOrder, 'find', [
    { _id: 'P', header: { taskKind: 'PUTAWAY' }, destinationReservations: [hold(2, 12, 2), hold(2, 5),
      { ...hold(4, 2), expiresAt: new Date(0) }, { ...hold(4, 5), status: 'RELEASED' }] },
    { _id: 'R', header: { taskKind: 'RELOCATE' }, destinationReservations: [hold(2, 25, 5), hold(3, 100), hold(4, 3, 3),
      { ...hold(5, 1), productId: id(99) }] },
  ]);
  read(m.StocktakeLocationLock, 'find', []);
  const [mixed, held, free, unknown] = (await warehouseDetail(user(), warehouse._id)).locations;
  assert.deepEqual(mixed.reservationGroups, [
    { taskKind: 'PUTAWAY', orderCount: 1, volumeMm3: '150000000' },
    { taskKind: 'RELOCATE', orderCount: 1, volumeMm3: '200000000' },
  ]);
  assert.equal(mixed.reservedVolumeMm3, '350000000');
  assert.equal(mixed.contents.occupiedVolumeMm3, '400000000');
  assert.equal(mixed.contents.remainingVolumeMm3, '250000000');
  assert.equal(mixed.contents.maxQuantityBase, '100');
  assert.equal(mixed.contents.remainingQuantityBase, '25');
  assert.equal(mixed.load.reservedKg, '70');
  assert.equal(mixed.nextReservationExpiry, expiresAt);
  assert.equal(held.contents, undefined);
  assert.equal(held.reservedProduct.remainingQuantityBase, '0');
  assert.equal(free.reservationGroups, undefined);
  assert.equal(free.reservedVolumeMm3, '0');
  assert.equal(unknown.reservedVolumeMm3, null);
  assert.equal(unknown.reservedProduct, undefined);
  assert.deepEqual([mixed, held, free, unknown].map(row => row.fill.state), ['STOCKED', 'FULL', 'EMPTY', 'UNKNOWN']);
  assert.deepEqual([mixed.fill.volumeRoomBase, mixed.fill.loadRoomBase, mixed.fill.baseUnit], ['25', '75', 'Viên']);
});

test("UC-46 | warehouseDetail | 3D fill state tells a full bin from one with volume left at its load limit", async () => {
  const warehouse = { _id: id(1), isActive: true, clearHeightMm: '1000' };
  const bin = (n, maxLoadKg) => ({ _id: id(n), warehouseId: id(1), locationType: 'STORAGE', code: 'B' + n,
    usableLengthMm: '1000', usableWidthMm: '1000', maxLoadKg });
  const bins = [bin(2, '80'), bin(3, '300'), bin(4, '79'), bin(5, null)];
  const product = { _id: id(6), sku: 'T1', baseUnit: 'Viên', lengthMm: '500', widthMm: '500', heightMm: '40', unitWeightKg: '2' };
  const stock = { 2: '40', 3: '100', 4: '39', 5: '10' };
  read(m.Warehouse, 'findById', warehouse);
  read(m.Warehouse, 'find', [warehouse]);
  read(m.WarehouseLocation, 'find', bins);
  read(m.Supplier, 'find', []);
  read(m.StockHoldingPoint, 'find', bins.map(row => ({ _id: id(Number(row.code.slice(1)) + 10), locationId: row._id })));
  read(m.InventoryBalance, 'find', Object.entries(stock).map(([n, quantityBase]) => ({ _id: id(Number(n) + 20),
    holdingPointId: id(Number(n) + 10), batchId: id(9), quantityBase, ownerType: 'STORE' })));
  read(m.ProductBatch, 'find', [{ _id: id(9), productId: product._id }]);
  read(m.Product, 'find', [product]);
  read(m.TransferOrder, 'find', []);
  // 20/12/2026: B3 is frozen by a stocktake; the 3D map draws a lock barrier on it.
  read(m.StocktakeLocationLock, 'find', [{ locationId: id(3), stocktakeId: id(30) }]);
  read(m.Stocktake, 'find', [{ _id: id(30), documentNo: 'KK-01' }]);
  const [atLimit, full, lastKg, noLimit] = (await warehouseDetail(user(), warehouse._id)).locations;
  assert.deepEqual([atLimit, full, lastKg, noLimit].map(row => row.lockedByStocktake), [false, true, false, false]);
  assert.deepEqual(full.stocktakeLock, { stocktakeId: id(30), stocktakeNo: 'KK-01' });
  // 40 tiles × 2 kg fill the 80 kg limit while 60 tiles of volume remain.
  assert.deepEqual([atLimit.fill.state, atLimit.fill.volumeRoomBase, atLimit.fill.loadRoomBase], ['LOAD_LIMIT', '60', '0']);
  assert.deepEqual([full.fill.state, full.fill.volumeRoomBase, full.fill.freeVolumeMm3], ['FULL', '0', '0']);
  // 1 kg left is less than one 2 kg tile.
  assert.deepEqual([lastKg.fill.state, lastKg.load.remainingKg, lastKg.fill.loadRoomBase], ['LOAD_LIMIT', '1', '0']);
  assert.deepEqual([noLimit.fill.state, noLimit.fill.volumeRoomBase, noLimit.fill.loadRoomBase], ['STOCKED', '90', null]);
});

test("UTC-HD-003 | UC-47 Abnormal | Unknown storage location ID | Detail rejects lookup with 404", async () => {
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
      baseUnit: "PIECE",
      isActive: true,
    },
  };
  const reader = () => user("WAREHOUSE");

  setup({ warehouse, location, point }, [balance]);
  mock.method(m.WarehouseLocation, "findById", () => ({
    session: async () => null,
  }));
  await assert.rejects(locationDetail(reader(), id(99)), rejectedWith(404));
});

test("UTC-HD-004 | UC-48 Normal | Create warehouse with 4000 mm length | Valid input normalizes length to 4000 as a string", () => {
  const warehouseInput = {
    code: "W1",
    name: "North",
    lengthMm: 4000,
    widthMm: 5000,
    clearHeightMm: 3200,
    isActive: true,
    idempotencyKey: "r1",
  };

  assert.equal(warehouseCreateBody.parse(warehouseInput).lengthMm, "4000");
});

test("UTC-HD-005 | UC-48 Boundary | Warehouse length 0 mm | Validation rejects zero length", () => {
  const warehouseInput = {
    code: "W1",
    name: "North",
    lengthMm: 4000,
    widthMm: 5000,
    clearHeightMm: 3200,
    isActive: true,
    idempotencyKey: "r1",
  };
  assert.equal(
    warehouseCreateBody.safeParse({ ...warehouseInput, lengthMm: 0 }).success,
    false,
  );
});

test("UTC-HD-006 | UC-49 Abnormal | Update warehouse without version timestamp | Validation rejects missing timestamp and accepts a valid timestamp", () => {
  const warehouseInput = {
    code: "W1",
    name: "North",
    lengthMm: 4000,
    widthMm: 5000,
    clearHeightMm: 3200,
    isActive: true,
    idempotencyKey: "r1",
  };

  assert.equal(warehouseEditBody.safeParse(warehouseInput).success, false);
  assert.equal(
    warehouseEditBody.safeParse({
      ...warehouseInput,
      expectedUpdatedAt: "2026-11-28T00:00:00Z",
    }).success,
    true,
  );
});

test("UTC-HD-007 | UC-50 Boundary | Valid rectangular floor then collinear floor points | Layout accepts rectangle and rejects zero-area floor", () => {
  const layout = {
    points: [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 5 },
      { x: 0, y: 5 },
    ],
    height: 4,
    doors: [],
  };
  assert.equal(layoutSchema.safeParse(layout).success, true);
  assert.equal(
    layoutSchema.safeParse({
      ...layout,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
        { x: 2, y: 2 },
      ],
    }).success,
    false,
  );
});

test("Warehouse layout | getLayoutFunctions | Admin sees only the assigned draft catalogue and both sets of references", async () => {
  const updatedAt = new Date();
  const functions = [{ id: "a", name: "Storage" }, { id: "b", name: "Staging" }];
  const lookup = read(m.Warehouse, "findOne", {
    _id: id(1), name: "West", updatedAt,
    layout3d: { functions, zones: [{ functionId: "a" }, { functionId: "" }] },
    layout3dApplied: { zones: [{ functionId: "b" }, { functionId: "a" }] },
  });
  assert.deepEqual(await getLayoutFunctions(user("ADMIN")), {
    warehouseId: id(1), warehouseName: "West", updatedAt, functions, usedIds: ["a", "b"],
  });
  assert.deepEqual(lookup.mock.calls[0].arguments[0]._id, { $in: [id(1)] });
  assert.equal(lookup.mock.calls[0].arguments[0].isActive, true);
});

test("Warehouse layout | saveLayoutFunctions | Admin updates only the draft catalogue and records the change", async (t) => {
  mockTransaction(t);
  const admin = { ...user("ADMIN"), _id: id(10), username: "admin" };
  const stamp = new Date();
  const functions = [{ id: "a", name: "Storage" }];
  read(m.User, "findById", admin);
  read(m.Warehouse, "findOne", { _id: id(1), name: "West", updatedAt: stamp, layout3d: {} });
  const write = read(m.Warehouse, "updateOne", { matchedCount: 1 });
  const audits = captureSaves(m.AuditLog);
  const result = await saveLayoutFunctions(admin, { warehouseId: id(1), expectedUpdatedAt: stamp.toISOString(), functions });
  assert.ok(result.updatedAt > stamp);
  assert.deepEqual(result.functions, functions);
  const [filter, update] = write.mock.calls[0].arguments;
  assert.deepEqual(filter.updatedAt, stamp);
  assert.deepEqual(update, { $set: { "layout3d.functions": functions, updatedAt: result.updatedAt } });
  assert.equal(audits[0].action, "UPDATE_WAREHOUSE_LAYOUT_FUNCTIONS");
  assert.equal(String(audits[0].actorId), admin._id);
});

test("Warehouse layout | saveLayout | Owner cannot replace the catalogue inside a drawing", async (t) => {
  mockTransaction(t);
  read(m.Warehouse, "findOne", { layout3d: { functions: [{ id: "a", name: "Storage" }] } });
  await assert.rejects(saveLayout(user("OWNER"), id(1), {
    expectedUpdatedAt: new Date().toISOString(),
    layout: { height: 4, doors: [], points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }], functions: [] },
  }), rejectedWith(403));
});

test("Warehouse layout | saveLayoutFunctions | Assigned admin cannot remove a function still in the applied drawing", async (t) => {
  mockTransaction(t);
  read(m.Warehouse, "findOne", {
    _id: id(1), layout3d: { functions: [{ id: "a", name: "Storage" }] },
    layout3dApplied: { zones: [{ functionId: "a" }] },
  });
  await assert.rejects(saveLayoutFunctions(user("ADMIN"), {
    warehouseId: id(1), expectedUpdatedAt: new Date().toISOString(), functions: [],
  }), rejectedWith(400));
});

test("Warehouse layout | saveLayoutFunctionsSchema | Reject duplicate names and unrelated changes", () => {
  const body = { warehouseId: id(1), expectedUpdatedAt: new Date().toISOString(), functions: [{ id: "a", name: "Storage" }] };
  assert.equal(saveLayoutFunctionsSchema.safeParse(body).success, true);
  assert.equal(saveLayoutFunctionsSchema.safeParse({ ...body, functions: [...body.functions, { id: "b", name: " storage " }] }).success, false);
  assert.equal(saveLayoutFunctionsSchema.safeParse({ ...body, zones: [] }).success, false);
});

test("UTC-HD-008 | UC-51 Abnormal | Pickable STORAGE then QUARANTINE location | Validation accepts STORAGE and rejects pickable QUARANTINE", () => {
  const input = {
    warehouseId: id(1),
    code: "B2",
    name: "Bin 2",
    locationType: "STORAGE",
    usableLengthMm: 1200,
    usableWidthMm: 900,
    isPickable: true,
    isActive: true,
    idempotencyKey: "bin",
  };
  assert.equal(createLocation.safeParse(input).success, true);
  assert.equal(
    createLocation.safeParse({ ...input, locationType: "QUARANTINE" }).success,
    false,
  );
});

test(`UTC-HD-017 | UC-45 Abnormal | Actor lacks the read permission | Service rejects the list with 403`, async () => {
  await assert.rejects(
    warehouseList(user("ADMIN"), {}),
    rejectedWith(403),
  );
});

test("UTC-HD-021 | UC-45 Boundary | Warehouse has no location-count record | Both counts default to zero", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const reader = () => user("WAREHOUSE");

  read(m.Warehouse, "find", [warehouse]);
  read(m.WarehouseLocation, "aggregate", []);
  const {
    items: [item],
  } = await warehouseList(reader());
  assert.deepEqual([item.locationCount, item.activeLocationCount], [0, 0]);
});

test("UTC-HD-022 | UC-46 Abnormal | Warehouse ID does not exist | Detail returns 404", async () => {
  const reader = () => user("WAREHOUSE");

  read(m.Warehouse, "findById", null);
  await assert.rejects(warehouseDetail(reader(), id(99)), rejectedWith(404));
});

test("UTC-HD-023 | UC-46 Boundary | Existing warehouse with zero locations | Detail includes an empty location list", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const reader = () => user("WAREHOUSE");

  read(m.Warehouse, "findById", warehouse);
  read(m.WarehouseLocation, "find", []);
  noLocationContents();
  assert.deepEqual(
    (await warehouseDetail(reader(), warehouse._id)).locations,
    [],
  );
});

for (const [caseId, kind, qty, volume] of [
  ["UTC-HD-024", "Normal", "2", "120"],
  ["UTC-HD-025", "Boundary", "0", "0"],
]) {
  test(`${caseId} | UC-47 ${kind} | Location contains ${qty} pieces | Stock list and occupied volume reflect the physical quantity`, async () => {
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
        productId: id(6),
        manufacturerLot: "LOT",
        identificationStatus: "VERIFIED",
      },
      product: {
        _id: id(6),
        name: "Tile",
        sku: "SKU",
        baseUnit: "Viên",
        lengthMm: "3", widthMm: "4", heightMm: "5",
        isActive: true,
      },
    };
    const reader = () => user("WAREHOUSE");

    setup({ warehouse, location, point }, [balance]);
    read(m.WarehouseLocation, "findById", {
      ...location,
      usableLengthMm: "10",
      usableWidthMm: "20",
    });
    read(m.Warehouse, "findById", { ...warehouse, clearHeightMm: "30" });
    read(m.InventoryBalance, "find", [
      {
        ...balance,
        quantityBase: qty,
        batchId: id(5),
        packagingPortions: [{ quantityBase: qty, measuredVolumeMm3: volume }],
      },
    ]);
    read(m.ProductBatch, "find", [balance.batch]);
    read(m.Product, "find", [balance.product]);
    read(m.TransferOrder, "countDocuments", 0);
    const result = await locationDetail(reader(), location._id);
    assert.deepEqual(result.capacity, {
      capacityMm3: "6000",
      occupiedMm3: volume,
      unlimited: false,
    });
    assert.deepEqual(
      result.stock.map((row) => row.quantityBase),
      qty === "0" ? [] : [qty],
    );
  });
}

test("UTC-HD-026 | UC-48 Normal | Authorized user creates an active warehouse | One warehouse is saved and receipt identifies its ID and ACTIVE state", async () => {
  const warehouseInput = {
    code: "W1",
    name: "North",
    lengthMm: 4000,
    widthMm: 5000,
    clearHeightMm: 3200,
    isActive: true,
    idempotencyKey: "r1",
  };

  const actor = commandActor("warehouse_location:create"),
    saved = captureSaves(m.Warehouse);
  read(m.Warehouse, "exists", null);
  const result = await saveWarehouse(actor, null, warehouseInput);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].code, "W1");
  assert.equal(result.id, String(saved[0]._id));
  assert.equal(result.workflowStatus, "ACTIVE");
});

test("UTC-HD-027 | UC-48 Abnormal | Actor has only read permission | Create returns 403 before saving any warehouse", async () => {
  const warehouseInput = {
    code: "W1",
    name: "North",
    lengthMm: 4000,
    widthMm: 5000,
    clearHeightMm: 3200,
    isActive: true,
    idempotencyKey: "r1",
  };

  const actor = commandActor("warehouse_location:read"),
    saved = captureSaves(m.Warehouse);
  await assert.rejects(
    saveWarehouse(actor, null, warehouseInput),
    rejectedWith(403),
  );
  assert.equal(saved.length, 0);
});

for (const [caseId, kind, offset] of [
  ["UTC-HD-028", "Normal", 0],
  ["UTC-HD-029", "Boundary", -1],
]) {
  test(`${caseId} | UC-49 ${kind} | Update timestamp differs by ${offset} ms | ${offset ? "Stale write is rejected before persistence" : "Update is conditional on the current timestamp and returns the same warehouse ID"}`, async () => {
    const warehouseInput = {
      code: "W1",
      name: "North",
      lengthMm: 4000,
      widthMm: 5000,
      clearHeightMm: 3200,
      isActive: true,
      idempotencyKey: "r1",
    };
    const stamp = new Date("2026-11-26T00:00:00Z");

    const actor = commandActor("warehouse_location:update");
    const row = new m.Warehouse({
      _id: id(1),
      code: "W1",
      name: "North",
      isActive: true,
      updatedAt: stamp,
    });
    read(m.Warehouse, "findById", row);
    read(m.WarehouseLocation, "find", []);
    const write = mock.method(
      m.Warehouse,
      "findOneAndUpdate",
      async (filter, update) => {
        assert.deepEqual(filter.updatedAt, stamp);
        assert.equal(update.$set.name, "Renamed");
        return row;
      },
    );
    const pending = saveWarehouse(actor, id(1), {
      ...warehouseInput,
      name: "Renamed",
      expectedUpdatedAt: new Date(+stamp + offset).toISOString(),
    });
    if (offset) {
      await assert.rejects(pending, /Kho đã thay đổi/);
      assert.equal(write.mock.callCount(), 0);
    } else {
      assert.equal((await pending).id, id(1));
      assert.equal(write.mock.callCount(), 1);
    }
  });
}

for (const [caseId, kind, x] of [
  ["UTC-HD-030", "Normal", 1],
  ["UTC-HD-031", "Boundary", 8],
  ["UTC-HD-032", "Abnormal", 9],
]) {
  test(`${caseId} | UC-50 ${kind} | Two-metre zone starts at x=${x} on a ten-metre floor | ${x > 8 ? "Applying the layout reports an out-of-floor zone" : "The full zone fits and layout can be applied"}`, () => {
    const issues = applicationIssues({
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 8 },
        { x: 0, y: 8 },
      ],
      zones: [
        { x, y: 1, width: 2, length: 2, name: "A", functionId: "storage" },
      ],
    });
    if (x > 8) assert.match(issues.join(" "), /nằm ngoài kho/);
    else assert.deepEqual(issues, []);
  });
}

test("UTC-HD-033 | UC-51 Normal | Add first location to active warehouse without a layout | Location starts at version 1 and receipt returns its ID", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const binInput = {
    warehouseId: id(1),
    code: "B2",
    name: "Bin 2",
    locationType: "STORAGE",
    isActive: true,
    isPickable: true,
    usableLengthMm: "1200",
    usableWidthMm: "900",
    idempotencyKey: "r1-bin",
  };

  const actor = commandActor("warehouse_location:create"),
    saved = captureSaves(m.WarehouseLocation);
  read(m.Warehouse, "findOneAndUpdate", warehouse);
  read(m.Warehouse, "findOne", warehouse);
  read(m.Warehouse, "findById", warehouse);
  const result = await saveLocation(actor, null, binInput);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].version, 1);
  assert.equal(result.id, String(saved[0]._id));
});

test("UTC-HD-034 | UC-51 Abnormal | Warehouse became inactive before the first location save | Warehouse guard refuses creation and no location is saved", async () => {
  const binInput = {
    warehouseId: id(1),
    code: "B2",
    name: "Bin 2",
    locationType: "STORAGE",
    isActive: true,
    isPickable: true,
    usableLengthMm: "1200",
    usableWidthMm: "900",
    idempotencyKey: "r1-bin",
  };

  const actor = commandActor("warehouse_location:create"),
    saved = captureSaves(m.WarehouseLocation);
  read(m.Warehouse, "findOneAndUpdate", null);
  await assert.rejects(
    saveLocation(actor, null, binInput),
    /Kho đã ngừng hoạt động/,
  );
  assert.equal(saved.length, 0);
});

test("UTC-HD-035 | UC-51 Boundary | Location code at 50 and 51 characters | Accepts the maximum length and rejects the first excess character", () => {
  const binInput = {
    warehouseId: id(1),
    code: "B2",
    name: "Bin 2",
    locationType: "STORAGE",
    isActive: true,
    isPickable: true,
    usableLengthMm: "1200",
    usableWidthMm: "900",
    idempotencyKey: "r1-bin",
  };
  assert.equal(
    createLocation.safeParse({ ...binInput, code: "B".repeat(50) }).success,
    true,
  );
  assert.equal(
    createLocation.safeParse({ ...binInput, code: "B".repeat(51) }).success,
    false,
  );
});
