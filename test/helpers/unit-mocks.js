import { afterEach, mock } from "node:test";

import assert from "node:assert/strict";

import mongoose from "mongoose";

import * as m from "../../src/models/runtime.js";

const id = (n) => n.toString(16).padStart(24, "0");

const user = (code = "WAREHOUSE", permissions = ["inventory:read"]) => ({
  isActive: true,
  warehouseIds: [id(1)],
  roleId: {
    code,
    isActive: true,
    permissionIds: permissions.map((code) => ({ code })),
  },
});

function setup({ warehouse, location, point }, rows) {
  const session = {
    withTransaction: async (work) => work(),
    endSession: async () => {},
  };
  mock.method(mongoose, "startSession", async () => session);
  const chain = (model, value) => ({
    select(fields) {
      assert.ok(
        fields && !fields.startsWith("-"),
        model + " must select consumed fields",
      );
      return this;
    },
    session(value) {
      assert.equal(value, session);
      return this;
    },
    lean: async () => value,
  });
  for (const [Model, value] of [
    [m.Warehouse, [warehouse]],
    [m.WarehouseLocation, [location]],
    [m.TransferDispatch, []],
    [m.StockHoldingPoint, [point]],
    [m.StocktakeLocationLock, []],
    [m.StockReservation, []],
    [m.TransferOrder, []],
    [m.DefectReport, []],
    [m.StockTransaction, []],
  ])
    mock.method(Model, "find", () => chain(Model.modelName, value));
  mock.method(m.InventoryBalance, "aggregate", (pipeline) => {
    assert.equal(pipeline[1].$project.packagingPortions, undefined);
    assert.equal(pipeline[1].$project.quantityBase, 1);
    for (const stage of pipeline.filter((stage) => stage.$lookup))
      assert.ok(stage.$lookup.pipeline[0].$project);
    const detail = !!pipeline[0].$match._id;
    return {
      session(value) {
        assert.equal(value, session);
        return Promise.resolve(
          detail
            ? rows.map((row) => ({ ...row, warehouse, location, point }))
            : [{ items: rows, total: [{ value: rows.length }] }],
        );
      },
    };
  });
}

const rejectedWith = (code) => (error) => error.statusCode === code;

// Stand in for database I/O only. Production services still compute permissions,
// document numbers, quantities, statuses and receipts.
function query(value) {
  return {
    select() {
      return this;
    },
    populate() {
      return this;
    },
    session() {
      return this;
    },
    distinct() {
      return this;
    },
    sort() {
      return this;
    },
    lean: async () => value,
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    },
  };
}

function read(Model, method, value) {
  return mock.method(Model, method, () => query(value));
}

function commandActor(permission) {
  const actor = { ...user("WAREHOUSE", [permission]), _id: id(10) };
  const session = {
    inTransaction: () => true,
    withTransaction: (fn) => fn(),
    endSession: async () => {},
  };
  mock.method(mongoose, "startSession", async () => session);
  read(m.User, "findById", actor);
  read(m.OperationRecord, "findOne", null);
  for (const Model of [m.OperationRecord, m.SystemEvent, m.AuditLog])
    captureSaves(Model);
  return actor;
}

function captureSaves(Model) {
  const saved = [];
  mock.method(Model.prototype, "save", async function () {
    saved.push(this);
    return this;
  });
  return saved;
}

function documentStorage(Model, warehouse) {
  read(m.Warehouse, "findById", { ...warehouse, code: "W1" });
  const emptyCursor = () => ({ toArray: async () => [] });
  mock.method(Model.collection, "find", emptyCursor);
  mock.method(Model.db.collection("operation_records"), "find", emptyCursor);
  return captureSaves(Model);
}

function productUnit(product) {
  read(m.Product, "findOne", product);
  read(m.Uom, "findOne", { code: "PIECE", isActive: true, decimalPlaces: 0 });
  // Lot packaging asks for the carton unit code (cartonUnitCode): no carton conversion, one active carton unit.
  read(m.Uom, "find", [{ _id: id(90), code: "BOX", isCarton: true, isActive: true }]);
  read(m.Conversion, "findOne", null);
}

afterEach(() => mock.restoreAll());

export { id, user, setup, rejectedWith, query, read, commandActor, captureSaves, documentStorage, productUnit };
