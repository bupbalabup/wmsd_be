import assert from 'node:assert/strict';
import test from 'node:test';
import * as models from '../../../src/models/runtime.js';
import { createStocktakePlan, getStocktakePlan, listStocktakePlans, updateStocktakePlan } from '../../../src/modules/stocktake-plans/stocktake-plan.service.js';
import { dueState, occurrence } from '../../../src/modules/stocktake-plans/stocktake-plan.schedule.js';
import { captureSaves, mockCommand, mockDocumentNumbers, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, warehouse } from '../../helpers/unit-purchasing.js';

const owner = actor('OWNER');
const counter = actor('WAREHOUSE');
const location = { _id: id(), warehouseId: warehouse._id, code: 'A-01', isActive: true };
const now = new Date('2026-11-27T03:00:00Z');
const startDate = '2026-12-01T02:00:00.000Z';
const plan = {
  _id: 'KHKK-KTEST-261127-000001', workflowStatus: 'ACTIVE', version: 1,
  header: {
    warehouseId: warehouse._id, nextDueAt: new Date('2026-11-26T03:00:00Z'), reminderDays: 7,
    nextPeriodNo: 2, scope: { locationIds: [location._id], areaCodes: [] }, assignedCounterIds: [counter._id],
  },
};
const input = {
  idempotencyKey: 'stocktake-plan-test', warehouseId: String(warehouse._id), title: 'Kiểm hàng tháng',
  frequency: 'MONTHLY', startDate, scope: { locationIds: [String(location._id)] }, assignedCounterIds: [String(counter._id)],
};

function mockUpdate(t, overrides = {}) {
  mockCommand(t, owner);
  t.mock.timers.enable({ apis: ['Date'], now });
  const doc = new models.StocktakePlan({
    ...plan, documentNo: plan._id, createdBy: owner._id,
    header: { ...plan.header, title: input.title, frequency: 'MONTHLY', startDate, nextPeriodNo: 0,
      nextDueAt: new Date(startDate), generatedCount: 0, ...overrides },
  });
  read(t, models.StocktakePlan, 'findById', doc);
  read(t, models.StocktakePlan, 'findOneAndUpdate', doc);
  return doc;
}

const update = { expectedVersion: 1, idempotencyKey: 'update-plan' };
test('Đổi lịch trước phiếu đầu tiên tính lại hạn, chấp nhận ngày cuối tháng của kỳ 2', async t => {
  const doc = mockUpdate(t);
  const next = '2027-01-31T01:00:00.000Z';
  await updateStocktakePlan(owner, plan._id, { ...update, startDate: next, frequency: 'QUARTERLY', endDate: '2027-04-30T16:00:00Z' });
  assert.equal(doc.header.startDate.toISOString(), next);
  assert.equal(doc.header.nextDueAt.toISOString(), next);
  assert.equal(doc.header.frequency, 'QUARTERLY');
  assert.equal(doc.header.nextPeriodNo, 0);
});

test('Đổi tần suất phải kiểm tra cả ngày kết thúc cũ', async t => {
  mockUpdate(t, { endDate: new Date('2027-01-01T16:00:00Z') });
  await assert.rejects(updateStocktakePlan(owner, plan._id, { ...update, frequency: 'YEARLY' }), /thứ 2/);
  assert.equal(models.StocktakePlan.findOneAndUpdate.mock.callCount(), 0);
});

test('Không cho dời ngày bắt đầu về quá khứ', async t => {
  mockUpdate(t);
  await assert.rejects(updateStocktakePlan(owner, plan._id, { ...update, startDate: '2026-11-25T01:00:00Z' }), /quá khứ/);
});

for (const change of [{ startDate: '2027-02-01T01:00:00Z' }, { frequency: 'YEARLY' }]) {
  test('Đã tạo phiếu thì khóa ' + Object.keys(change)[0], async t => {
    mockUpdate(t, { generatedCount: 1 });
    await assert.rejects(updateStocktakePlan(owner, plan._id, { ...update, ...change }), { statusCode: 409 });
    assert.equal(models.StocktakePlan.findOneAndUpdate.mock.callCount(), 0);
  });
}

test('Đã tạo phiếu vẫn sửa được tên và số ngày nhắc', async t => {
  const doc = mockUpdate(t, { generatedCount: 1 });
  await updateStocktakePlan(owner, plan._id, { ...update, title: 'Kiểm kê dãy A', reminderDays: 4 });
  assert.equal(doc.header.title, 'Kiểm kê dãy A');
  assert.equal(doc.header.reminderDays, 4);
});

function mockDetail(t, slips, historical = []) {
  mockTransaction(t);
  read(t, models.StocktakePlan, 'findById', plan);
  read(t, models.Stocktake, 'find', slips);
  read(t, models.Warehouse, 'find', [warehouse]);
  t.mock.method(models.WarehouseLocation, 'find', filter => query(filter._id ? historical : [location]));
}

function mockCreate(t, locations = [location]) {
  mockCommand(t, owner);
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(models.User, 'findById', (id) => query(String(id) === String(counter._id) ? counter : owner));
  read(t, models.Warehouse, 'findOne', warehouse);
  read(t, models.WarehouseLocation, 'find', locations);
  mockDocumentNumbers(t, warehouse, [models.StocktakePlan]);
  return captureSaves(t, models.StocktakePlan);
}

