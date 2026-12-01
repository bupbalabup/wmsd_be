import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import * as m from '../src/models/runtime.js';
import { processNotificationEvent } from '../src/modules/notifications/worker.js';

afterEach(() => mock.restoreAll());

const id = n => n.toString(16).padStart(24, '0');
const W1 = id(1), W2 = id(2), OWNER_ID = id(10), COUNTER_1 = id(11), COUNTER_2 = id(12), UNASSIGNED = id(13);
const SLIP_ID = id(20), PLAN_ID = id(21), OP_ID = id(30), EV_ID = id(31);

const role = (code, permissions) => ({
  _id: id(90), code, isActive: true, permissionIds: permissions.map(p => ({ code: p })),
});

const usersList = [
  { _id: OWNER_ID, username: 'owner', fullName: 'Chủ cửa hàng', isActive: true, warehouseIds: [W1], roleId: role('OWNER', ['notification:read', 'stocktake:read', 'stocktake:create', 'stock_adjustment:post']) },
  { _id: COUNTER_1, username: 'thukho1', fullName: 'Thủ kho 1', isActive: true, warehouseIds: [W1], roleId: role('WAREHOUSE', ['notification:read', 'stocktake:read', 'stocktake:update', 'stocktake:reconcile']) },
  { _id: COUNTER_2, username: 'thukho2', fullName: 'Thủ kho 2', isActive: true, warehouseIds: [W1], roleId: role('WAREHOUSE', ['notification:read', 'stocktake:read', 'stocktake:update']) },
  { _id: UNASSIGNED, username: 'thukhokhac', fullName: 'Thủ kho kho khác', isActive: true, warehouseIds: [W2], roleId: role('WAREHOUSE', ['notification:read', 'stocktake:read', 'stocktake:update']) },
];

function q(value) {
  const chain = { then: (ok, fail) => Promise.resolve(value).then(ok, fail) };
  for (const key of ['populate', 'session', 'select', 'sort', 'skip', 'limit', 'lean']) chain[key] = () => chain;
  chain.cursor = () => (async function* () {
    for (const row of Array.isArray(value) ? value : []) yield row;
  }());
  return chain;
}

function matchesUserFilter(user, filter = {}) {
  if (filter.isActive != null && user.isActive !== filter.isActive) return false;
  if (filter._id) {
    if (typeof filter._id === 'object' && Array.isArray(filter._id.$in)) {
      return filter._id.$in.some(x => String(x) === String(user._id));
    }
    return String(filter._id) === String(user._id);
  }
  return true;
}

function setupHarness({ event, op, slip, plan = null }) {
  const inserted = [];
  const dedup = new Set();

  mock.method(m.SystemEvent, 'findOneAndUpdate', async () => event);
  mock.method(m.SystemEvent, 'updateOne', async () => ({ modifiedCount: 1 }));
  mock.method(m.OperationRecord, 'findById', () => q(op));
  mock.method(m.Stocktake, 'findById', () => q({ ...slip, header: { scopeLocationIds: [], settledLines: [], recountLines: [], countReasons: [], ...slip.header } }));
  if (plan) mock.method(m.StocktakePlan, 'findById', () => q(plan));

  for (const Model of [m.StocktakeSnapshot, m.StocktakeCount, m.StocktakeLocationLock, m.Warehouse, m.WarehouseLocation, m.ProductBatch, m.Product, m.Conversion, m.Uom]) {
    mock.method(Model, 'find', () => q([]));
  }

  mock.method(m.User, 'find', (filter = {}) => q(usersList.filter(u => matchesUserFilter(u, filter))));
  mock.method(m.Notification, 'updateOne', async (query, update) => {
    if (dedup.has(query.dedupKey)) return { upsertedCount: 0 };
    dedup.add(query.dedupKey);
    inserted.push(update.$setOnInsert);
    return { upsertedCount: 1 };
  });

  return inserted;
}

const baseSlip = (overrides = {}) => ({
  _id: SLIP_ID,
  id: SLIP_ID,
  documentNo: 'ST-W1-261201-000001',
  workflowStatus: 'PLANNED',
  version: 1,
  createdBy: OWNER_ID,
  header: {
    warehouseId: W1,
    reason: 'Kiểm kê định kỳ khu A',
    scopeVersion: 1,
    assignedCounterIds: [COUNTER_1],
    ...(overrides.header ?? {}),
  },
  ...overrides,
  header: {
    warehouseId: W1,
    reason: 'Kiểm kê định kỳ khu A',
    scopeVersion: 1,
    assignedCounterIds: [COUNTER_1],
    ...(overrides.header ?? {}),
  },
});

test('CREATE_STOCKTAKE notifies only assigned counters, skipping actor and unassigned users', async () => {
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-create', eventType: 'CREATE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 1,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:00:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip(),
  });

  assert.equal(await processNotificationEvent(new Date('2026-12-01T00:00:00Z')), true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].recipientId, COUNTER_1);
  assert.equal(inserted[0].title, 'Phiếu kiểm kê mới được phân công');
  assert.equal(inserted[0].message, 'ST-W1-261201-000001 · Kiểm kê định kỳ khu A');
  assert.equal(inserted[0].sourceType, 'stocktakes');
  assert.equal(inserted[0].sourceId, SLIP_ID);
});

