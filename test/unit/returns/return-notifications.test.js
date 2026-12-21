import assert from 'node:assert/strict';
import test from 'node:test';
import { rules } from '../../../src/modules/notifications/rules.js';
import { notificationHref, isOperationalNotification } from '../../../src/modules/notifications/sources.js';
import { notificationMail } from '../../../src/modules/notifications/email.js';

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
