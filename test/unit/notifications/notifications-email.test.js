import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import nodemailer from 'nodemailer';
import {
  AppSetting,
  CustomerRequest,
  CustomerReturnReceipt,
  ErrorLog,
  FailedDeliveryReceipt,
  GoodsReceipt,
  InternalTransferRequirement,
  InventoryBalance,
  Notification,
  Product,
  ProductBatch,
  PurchaseOrder,
  ReplenishmentRequest,
  SalesGoodsIssue,
  StockHoldingPoint,
  StockReservation,
  Stocktake,
  StocktakeLocationLock,
  SystemEvent,
  TransferOrder,
  User,
  Warehouse,
  WarehouseLocation,
} from '../../../src/models/runtime.js';
import { errorHandler } from '../../../src/middlewares/errorHandler.js';
import {
  MAX_EMAIL_ATTEMPTS,
  notificationEmailEnabled,
  notificationMail,
  processNotificationEmails,
} from '../../../src/modules/notifications/email.js';
import notificationRoutes from '../../../src/modules/notifications/routes.js';
import { canReadSource } from '../../../src/modules/notifications/sources.js';
import { scanLowStock } from '../../../src/modules/stock-alerts/stock-alert.service.js';
import { monitorOverview } from '../../../src/modules/system/monitor.service.js';
import { notifyCommitmentShortage } from '../../../src/shared/utils/sales-commitment-notifications.js';
import { captureSaves, mockTransaction, query, read } from '../../helpers/unit-persistence.js';
import { actor, id, product, warehouse } from '../../helpers/unit-purchasing.js';

function withEnv(t, patch) {
  const previous = {};
  for (const [key, value] of Object.entries(patch)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function getPath(obj, path) {
  return path.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function setPath(obj, path, value) {
  const parts = path.split('.');
  let current = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (current[parts[i]] == null || typeof current[parts[i]] !== 'object') current[parts[i]] = {};
    current = current[parts[i]];
  }
  current[parts.at(-1)] = value;
}

function unsetPath(obj, path) {
  const parts = path.split('.');
  let current = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (current == null || typeof current !== 'object') return;
    current = current[parts[i]];
  }
  if (current && typeof current === 'object') delete current[parts.at(-1)];
}

function matchesCondition(actual, expected) {
  if (expected && typeof expected === 'object' && !(expected instanceof Date) && !Array.isArray(expected)) {
    for (const [op, operand] of Object.entries(expected)) {
      if (op === '$lt' && !(actual != null && actual < operand)) return false;
      if (op === '$lte' && !(actual != null && actual <= operand)) return false;
      if (op === '$ne' && actual === operand) return false;
      if (op === '$in' && !operand.includes(actual)) return false;
      if (op === '$exists' && (actual !== undefined) !== operand) return false;
    }
    return true;
  }
  if (expected === null) return actual == null;
  return actual === expected;
}

function matchesFilter(doc, filter = {}) {
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or') {
      if (!value.some((branch) => matchesFilter(doc, branch))) return false;
      continue;
    }
    if (key === '$and') {
      if (!value.every((branch) => matchesFilter(doc, branch))) return false;
      continue;
    }
    if (!matchesCondition(getPath(doc, key), value)) return false;
  }
  return true;
}

function applyUpdate(doc, update = {}) {
  for (const [key, value] of Object.entries(update.$set ?? {})) setPath(doc, key, value);
  for (const [key, delta] of Object.entries(update.$inc ?? {})) setPath(doc, key, (getPath(doc, key) ?? 0) + delta);
  for (const key of Object.keys(update.$unset ?? {})) unsetPath(doc, key);
}

function mockNotificationQueue(t, rows) {
  const store = rows.map((row) => structuredClone(row));
  t.mock.method(Notification, 'findOneAndUpdate', (filter, update) => {
    const candidates = store
      .filter((row) => matchesFilter(row, filter))
      .sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt));
    const target = candidates[0] ?? null;
    if (target) applyUpdate(target, update);
    return query(target ? structuredClone(target) : null);
  });
  t.mock.method(Notification, 'updateOne', (filter, update) => {
    const target = store.find((row) => matchesFilter(row, filter));
    if (target) {
      applyUpdate(target, update);
      return query({ matchedCount: 1, modifiedCount: 1 });
    }
    return query({ matchedCount: 0, modifiedCount: 0 });
  });
  return store;
}

