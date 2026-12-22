import {
  Schema,
  options,
  text,
  ref,
  refs,
  code,
  integer,
  decimal,
  date,
} from "./model-utils.js";
import {
  objectId,
  opt,
  version,
  revision,
  embedRecordArray,
} from "./schema-helpers.js";

import { createDocumentSourceSchema } from "./document-source.schema.js";
import { createCustomerRequestCancellationSchema } from "./customer-request-cancellation.schema.js";
import { createDocumentItemSchema } from "./document-item.schema.js";
import { createCustomerRequestHeaderSchema } from "./customer-request-header.schema.js";
import { createDeliveryConfirmationSchema } from "./delivery-confirmation.schema.js";
import { createExternalPaymentConfirmationSchema } from "./external-payment-confirmation.schema.js";
import {
  attachDocumentItems,
  addDocumentIndexesAndRules,
} from "./document-helpers.js";

// Legacy requests awaiting review never committed stock. Treat them as drafts
// until Sales saves, confirms or cancels them with the existing version.
export function normalizeCustomerRequest(order) {
  if (order.workflowStatus === "PENDING_APPROVAL") order.workflowStatus = "DRAFT";
  order.requiresApproval = false;
  if (order.workflowStatus === "DRAFT") {
    order.reviewStatus = null;
    order.reviewPurpose = null;
    order.reviewReason = null;
  }
}

// Collection: customer_requests
export function createCustomerRequestSchema() {
  const schema = new Schema(
    {
      documentNo: text(160, { unique: true }),
      documentKind: code(["CUSTOMER_REQUEST"], { default: "CUSTOMER_REQUEST" }),
      workflowStatus: text(40),
      version: integer(1),
      createdBy: ref("User"),
      occurredAt: Date,
      note: text(2000, { required: false }),
      externalReferenceIds: [objectId],
      sources: { type: [createDocumentSourceSchema()], default: undefined },
      header: { type: createCustomerRequestHeaderSchema(), required: true },
      updatedBy: ref("User", false),
      requiresApproval: Boolean,
      reviewPurpose: code(["CONFIRM", "PURCHASE"], { required: false }),
      reviewStatus: code(["PENDING", "APPROVED", "REVISION_REQUIRED"], {
        required: false,
      }),
      reviewReason: opt(2000),
      evidenceIds: refs("Attachment"),
      confirmedAt: date(false),
      confirmedBy: ref("User", false),
      cancelledBy: ref("User", false),
      cancelledAt: date(false),
      cancelReason: opt(2000),
      shortClosedAt: date(false),
      shortClosedBy: ref("User", false),
      shortCloseReason: opt(2000),
    },
    options("customer_requests"),
  );
  const item = createDocumentItemSchema();
  item.add({ unitSellingPrice: decimal(), lineAmount: decimal() });
  item.add({ note: opt(2000), evidenceIds: refs("Attachment") });
  item.add({ priceRevision: revision() });
  item.add({ closedShortQtyBase: decimal({ required: false }) });
  attachDocumentItems(schema, item);
  addDocumentIndexesAndRules(schema);
  schema.add({ orderAmount: decimal(), currencyCode: text(3) });
  schema.index({ "header.externalReferenceId": 1 }, { unique: true });
  schema.index({ "header.warehouseId": 1, createdAt: -1, _id: -1 });

  embedRecordArray(
    schema,
    "external_payment_confirmations",
    "paymentConfirmations",
    createExternalPaymentConfirmationSchema(),
  );
  embedRecordArray(
    schema,
    "customer_request_cancellations",
    "cancellations",
    createCustomerRequestCancellationSchema(),
  );
  embedRecordArray(
    schema,
    "delivery_confirmations",
    "deliveryConfirmations",
    createDeliveryConfirmationSchema(),
  );
  // Versioned saves serialize hydrated documents, including pre-migration fields.
  schema.set("toObject", {
    transform(_doc, row) {
      delete row.replenishmentPlanningVersion;
      if (row.header) delete row.header.flow;
    },
  });
  return schema;
}
