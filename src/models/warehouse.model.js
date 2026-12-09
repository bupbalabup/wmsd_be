import { Schema, options, text, code, integer, date, ref } from "./model-utils.js";
import {
  optionalText,
  active,
  uniqueCode,
  dimension,
  dimensionsTogether,
} from "./schema-helpers.js";

// Collection: warehouses
export function createWarehouseSchema() {
  const warehouses = new Schema(
    {
      code: uniqueCode(),
      name: text(160),
      address: optionalText(500),
      description: optionalText(500),
      lengthMm: dimension(),
      widthMm: dimension(),
      clearHeightMm: dimension(),
      isActive: active(),
      stockOperationVersion: integer(0, { default: 0 }),
      // Opening stock: one count cut-off per warehouse, then closed for good (plan 27/11/2026, D1b/D2).
      openingCutoffAt: date(false),
      openingClosedAt: date(false),
      openingClosedBy: ref("User", false),
      layout3d: { type: Schema.Types.Mixed, default: undefined },
      layout3dApplied: { type: Schema.Types.Mixed, default: undefined },
      layout3dAppliedAt: { type: Date, default: undefined },
      // 09/12/2026 (user decision, staged weight rollout): MONITOR (also when missing) reports load status without
      // blocking; ENFORCED makes BIN_LOAD_EXCEEDED / WEIGHT_NOT_CONFIGURED hard rules for stock increases in this
      // warehouse. ENFORCED is only set after the weight readiness report shows every STORAGE location ready.
      weightEnforcement: code(["MONITOR", "ENFORCED"], { required: false }),
      weightEnforcementChangedAt: date(false),
      weightEnforcementChangedBy: ref("User", false),
    },
    options("warehouses"),
  );
  dimensionsTogether(warehouses, ["lengthMm", "widthMm", "clearHeightMm"]);
  return warehouses;
}
