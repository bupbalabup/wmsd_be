import { currentRole, rolePermissions } from "./userRole.js";
import { forbiddenError, scopeError } from "./ApiError.js";
import { idString } from "./domain.js";

export function hasPermission(user, permission, roles = []) {
  const role = currentRole(user);
  if (!user?.isActive || !role) return false;
  const granted = rolePermissions(user);
  const required = Array.isArray(permission) ? permission : [permission];
  return required.some((code) => granted.includes(code));
}

export function requirePermission(user, permission, roles = []) {
  if (!hasPermission(user, permission, roles)) {
    throw forbiddenError();
  }
}

export function isOwner(user) {
  return currentRole(user)?.code === "OWNER";
}

export function isAssignedWarehouse(user, warehouseId) {
  return (user?.warehouseIds || []).some(
    (id) => idString(id) === idString(warehouseId),
  );
}

export function canAccessWarehouse(user, warehouseId) {
  return isOwner(user) || isAssignedWarehouse(user, warehouseId);
}

export function requireWarehouseAccess(user, warehouseId) {
  if (!canAccessWarehouse(user, warehouseId)) {
    throw scopeError();
  }
}
