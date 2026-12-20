import { Schema, embeddedOptions, ref, date } from "./model-utils.js";
import { documentId, revision } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createStockScrapRecordHeaderSchema() {
  const schema = new Schema({}, embeddedOptions);
  schema.add({
    warehouseId: ref("Warehouse", false),
    // 20/12/2026: historical link to a removed defect resolution plan; kept for reading, no longer referenced.
    planId: documentId(false),
    approvedRevision: revision(),
    destroyedBy: ref("User", false),
    destroyedAt: date(false),
  });
  return schema;
}