test('UTC-BH-012 hiển thị kế hoạch quá hạn và kho tương ứng', async (t) => {
  mockTransaction(t);
  t.mock.timers.enable({ apis: ['Date'], now });
  read(t, models.StocktakePlan, 'find', [plan]);
  read(t, models.StocktakePlan, 'countDocuments', 1);
  read(t, models.Warehouse, 'find', [warehouse]);
  const result = await listStocktakePlans(owner, { page: 1, limit: 20 });
  assert.equal(result.total, 1);
  assert.deepEqual([result.items[0].dueState, result.items[0].canGenerate], ['OVERDUE', true]);
  assert.equal(result.lookups.warehouses[0].id, String(warehouse._id));
});

test('UTC-BH-013 kiểm quyền đọc và kho được gán khi lọc kế hoạch', async (t) => {
  mockTransaction(t);
  const find = read(t, models.StocktakePlan, 'find', []);
  const filter = { page: 1, limit: 20, warehouseId: String(warehouse._id) };
  await assert.rejects(listStocktakePlans(actor('SALES'), filter), { statusCode: 403 });
  await assert.rejects(listStocktakePlans(actor('WAREHOUSE', []), filter), { statusCode: 403 });
  assert.equal(find.mock.callCount(), 0);
});

test('UTC-BH-014 mốc đến hạn, ngưỡng nhắc và kế hoạch tạm dừng', () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  for (const [delay, status, expected] of [
    [0, 'ACTIVE', 'OVERDUE'], [week, 'ACTIVE', 'DUE_SOON'],
    [week + 1, 'ACTIVE', 'NOT_DUE'], [-1, 'PAUSED', 'NOT_DUE'],
  ]) {
    assert.equal(dueState({ nextDueAt: new Date(now.getTime() + delay), reminderDays: 7 }, status, now), expected);
  }
});

// Plans no longer assign counters (15/12/2026): any Warehouse Staff of the warehouse counts.
test('UTC-BH-015 chi tiết có hai phiếu theo kỳ, danh mục vị trí và không còn người đếm được giao', async (t) => {
  const old = { _id: id(), code: 'B-02', isActive: false };
  const rows = [1, 0].map(period => ({ _id: id(), workflowStatus: 'COMPLETED',
    header: { planPeriodNo: period, scopeLocationIds: period ? [location._id, old._id] : [old._id] } }));
  mockDetail(t, rows, [old]);
  const result = await getStocktakePlan(owner, plan._id);
  assert.deepEqual(result.slips.map(row => [row.id, row.periodNo]), rows.map(row => [String(row._id), row.header.planPeriodNo]));
  assert.deepEqual(result.slips.map(row => row.locationCodes), [['A-01', 'B-02'], ['B-02']]);
  assert.equal(result.lookups.locations[0].id, String(location._id));
  assert.equal('counters' in result.lookups, false);
  assert.equal('assignedCounterIds' in result, false);
});

test('UTC-BH-016 báo 404 khi kế hoạch không tồn tại và chặn người chưa gán kho', async (t) => {
  mockTransaction(t);
  read(t, models.StocktakePlan, 'findById', null);
  await assert.rejects(getStocktakePlan(owner, plan._id), { statusCode: 404 });
  read(t, models.StocktakePlan, 'findById', plan);
  await assert.rejects(getStocktakePlan(actor('WAREHOUSE', []), plan._id), { statusCode: 403 });
});

test('UTC-BH-017 chỉ cho tạo lại kỳ cũ nếu mọi phiếu đều đã hủy', async (t) => {
  const rows = [[0, 'CANCELLED'], [0, 'CANCELLED'], [1, 'CANCELLED'], [1, 'COMPLETED'], [2, 'CANCELLED']]
    .map(([period, workflowStatus]) => ({ _id: id(), workflowStatus, header: { planPeriodNo: period } }));
  mockDetail(t, rows);
  const result = await getStocktakePlan(owner, plan._id);
  assert.deepEqual(result.regenerablePeriodNos, [0]);
});

test('UTC-BH-018 tạo kế hoạch tháng và đặt kỳ đầu bằng ngày bắt đầu', async (t) => {
  const saves = mockCreate(t);
  const result = await createStocktakePlan(owner, input);
  assert.match(result.id, /^KHKK-KTEST-\d{6}-\d{6}$/u);
  assert.equal(result.workflowStatus, 'ACTIVE');
  assert.equal(saves[0].header.nextDueAt.toISOString(), startDate);
  assert.equal(saves[0].header.reminderDays, 7);
});

test('UTC-BH-019 ngày kết thúc trước ngày bắt đầu bị từ chối', async (t) => {
  const saves = mockCreate(t);
  await assert.rejects(createStocktakePlan(owner, { ...input, endDate: '2026-11-30T02:00:00Z' }), {
    statusCode: 400, message: 'Ngày kết thúc phải sau ngày bắt đầu',
  });
  assert.equal(saves.length, 0);
});

test('UTC-BH-020 phạm vi khu vực trống bị chặn và lịch 31/01 được chặn tại cuối tháng 2', async (t) => {
  const saves = mockCreate(t, []);
  await assert.rejects(createStocktakePlan(owner, { ...input, scope: { locationIds: [], areaCodes: ['Z'] } }), {
    statusCode: 400, message: /Phạm vi kế hoạch phải có ít nhất một vị trí hoạt động/,
  });
  assert.equal(saves.length, 0);
  assert.equal(occurrence('2026-01-31T02:00:00Z', 'MONTHLY', 1).toISOString(), '2026-02-28T02:00:00.000Z');
});
