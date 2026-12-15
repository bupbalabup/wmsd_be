import { afterEach, beforeEach, mock } from "node:test";

import assert from "node:assert/strict";

import mongoose from "mongoose";

import * as m from "../../src/models/runtime.js";
import { query } from "./unit-persistence.js";

const id = (n) => n.toString(16).padStart(24, "0");

const user = (code = "WAREHOUSE") => ({
  isActive: true,
  warehouseIds: [id(1)],
  roleId: {
    code,
    isActive: true,
  },
});

function setup({ warehouse, location, point }, rows) {
  const session = {
    inTransaction: () => true,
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
function read(Model, method, value) {
  return mock.method(Model, method, () => query(value));
}

function commandActor(permission) {
  const actor = { ...user(["warehouse_location:create", "warehouse_location:update"].includes(permission) ? "OWNER" : "WAREHOUSE"), _id: id(10) };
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
}

beforeEach(() => {
  mock.method(mongoose.Query.prototype, "exec", async function () {
    throw new Error(`Unmocked query in unit test: ${this.model.modelName}.${this.op}`);
  });
});
afterEach(() => mock.restoreAll());

export { id, user, setup, rejectedWith, query, read, commandActor, captureSaves, documentStorage, productUnit };