function notificationDoc(overrides = {}) {
  return {
    _id: id(),
    recipientId: id(),
    type: 'CONFIRM_PURCHASE_ORDER',
    eventKey: 'ev-1',
    dedupKey: `dedup-${id()}`,
    sourceType: 'purchase_orders',
    sourceId: 'ĐMH-KTEST-261211-000001',
    sourceVersion: 1,
    warehouseIds: [warehouse._id],
    title: 'Đơn mua hàng đã xác nhận',
    message: 'ĐMH-KTEST-261211-000001',
    occurredAt: new Date('2026-12-21T08:00:00.000Z'),
    readAt: null,
    archivedAt: null,
    emailDelivery: { status: 'PENDING', attempts: 0 },
    ...overrides,
  };
}

test('schema Notification hỗ trợ PROCESSING, lease fields và các index chạy nền', async () => {
  const doc = new Notification({
    ...notificationDoc(),
    emailDelivery: {
      status: 'PROCESSING',
      attempts: 1,
      leaseToken: 'tok-1',
      leaseUntil: new Date('2026-12-21T08:02:00.000Z'),
      nextAttemptAt: new Date('2026-12-21T08:05:00.000Z'),
    },
  });
  await doc.validate();

  const indexSpecs = Notification.schema.indexes().map(([spec]) => spec);
  assert.ok(
    indexSpecs.some(
      (spec) =>
        spec['emailDelivery.status'] === 1 &&
        spec.archivedAt === 1 &&
        spec['emailDelivery.nextAttemptAt'] === 1 &&
        spec.occurredAt === 1,
    ),
    'Thiếu index emailDelivery cho worker gửi email',
  );
  assert.ok(
    indexSpecs.some(
      (spec) => spec.conditionKey === 1 && spec.conditionState === 1 && spec.recipientId === 1,
    ),
    'Thiếu index conditionKey/conditionState/recipientId cho scanLowStock',
  );
});

test('notificationEmailEnabled yêu cầu MAIL_FROM hoặc SMTP_USER khi dùng SMTP', () => {
  assert.equal(notificationEmailEnabled({ SMTP_HOST: 'smtp.example.com' }), false);
  assert.equal(
    notificationEmailEnabled({ SMTP_HOST: 'smtp.example.com', MAIL_FROM: 'no-reply@example.com' }),
    true,
  );
  assert.equal(
    notificationEmailEnabled({
      SMTP_HOST: 'smtp.example.com',
      MAIL_FROM: 'no-reply@example.com',
      NOTIFICATION_EMAIL: 'off',
    }),
    false,
  );
});

