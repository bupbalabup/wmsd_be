import { Schema, embeddedOptions, ref, code, decimal, date } from "./model-utils.js";
import { objectId, zero } from "./schema-helpers.js";

// Embedded schema; no standalone collection. 09/12/2026 (Phase 5E): space a PUTAWAY TO holds in one
// destination location after the receiver confirms the plan. Source stock reservations (stock_reservations)
// hold balances; this holds room in a location and never touches a balance.
// ACTIVE -> CONSUMED (all put away) | RELEASED (replanned, cancelled, TO finished) | EXPIRED (TTL job).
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
      closeReason: code(["CONFIRMED", "REPLANNED", "TASK_FINISHED", "CANCELLED", "TTL"], { required: false }),
    },
    { ...embeddedOptions, _id: true },
  );
}
