import { createRackSlotSchema } from './rack-slot.schema.js';
import {
  Schema,
  options,
  text,
  ref,
  code,
  integer,
  rules,
  decimal,
} from "./model-utils.js";
import {
  optionalText,
  version,
  active,
  dimension,
  dimensionsTogether,
} from "./schema-helpers.js";

// Collection: warehouse_locations
export function createWarehouseLocationSchema() {
  const locations = new Schema(
    {
      warehouseId: ref("Warehouse"),
      code: text(50),
      name: optionalText(160),
      areaCode: optionalText(50),
      locationType: code([
        "RECEIVING",
        "STORAGE",
        "STAGING",
        "QUARANTINE",
        "CUSTODY",
      ]),
      isPickable: { type: Boolean, default: false },
      description: optionalText(500),
      isActive: active(),
      version: version(),
      operationVersion: integer(0, { default: 0 }),
      rackSetupPending: Boolean,
      rack: { type: createRackSlotSchema(), default: undefined },
      usableLengthMm: dimension(),
      usableWidthMm: dimension(),
      // 09/12/2026 (Phase 5D): maximum load of the location in kg, optional in the schema so older documents stay valid; it is required for STORAGE locations, and checked as a hard limit, only in warehouses whose weightEnforcement is ENFORCED.
      maxLoadKg: decimal({ positive: true, scale: 3, required: false }),
    },
    options("warehouse_locations"),
  );
  dimensionsTogether(locations, ["usableLengthMm", "usableWidthMm"]);
  locations.index({ warehouseId: 1, code: 1 }, { unique: true });
  locations.index({ warehouseId: 1, "rack.code": 1, "rack.level": 1, "rack.bay": 1 },
    { unique: true, partialFilterExpression: { "rack.code": { $exists: true } } });
  rules(locations, function () {
    if (this.rack && (this.locationType !== 'STORAGE' || this.rack.liftMm >= this.rack.heightMm))
      this.invalidate('rack', 'Ô kệ phải thuộc khu lưu trữ và đủ khoảng nâng');
    if (this.isPickable && this.locationType !== "STORAGE")
      this.invalidate("isPickable", "Only storage bins are pickable");
  });
  return locations;
}
