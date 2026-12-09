import { ROLE_PERMISSIONS } from '../../seeds/data/permissions.data.js';
import { ApiError } from './ApiError.js';

export function currentRole(user) {
  const role = user?.roleId;
  return role && !Array.isArray(role) && Object.hasOwn(ROLE_PERMISSIONS, role.code) && role.isActive !== false ? role : null;
}

export function rolePermissions(user) {
  const role = currentRole(user);
  return role ? ROLE_PERMISSIONS[role.code] : [];
}

export function userRoleDto(user) {
  const assigned = currentRole(user);
  if (!assigned) throw new ApiError(401, 'Tài khoản chưa có vai trò hợp lệ; cần hoàn tất chuyển đổi dữ liệu');
  const role = assigned.code.toLowerCase();
  return { role, roles: [role], primaryRole: role };
}
