import assert from 'node:assert/strict';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import * as models from '../../../src/models/runtime.js';
import { createUser, getUserById, listUsers } from '../../../src/modules/users/user.service.js';
import { userOpenWork } from '../../../src/modules/users/user-open-work.js';
import { createUserSchema } from '../../../src/modules/users/user.validation.js';
import { rolePermissions } from '../../../src/shared/utils/userRole.js';
import { mailAppUrl, passwordMail } from '../../../src/shared/utils/mailer.js';
import { mockTransaction, read } from '../../helpers/unit-persistence.js';
import { actor, id, warehouse } from '../../helpers/unit-purchasing.js';

const { Role, User, Warehouse } = models;

const role = { _id: id(), code: 'WAREHOUSE', isActive: true };

test('passwordMail dùng trang đăng nhập công khai kể cả khi SMTP chạy trên máy phát triển', (t) => {
  const original = process.env;
  process.env = { ...original, NODE_ENV: 'development', MAIL_TRANSPORT: 'smtp', APP_URL: 'http://localhost:5173' };
  t.after(() => { process.env = original; });
  for (const reason of ['created', 'reset']) {
    const { text } = passwordMail({ fullName: 'An', username: 'an', password: 'example', reason });
    assert.ok(text.includes('https://wmsd.tanthuong.workers.dev/login'));
    assert.doesNotMatch(text, /localhost/);
  }
});

test('mailAppUrl chỉ cho phép link localhost khi xem trước bằng console ngoài production', () => {
  const expected = 'https://wmsd.tanthuong.workers.dev/login';
  for (const APP_URL of [undefined, 'invalid', 'https://localhost', 'https://127.0.0.2', 'https://[::1]', 'http://kho.example.test']) {
    assert.equal(mailAppUrl('/login', { NODE_ENV: 'production', APP_URL }), expected);
  }
  const preview = { MAIL_TRANSPORT: 'console', APP_URL: 'http://localhost:5173/' };
  assert.equal(mailAppUrl('/login', preview), 'http://localhost:5173/login');
  assert.equal(mailAppUrl('/login', { ...preview, NODE_ENV: 'production' }), expected);
});
const account = {
  ...actor('WAREHOUSE'), username: 'kho.an', fullName: 'Kho An', roleId: role,
  email: 'an@example.test', phone: '0912345678',
};
const input = {
  username: 'Kho.An', fullName: 'Kho An', roleCode: 'warehouse',
  email: 'An@example.test', phone: '0912345678', warehouseIds: [String(warehouse._id)],
};

test('UTC-BH-021 tìm tài khoản đang hoạt động theo tên, họ tên hoặc số điện thoại', async (t) => {
  mockTransaction(t);
  const find = read(t, User, 'find', [account]);
  read(t, User, 'countDocuments', 1);
  const result = await listUsers({ search: 'an', status: 'active' });
  assert.deepEqual(find.mock.calls[0].arguments[0], {
    isActive: true, $or: [{ username: /an/i }, { fullName: /an/i }, { phone: /an/i }],
  });
  assert.equal(result.total, 1);
  assert.deepEqual([result.items[0].id, result.items[0].role, result.items[0].status], [String(account._id), 'warehouse', 'active']);
});

test('UTC-BH-022 vai trò không tồn tại trả trang trống', async (t) => {
  mockTransaction(t);
  const roleLookup = read(t, Role, 'findOne', null);
  const find = read(t, User, 'find', []);
  assert.deepEqual(await listUsers({ role: 'ghost' }), { items: [], total: 0, page: 1, limit: 10 });
  assert.deepEqual(roleLookup.mock.calls[0].arguments[0], { code: 'GHOST' });
  assert.equal(find.mock.callCount(), 0);
});

test('UTC-BH-023 chuẩn hóa phân trang và coi dấu chấm trong từ khóa là ký tự thường', async (t) => {
  mockTransaction(t);
  const find = read(t, User, 'find', []);
  read(t, User, 'countDocuments', 0);
  const result = await listUsers({ page: 0, limit: 0, search: 'a.b' });
  assert.deepEqual([result.page, result.limit], [1, 1]);
  const pattern = find.mock.calls[0].arguments[0].$or[0].username;
  assert.equal(pattern.test('A.B'), true);
  assert.equal(pattern.test('ACB'), false);
});

test('UTC-BH-024 chi tiết tài khoản bị khóa dùng danh mục quyền hiện hành', async (t) => {
  mockTransaction(t);
  read(t, User, 'findById', {
    ...account, isActive: false, lockReason: 'Khóa kiểm thử',
    roleId: { ...role, code: 'ADMIN', permissionIds: [{ code: 'legacy:x' }] },
  });
  const result = await getUserById(account._id);
  assert.deepEqual([result.status, result.lockReason], ['inactive', 'Khóa kiểm thử']);
  assert.ok(result.permissions.includes('user:read'));
  assert.ok(!result.permissions.includes('legacy:x'));
});

test('UTC-BH-025 chi tiết không tồn tại trả 404 và vai trò ngừng hoạt động không có quyền', async (t) => {
  mockTransaction(t);
  read(t, User, 'findById', null);
  await assert.rejects(getUserById(account._id), { statusCode: 404 });
  read(t, User, 'findById', { ...account, roleId: { ...role, isActive: false } });
  const result = await getUserById(account._id);
  assert.equal(result.role, 'warehouse');
  assert.deepEqual(result.permissions, []);
});

