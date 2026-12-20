import { Schema, embeddedOptions, text, ref } from "./model-utils.js";

// Embedded schema; no standalone collection.
export function createCustomerRequestDetailsSchema() {
  const schema = new Schema(
    {
      externalReferenceId: ref("ExternalReference", false),
      externalLineId: ref("ExternalReferenceLine", false),
      requiredTone: text(60, { required: false }),
      requiredCalibre: text(60, { required: false }),
    },
    embeddedOptions,
  );
  return schema;
}
