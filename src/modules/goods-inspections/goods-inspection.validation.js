import { UNIT_CODES } from '../../shared/utils/units.js';
import { z } from 'zod';
import { objectIdString as oid } from '../../shared/utils/domain.js';
import {
  empty,
  key,
  ver,
  qty,
  reason,
  commandBody,
  schema,
} from '../../shared/utils/command-validation.js';
import {
  optionalText,
  documentListQuery,
  getDocumentSchema,
  receivingHistorySchema,
} from '../../shared/utils/purchase-validation.js';
import { PACKAGING_CONDITIONS } from '../../models/constants.js';

export { getDocumentSchema, receivingHistorySchema };

const iso = z.string().datetime({ offset: true }).refine(
  v => Date.parse(v) <= Date.now(),
  'Thời điểm đến không được ở tương lai',
);

const line = z.object({
  id: oid.optional(),
  poLineId: oid,
  lotId: oid,
  enteredQty: qty,
  enteredUnit: z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }).optional(),
  qualityCode: z.enum(['GOOD', 'DAMAGED', 'PENDING', 'BLOCKED']).optional(),
  ownershipDecision: z.enum(['ACCEPT', 'CUSTODY', 'REJECT']).optional(),
  packagingCondition: z.enum(PACKAGING_CONDITIONS).optional(),
  handlingNote: optionalText(2000),
  receivingLocationId: oid.optional(),
}).strict();

const form = {
  expectedPoVersion: ver,
  arrivedAt: iso,
  deliveryReference: optionalText(100),
  deliveredBy: optionalText(160),
  lines: z.array(line).min(1).max(100),
};

export const listInspectionsSchema = schema(empty, empty, documentListQuery(
  ['DRAFT', 'CONFIRMED', 'CANCELLED'],
  { q: optionalText(100) },
));
export const updateInspectionSchema = schema(z.object({ ...form, ...commandBody }).strict());
export const receiveInspectionSchema = schema(z.object({
  ...commandBody,
  expectedPoVersion: ver,
}).strict());
export const cancelInspectionSchema = schema(z.object({ ...commandBody, reason }).strict());
export const inspectionContextSchema = schema();
export const createInspectionSchema = schema(z.object({ ...form, creationKey: key }).strict());
