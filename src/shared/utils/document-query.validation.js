import { z } from 'zod';
import { documentIdentifier } from './document-id.validation.js';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i).transform((value) => value.toLowerCase());
export const detailParams = z.object({ id: documentIdentifier }).strict();
const label = (max) => z.string().trim().min(1).max(max);

export const operation = z.object({
  idempotencyKey: z.string().trim().min(1).max(70),
  expectedVersion: z.number().int().positive(),
});

export const outboundQuery = z.object({
  q: label(100).optional(),
  warehouseId: objectId.optional(),
  customerRequestId: documentIdentifier.optional(),
  issueRequestId: documentIdentifier.optional(),
  status: z.string().regex(/^[A-Z_]{1,30}$/).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine((q) => !q.from || !q.to || new Date(q.from) <= new Date(q.to), { message: 'Invalid date range' });
