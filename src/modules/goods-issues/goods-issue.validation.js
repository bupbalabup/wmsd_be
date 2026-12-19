import { z } from 'zod';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { objectId, operation, outboundQuery } from '../../shared/utils/document-query.validation.js';
import { calendarDateString, decimalStringSchema } from '../../shared/utils/domain.js';

const qty = decimalStringSchema({ positive: true });
const note = z.string().trim().max(2000);
const rows = (schema, key) => z.array(schema.strict()).min(1).max(100)
  .refine((lines) => new Set(lines.map((line) => line[key])).size === lines.length, 'Duplicate source lines');

export const listQuery = outboundQuery.safeExtend({
  deliveryOrderId: documentIdentifier.optional(),
  sourceRequest: z.string().trim().min(1).max(100).optional(),
  issueKind: z.enum(['SALE', 'OTHER', 'SUPPLIER_RETURN', 'SUPPLIER_CUSTODY_RELEASE']).optional(),
  // 19/12/2026: several statuses (the warehouse queue) and a delivery-date range (the calendar).
  status: z.string().regex(/^[A-Z_]{1,30}(,[A-Z_]{1,30}){0,5}$/).optional(),
  deliveryFrom: calendarDateString.optional(),
  deliveryTo: calendarDateString.optional(),
}).refine((q) => !q.deliveryFrom || !q.deliveryTo || q.deliveryFrom <= q.deliveryTo, { message: 'Invalid delivery range' });

export const updateBody = operation.extend({
  note: note.optional(),
  lines: rows(z.object({ lineId: objectId, qtyBase: qty, sourceBalanceId: objectId.optional() }), 'lineId'),
  plannedDeliveryOn: calendarDateString.optional(),
}).strict();

export const releaseBody = operation.strict();

export const cancelBody = operation.extend({ reason: note.min(1) }).strict();
export const postBody = operation.extend({
  recipientName: z.string().trim().min(1).max(160).optional(),
  vehiclePlate: z.string().trim().min(1).max(20).optional(),
}).strict();
