import { z } from 'zod';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { objectId, operation, outboundQuery } from '../../shared/utils/document-query.validation.js';
import { decimalStringSchema } from '../../shared/utils/domain.js';

const qty = decimalStringSchema({ positive: true });
const note = z.string().trim().max(2000);
const rows = (schema, key) => z.array(schema.strict()).min(1).max(100)
  .refine((lines) => new Set(lines.map((line) => line[key])).size === lines.length, 'Duplicate source lines');

export const listQuery = outboundQuery.safeExtend({
  deliveryOrderId: documentIdentifier.optional(),
  sourceRequest: z.string().trim().min(1).max(100).optional(),
  issueKind: z.enum(['SALE', 'OTHER', 'SUPPLIER_RETURN', 'SUPPLIER_CUSTODY_RELEASE']).optional(),
});

export const updateBody = operation.extend({
  note: note.optional(),
  lines: rows(z.object({ lineId: objectId, qtyBase: qty, sourceBalanceId: objectId.optional() }), 'lineId'),
}).strict();

export const cancelBody = operation.extend({ reason: note.min(1) }).strict();
export const postBody = operation.extend({
  recipientName: z.string().trim().min(1).max(160).optional(),
  vehiclePlate: z.string().trim().min(1).max(20).optional(),
}).strict();
