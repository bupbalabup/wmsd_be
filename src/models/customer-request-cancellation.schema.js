import {
  Schema,
  options,
  text,
  ref,
  code,
  integer,
  decimal,
  date,
  appendOnly,
} from "./model-utils.js";
import { id } from "./schema-helpers.js";

// Embedded schema; no standalone collection.
export function createCustomerRequestCancellationSchema() {
  const cancellation = new Schema(
    {
      customerRequestId: ref("CustomerRequest"),
      customerRequestLineId: id(),
      sourceKind: code(["UNISSUED", "FAILED_DELIVERY_RETURN"]),
      reopeningReceiptLineId: id(false),
      cancelledQtyBase: decimal({ positive: true }),
      reason: text(2000),
      sourceVersion: integer(1),
      cancelledBy: ref("User"),
      cancelledAt: date(),
      operationId: ref("OperationRecord"),
    },
    options("customer_request_cancellations"),
  );
  cancellation.index({ operationId: 1, customerRequestLineId: 1 }, { unique: true });
  appendOnly(cancellation);
  return cancellation;
}
