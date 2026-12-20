import { Schema, embeddedOptions, ref } from "./model-utils.js";
import { documentId } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createStockQualityChangeHeaderSchema() {
  const schema = new Schema({}, embeddedOptions);
  schema.add({
    warehouseId: ref("Warehouse", false),
    operationId: ref("OperationRecord", false),
    // 20/12/2026: historical link to a removed defect resolution plan; kept for reading, no longer referenced.
    planId: documentId(false),
  });
  return schema;
}
