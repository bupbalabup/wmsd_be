import test from 'node:test';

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
