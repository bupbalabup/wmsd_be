import { Schema, embeddedOptions, ref, code, decimal, date } from "./model-utils.js";
import { objectId, optionalText, zero } from "./schema-helpers.js";

// Embedded schema; no standalone collection. 09/12/2026 (Phase 5E): space a PUTAWAY TO holds in one
// destination location after the receiver confirms the plan. Source stock reservations (stock_reservations)
// hold balances; this holds room in a location and never touches a balance.
// ACTIVE -> CONSUMED (all put away) | RELEASED (replanned, cancelled, TO finished, released by a user) | EXPIRED (TTL job).
// 09/12/2026: an explicit release of one reservation (closeReason RELEASED_BY_USER) records the reason code, an
// optional note and who released it; consumedQty stays as it was, the stock already put away is untouched.
export function createDestinationReservationSchema() {
  return new Schema(
    {
      locationId: ref("WarehouseLocation"),
      receiptLineId: { type: objectId, required: true },
      productId: ref("Product"),
      batchId: ref("ProductBatch", false),
      reservedQty: decimal({ positive: true }),
      consumedQty: zero(),
      status: code(["ACTIVE", "CONSUMED", "RELEASED", "EXPIRED"]),
      expiresAt: date(),
      createdBy: ref("User"),
      createdAt: date(),
      closedAt: date(false),
      closeReason: code(["CONFIRMED", "REPLANNED", "TASK_FINISHED", "CANCELLED", "TTL", "RELEASED_BY_USER"], { required: false }),
      releaseReasonCode: code(["PLAN_CHANGED", "LOCATION_UNAVAILABLE", "GOODS_NOT_READY", "OTHER"], { required: false }),
      releaseNote: optionalText(500),
      releasedBy: ref("User", false),
    },
    { ...embeddedOptions, _id: true },
  );
}
