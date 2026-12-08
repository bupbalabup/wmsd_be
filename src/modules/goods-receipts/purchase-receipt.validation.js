import { z } from "zod";
import {
  empty,
  ver,
  reason,
  commandBody,
  schema,
} from "../../shared/utils/command-validation.js";
import {
  documentListQuery,
  reversalBody,
  packaging,
  getDocumentSchema,
  reversalPreflightSchema,
} from "../../shared/utils/purchase-validation.js";

export { getDocumentSchema, reversalPreflightSchema };

export const listPurchaseReceiptsSchema = schema(
  empty,
  empty,
  documentListQuery(["DRAFT", "POSTED", "REVERSED", "CANCELLED"]),
);
export const cancelPurchaseReceiptSchema = schema(
  z.object({ ...commandBody, expectedPoVersion: ver, reason }).strict(),
);
export const reversePurchaseReceiptSchema = schema(
  z.object({ ...reversalBody, expectedPoVersion: ver }).strict(),
);
export const postPurchaseReceiptSchema = schema(
  z.object({ ...commandBody, expectedPoVersion: ver, packaging }).strict(),
);