test('UTC-BH-026 tài khoản chưa được gán kho hoặc đăng nhập', async (t) => {
  mockTransaction(t);
  read(t, User, 'findById', { ...account, warehouseIds: undefined });
  const result = await getUserById(account._id);
  assert.deepEqual([result.warehouseIds, result.lastLogin], [[], null]);
});

test('UTC-BH-027 tạo tài khoản với thông tin chuẩn hóa và gửi mật khẩu sinh tự động', async (t) => {
  mockTransaction(t);
  const previousTransport = process.env.MAIL_TRANSPORT;
  process.env.MAIL_TRANSPORT = 'console';
  t.after(() => {
    if (previousTransport === undefined) delete process.env.MAIL_TRANSPORT;
    else process.env.MAIL_TRANSPORT = previousTransport;
  });
  const mail = t.mock.method(console, 'info', () => {});
  read(t, User, 'findOne', null);
  read(t, Role, 'findOne', role);
  read(t, Warehouse, 'countDocuments', 1);
  read(t, User, 'exists', null);
  const save = t.mock.method(User, 'create', async (fields) => ({ ...fields, _id: account._id }));
  read(t, User, 'findById', account);

  const result = await createUser(input);
  assert.equal(result.id, String(account._id));
  const [fields] = save.mock.calls[0].arguments;
  assert.deepEqual([fields.username, fields.email, fields.roleId, fields.warehouseIds], [
    'kho.an', 'an@example.test', role._id, [String(warehouse._id)],
  ]);
  assert.equal(mail.mock.callCount(), 1);
  const generatedPassword = mail.mock.calls[0].arguments[0].match(/Mật khẩu: (\S+)/u)?.[1];
  assert.ok(generatedPassword?.length >= 12);
  assert.equal(await bcrypt.compare(generatedPassword, fields.passwordHash), true);
  assert.equal(result.passwordHash, undefined);
});

test('UTC-BH-028 từ chối trùng tên đăng nhập hoặc kho không hoạt động', async (t) => {
  mockTransaction(t);
  const save = t.mock.method(User, 'create', async () => assert.fail('Không được tạo tài khoản'));
  read(t, User, 'findOne', account);
  await assert.rejects(createUser(input), { statusCode: 400, message: 'Tên đăng nhập đã được sử dụng' });
  read(t, User, 'findOne', null);
  read(t, Role, 'findOne', role);
  const count = read(t, Warehouse, 'countDocuments', 0);
  await assert.rejects(createUser(input), { statusCode: 400, message: 'Kho phân công không hợp lệ' });
  assert.equal(count.mock.calls[0].arguments[0].isActive, true);
  assert.equal(save.mock.callCount(), 0);
});

test('UTC-BH-029 biên độ dài tên đăng nhập và chuẩn hóa số điện thoại', () => {
  for (const length of [2, 3, 50, 51]) {
    const result = createUserSchema.safeParse({ body: { ...input, username: 'a'.repeat(length), phone: '0912 345 678' } });
    assert.equal(result.success, [3, 50].includes(length), `username length ${length}`);
    if (result.success) assert.equal(result.data.body.phone, '0912345678');
  }
});

test('UTC-BH-031 phân quyền kho chỉ dùng mã từ danh mục hiện hành', () => {
  const user = { ...account, roleId: { ...role, permissionIds: [{ code: 'legacy:x' }] } };
  const permissions = rolePermissions(user);
  assert.ok(permissions.includes('stocktake:read'));
  assert.ok(!permissions.includes('legacy:x'));
});

test('userOpenWork liệt kê phiếu dở do tài khoản lập, được giao hoặc đang thao tác', async (t) => {
  mockTransaction(t);
  read(t, User, 'findById', account);
  const mocks = {};
  for (const name of ['ReplenishmentRequest', 'PurchaseOrder', 'CustomerRequest', 'SalesGoodsIssue', 'CustomerReturn', 'SupplierReturn',
    'SupplierReturnIssue', 'GoodsInspection', 'GoodsReceipt', 'CustodyRelease', 'TransferOrder', 'Stocktake', 'OpeningStock']) {
    mocks[name] = read(t, models[name], 'find', []);
    read(t, models[name], 'countDocuments', 0);
  }
  const handled = id();
  read(t, models.OperationRecord, 'distinct', [handled]);
  read(t, models.TransferOrder, 'find', [{ _id: 'LDC-1', documentNo: 'LDC-1', workflowStatus: 'OPEN', header: { taskKind: 'PICK' }, createdAt: new Date('2026-12-20') }]);
  read(t, models.TransferOrder, 'countDocuments', 1);
  read(t, models.Stocktake, 'find', [{ _id: 'KK-1', documentNo: 'KK-1', workflowStatus: 'COUNTING', createdAt: new Date('2026-12-21') }]);
  read(t, models.Stocktake, 'countDocuments', 1);
  const work = await userOpenWork(account._id);
  assert.equal(work.total, 2);
  assert.deepEqual(work.items.map((row) => [row.documentNo, row.kind, row.status]), [['KK-1', null, 'COUNTING'], ['LDC-1', 'PICK', 'OPEN']]);
  assert.deepEqual(models.TransferOrder.find.mock.calls[0].arguments[0].$or,
    [{ createdBy: account._id }, { 'header.assignedTo': account._id }, { _id: { $in: [handled] } }]);
  assert.deepEqual(mocks.PurchaseOrder.mock.calls[0].arguments[0].$or, [{ createdBy: account._id }]);
});

test('userOpenWork trả 404 khi tài khoản không tồn tại', async (t) => {
  mockTransaction(t);
  read(t, User, 'findById', null);
  await assert.rejects(userOpenWork(id()), { statusCode: 404 });
});