test('notificationMail chặn localhost ở production và fallback về productionAppUrl', (t) => {
  withEnv(t, { NODE_ENV: 'production', APP_URL: 'http://localhost:5173' });
  const mail = notificationMail(notificationDoc(), { fullName: 'Nguyễn An' });
  assert.match(mail.text, /https:\/\/wmsd\.tanthuong\.workers\.dev\//);
  assert.doesNotMatch(mail.text, /localhost/);
});

test('processNotificationEmails bỏ qua khi thông báo in-app đã đọc (Q4)', async (t) => {
  withEnv(t, { MAIL_TRANSPORT: 'console', NOTIFICATION_EMAIL: undefined });
  mockTransaction(t);
  const recipient = { ...actor('OWNER'), fullName: 'Chủ cửa hàng', email: 'owner@example.test' };
  const row = notificationDoc({ recipientId: recipient._id, readAt: new Date('2026-12-21T08:01:00.000Z') });
  const store = mockNotificationQueue(t, [row]);
  read(t, User, 'findById', recipient);
  read(t, PurchaseOrder, 'findOne', { header: { warehouseId: warehouse._id } });
  const infoSpy = t.mock.method(console, 'info', () => {});

  await processNotificationEmails(5);
  assert.equal(infoSpy.mock.callCount(), 0);
  assert.equal(store[0].emailDelivery.status, 'SKIPPED');
});

test('processNotificationEmails bỏ qua khi người nhận mất quyền đọc nguồn', async (t) => {
  withEnv(t, { MAIL_TRANSPORT: 'console', NOTIFICATION_EMAIL: undefined });
  mockTransaction(t);
  const recipient = { ...actor('WAREHOUSE', []), fullName: 'Thủ kho', email: 'kho@example.test' };
  const row = notificationDoc({
    recipientId: recipient._id,
    type: 'POST_PURCHASE_RECEIPT',
    sourceType: 'transfer_orders',
    sourceId: 'LCV-KTEST-261211-000001',
    warehouseIds: [warehouse._id],
  });
  const store = mockNotificationQueue(t, [row]);
  read(t, User, 'findById', recipient);
  read(t, TransferOrder, 'findById', {
    _id: row.sourceId,
    header: { warehouseId: warehouse._id, taskKind: 'PUTAWAY', requirementId: 'YCNB-1' },
  });
  const infoSpy = t.mock.method(console, 'info', () => {});

  await processNotificationEmails(5);
  assert.equal(infoSpy.mock.callCount(), 0);
  assert.equal(store[0].emailDelivery.status, 'SKIPPED');
});

test('processNotificationEmails dùng lease để chống gửi trùng khi chạy đồng thời', async (t) => {
  withEnv(t, {
    MAIL_TRANSPORT: undefined,
    SMTP_HOST: 'smtp.example.test',
    MAIL_FROM: 'no-reply@example.test',
    NOTIFICATION_EMAIL: undefined,
  });
  mockTransaction(t);
  const recipient = { ...actor('OWNER'), fullName: 'Chủ cửa hàng', email: 'owner@example.test' };
  const row = notificationDoc({ recipientId: recipient._id });
  const store = mockNotificationQueue(t, [row]);
  read(t, User, 'findById', recipient);
  read(t, PurchaseOrder, 'findOne', { header: { warehouseId: warehouse._id } });

  let sendCount = 0;
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => {
      sendCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    close: () => {},
  }));

  await Promise.all([processNotificationEmails(1), processNotificationEmails(1)]);
  assert.equal(sendCount, 1);
  assert.equal(store[0].emailDelivery.status, 'SENT');
  assert.equal(store[0].emailDelivery.leaseToken, undefined);
});

test('processNotificationEmails lỗi 550 người nhận đặt FAILED và vẫn gửi thư kế tiếp bằng cùng 1 transport', async (t) => {
  withEnv(t, {
    MAIL_TRANSPORT: undefined,
    SMTP_HOST: 'smtp.example.test',
    MAIL_FROM: 'no-reply@example.test',
    NOTIFICATION_EMAIL: undefined,
  });
  mockTransaction(t);
  const recipient = { ...actor('OWNER'), fullName: 'Chủ cửa hàng', email: 'owner@example.test' };
  const row1 = notificationDoc({ recipientId: recipient._id, occurredAt: new Date('2026-12-21T08:00:00.000Z') });
  const row2 = notificationDoc({ recipientId: recipient._id, occurredAt: new Date('2026-12-21T08:01:00.000Z') });
  const store = mockNotificationQueue(t, [row1, row2]);
  read(t, User, 'findById', recipient);
  read(t, PurchaseOrder, 'findOne', { header: { warehouseId: warehouse._id } });

  let transportCreated = 0;
  let transportClosed = 0;
  let callIndex = 0;
  t.mock.method(nodemailer, 'createTransport', () => {
    transportCreated += 1;
    return {
      sendMail: async () => {
        callIndex += 1;
        if (callIndex === 1) {
          const err = new Error('550 User unknown');
          err.responseCode = 550;
          throw err;
        }
      },
      close: () => {
        transportClosed += 1;
      },
    };
  });
  t.mock.method(console, 'error', () => {});

  await processNotificationEmails(2);
  assert.equal(store[0].emailDelivery.status, 'FAILED');
  assert.equal(store[1].emailDelivery.status, 'SENT');
  assert.equal(transportCreated, 1);
  assert.equal(transportClosed, 1);
});

