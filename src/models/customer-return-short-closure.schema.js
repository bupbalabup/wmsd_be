import { Schema, decimal, text, ref, date } from "./model-utils.js";
import { id } from "./schema-helpers.js";

export function createCustomerReturnShortClosureSchema() {
  return new Schema({
    closedBy: ref('User'),
    closedAt: date(),
    reason: text(2000),
    lines: [{ lineId: id(), qtyBase: decimal({ positive: true }) }],
  }, { _id: false });
}
