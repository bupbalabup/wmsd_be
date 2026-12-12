import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationHref, isOperationalNotification } from '../../../src/modules/notifications/sources.js';

test('return notifications open the action while requester updates open the parent', () => {
  const customer = { sourceType: 'customer_returns', sourceId: 'CR-1', type: 'REVIEW_CR_REQUEST' };
  assert.equal(notificationHref(customer), '/returns/CR-1');
  assert.equal(notificationHref({ ...customer, targetAction: 'inspect' }), '/returns/CR-1?inspection=inspect');
  assert.equal(notificationHref({ sourceType: 'goods_receipts', sourceId: 'PNKT-1', type: 'INSPECT_CR' }),
    '/receipts/PNKT-1?kind=CUSTOMER_RETURN');
});

test('the operational inbox hides transfer requests but keeps putaway and return receipts', () => {
  assert.equal(isOperationalNotification({ sourceType: 'warehouse_transfer_requests', sourceId: 'T-1' }), false);
  assert.equal(isOperationalNotification({ sourceType: 'warehouse_transfer_requests', sourceId: 'T-1' }, true), true);
  assert.equal(isOperationalNotification({ sourceType: 'transfer_orders', sourceId: 'T-2' }), true);
  assert.equal(isOperationalNotification({ sourceType: 'goods_receipts', sourceId: 'PNKT-1', type: 'INSPECT_CR' }), true);
});
