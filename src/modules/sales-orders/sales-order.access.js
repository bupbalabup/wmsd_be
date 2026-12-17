import { SalesOrder } from "../../models/runtime.js";
import { forbiddenError, notFoundError } from "../../shared/utils/ApiError.js";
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

export function inSalesOrderScope(user, order) {
  return (
    same(order.createdBy, user._id) ||
    (hasNamedSalesScope(user) && currentRole(user)?.code !== "SALES")
  );
}

export function salesOrderScopeFilter(user) {
  return hasNamedSalesScope(user) && currentRole(user)?.code !== "SALES"
    ? {}
    : { createdBy: user._id };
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

export async function authorizeSalesOrderRead(user, id, session) {
  const order = await SalesOrder.findById(id).session(session);
  if (!order || !inSalesOrderScope(user, order)) throw notFoundError();
  return order;
}

export async function authorizeOwnedSalesOrder(id, actor, session) {
  const order = await authorizeSalesOrderRead(actor, id, session);
  if (!same(order.createdBy, actor._id)) throw notFoundError();
  return order;
}

export async function authorizeSalesFulfillment(id, actor, session) {
  if (currentRole(actor)?.code !== "SALES")
    throw forbiddenError("Chỉ Sales được thực hiện thao tác này");
  return authorizeOwnedSalesOrder(id, actor, session);
}