test('processNotificationEmails lỗi tạm thời đặt lại PENDING kèm nextAttemptAt và break batch; đủ lượt thì FAILED', async (t) => {
  withEnv(t, {
    MAIL_TRANSPORT: undefined,
    SMTP_HOST: 'smtp.example.test',
    MAIL_FROM: 'no-reply@example.test',
    NOTIFICATION_EMAIL: undefined,
  });
  mockTransaction(t);
  const recipient = { ...actor('OWNER'), fullName: 'Chủ cửa hàng', email: 'owner@example.test' };
  const row1 = notificationDoc({ recipientId: recipient._id, occurredAt: new Date('2026-12-21T08:00:00.000Z') });
  const row2 = notificationDoc({ recipientId: recipient._id, occurredAt: new Date('2026-12-21T08:01:00.000Z') });
  const store = mockNotificationQueue(t, [row1, row2]);
  read(t, User, 'findById', recipient);
  read(t, PurchaseOrder, 'findOne', { header: { warehouseId: warehouse._id } });
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async () => {
      const err = new Error('connection timeout');
      err.code = 'ECONNECTION';
      throw err;
    },
    close: () => {},
  }));
  t.mock.method(console, 'error', () => {});

  const before = Date.now();
  await processNotificationEmails(2);
  assert.equal(store[0].emailDelivery.status, 'PENDING');
  assert.ok(store[0].emailDelivery.nextAttemptAt instanceof Date);
  assert.ok(store[0].emailDelivery.nextAttemptAt.getTime() > before);
  assert.equal(store[0].emailDelivery.leaseToken, undefined);
  assert.equal(store[0].emailDelivery.leaseUntil, undefined);
  assert.equal(store[1].emailDelivery.attempts, 0);

  store[0].emailDelivery.attempts = MAX_EMAIL_ATTEMPTS - 1;
  store[0].emailDelivery.nextAttemptAt = new Date(0);
  await processNotificationEmails(1);
  assert.equal(store[0].emailDelivery.status, 'FAILED');
});

test('canReadSource dùng truy vấn nhẹ không gọi full DTO cho PO, putaway, stocktake, GI, RR và receipt', async (t) => {
  mockTransaction(t);
  const owner = actor('OWNER', []);
  const wh = actor('WAREHOUSE', [warehouse._id]);
  const sales = actor('SALES', [warehouse._id]);

  // Purchase order: chỉ chạm PurchaseOrder.findOne
  read(t, PurchaseOrder, 'findOne', { header: { warehouseId: warehouse._id } });
  assert.equal(await canReadSource(wh, { sourceType: 'purchase_orders', sourceId: 'ĐMH-1', warehouseIds: [warehouse._id] }), true);

  // Putaway transfer order: chỉ chạm TransferOrder.findById + InternalTransferRequirement.exists
  read(t, TransferOrder, 'findById', { _id: 'LCV-1', header: { warehouseId: warehouse._id, taskKind: 'PUTAWAY', requirementId: 'YCNB-1' } });
  read(t, InternalTransferRequirement, 'exists', { _id: 'YCNB-1' });
  assert.equal(await canReadSource(wh, { sourceType: 'transfer_orders', sourceId: 'LCV-1', warehouseIds: [warehouse._id] }), true);

  // Stocktake: chỉ chạm Stocktake.findById
  read(t, Stocktake, 'findById', { header: { warehouseId: warehouse._id } });
  assert.equal(await canReadSource(wh, { sourceType: 'stocktakes', sourceId: 'KK-1', warehouseIds: [warehouse._id] }), true);

  // Sales goods issue DIRECT: chỉ chạm SalesGoodsIssue.findById + CustomerRequest.findById
  read(t, SalesGoodsIssue, 'findById', {
    workflowStatus: 'RELEASED',
    createdBy: sales._id,
    header: { fulfillmentMode: 'DIRECT', warehouseId: warehouse._id, customerRequestId: 'YCKH-1' },
  });
  read(t, CustomerRequest, 'findById', { createdBy: sales._id, header: { warehouseId: warehouse._id } });
  assert.equal(await canReadSource(sales, { sourceType: 'sales_goods_issues', sourceId: 'PXB-1', warehouseIds: [warehouse._id] }), true);

  // Replenishment request: chỉ chạm ReplenishmentRequest.findById
  read(t, ReplenishmentRequest, 'findById', {
    workflowStatus: 'DRAFT',
    createdBy: sales._id,
    header: { warehouseId: warehouse._id },
  });
  assert.equal(await canReadSource(owner, { sourceType: 'replenishment_requests', sourceId: 'YCBS-1', warehouseIds: [warehouse._id] }), false);
  assert.equal(await canReadSource(sales, { sourceType: 'replenishment_requests', sourceId: 'YCBS-1', warehouseIds: [warehouse._id] }), true);

  // Customer return receipt & other receipt: truy vấn nhẹ
  read(t, CustomerReturnReceipt, 'findById', { header: { warehouseId: warehouse._id, returnId: 'ĐTK-1' } });
  assert.equal(
    await canReadSource(wh, { sourceType: 'goods_receipts', sourceId: 'PNKT-1', type: 'INSPECT_CR', warehouseIds: [warehouse._id] }),
    true,
  );
  read(t, GoodsReceipt, 'findById', { header: { warehouseId: warehouse._id } });
  assert.equal(
    await canReadSource(wh, { sourceType: 'goods_receipts', sourceId: 'PNK-1', type: 'APPROVE_OTHER_RECEIPT', warehouseIds: [warehouse._id] }),
    true,
  );
});

