import { CustomerRequest, User, Warehouse } from "../../models/runtime.js";
import { canAccessWarehouse } from "../../shared/utils/access.js";
import { forbiddenError, notFoundError, scopeError, validationError } from "../../shared/utils/ApiError.js";
import { same } from "../../shared/utils/document-command.js";
import { currentRole } from "../../shared/utils/userRole.js";

const PRIVATE_REFERENCE_FIELDS = new Set([
  "evidenceIds",
  "externalReferenceIds",
  "externalReferenceId",
  "externalLineId",
  "paymentConfirmations",
]);

export function hasNamedSalesScope(user) {
  return ["OWNER", "ACCOUNTANT", "SALES", "ADMIN"].includes(
    currentRole(user)?.code,
  );
}

export function hasCustomSalesScope(user) {
  return !hasNamedSalesScope(user) && currentRole(user)?.code !== "WAREHOUSE";
}

export async function salesIssueWarehouse(user, session) {
  const assigned = user?.warehouseIds ?? [];
  if (!assigned.length) return { error: scopeError("Bạn chưa được phân công kho xuất") };
  const active = await Warehouse.find({ _id: { $in: assigned }, isActive: true })
    .select("_id").limit(2).session(session).lean();
  if (active.length > 1) return { error: validationError("Bạn đang được phân công nhiều kho hoạt động. Cần đúng một kho để lập lệnh xuất.") };
  if (!active.length) return { error: validationError("Kho được phân công không còn hoạt động.") };
  return { warehouseId: active[0]._id };
}

// Only orders predating the warehouse field may inherit an unambiguous creator assignment.
function legacyCreators(user) {
  return { warehouseIds: { $size: 1, $in: user.warehouseIds } };
}

export async function customerRequestScopeFilter(user, session) {
  if (currentRole(user)?.code !== "SALES")
    return hasNamedSalesScope(user) ? {} : { createdBy: user._id };
  if (!user.warehouseIds?.length) return { "header.warehouseId": { $in: [] } };
  const creators = await User.distinct("_id", legacyCreators(user)).session(session);
  return {
    $or: [
      { "header.warehouseId": { $in: user.warehouseIds } },
      { "header.warehouseId": null, createdBy: { $in: creators } },
    ],
  };
}

export async function inCustomerRequestScope(user, order, session) {
  if (currentRole(user)?.code !== "SALES")
    return hasNamedSalesScope(user) || same(order.createdBy, user._id);
  if (!user.warehouseIds?.length) return false;
  if (order.header?.warehouseId) return canAccessWarehouse(user, order.header.warehouseId);
  if (!order.createdBy || !order.header) return false;
  const creator = await User.findOne({ _id: order.createdBy, ...legacyCreators(user) })
    .select("warehouseIds").session(session).lean();
  if (!creator) return false;
  // A normal versioned save of this legacy order will also persist the resolved warehouse.
  order.header.warehouseId = creator.warehouseIds[0];
  return true;
}

export function canViewCustomerRequestIssue(user, issue) {
  const role = currentRole(user)?.code;
  return (
    (["OWNER", "ACCOUNTANT"].includes(role) ||
      canAccessWarehouse(user, issue.header.warehouseId)) &&
    (issue.workflowStatus !== "DRAFT" ||
      same(issue.createdBy, user._id) ||
      (role === "SALES" &&
        issue.header.fulfillmentMode === "DIRECT" &&
        Boolean(issue.header.customerRequestId)))
  );
}

export function hideInternalReferences(value) {
  if (Array.isArray(value)) return value.map(hideInternalReferences);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !PRIVATE_REFERENCE_FIELDS.has(key))
      .map(([key, child]) => [key, hideInternalReferences(child)]),
  );
}

export async function authorizeCustomerRequestRead(user, id, session) {
  const order = await CustomerRequest.findById(id).session(session);
  if (!order || !(await inCustomerRequestScope(user, order, session))) throw notFoundError();
  return order;
}

export async function authorizeCustomerRequestWrite(id, actor, session) {
  const order = await authorizeCustomerRequestRead(actor, id, session);
  if (currentRole(actor)?.code !== "SALES" && !same(order.createdBy, actor._id))
    throw notFoundError();
  return order;
}

export async function authorizeSalesFulfillment(id, actor, session) {
  if (currentRole(actor)?.code !== "SALES")
    throw forbiddenError("Chỉ Sales được thực hiện thao tác này");
  return authorizeCustomerRequestWrite(id, actor, session);
}
