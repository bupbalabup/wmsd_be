import test from 'node:test';
import assert from 'node:assert/strict';
import { rolePermissions, userRoleDto } from '../../../src/shared/utils/userRole.js';

test('rolePermissions chỉ cấp quyền trực tiếp và quyền xem chung cho Owner', () => {
  const owner = { roleId: { code: 'OWNER', isActive: true } };
  const grants = rolePermissions(owner);
  for (const code of ['dashboard:read', 'goods_issue:approve', 'stock_relocation:read', 'supplier:activate', 'purchase_order:direct']) {
    assert.ok(grants.includes(code), code);
  }
  for (const code of [
    'purchase_custody:decide', 'purchase_custody:execute', 'supplier:create', 'supplier:update',
    'stock_relocation:create', 'stock_relocation:confirm', 'stock_transfer:receive', 'delivery_order:create',
    'delivery_order:confirm_issue', 'delivery_order:confirm_handover', 'delivery_order:report_issue',
    'issue_request:create', 'issue_request:update', 'outbound_delivery:create', 'outbound_delivery:update',
    'picking_task:confirm', 'goods_issue:create', 'goods_issue:update', 'goods_issue:post', 'fulfilment_option:select',
    'delivery_confirmation:confirm', 'payment_confirmation:confirm', 'failed_delivery:inspect', 'failed_delivery:post',
    'external_reference:read', 'external_reference:create', 'user:create', 'warehouse_layout_function:update',
  ]) assert.ok(!grants.includes(code), code);
});

test('userRoleDto chỉ chấp nhận một vai trò đang hoạt động', () => {
  const role = { code: 'WAREHOUSE', isActive: true };
  assert.deepEqual(userRoleDto({ roleId: role }), { role: 'warehouse', roles: ['warehouse'], primaryRole: 'warehouse' });
  for (const roleId of [[role, { code: 'OWNER' }], { ...role, isActive: false }, null]) {
    assert.throws(() => userRoleDto({ roleId }), { statusCode: 401 });
  }
});

// The current account contract uses five fixed roles. Report 5.1 retains
// these scenarios for the retired custom-role management flow.
for (const [caseId, scenario] of [
  ['UTC-BH-030', 'liệt kê vai trò tự tạo và số tài khoản'],
  ['UTC-BH-032', 'chi tiết vai trò tự tạo không có tài khoản hay quyền'],
  ['UTC-BH-033', 'tạo vai trò tự chọn và gộp quyền lặp'],
  ['UTC-BH-034', 'kiểm vai trò trùng và quyền ngừng hoạt động khi tạo'],
  ['UTC-BH-035', 'kiểm độ dài mã vai trò tự tạo'],
]) {
  test(`${caseId} ${scenario}`, { skip: 'Backend hiện dùng danh mục vai trò cố định' });
}
