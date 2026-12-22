import assert from 'node:assert/strict';
import test from 'node:test';
import { CustomerRequest, TransferOrder } from '../../../src/models/runtime.js';
import { notificationMail } from '../../../src/modules/notifications/email.js';
import { resolveSource, rules } from '../../../src/modules/notifications/rules.js';
import { notificationHref, isOperationalNotification } from '../../../src/modules/notifications/sources.js';
import { mockTransaction, read } from '../../helpers/unit-persistence.js';
import { id, warehouse } from '../../helpers/unit-purchasing.js';

test('notificationMail giữ đúng phiếu và bước kiểm hàng khi gửi thư từ hàng đợi', (t) => {
  const original = process.env;
  process.env = { ...original, NODE_ENV: 'production', MAIL_TRANSPORT: 'smtp', APP_URL: 'https://kho.example.test/' };
  t.after(() => { process.env = original; });
  const notice = { sourceType: 'customer_returns', sourceId: 'CR-1', targetAction: 'inspect', title: 'Kiểm hàng' };
  const render = () => notificationMail(notice, { fullName: 'An' }).text;
  assert.ok(render().includes('https://kho.example.test/returns/CR-1?inspection=inspect'));
  process.env.APP_URL = 'http://localhost:5173';
  assert.ok(render().includes('https://wmsd.tanthuong.workers.dev/returns/CR-1?inspection=inspect'));
  delete process.env.NODE_ENV;
  assert.doesNotMatch(render(), /localhost/);
  assert.ok(render().includes('https://wmsd.tanthuong.workers.dev/returns/CR-1?inspection=inspect'));
  assert.doesNotMatch(notificationMail({ title: 'Thông báo chung' }, { fullName: 'An' }).text, /https?:/);
});

test('rejection and revision notify only the creator with distinct outcomes', () => {
  for (const key of ['REVIEW_CR_REQUEST', 'REVIEW_SR_REQUEST']) {
    for (const resultCode of ['REJECTED', 'DRAFT']) {
      const notices = rules[key]({ op: { resultCode }, doc: { createdBy: 'author' } });
      assert.equal(notices.length, 1);
      assert.equal(notices[0].userId, 'author');
      assert.match(notices[0].title, resultCode === 'REJECTED' ? /từ chối/ : /yêu cầu sửa/);
    }
  }
});

test('return notifications open the action while requester updates open the parent', () => {
  const customer = { sourceType: 'customer_returns', sourceId: 'CR-1', type: 'REVIEW_CR_REQUEST' };
  assert.equal(notificationHref(customer), '/returns/CR-1');
  assert.equal(notificationHref({ ...customer, targetAction: 'inspect' }), '/returns/CR-1?inspection=inspect');
  assert.equal(notificationHref({ sourceType: 'goods_receipts', sourceId: 'PNKT-1', type: 'INSPECT_CR' }),
    '/receipts/PNKT-1?kind=CUSTOMER_RETURN');
});

test('the operational inbox keeps putaway and return receipts', () => {
  assert.equal(isOperationalNotification({ sourceType: 'transfer_orders', sourceId: 'T-2' }), true);
  assert.equal(isOperationalNotification({ sourceType: 'goods_receipts', sourceId: 'PNKT-1', type: 'INSPECT_CR' }), true);
});

test('event-types.js exports NOTIFICATION_RULE_EVENT_TYPES matching Object.keys(rules)', async () => {
  const eventTypesMod = await import('../../../src/modules/notifications/event-types.js');
  assert.ok(eventTypesMod.NOTIFICATION_RULE_EVENT_TYPES instanceof Set);
  assert.deepEqual(
    [...eventTypesMod.NOTIFICATION_RULE_EVENT_TYPES].sort(),
    Object.keys(rules).sort(),
  );
});

test('Q1 RR rules do not duplicate request-approval notifications', () => {
  assert.equal(Object.hasOwn(rules, 'CREATE_REPLENISHMENT'), false);
  assert.equal(Object.hasOwn(rules, 'SUBMIT_REPLENISHMENT'), false);

  const edited = rules.UPDATE_REPLENISHMENT({
    op: { statusBefore: 'APPROVED' },
    doc: { documentNo: 'YCBS-1', header: { warehouseId: warehouse._id } },
  });
  assert.equal(edited.length, 1);
  assert.equal(edited[0].permission, 'purchase_order:create');

  const approved = rules.REVIEW_REPLENISHMENT({
    op: { resultCode: 'APPROVED' },
    doc: { createdBy: id(), header: { warehouseId: warehouse._id } },
  });
  assert.equal(approved.length, 1);
  assert.equal(approved[0].permission, 'purchase_order:create');

  const rejected = rules.REVIEW_REPLENISHMENT({
    op: { resultCode: 'REJECTED' },
    doc: { createdBy: id(), header: { warehouseId: warehouse._id } },
  });
  assert.deepEqual(rejected, []);
});

