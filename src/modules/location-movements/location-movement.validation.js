import { UNIT_CODES } from '../../shared/utils/units.js';
import { measuredLoad } from '../../shared/utils/measured-load.validation.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { movementListFields, validDateRange } from '../../shared/utils/movement-list.js';
import { z } from 'zod';
import { exact } from '../../models/model-utils.js';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ObjectId').transform((s) => s.toLowerCase());
const quantity = z.string().regex(/^\d{1,14}$/, 'Số hộp hoặc viên phải là số nguyên')
  .refine((s) => exact(s).gt(0), 'Quantity must be positive')
  .transform((s) => exact(s).toFixed());

export const createBody = z.object({
  idempotencyKey: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/),
  warehouseId: objectId,
  reason: z.string().trim().min(1).max(2000),
  lines: z.array(z.object({
    sourceBalanceId: objectId,
    sourceBalanceVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    toLocationId: objectId,
    enteredUnit: z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }),
    enteredQty: quantity,
    packagingState: z.enum(['SEALED', 'LOOSE']).optional(),
  }).strict()).min(1).max(100),
}).strict().superRefine((body, ctx) => {
  const seen = new Map();
  body.lines.forEach((line, index) => {
    const key = `${line.sourceBalanceId}:${line.toLocationId}`;
    const states = seen.get(key) ?? new Set();
    if (states.has(line.packagingState) || (states.size && (!line.packagingState || states.has(undefined)))) ctx.addIssue({ code: 'custom', path: ['lines', index], message: 'Merge duplicate source/destination/packaging lines' });
    states.add(line.packagingState); seen.set(key, states);
  });
});

export const createSchema = z.object({ body: createBody });
export const detailSchema = z.object({ params: z.object({ id: documentIdentifier }).strict() });
export const listSchema = z.object({ query: z.object({
  warehouseId: objectId.optional(), status: z.enum(['OPEN', 'PARTIAL', 'CONFIRMED', 'CANCELLED']).optional(),
  ...movementListFields,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict().refine(validDateRange, { message: 'Ngày bắt đầu phải trước ngày kết thúc' }) });
export const optionsSchema = z.object({ query: z.object({ warehouseId: objectId.optional() }).strict() });
/** 11/12/2026: ?warehouseId=&balanceIds=a,b (1–100 source balances of the relocation form). */
export const suggestionsSchema = z.object({ query: z.object({ warehouseId: objectId,
  balanceIds: z.string().transform(s => s.split(',').map(id => id.trim()).filter(Boolean)).pipe(z.array(objectId).min(1).max(100)) }).strict() });
export const editSchema = z.object({ params: z.object({ id: documentIdentifier }).strict(),
  body: z.object({ idempotencyKey: createBody.shape.idempotencyKey,
    reason: createBody.shape.reason, lines: createBody.shape.lines,
    expectedVersion: z.number().int().min(1) }).strict().superRefine((body, ctx) => {
      const seen = new Map();
      body.lines.forEach((line, index) => {
        const key = `${line.sourceBalanceId}:${line.toLocationId}`;
        const states = seen.get(key) ?? new Set();
        if (states.has(line.packagingState) || (states.size && (!line.packagingState || states.has(undefined)))) ctx.addIssue({ code: 'custom', path: ['lines', index], message: 'Merge duplicate source/destination/packaging lines' });
        states.add(line.packagingState); seen.set(key, states);
      });
    }) });
export const cancelSchema = z.object({ params: z.object({ id: documentIdentifier }).strict(), body: z.object({
  expectedVersion: z.number().int().min(1),
  idempotencyKey: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/),
  reason: z.string().trim().min(1).max(2000),
}).strict() });
export const confirmSchema = z.object({ params: z.object({ id: documentIdentifier }).strict(), body: z.object({
  expectedVersion: z.number().int().min(1),
  idempotencyKey: z.string().trim().min(1).max(64).regex(/^[\w.-]+$/),
  acceptedRackFit: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  lines: z.array(z.object({ lineId: objectId, actualQtyBase: quantity, toLocationId: objectId.optional(), measuredLoad }).strict()).min(1).max(100),
}).strict().superRefine((body, ctx) => {
  const pairs = new Set();
  body.lines.forEach((line, index) => {
    const pair = `${line.lineId}:${line.toLocationId ?? ''}`;
    if (pairs.has(pair)) ctx.addIssue({ code: 'custom', path: ['lines', index], message: 'Một dòng hàng không được chọn hai lần cùng vị trí đích' });
    pairs.add(pair);
  });
}) });
