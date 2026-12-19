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
import { objectId, opt, version, quantity } from "./schema-helpers.js";

import { createDocumentSourceSchema } from "./document-source.schema.js";
import { createReplenishmentSubmissionSchema } from "./replenishment-submission.schema.js";
import { createDocumentItemSchema } from "./document-item.schema.js";
import { createReplenishmentRequestHeaderSchema } from "./replenishment-request-header.schema.js";
import {
  attachDocumentItems,
  addDocumentIndexesAndRules,
} from "./document-helpers.js";

const currentSalesReplenishmentStatus = { $in: ["DRAFT", "SUBMITTED", "APPROVED", "CLOSED"] };
const customerRequestIdTypes = ["string", "objectId"];
export const CURRENT_SALES_REPLENISHMENT_INDEX = "rr_current_customer_request_unique";
export const currentSalesReplenishmentFilter = (customerRequestId) => ({
  // Include the BSON type condition so MongoDB can select the partial index.
  "header.customerRequestId": { $eq: customerRequestId, $type: customerRequestIdTypes },
  workflowStatus: currentSalesReplenishmentStatus,
});

// Collection: replenishment_requests
export function createReplenishmentRequestSchema() {
  const schema = new Schema(
    {
      documentNo: text(50, { unique: true }),
      documentKind: code(["REPLENISHMENT"], { default: "REPLENISHMENT" }),
      workflowStatus: text(40),
      version: integer(1),
      createdBy: ref("User"),
      occurredAt: Date,
      note: text(2000, { required: false }),
      externalReferenceIds: [objectId],
      sources: { type: [createDocumentSourceSchema()], default: undefined },
      header: {
        type: createReplenishmentRequestHeaderSchema(),
        required: true,
      },
      updatedBy: ref("User", false),
      evidenceIds: refs("Attachment"),
      cancelledBy: ref("User", false),
      cancelledAt: date(false),
      cancelReason: opt(2000),
      closedBy: ref("User", false),
      closedAt: date(false),
      closureReason: opt(2000),
    },
    options("replenishment_requests"),
  );
  const item = createDocumentItemSchema();
  item.add({ note: opt(2000), evidenceIds: refs("Attachment") });
  item.add({
    approvedQtyBase: quantity(),
    requiredBatchId: ref("ProductBatch", false),
    neededBy: date(false),
  });
  attachDocumentItems(schema, item);
  addDocumentIndexesAndRules(schema);
  schema.add({
    submissions: {
      type: [createReplenishmentSubmissionSchema()],
      default: undefined,
    },
  });
  // List scope always filters by kind and warehouse, newest first.
  schema.index({ documentKind: 1, "header.warehouseId": 1, createdAt: -1, _id: -1 });
  schema.index({ "header.customerRequestId": 1 }, {
    name: CURRENT_SALES_REPLENISHMENT_INDEX,
    unique: true,
    partialFilterExpression: {
      "header.customerRequestId": { $type: customerRequestIdTypes },
      workflowStatus: currentSalesReplenishmentStatus,
    },
  });

  return schema;
}
