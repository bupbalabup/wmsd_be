import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import * as m from '../src/models/runtime.js';
import { createStocktakePlan, updateStocktakePlan } from '../src/modules/stocktake-plans/stocktake-plan.service.js';
import { saigonDateOnly } from '../src/shared/utils/domain.js';

afterEach(() => mock.restoreAll());

const id = n => n.toString(16).padStart(24, '0');
const W1 = id(1), L1 = id(3), U1 = id(4), U2 = id(5), R1 = id(8);
const DAY = 86_400_000;

const q = value => {
  const chain = { then: (ok, fail) => Promise.resolve(value).then(ok, fail) };
  for (const key of ['populate', 'session', 'select', 'sort', 'skip', 'limit', 'lean']) chain[key] = () => chain;
  return chain;
};
const role = (code, permissions) => ({ _id: R1, code, isActive: true, permissionIds: permissions.map(p => ({ code: p })) });
const owner = { _id: U1, isActive: true, warehouseIds: [W1], roleId: role('OWNER', ['stocktake:read', 'stocktake:create']) };
const counter = { _id: U2, isActive: true, warehouseIds: [W1], roleId: role('WAREHOUSE', ['stocktake:read', 'stocktake:update']) };
const warehouse = { _id: W1, code: 'W1', name: 'Kho Bắc', isActive: true };
const location = { _id: L1, warehouseId: W1, code: 'A-01', name: 'Kệ A01', areaCode: 'A', isActive: true };

function harness(existingPlan = null) {
  const session = { withTransaction: async work => work(), endSession: async () => {}, inTransaction: () => true };
  mock.method(mongoose, 'startSession', async () => session);
  mock.method(m.User, 'findById', userId => q(({ [U1]: owner, [U2]: counter })[String(userId)] ?? null));
  mock.method(m.OperationRecord, 'findOne', () => q(null));
  mock.method(m.Warehouse, 'findOne', () => q(warehouse));
  mock.method(m.Warehouse, 'findById', () => q(warehouse));
  mock.method(m.WarehouseLocation, 'find', () => q([location]));
  if (existingPlan) {
    mock.method(m.StocktakePlan, 'findById', () => q(existingPlan));
    mock.method(m.StocktakePlan, 'findOneAndUpdate', async () => existingPlan);
  }
  mock.method(m.Stocktake, 'exists', () => q(null));
  const saved = [];
  for (const Model of [m.Stocktake, m.StocktakePlan, m.OperationRecord, m.AuditLog, m.SystemEvent])
    mock.method(Model.prototype, 'save', async function () { saved.push(this); return this; });
  for (const Model of [m.Stocktake, m.StocktakePlan]) {
    mock.method(Model.collection, 'find', () => ({ toArray: async () => [] }));
    mock.method(Model.db, 'collection', () => ({ find: () => ({ toArray: async () => [] }) }));
  }
  return saved;
}

const saigonIsoAt = (offsetDays, time = '08:00:00+07:00') =>
  new Date(`${saigonDateOnly(new Date(Date.now() + offsetDays * DAY))}T${time}`).toISOString();

const baseInput = (overrides = {}) => ({
  idempotencyKey: 'plan-date-' + Math.random(),
  warehouseId: W1,
  title: 'Kiểm kê định kỳ kệ A',
  frequency: 'MONTHLY',
  startDate: saigonIsoAt(0),
  assignedCounterIds: [U2],
  scope: { locationIds: [L1] },
  ...overrides,
});

test('createStocktakePlan rejects startDate in the past', async () => {
  const saved = harness();
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ startDate: saigonIsoAt(-1) })),
    err => err.statusCode === 400 && err.message === 'Ngày bắt đầu không được ở trong quá khứ',
  );
  assert.equal(saved.filter(row => row instanceof m.StocktakePlan).length, 0);
});

test('createStocktakePlan accepts startDate today in Vietnam time', async () => {
  const saved = harness();
  const receipt = await createStocktakePlan(owner, baseInput({ startDate: saigonIsoAt(0, '00:00:00+07:00') }));
  assert.equal(receipt.workflowStatus, 'ACTIVE');
  assert.equal(saved.filter(row => row instanceof m.StocktakePlan).length, 1);
});

test('createStocktakePlan rejects endDate in the past', async () => {
  const saved = harness();
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ startDate: saigonIsoAt(1), endDate: saigonIsoAt(-1) })),
    err => err.statusCode === 400 && err.message === 'Ngày kết thúc không được ở trong quá khứ',
  );
  assert.equal(saved.filter(row => row instanceof m.StocktakePlan).length, 0);
});

