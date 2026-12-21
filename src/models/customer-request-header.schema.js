import { Schema, embeddedOptions, ref, date } from "./model-utils.js";
import { opt } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createCustomerRequestHeaderSchema() {
  const schema = new Schema(
    {
      externalReferenceId: ref("ExternalReference"),
      // Optional for existing requests. New requests use the creator's assigned warehouse.
      warehouseId: ref("Warehouse", false),
      customerName: opt(160),
      customerPhone: opt(30),
      neededOn: date(),
      deliveryAddressSnapshot: opt(500),
    },
    embeddedOptions,
  );
  schema.add({ recipientName: opt(160), recipientPhone: opt(30) });
  return schema;
}