test('Q3a RELEASE_GOODS_ISSUE notifies warehouse staff only for DIRECT sales issues', async (t) => {
  mockTransaction(t);
  read(t, CustomerRequest, 'findById', { documentNo: 'YCKH-1' });
  assert.equal(typeof rules.RELEASE_GOODS_ISSUE, 'function');

  const direct = await rules.RELEASE_GOODS_ISSUE({
    doc: { documentNo: 'PXB-1', header: { fulfillmentMode: 'DIRECT', warehouseId: warehouse._id, customerRequestId: 'YCKH-1' } },
  });
  assert.equal(direct.length, 1);
  assert.equal(direct[0].roleCode, 'WAREHOUSE');
  assert.equal(direct[0].permission, 'goods_issue:post');
  assert.equal(direct[0].title, 'Phiếu xuất bán chờ xuất kho');
  assert.match(direct[0].message, /PXB-1/);
  assert.match(direct[0].message, /YCKH-1/);

  const manual = await rules.RELEASE_GOODS_ISSUE({
    doc: { documentNo: 'PXK-1', header: { fulfillmentMode: 'MANUAL', warehouseId: warehouse._id } },
  });
  assert.deepEqual(manual, []);
});

test('Q3a CANCEL_GOODS_ISSUE and POST_GOODS_ISSUE notify both issue creator and CRQ creator', async (t) => {
  mockTransaction(t);
  const salesA = id();
  const salesB = id();
  read(t, CustomerRequest, 'findById', { documentNo: 'YCKH-2', createdBy: salesB });
  assert.equal(typeof rules.CANCEL_GOODS_ISSUE, 'function');

  const doc = {
    documentNo: 'PXB-2',
    createdBy: salesA,
    cancelReason: 'Hết xe',
    header: { fulfillmentMode: 'DIRECT', warehouseId: warehouse._id, customerRequestId: 'YCKH-2' },
  };
  const cancelled = await rules.CANCEL_GOODS_ISSUE({ doc });
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0].title, 'Phiếu xuất bán đã bị hủy');
  assert.match(cancelled[0].message, /Hết xe/);
  assert.deepEqual(cancelled[0].userIds.map(String).sort(), [String(salesA), String(salesB)].sort());

  const posted = await rules.POST_GOODS_ISSUE({ doc });
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].userIds.map(String).sort(), [String(salesA), String(salesB)].sort());
});

test('Q3b POST_OTHER_RECEIPT resolves to the created putaway transfer order', async (t) => {
  mockTransaction(t);
  assert.equal(typeof rules.POST_OTHER_RECEIPT, 'function');
  const task = {
    _id: 'LCV-1',
    documentNo: 'LCV-1',
    version: 1,
    header: { warehouseId: warehouse._id, taskKind: 'PUTAWAY' },
  };
  read(t, TransferOrder, 'findOne', task);

  const source = await resolveSource(
    { eventType: 'POST_OTHER_RECEIPT', sourceType: 'goods_receipts', sourceId: 'PNK-1' },
    { resultRefs: [{ documentType: 'transfer_orders', documentId: 'LCV-1' }] },
  );
  assert.ok(source);
  assert.equal(source.sourceType, 'transfer_orders');
  assert.equal(source.sourceId, 'LCV-1');

  const notices = rules.POST_OTHER_RECEIPT({ ...source, op: {} });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].roleCode, 'WAREHOUSE');
  assert.equal(notices[0].permission, 'stock_transfer:receive');
  assert.equal(notices[0].includeActor, true);
});

test('Q3b RECEIVE_CR and INSPECT_AND_RECEIVE_CR notify requester and warehouse putaway task', async (t) => {
  mockTransaction(t);
  const task = {
    _id: 'LCV-2',
    documentNo: 'LCV-2',
    version: 2,
    header: { warehouseId: warehouse._id, taskKind: 'PUTAWAY' },
  };
  read(t, TransferOrder, 'findOne', task);
  const doc = { createdBy: 'sales-1', header: { warehouseId: warehouse._id } };

  for (const [key, op] of [
    ['RECEIVE_CR', { resultCode: 'COMPLETED', resultRefs: [{ documentType: 'transfer_orders', documentId: 'LCV-2' }] }],
    ['INSPECT_AND_RECEIVE_CR', {
      resultRefs: [
        { documentType: 'goods_receipts', documentId: 'PNKT-2' },
        { documentType: 'transfer_orders', documentId: 'LCV-2' },
      ],
    }],
  ]) {
    const notices = await rules[key]({ op, doc });
    assert.equal(notices.length, 2, `${key} should return requester and putaway notices`);
    const requesterNotice = notices.find((n) => n.userId === 'sales-1');
    const putawayNotice = notices.find((n) => n.source?.sourceType === 'transfer_orders');
    assert.ok(requesterNotice);
    assert.equal(requesterNotice.title, 'Đã ghi nhận hàng khách trả');
    assert.ok(putawayNotice);
    assert.equal(putawayNotice.roleCode, 'WAREHOUSE');
    assert.equal(putawayNotice.permission, 'stock_transfer:receive');
    assert.equal(putawayNotice.includeActor, true);
    assert.deepEqual(putawayNotice.source, {
      sourceType: 'transfer_orders',
      sourceId: task._id,
      sourceVersion: task.version,
    });
  }
});

test('Q3c POST_SR notifies creator after stock supplier return dispatch completes', () => {
  assert.equal(typeof rules.POST_SR, 'function');
  const notices = rules.POST_SR({
    doc: { createdBy: 'acc-1', header: { warehouseId: warehouse._id } },
  });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].userId, 'acc-1');
  assert.equal(notices[0].title, 'Đã xuất trả hàng nhà cung cấp');
});
