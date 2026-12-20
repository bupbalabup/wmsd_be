import { measuredLoad } from '../../shared/utils/measured-load.validation.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { movementListFields } from '../../shared/utils/movement-list.js';
import { z } from 'zod';
import { exact } from '../../models/model-utils.js';

const oid = z.string().regex(/^[a-f\d]{24}$/i).transform((v) => v.toLowerCase());
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => exact(v).gt(0)).transform((v) => exact(v).toFixed());
const key = z.string().trim().min(1).max(48).regex(/^[\w.-]+$/);
const version = z.number().int().min(1);
const unique = (field) => (rows) => new Set(rows.map((r) => r[field])).size === rows.length;
const oneBinPerLine = rows => new Set(rows.map(r => r.receiptLineId + ':' + r.locationId)).size === rows.length;

// Opens (or returns) the putaway TO of a posted receipt.
export const requirementBody = z.object({ idempotencyKey: key, expectedVersion: version }).strict();
// 30/11/2026: a receipt line may be split across several storage bins (qtyBase on every row of that line).
// 09/12/2026: partial putaway: list only the lines stored now; their total may be below, never above, what remains.
export const taskConfirmBody = z.object({ idempotencyKey: key, expectedVersion: version,
  destinations: z.array(z.object({ receiptLineId: oid, locationId: oid, qtyBase: qty.optional(), cartonQtyBase: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).optional(), measuredLoad }).strict()).min(1).max(200)
    .refine(oneBinPerLine, { message: 'Mỗi ô chỉ chọn một lần cho một dòng hàng' }).optional(),
}).strict();
// 09/12/2026 (Phase 5E): replace the PUTAWAY TO's active destination reservations; an empty list only releases them.
export const reserveDestinationsBody = z.object({ idempotencyKey: key, expectedVersion: version,
  destinations: z.array(z.object({ receiptLineId: oid, locationId: oid, qtyBase: qty }).strict()).max(200)
    .refine(oneBinPerLine, { message: 'Mỗi ô chỉ chọn một lần cho một dòng hàng' }),
}).strict();
// 09/12/2026: explicit release of one destination reservation (reason code; note required for OTHER).
export const releaseReservationParams = z.object({ id: documentIdentifier, reservationId: oid }).strict();
export const releaseReservationBody = z.object({ idempotencyKey: key, expectedVersion: version,
  reasonCode: z.enum(['PLAN_CHANGED', 'LOCATION_UNAVAILABLE', 'GOODS_NOT_READY', 'OTHER']), note: z.string().trim().max(500).optional(),
}).strict().refine(v => v.reasonCode !== 'OTHER' || !!v.note, { message: 'Nhập lý do khi chọn "Lý do khác"', path: ['note'] });

export const putawayListQuery = z.object({
  status: z.enum(['OPEN', 'PARTIAL', 'CONFIRMED', 'CANCELLED', 'ALL']).default('OPEN'),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  q: movementListFields.q,
}).strict();
export const locationsQuery = z.object({ warehouseId: oid }).strict();
export const detailParams = z.object({ id: documentIdentifier }).strict();
// 09/12/2026: optional filter of the read-only putaway recommendation to one receipt line.
export const putawaySuggestionsQuery = z.object({ receiptLineId: oid.optional() }).strict();
