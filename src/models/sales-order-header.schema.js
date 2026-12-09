import { Schema, embeddedOptions, code, ref, date } from "./model-utils.js";
import { opt } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createSalesOrderHeaderSchema() {
  const schema = new Schema(
    {
      externalReferenceId: ref("ExternalReference"),
      flow: code(["SIMPLE"], { required: false }),
      customerId: ref("Party", false),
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
