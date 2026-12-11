import { Schema, embeddedOptions, ref, date, code } from "./model-utils.js";
import { warehouse, financialStatus, opt } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createCustomerReturnHeaderSchema() {
  const schema = new Schema(
    {
      ...warehouse(),
      customerId: ref("Party", false),
      customerName: opt(160),
      customerPhone: opt(30),
      customerAddress: opt(500),
      salesOrderReference: opt(100),
      intakeMode: code(['DIRECT'], { required: false }),
      arrivalMode: code(['MULTIPLE'], { required: false }),
      inspectionMode: code(['ACCEPTED_ONLY'], { required: false }),
      plannedDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
      financialFollowupStatus: financialStatus(),
    },
    embeddedOptions,
  );
  schema.add({ openedBy: ref("User", false), openedAt: date(false) });
  return schema;
}
