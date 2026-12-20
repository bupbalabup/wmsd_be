import assert from 'node:assert/strict';
import test from 'node:test';
import { AuditLog, User } from '../../../src/models/runtime.js';
import { getAuditLog, listAuditLogs, listQuery } from '../../../src/modules/system/audit-log.service.js';
import { mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, id } from '../../helpers/unit-purchasing.js';

const admin = actor('ADMIN');
const eventId = id();
const event = {
  _id: eventId, action: 'CREATE_ROLE', subjectType: 'roles', subjectId: id(),
  actorId: admin._id, result: 'SUCCESS', changes: [{ field: 'code', before: null, after: 'KHO_PHU' }],
};

test('UTC-BH-036 lọc sự kiện và trả nhãn cùng người thực hiện', async (t) => {
  mockTransaction(t);
  const find = read(t, AuditLog, 'find', [event]);
  read(t, AuditLog, 'countDocuments', 1);
  read(t, User, 'find', [admin]);
  const filter = { action: 'CREATE_ROLE', result: 'SUCCESS' };
  const result = await listAuditLogs(admin, listQuery.parse(filter));
  assert.deepEqual(find.mock.calls[0].arguments[0], filter);
  assert.equal(result.total, 1);
  const [item] = result.items;
  assert.deepEqual([item.actionLabel, item.subjectLabel, item.actor.username], ['Tạo vai trò', 'Vai trò', admin.username]);
});

test('Nhật ký quản trị hiển thị và tìm tên thao tác tiếng Việt, giữ mã gốc để lọc', async t => {
  mockTransaction(t);
  const actions = {
    UPDATE_WAREHOUSE: 'Cập nhật kho',
    CREATE_REPLENISHMENT: 'Tạo yêu cầu mua hàng',
    UPDATE_CUSTOMER_REQUEST: 'Cập nhật yêu cầu khách hàng',
    REOPEN_CUSTOMER_REQUEST: 'Mở lại yêu cầu khách hàng',
    CONFIRM_CUSTOMER_REQUEST: 'Xác nhận yêu cầu khách hàng',
    CANCEL_GOODS_ISSUE: 'Hủy phiếu xuất kho',
  };
  const rows = Object.keys(actions).map(action => ({ ...event, action }));
  const find = read(t, AuditLog, 'find', rows);
  read(t, AuditLog, 'countDocuments', rows.length);
  read(t, User, 'find', [admin]);
  const result = await listAuditLogs(admin, listQuery.parse({}));
  assert.deepEqual(Object.fromEntries(result.items.map(item => [item.action, item.actionLabel])), actions);
  await listAuditLogs(admin, listQuery.parse({ search: 'cập nhật kho' }));
  assert.ok(find.mock.calls[1].arguments[0].$or.some(filter => filter.action?.$in?.includes('UPDATE_WAREHOUSE')));
});

test('UTC-BH-037 vai trò thiếu quyền đọc không truy vấn nhật ký', async (t) => {
  mockTransaction(t);
  const find = read(t, AuditLog, 'find', []);
  await assert.rejects(listAuditLogs(actor('SALES'), listQuery.parse({})), { statusCode: 403 });
  assert.equal(find.mock.callCount(), 0);
});

test('UTC-BH-038 giới hạn trang và giá trị mặc định của bộ lọc', () => {
  assert.deepEqual(listQuery.parse({}), { page: 1, limit: 20 });
  assert.equal(listQuery.parse({ limit: '100' }).limit, 100);
  assert.equal(listQuery.safeParse({ limit: '101' }).success, false);
  assert.equal(listQuery.safeParse({ page: '0' }).success, false);
});

test('UTC-BH-039 đọc chi tiết thay đổi và người thực hiện', async (t) => {
  mockTransaction(t);
  read(t, AuditLog, 'findById', event);
  read(t, User, 'find', [admin]);
  const result = await getAuditLog(admin, String(eventId));
  assert.equal(result.id, String(eventId));
  assert.deepEqual(result.changes, event.changes);
  assert.equal(result.actor.username, admin.username);
});

test('UTC-BH-040 báo 404 cho ID sai hoặc không tồn tại', async (t) => {
  mockTransaction(t);
  const lookup = read(t, AuditLog, 'findById', null);
  await assert.rejects(getAuditLog(admin, 'abc'), { statusCode: 404 });
  assert.equal(lookup.mock.callCount(), 0);
  await assert.rejects(getAuditLog(admin, String(eventId)), { statusCode: 404 });
  assert.equal(lookup.mock.callCount(), 1);
});

test('UTC-BH-041 sự kiện hệ thống không có người, lý do hay thay đổi', async (t) => {
  mockTransaction(t);
  const row = { ...event, actorId: null, actorType: 'SYSTEM', changes: undefined };
  read(t, AuditLog, 'findById', row);
  read(t, User, 'find', []);
  const result = await getAuditLog(admin, String(eventId));
  assert.deepEqual([result.changes, result.changeCount, result.reason, result.actor], [[], 0, null, null]);
});
