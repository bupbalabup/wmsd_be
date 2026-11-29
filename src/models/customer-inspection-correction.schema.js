import { Schema, integer, text, ref, date } from "./model-utils.js";
import { objectId } from "./schema-helpers.js";

export function createCustomerInspectionCorrectionSchema() {
  return new Schema({
    returnVersion: integer(1),
    retiredLineIds: [objectId],
    reason: text(2000),
    correctedBy: ref("User"),
    correctedAt: date(),
  }, { _id: false });
}
