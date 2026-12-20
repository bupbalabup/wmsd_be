import test from "node:test";
import assert from "node:assert/strict";
import {
inventory,
inventoryDetail,
} from "../../../src/modules/warehouse-stock/service.js";
import { id, user, setup, rejectedWith } from "../../helpers/warehouse-unit.js";

test("UTC-HD-009 | UC-59 Normal | Summary query with one balance of 13.75 pieces | One balance returned with available quantity 13.75", async () => {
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
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const location = {
    _id: id(2),
    warehouseId: id(1),
    code: "A1",
    isActive: true,
    isPickable: true,
    locationType: "STORAGE",
  };
  const point = { _id: id(3), type: "LOCATION", locationId: id(2) };

  setup({ warehouse, location, point }, [{ ...balance, quantityBase: "13.75" }]);
  const result = await inventory(user(), {
    page: 1,
    limit: 10,
    view: "summary",
  });
  assert.equal(result.total, 1);
  assert.equal(result.items[0].productId, String(balance.product._id));
  assert.equal(result.items[0].location, location.code);
  assert.equal(result.items[0].physicalQtyBase, "13.75");
  assert.equal(result.items[0].availableQtyBase, "13.75");
});

test("UTC-HD-010 | UC-60 Normal | Detail query for balance version 4 containing 7.5 pieces | Detail returns correct location, version and usable quantity", async () => {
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

  setup({ warehouse, location, point }, [{ ...balance, version: 4, quantityBase: "7.5" }]);
  const result = await inventoryDetail(user(), balance._id);
  assert.equal(result.locationId, location._id);
  assert.equal(result.version, 4);
  assert.equal(result.usableQtyBase, "7.5");
});

test(`UTC-HD-018 | UC-59 Abnormal | Actor lacks the read permission | Service rejects the list with 403`, async () => {
  await assert.rejects(inventory(user("ADMIN"), {}), rejectedWith(403));
});

test("UTC-HD-036 | UC-59 Boundary | No balances match the filter | Total is zero and list is empty", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const location = {
    _id: id(2),
    warehouseId: id(1),
    code: "A1",
    isActive: true,
    isPickable: true,
  };
  const point = { _id: id(3), type: "LOCATION", locationId: id(2) };

  setup({ warehouse, location, point }, []);
  const result = await inventory(user(), {
    page: 1,
    limit: 10,
    view: "summary",
  });
  assert.equal(result.total, 0);
  assert.deepEqual(result.items, []);
});

test("UTC-HD-037 | UC-60 Abnormal | Unknown balance ID | Detail returns 404", async () => {
  const warehouse = { _id: id(1), name: "Warehouse", isActive: true };
  const location = {
    _id: id(2),
    warehouseId: id(1),
    code: "A1",
    isActive: true,
    isPickable: true,
  };
  const point = { _id: id(3), type: "LOCATION", locationId: id(2) };

  setup({ warehouse, location, point }, []);
  await assert.rejects(inventoryDetail(user(), id(90)), rejectedWith(404));
});

test("UTC-HD-038 | UC-60 Boundary | Balance contains zero pieces | Available and usable quantities are zero", async () => {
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

  setup({ warehouse, location, point }, [{ ...balance, quantityBase: "0" }]);
  const row = await inventoryDetail(user(), balance._id);
  assert.equal(row.availableQtyBase, "0");
  assert.equal(row.usableQtyBase, "0");
});
