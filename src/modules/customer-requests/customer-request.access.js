import { CustomerRequest } from "../../models/runtime.js";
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

export function inCustomerRequestScope(user, order) {
  return (
    same(order.createdBy, user._id) ||
    (hasNamedSalesScope(user) && currentRole(user)?.code !== "SALES")
  );
}

export function customerRequestScopeFilter(user) {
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

export async function authorizeCustomerRequestRead(user, id, session) {
  const order = await CustomerRequest.findById(id).session(session);
  if (!order || !inCustomerRequestScope(user, order)) throw notFoundError();
  return order;
}

export async function authorizeOwnedCustomerRequest(id, actor, session) {
  const order = await authorizeCustomerRequestRead(actor, id, session);
  if (!same(order.createdBy, actor._id)) throw notFoundError();
  return order;
}

export async function authorizeSalesFulfillment(id, actor, session) {
  if (currentRole(actor)?.code !== "SALES")
    throw forbiddenError("Chỉ Sales được thực hiện thao tác này");
  return authorizeOwnedCustomerRequest(id, actor, session);
}