test('routes /unread-count và /read-all trả HTTP 400 khi tham số view không hợp lệ', async (t) => {
  withEnv(t, { JWT_SECRET: 'unit-test-secret-for-notifications-routes' });
  mockTransaction(t);
  const wh = { ...actor('WAREHOUSE', [warehouse._id]), $clone() { return this; } };
  read(t, User, 'findById', wh);
  read(t, User, 'find', [wh]);
  t.mock.method(Notification, 'find', () => {
    const chain = query([]);
    chain.cursor = () => ({
      async *[Symbol.asyncIterator]() {},
      close: async () => {},
    });
    return chain;
  });
  const token = jwt.sign({ userId: String(wh._id) }, process.env.JWT_SECRET);

  const app = express();
  app.use('/api/notifications', notificationRoutes);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/notifications`;
  const headers = { Authorization: `Bearer ${token}` };

  const countRes = await fetch(`${base}/unread-count?view=invalid`, { headers });
  assert.equal(countRes.status, 400);

  const readAllRes = await fetch(`${base}/read-all?view=invalid`, { method: 'POST', headers });
  assert.equal(readAllRes.status, 400);
});

test('scanLowStock chỉ gửi cho OWNER và WAREHOUSE và dùng tên kho (Q2)', async (t) => {
  mockTransaction(t);
  const wh = { _id: id(), code: 'K01', name: 'Kho Gạch Chính', isActive: true };
  read(t, AppSetting, 'findOne', null);
  read(t, Product, 'find', [{
    _id: product._id,
    sku: 'GACH-01',
    name: 'Gạch 60x60',
    baseUnit: 'Viên',
    stockThresholds: [{ warehouseId: wh._id, minimumQty: '10', targetQty: '20' }],
  }]);
  read(t, Warehouse, 'find', [wh]);
  for (const Model of [
    WarehouseLocation,
    ProductBatch,
    StockHoldingPoint,
    InventoryBalance,
    StockReservation,
    CustomerRequest,
    SalesGoodsIssue,
    FailedDeliveryReceipt,
    StocktakeLocationLock,
  ]) {
    read(t, Model, 'find', []);
  }
  const owner = actor('OWNER', []);
  const whStaff = actor('WAREHOUSE', [wh._id]);
  const sales = actor('SALES', [wh._id]);
  const accountant = actor('ACCOUNTANT', [wh._id]);
  read(t, User, 'find', [owner, whStaff, sales, accountant]);
  read(t, Notification, 'exists', null);
  const updateSpy = t.mock.method(Notification, 'updateOne', () => query({ upsertedCount: 1 }));

  await scanLowStock(new Date('2026-12-21T08:00:00.000Z'));

  const recipientIds = updateSpy.mock.calls.map((call) => String(call.arguments[1].$setOnInsert.recipientId));
  assert.deepEqual(recipientIds.sort(), [String(owner._id), String(whStaff._id)].sort());
  for (const call of updateSpy.mock.calls) {
    const title = call.arguments[1].$setOnInsert.title;
    assert.match(title, /Kho Gạch Chính/);
    assert.doesNotMatch(title, /tại K01$/);
  }
});

test('notifyCommitmentShortage bỏ qua user bị khóa, gắn warehouseIds và giữ emailDelivery SKIPPED (Q1)', async (t) => {
  mockTransaction(t);
  const inactiveSales = { ...actor('SALES', [warehouse._id]), isActive: false };
  const activeSales = actor('SALES', [warehouse._id]);
  const orderInactive = {
    _id: 'YCKH-KTEST-261211-000001',
    documentNo: 'YCKH-KTEST-261211-000001',
    version: 1,
    createdBy: inactiveSales._id,
    header: { warehouseId: warehouse._id },
    items: [{ _id: id(), productId: product._id, qtyBase: '20', closedShortQtyBase: '0', productNameSnapshot: product.name }],
  };
  const orderActive = {
    _id: 'YCKH-KTEST-261211-000002',
    documentNo: 'YCKH-KTEST-261211-000002',
    version: 1,
    createdBy: activeSales._id,
    header: { warehouseId: warehouse._id },
    items: [{ _id: id(), productId: product._id, qtyBase: '20', closedShortQtyBase: '0', productNameSnapshot: product.name }],
  };
  read(t, CustomerRequest, 'find', [orderInactive, orderActive]);
  read(t, CustomerRequest, 'distinct', []);
  read(t, Warehouse, 'find', [warehouse]);
  read(t, Product, 'distinct', [product._id]);
  read(t, WarehouseLocation, 'find', []);
  read(t, ProductBatch, 'find', []);
  read(t, PurchaseOrder, 'find', []);
  read(t, SalesGoodsIssue, 'find', []);
  read(t, Notification, 'exists', null);
  read(t, User, 'find', [inactiveSales, activeSales]);
  const saved = captureSaves(t, Notification);

  await notifyCommitmentShortage([product._id], null);

  assert.equal(saved.length, 1);
  assert.equal(String(saved[0].recipientId), String(activeSales._id));
  assert.deepEqual(saved[0].warehouseIds.map(String), [String(warehouse._id)]);
  assert.equal(saved[0].emailDelivery.status, 'SKIPPED');
});

test('monitorOverview báo đúng notificationWorkerEnabled và lọc rác SystemEvent', async (t) => {
  const admin = actor('ADMIN', []);
  const previousDb = mongoose.connection.db;
  const previousState = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
  Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, get: () => 1 });
  Object.defineProperty(mongoose.connection, 'db', {
    configurable: true,
    value: { admin: () => ({ command: async () => ({ ok: 1 }) }), stats: async () => ({ collections: 10, dataSize: 1024, storageSize: 2048 }) },
  });
  t.after(() => {
    if (previousState) Object.defineProperty(mongoose.connection, 'readyState', previousState);
    Object.defineProperty(mongoose.connection, 'db', { configurable: true, writable: true, value: previousDb });
  });

  read(t, ErrorLog, 'countDocuments', 0);
  read(t, AppSetting, 'findOne', null);
  const notifAgg = t.mock.method(Notification, 'aggregate', async () => []);
  const eventAgg = t.mock.method(SystemEvent, 'aggregate', async () => []);

  withEnv(t, { NOTIFICATIONS_START_AT: undefined });
  const off = await monitorOverview(admin);
  assert.equal(off.background.notificationWorkerEnabled, false);

  const notifMatch = notifAgg.mock.calls[0].arguments[0][0].$match;
  assert.ok(notifMatch['emailDelivery.status'].$in.includes('PROCESSING'));

  const eventMatch = eventAgg.mock.calls[0].arguments[0][0].$match;
  assert.ok(Array.isArray(eventMatch.$or));
  assert.ok(eventMatch.$or.some((branch) => branch.handlerCode === 'BUSINESS_NOTIFICATION' && Array.isArray(branch.eventType?.$in)));
  assert.ok(eventMatch.$or.some((branch) => branch.handlerCode === 'SUPPLIER_ORDER_EMAIL'));

  withEnv(t, { NOTIFICATIONS_START_AT: '2026-12-01T00:00:00.000Z' });
  const on = await monitorOverview(admin);
  assert.equal(on.background.notificationWorkerEnabled, true);
});