test('GENERATE_STOCKTAKE_FROM_PLAN resolves generated slip from resultRefs and notifies assigned counters', async () => {
  const plan = { _id: PLAN_ID, version: 2, header: { warehouseId: W1, title: 'Kế hoạch tháng 12' } };
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-gen', eventType: 'GENERATE_STOCKTAKE_FROM_PLAN',
      sourceType: 'stocktake_plans', sourceId: PLAN_ID, sourceVersion: 2,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:00:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [{ documentType: 'stocktakes', documentId: SLIP_ID }] },
    plan,
    slip: baseSlip({ header: { assignedCounterIds: [COUNTER_1, COUNTER_2] } }),
  });

  assert.equal(await processNotificationEvent(new Date('2026-12-01T00:00:00Z')), true);
  assert.deepEqual(inserted.map(n => n.recipientId), [COUNTER_1, COUNTER_2]);
  assert.equal(inserted[0].sourceType, 'stocktakes');
  assert.equal(inserted[0].sourceId, SLIP_ID);
  assert.equal(inserted[0].title, 'Phiếu kiểm kê định kỳ mới được tạo');
});

test('ACTIVATE_STOCKTAKE notifies owner and other assigned counters while skipping activator', async () => {
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-activate', eventType: 'ACTIVATE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 2,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:05:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: COUNTER_1, resultRefs: [] },
    slip: baseSlip({ workflowStatus: 'COUNTING', version: 2, header: { assignedCounterIds: [COUNTER_1, COUNTER_2] } }),
  });

  assert.equal(await processNotificationEvent(new Date('2026-12-01T00:00:00Z')), true);
  assert.deepEqual(inserted.map(n => n.recipientId).sort(), [OWNER_ID, COUNTER_2].sort());
  assert.equal(inserted[0].title, 'Phiếu kiểm kê đã bắt đầu đếm');
});

test('RECONCILE_STOCKTAKE notifies owner without duplicating createdBy and skips counter actor', async () => {
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-reconcile', eventType: 'RECONCILE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 3,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:10:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: COUNTER_1, resultRefs: [] },
    slip: baseSlip({ workflowStatus: 'RECONCILING', version: 3 }),
  });

  assert.equal(await processNotificationEvent(new Date('2026-12-01T00:00:00Z')), true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].recipientId, OWNER_ID);
  assert.equal(inserted[0].title, 'Phiếu kiểm kê chờ duyệt chênh lệch');
});

test('RECOUNT_STOCKTAKE_LINES notifies assigned counters with count and recount note', async () => {
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-recount', eventType: 'RECOUNT_STOCKTAKE_LINES',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 4,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:15:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip({
      workflowStatus: 'COUNTING',
      version: 4,
      header: {
        recountLines: [
          { snapshotId: id(50), afterAttemptNo: 1, note: 'Đếm lại lô L17' },
          { snapshotId: id(51), afterAttemptNo: 1 },
        ],
      },
    }),
  });

  assert.equal(await processNotificationEvent(new Date('2026-12-01T00:00:00Z')), true);
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].recipientId, COUNTER_1);
  assert.equal(inserted[0].title, 'Phiếu kiểm kê được yêu cầu đếm lại');
  assert.equal(inserted[0].message, 'ST-W1-261201-000001 · Cần đếm lại 2 dòng: Đếm lại lô L17');
});

test('CLOSE_STOCKTAKE distinguishes partial approval and full completion', async () => {
  const partial = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-close-part', eventType: 'CLOSE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 5,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:20:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip({ workflowStatus: 'RECONCILING', version: 5 }),
  });
  await processNotificationEvent(new Date('2026-12-01T00:00:00Z'));
  assert.equal(partial[0].title, 'Phiếu kiểm kê đã được duyệt một phần chênh lệch');

  mock.restoreAll();
  const full = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-close-full', eventType: 'CLOSE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 6,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:25:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip({ workflowStatus: 'COMPLETED', version: 6 }),
  });
  await processNotificationEvent(new Date('2026-12-01T00:00:00Z'));
  assert.equal(full[0].title, 'Phiếu kiểm kê đã được duyệt và hoàn tất');
});

test('CANCEL_STOCKTAKE notifies counters with cancelReason and safely ignores empty userIds', async () => {
  const inserted = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-cancel', eventType: 'CANCEL_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 7,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:30:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip({ workflowStatus: 'CANCELLED', version: 7, cancelReason: 'Tạo nhầm kho' }),
  });

  await processNotificationEvent(new Date('2026-12-01T00:00:00Z'));
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].recipientId, COUNTER_1);
  assert.equal(inserted[0].title, 'Phiếu kiểm kê đã bị hủy');
  assert.equal(inserted[0].message, 'ST-W1-261201-000001 · Lý do: Tạo nhầm kho');

  mock.restoreAll();
  const none = setupHarness({
    event: {
      _id: EV_ID, eventKey: 'ev-cancel-empty', eventType: 'CREATE_STOCKTAKE',
      sourceType: 'stocktakes', sourceId: SLIP_ID, sourceVersion: 1,
      payload: { operationId: OP_ID }, occurredAt: new Date('2026-12-01T06:35:00Z'), attempts: 1,
    },
    op: { _id: OP_ID, actorId: OWNER_ID, resultRefs: [] },
    slip: baseSlip({ header: { assignedCounterIds: [] } }),
  });
  await processNotificationEvent(new Date('2026-12-01T00:00:00Z'));
  assert.equal(none.length, 0);
});
