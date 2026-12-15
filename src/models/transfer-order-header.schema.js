import { Schema, embeddedOptions, ref, code, date } from "./model-utils.js";
import { opt, warehouse } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createTransferOrderHeaderSchema() {
  const schema = new Schema(
    {
      ...warehouse(),
      taskKind: code(["PUTAWAY", "PICK", "RELOCATE", "QUARANTINE", "UNPICK"]),
      // Put-away is shared by the receiving warehouse, including tasks opened by a colleague.
      assignedTo: ref("User", function () { return this.taskKind !== "PUTAWAY"; }),
    },
    embeddedOptions,
  );
  schema.add({
    requirementId: ref("InternalTransferRequirement", false),
    reason: opt(2000),
    // PICK only: free-text name of the person who physically picks and hands over (may not have an account).
    pickerName: opt(160),
    confirmedBy: ref("User", false),
    confirmedAt: date(false),
  });
  return schema;
}
