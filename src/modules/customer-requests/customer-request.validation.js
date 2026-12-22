import { z } from "zod";
import { UNIT_CODES } from "../../shared/utils/units.js";
import { documentIdentifier } from "../../shared/utils/document-id.validation.js";
import {
  calendarDateString,
  decimalStringSchema,
} from "../../shared/utils/domain.js";
import {
  detailParams,
  objectId,
  outboundQuery,
} from "../../shared/utils/document-query.validation.js";
import {
  calendarDate,
  lineQty,
} from "../replenishments/replenishment.validation.js";

export { detailParams };

const label = (max) => z.string().trim().min(1).max(max);
const empty = z.object({}).strict();

const draftLine = z
  .object({
    productId: objectId,
    enteredUnit: z.enum(UNIT_CODES, { error: "Đơn vị không hợp lệ" }),
    enteredQty: lineQty,
  })
  .strict();

const draftLines = z.array(draftLine).min(1).max(100);

const createOrderBody = z
  .object({
    idempotencyKey: label(70),
    customerName: label(160),
    customerPhone: label(30),
    deliveryAddress: z.string().trim().max(500).optional(),
    neededOn: calendarDate,
    note: z.string().trim().max(2000).optional(),
    lines: draftLines,
  })
  .strict();

export const createOrderSchema = z.object({
  params: empty,
  query: empty,
  body: createOrderBody,
});

const editedLines = z.array(draftLine.extend({ id: objectId.optional() })).min(1).max(100);
export const updateOrderSchema = z.object({
  params: detailParams,
  query: empty,
  body: createOrderBody.extend({
    expectedVersion: z.number().int().positive(),
    lines: editedLines,
    submitForPurchase: z.boolean().optional(),
  }),
});

const orderCommandBody = z
  .object({
    idempotencyKey: label(70),
    expectedVersion: z.number().int().positive(),
  })
  .strict();

const reasonCommandBody = orderCommandBody.extend({
  reason: label(2000),
});

export const orderStatusSchema = z.object({
  params: detailParams,
  query: empty,
  body: orderCommandBody,
});

export const confirmOrderSchema = orderStatusSchema.extend({
  body: orderCommandBody.extend({
    draft: createOrderBody.omit({ idempotencyKey: true }).extend({ lines: editedLines }).optional(),
  }),
});

export const reasonOrderSchema = orderStatusSchema.extend({
  body: reasonCommandBody,
});

export const createSalesGoodsIssueSchema = orderStatusSchema.extend({
  body: orderCommandBody.extend({
    note: z.string().trim().max(2000).optional(),
    // 19/12/2026: delivery date of this issue; defaults to the request's date.
    plannedDeliveryOn: calendarDateString.optional(),
    lines: z
      .array(
        z
          .object({
            customerRequestLineId: objectId,
            qtyBase: decimalStringSchema({ positive: true }),
            // 22/12/2026 (user request): stock the user chose for this line; without it the server picks by lot age.
            sources: z
              .array(
                z
                  .object({
                    sourceBalanceId: objectId,
                    qtyBase: decimalStringSchema({ positive: true }),
                  })
                  .strict(),
              )
              .min(1)
              .max(100)
              .refine(
                (sources) =>
                  new Set(sources.map((source) => source.sourceBalanceId))
                    .size === sources.length,
                "Không được lặp vị trí lấy hàng trong một dòng",
              )
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(100)
      .refine(
        (lines) =>
          new Set(lines.map((line) => line.customerRequestLineId)).size ===
          lines.length,
        "Không được lặp dòng yêu cầu khách hàng",
      ),
  }),
});

export const salesAvailabilitySchema = z.object({
  params: empty,
  query: empty,
  body: z
    .object({
      lines: draftLines,
      excludeOrderId: documentIdentifier.optional(),
    })
    .strict(),
});

export const customerRequestListQuery = outboundQuery
  .safeExtend({
    status: z
      .string()
      .regex(/^[A-Z_]{1,30}(,[A-Z_]{1,30}){0,9}$/)
      .optional(),
    // 19/12/2026: delivery-date range for the Sales calendar.
    neededFrom: calendarDateString.optional(),
    neededTo: calendarDateString.optional(),
  })
  .refine((q) => !q.neededFrom || !q.neededTo || q.neededFrom <= q.neededTo, {
    message: "Invalid delivery range",
  });
