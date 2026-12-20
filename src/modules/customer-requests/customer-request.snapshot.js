import { Product } from "../../models/runtime.js";
import { requiresCustomerRequestApproval } from "../../models/customer-request.model.js";
import { saigonDateOnly } from "../../shared/utils/domain.js";

export const SNAPSHOT_FIELD = "customerRequestSnapshot";
export const PROGRESS_FIELD = "customerRequestProgress";

// Linked goods issues record the request's transition without copying customer data.
export function customerRequestProgress(order) {
  return { version: order.version, status: order.workflowStatus };
}

export function progressChanges(before, order) {
  return [{ field: PROGRESS_FIELD, before, after: customerRequestProgress(order) }];
}

// Capture only fields visible on the request, before its Mongoose document is mutated.
export function customerRequestSnapshot(order) {
  const { header } = order;
  return {
    ...customerRequestProgress(order),
    requiresApproval: requiresCustomerRequestApproval(order),
    reviewPurpose: order.reviewPurpose ?? null,
    reviewStatus: order.reviewStatus ?? null,
    reviewReason: order.reviewReason ?? null,
    customerName: header.customerName ?? header.recipientName ?? null,
    customerPhone: header.customerPhone ?? header.recipientPhone ?? null,
    deliveryAddress: header.deliveryAddressSnapshot ?? null,
    neededOn: header.neededOn ? saigonDateOnly(header.neededOn) : null,
    note: order.note ?? null,
    lines: order.items.map((line) => ({
      lineId: String(line._id),
      productId: String(line.productId),
      productName: line.productNameSnapshot ?? null,
      enteredQty: String(line.enteredQty),
      enteredUnit: line.enteredUnit,
      qtyBase: String(line.qtyBase),
      baseUnit: line.baseUnitSnapshot ?? null,
      closedShortQtyBase: String(line.closedShortQtyBase ?? 0),
    })),
  };
}

export async function snapshotChanges(before, document, session) {
  const after = customerRequestSnapshot(document);
  const lines = [...(before?.lines ?? []), ...after.lines];
  const products = await Product.find({
    _id: { $in: [...new Set(lines.map((line) => line.productId))] },
  }).select("sku").session(session).lean();
  const skuById = new Map(products.map((row) => [String(row._id), row.sku]));
  for (const line of lines) line.sku = skuById.get(line.productId) ?? null;
  return [{ field: SNAPSHOT_FIELD, before, after }];
}
