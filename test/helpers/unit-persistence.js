import mongoose from 'mongoose';
import { AuditLog, OperationRecord, SystemEvent, User, Warehouse } from '../../src/models/runtime.js';

// Replace persistence at the model boundary. Services still run their real
// permissions, validation, quantities, transitions and command receipts.
export function query(value) {
  const chain = {
    select: () => chain,
    populate: () => chain,
    session: () => chain,
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    distinct: () => chain,
      collation: () => chain,
    lean: () => chain,
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  return chain;
}

export function read(t, Model, method, value) {
  return t.mock.method(Model, method, () => query(value));
}

export function captureSaves(t, Model) {
  const saved = [];
  t.mock.method(Model.prototype, 'save', async function () {
    await this.validate();
    saved.push(this.toObject());
    return this;
  });
  return saved;
}

export function captureVersionWrites(t, Model) {
  return t.mock.method(Model, 'findOneAndUpdate', async (filter, { $set }) =>
    Model.hydrate({ ...$set, _id: filter._id }));
}

export function captureCatalogueWrites(t, document) {
  const Model = document.constructor;
  return t.mock.method(Model, 'findOneAndUpdate', async (_filter, { $set }) =>
    Model.hydrate({ ...document.toObject(), ...$set }));
}

export function mockTransaction(t) {
  t.mock.method(mongoose.Query.prototype, 'exec', async function () {
    throw new Error(`Unmocked query in unit test: ${this.model.modelName}.${this.op}`);
  });
  t.mock.method(mongoose, 'startSession', async () => ({
    inTransaction: () => true,
    withTransaction: (work) => work(),
    endSession: async () => {},
  }));
}

export function mockCommand(t, actor) {
  mockTransaction(t);
  read(t, User, 'findById', actor);
  read(t, OperationRecord, 'findOne', null);
  captureSaves(t, OperationRecord);
  captureSaves(t, SystemEvent);
  return captureSaves(t, AuditLog);
}

export function mockCatalogueAudit(t, actor) {
  mockTransaction(t);
  read(t, User, 'findById', actor);
  captureSaves(t, OperationRecord);
  return captureSaves(t, AuditLog);
}

export function mockDocumentNumbers(t, warehouse, models) {
  read(t, Warehouse, 'findById', warehouse);
  const emptyCursor = () => ({ toArray: async () => [] });
  for (const collection of new Set(models.map((Model) => Model.collection))) {
    t.mock.method(collection, 'find', emptyCursor);
  }
  t.mock.method(OperationRecord.collection, 'find', emptyCursor);
}
