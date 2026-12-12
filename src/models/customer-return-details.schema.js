import { UNIT_CODES } from '../shared/utils/units.js';
import { Schema, embeddedOptions, text, ref, decimal, rules } from "./model-utils.js";

// Embedded schema; no standalone collection.
export function createCustomerReturnDetailsSchema() {
  const returnDetails = new Schema(
    {
      originalIssueLineId: ref("DocumentLine", false),
      historicalExternalLineId: ref("ExternalReferenceLine", false),
      reason: text(1000),
      cartonQtyBase: decimal({ required: false }),
      saleUnitPrice: decimal({ required: false }),
      saleUnit: { ...text(60, { required: false }), enum: UNIT_CODES },
      saleBaseUnitsPerUnit: decimal({ required: false, positive: true, precision: 24, scale: 12 }),
      saleCurrencyCode: text(3, { required: false }),
      plannedDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
    },
    embeddedOptions,
  );
  rules(returnDetails, function validateReturnSource() {
    if (
      Boolean(this.originalIssueLineId) ===
      Boolean(this.historicalExternalLineId)
    ) {
      this.invalidate(
        "originalIssueLineId",
        "Exactly one original issue or historical external line is required",
      );
    }
  });
  return returnDetails;
}
