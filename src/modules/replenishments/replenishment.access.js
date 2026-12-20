import { databaseId } from "../../models/document-identity.js";
import mongoose from "mongoose";
import { ApiError } from "../../shared/utils/ApiError.js";
import { hasPermission } from "../../shared/utils/access.js";
import { currentRole, rolePermissions } from "../../shared/utils/userRole.js";

export const READ_PERMISSION = "replenishment_request:read";
export const CANCEL_PERMISSIONS = [
  "replenishment_request:update",
  "replenishment_request:approve",
];
export const idString = (value) => {
  if (value == null) return null;
  const text = String(value._id ?? value);
  return /^[a-f\d]{24}$/i.test(text) ? text.toLowerCase() : text;
};
export const objectId = (value) => databaseId(idString(value));
export const sameId = (left, right) =>
  left != null && right != null && idString(left) === idString(right);

export function canAccessWarehouse(user, warehouseId) {
  if (warehouseId == null) return false;
  return (
    currentRole(user)?.code === "OWNER" ||
    (user.warehouseIds || []).some((id) => sameId(id, warehouseId))
  );
}

export function canReadReplenishment(user, document) {
  return (
    hasPermission(user, READ_PERMISSION) &&
    canAccessWarehouse(user, document.header?.warehouseId) &&
    (!["SALES", "WAREHOUSE"].includes(currentRole(user)?.code) ||
      sameId(document.createdBy, user._id)) &&
    visibleDraft(user, document)
  );
}

// 19/12/2026: a request never sent for approval is private to its creator. Once sent, the Store Owner keeps
// seeing it, also after returning it for changes.
export const visibleDraft = (user, document) =>
  sameId(document.createdBy, user._id) || !!document.header?.submittedAt;

// authenticate/checkPermission authorize the request before this record filter.
export function replenishmentScope(user) {
  const role = currentRole(user);
  if (!role || !rolePermissions(user).includes(READ_PERMISSION))
    throw new ApiError(403, "Bạn không có quyền xem yêu cầu bổ sung hàng");
  const scope = { documentKind: "REPLENISHMENT" };
  if (role.code !== "OWNER")
    scope["header.warehouseId"] = {
      $in: (user.warehouseIds || []).map(objectId),
    };
  if (role.code === "SALES" || role.code === "WAREHOUSE")
    scope.createdBy = objectId(user._id);
  else
    scope.$or = [
      { createdBy: objectId(user._id) },
      { "header.submittedAt": { $exists: true } },
    ];
  return scope;
}

// Conservative projections for linked documents; reading an RR does not grant
// another UC. Unknown kinds and unresolved warehouse/ownership scopes stay hidden.
export function canReadRelated(document, user) {
  if (!document) return false;
  const permissions = {
    CUSTOMER_REQUEST: "customer_request:read",
    ISSUE_REQUEST: "issue_request:read",
    PO: "purchase_order:read",
    STOCKTAKE: "stocktake:read",
  };
  const role = currentRole(user);
  if (
    !role ||
    !rolePermissions(user).includes(permissions[document.documentKind])
  )
    return false;
  const header = document.header || {};
  const inScope = (warehouseId) => canAccessWarehouse(user, warehouseId);
  const broad = role.code === "OWNER" || role.code === "ACCOUNTANT";
  switch (document.documentKind) {
    case "CUSTOMER_REQUEST":
      // CRQ has no warehouse header. Only return its metadata to its creator or
      // responsibility-scoped Owner/Accountant through the already-scoped RR.
      return broad || sameId(document.createdBy, user._id);
    case "ISSUE_REQUEST":
      return (
        inScope(header.requestedWarehouseId) &&
        (broad ||
          role.code === "WAREHOUSE" ||
          sameId(document.createdBy, user._id))
      );
    case "PO":
    case "STOCKTAKE":
      // rolePermissions already restricts each operation to its role catalogue.
      return inScope(header.warehouseId);
    default:
      return false;
  }
}
