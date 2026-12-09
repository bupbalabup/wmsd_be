import {
  Schema,
  options,
  text,
  ref,
  refs,
  code,
  integer,
  date,
} from "./model-utils.js";
import { objectId, opt, version } from "./schema-helpers.js";

import { createDocumentSourceSchema } from "./document-source.schema.js";
import { createDocumentItemSchema } from "./document-item.schema.js";
import { createTransferOrderHeaderSchema } from "./transfer-order-header.schema.js";
import { createDestinationReservationSchema } from "./destination-reservation.schema.js";
import {
  attachDocumentItems,
  addDocumentIndexesAndRules,
} from "./document-helpers.js";

// Collection: transfer_orders
export function createTransferOrderSchema() {
  const schema = new Schema(
    {
      documentNo: text(160, { unique: true }),
      documentKind: code(["TO"], { default: "TO" }),
      workflowStatus: text(40),
      version: integer(1),
      createdBy: ref("User"),
      occurredAt: Date,
      note: text(2000, { required: false }),
      externalReferenceIds: [objectId],
      sources: { type: [createDocumentSourceSchema()], default: undefined },
      header: { type: createTransferOrderHeaderSchema(), required: true },
      updatedBy: ref("User", false),
      evidenceIds: refs("Attachment"),
      cancelledBy: ref("User", false),
      cancelledAt: date(false),
      cancelReason: opt(2000),
      stockTransactionId: ref("StockTransaction", false),
      postedBy: ref("User", false),
      postedAt: date(false),
      // 09/12/2026 (Phase 5E): destination space held for a PUTAWAY TO after the receiver confirms the plan.
      destinationReservations: { type: [createDestinationReservationSchema()], default: undefined },
    },
    options("transfer_orders"),
  );
  const item = createDocumentItemSchema();
  item.add({ note: opt(2000), evidenceIds: refs("Attachment") });
  attachDocumentItems(schema, item);
  addDocumentIndexesAndRules(schema);
  // An ITR generates one BF04 execution order. RELOCATE orders have no requirementId.
  schema.index(
    { "header.requirementId": 1 },
    { unique: true, partialFilterExpression: { "header.requirementId": { $type: ["objectId","string"] } } },
  );

  schema.index(
    { "destinationReservations.locationId": 1, "destinationReservations.status": 1 },
    { partialFilterExpression: { "destinationReservations.status": "ACTIVE" } },
  );
  return schema;
}
