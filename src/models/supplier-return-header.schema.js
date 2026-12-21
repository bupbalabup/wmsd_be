import { Schema, embeddedOptions, text, ref, date } from "./model-utils.js";
import { DocumentIdentity } from "./document-identity.js";
import { warehouse, financialStatus } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createSupplierReturnHeaderSchema() {
  const schema = new Schema(
    {
      ...warehouse(),
      supplierId: ref("Party"),
      relatedStocktakeId: { type: DocumentIdentity, ref: "Stocktake" },
      agreementReference: text(300, { required: false }),
      agreedAt: date(false),
      inspectionRequired: Boolean,
      stockOrder: Boolean,
      wasSubmitted: Boolean,
      plannedDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
      financialFollowupStatus: financialStatus(),
    },
    embeddedOptions,
  );
  return schema;
}