test('createStocktakePlan rejects endDate before startDate when both are in the future', async () => {
  const saved = harness();
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ startDate: saigonIsoAt(5), endDate: saigonIsoAt(3) })),
    err => err.statusCode === 400 && err.message === 'Ngày kết thúc phải sau ngày bắt đầu',
  );
  assert.equal(saved.filter(row => row instanceof m.StocktakePlan).length, 0);
});

test('updateStocktakePlan rejects changing endDate to a past date', async () => {
  const plan = {
    _id: 'KHKK-W1-261101-000001',
    documentNo: 'KHKK-W1-261101-000001',
    workflowStatus: 'ACTIVE',
    version: 1,
    header: {
      warehouseId: W1,
      title: 'Kế hoạch cũ',
      frequency: 'MONTHLY',
      startDate: new Date(saigonIsoAt(-10)),
      nextDueAt: new Date(saigonIsoAt(20)),
      endDate: new Date(saigonIsoAt(30)),
      generatedCount: 1,
    },
  };
  harness(plan);
  await assert.rejects(
    updateStocktakePlan(owner, plan._id, {
      idempotencyKey: 'plan-upd-past',
      expectedVersion: 1,
      endDate: saigonIsoAt(-1),
    }),
    err => err.statusCode === 400 && err.message === 'Ngày kết thúc không được ở trong quá khứ',
  );
});

test('updateStocktakePlan allows updating title while leaving an unchanged saved endDate alone', async () => {
  const pastEnd = new Date(saigonIsoAt(-2));
  const plan = new m.StocktakePlan({
    _id: 'KHKK-W1-261101-000002',
    documentNo: 'KHKK-W1-261101-000002',
    workflowStatus: 'ACTIVE',
    version: 1,
    createdBy: U1,
    occurredAt: new Date(saigonIsoAt(-30)),
    header: {
      warehouseId: W1,
      title: 'Kế hoạch cũ',
      frequency: 'MONTHLY',
      startDate: new Date(saigonIsoAt(-30)),
      nextPeriodNo: 0,
      nextDueAt: new Date(saigonIsoAt(-5)),
      endDate: pastEnd,
      reminderDays: 7,
      generatedCount: 0,
      assignedCounterIds: [U2],
      scope: { locationIds: [L1] },
    },
  });
  harness(plan);
  const receipt = await updateStocktakePlan(owner, plan._id, {
    idempotencyKey: 'plan-upd-ok',
    expectedVersion: 1,
    title: 'Kế hoạch cập nhật mới',
    endDate: pastEnd.toISOString(),
  });
  assert.equal(receipt.version, 2);
});

test('createStocktakePlan requires endDate to cover at least period 2 for MONTHLY, QUARTERLY and YEARLY', async () => {
  const saved = harness();
  // Same day as startDate (today) -> rejected for MONTHLY
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ frequency: 'MONTHLY', startDate: saigonIsoAt(0), endDate: saigonIsoAt(0, '23:00:00+07:00') })),
    err => err.statusCode === 400 && /kỳ kiểm kê thứ 2/.test(err.message),
  );
  // +40 days covers MONTHLY period 2, but is before QUARTERLY (+3 months) period 2
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ frequency: 'QUARTERLY', startDate: saigonIsoAt(0), endDate: saigonIsoAt(40, '23:00:00+07:00') })),
    err => err.statusCode === 400 && /kỳ kiểm kê thứ 2/.test(err.message),
  );
  // +120 days covers QUARTERLY, but is before YEARLY (+12 months) period 2
  await assert.rejects(
    createStocktakePlan(owner, baseInput({ frequency: 'YEARLY', startDate: saigonIsoAt(0), endDate: saigonIsoAt(120, '23:00:00+07:00') })),
    err => err.statusCode === 400 && /kỳ kiểm kê thứ 2/.test(err.message),
  );
  assert.equal(saved.filter(row => row instanceof m.StocktakePlan).length, 0);

  // +95 days (~3+ months) succeeds for QUARTERLY
  const receipt = await createStocktakePlan(owner, baseInput({ frequency: 'QUARTERLY', startDate: saigonIsoAt(0), endDate: saigonIsoAt(95, '23:00:00+07:00') }));
  assert.equal(receipt.workflowStatus, 'ACTIVE');
});
