import { UNIT_CODES } from '../../shared/utils/units.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { z } from 'zod';
import { decimalStringSchema } from '../../shared/utils/domain.js';
import { calendarDate, lineQty } from '../replenishments/replenishment.validation.js';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i).transform((value) => value.toLowerCase());
export const detailParams = z.object({ id: documentIdentifier }).strict();
export const evidenceParams = z.object({ id: documentIdentifier, evidenceId: objectId }).strict();
const label = (max) => z.string().trim().min(1).max(max);
const quantity = z.string().regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,6})?$/).refine((v) => /[1-9]/.test(v));
const empty = z.object({}).strict();
const draftLine = z.object({
  productId: objectId,
  enteredUnit: z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }),
  enteredQty: lineQty,
}).strict();
const draftLines = z.array(draftLine).min(1).max(100);
const createOrderBody = z.object({
  idempotencyKey: label(70),
  customerName: label(160),
  customerPhone: z.string().trim().max(30).optional(),
  deliveryAddress: z.string().trim().max(500).optional(),
  neededOn: calendarDate,
  note: z.string().trim().max(2000).optional(),
  lines: draftLines,
}).strict();
export const createOrderSchema = z.object({ params: empty, query: empty, body: createOrderBody });
export const updateSimpleOrderSchema = z.object({
  params: detailParams,
  query: empty,
  body: createOrderBody.extend({
    expectedVersion: z.number().int().positive(),
    lines: z.array(draftLine.extend({ id: objectId.optional() })).min(1).max(100),
  }),
});
const unitQuantity = quantity;
const deliveryPlan = z.object({ id: objectId.optional(), plannedOn: z.iso.datetime({ offset: true }), warehouseId: objectId,
  lines: z.array(z.object({ lineKey: label(100), quantity: unitQuantity }).strict()).min(1).max(200) }).strict();
// `lines`: change an existing line by lineId (quantity, unit, price), remove it, or add a new one (no lineId).
// `deliveries`: the final wanted state of every delivery that can still be edited.
export const updateOrderBody = z.object({
  idempotencyKey: label(70), expectedVersion: z.number().int().positive(), reason: label(2000),
  header: z.object({ customerName: label(160).optional(), customerPhone: z.string().trim().max(30).optional(), deliveryAddress: label(500).optional(), recipientName: label(160).optional(),
    recipientPhone: label(30).optional(), note: label(2000).optional() }).strict().optional(),
  lines: z.array(z.object({ lineId: objectId.optional(), remove: z.boolean().optional(), clientLineKey: label(100).optional(),
    productId: objectId.optional(), lotId: objectId.optional(), enteredUnit: z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }).optional(), quantity: unitQuantity.optional(),
    unitSellingPrice: decimalStringSchema().optional() }).strict()).max(200).optional(),
  deliveries: z.array(deliveryPlan).max(50),
}).strict();
const orderCommandBody = z.object({ idempotencyKey: label(70), expectedVersion: z.number().int().positive() }).strict();
export const cancelOrderBody = orderCommandBody.extend({ reason: label(2000) });
export const simpleStatusSchema = z.object({ params: detailParams, query: empty, body: orderCommandBody });
export const cancelSimpleOrderSchema = simpleStatusSchema.extend({ body: cancelOrderBody });
export const closeShortSchema = simpleStatusSchema.extend({ body: cancelOrderBody });
export const createSalesGoodsIssueSchema = simpleStatusSchema.extend({
  body: orderCommandBody.extend({
    note: z.string().trim().max(2000).optional(),
    lines: z.array(z.object({ salesOrderLineId: objectId, qtyBase: decimalStringSchema({ positive: true }) }).strict())
      .min(1).max(100)
      .refine(lines => new Set(lines.map(line => line.salesOrderLineId)).size === lines.length, 'Không được lặp dòng đơn bán'),
  }),
});
export const salesAvailabilitySchema = z.object({ params: empty, query: empty, body: z.object({ lines: draftLines, excludeOrderId: documentIdentifier.optional() }).strict() });
export const outboundQuery = z.object({
  q: label(100).optional(),
  warehouseId: objectId.optional(), salesOrderId: documentIdentifier.optional(), issueRequestId: documentIdentifier.optional(),
  status: z.string().regex(/^[A-Z_]{1,30}$/).optional(),
  from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine((q) => !q.from || !q.to || new Date(q.from) <= new Date(q.to), { message: 'Invalid date range' });

export const salesOrderListQuery = outboundQuery.safeExtend({
  status: z.string().regex(/^[A-Z_]{1,30}(,[A-Z_]{1,30}){0,9}$/).optional(),
});

