import { Schema, embeddedOptions, ref, code, date, text } from "./model-utils.js";
import { warehouse } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createSalesGoodsIssueHeaderSchema() {
  const schema = new Schema(
    { ...warehouse(), issueKind: code(["SALE", "OTHER"], { default: "SALE" }) },
    embeddedOptions,
  );
  schema.add({
    fulfillmentMode: code(['DIRECT'], { required: false }),
    customerRequestId: ref('CustomerRequest', false),
    customerName: text(160, { required: false }),
    customerPhone: text(30, { required: false }),
    deliveryOrderId: ref("DeliveryOrder", false),
    referenceNo: text(160, { required: false }),
    reasonText: text(500, { required: false }),
    issuedToName: text(160, { required: false }),
    issuedAt: date(false),
    issuedBy: ref("User", false),
    // 26/11/2026: a direct sales issue is locked once completed after the driver handover.
    completedAt: date(false),
    completedBy: ref("User", false),
    // 19/12/2026: the delivery date Sales Staff set for this issue, and when they released the draft to the warehouse.
    plannedDeliveryOn: date(false),
    releasedAt: date(false),
    releasedBy: ref("User", false),
  });
  return schema;
}
