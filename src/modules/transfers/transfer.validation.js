import { measuredLoad } from '../../shared/utils/measured-load.validation.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { movementListFields, validDateRange } from '../../shared/utils/movement-list.js';
import { z } from 'zod';
import { exact } from '../../models/model-utils.js';

const oid = z.string().regex(/^[a-f\d]{24}$/i).transform((v) => v.toLowerCase());
const qty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine((v) => exact(v).gt(0)).transform((v) => exact(v).toFixed());
const key = z.string().trim().min(1).max(48).regex(/^[\w.-]+$/);
const version = z.number().int().min(1);
const reason = z.string().trim().min(1).max(2000);
const unique = (field) => (rows) => new Set(rows.map((r) => r[field])).size === rows.length;
const requestLine = z.object({
  productId: oid, enteredUnit: z.string().trim().min(1).max(60), lotId: oid.optional(), enteredQty: qty,
  sourceLocations: z.array(z.object({ sourceBalanceId: oid, qtyBase: qty }).strict())
    .max(100).refine(unique('sourceBalanceId')).optional(),
}).strict().refine((line) => !line.sourceLocations?.length || !!line.lotId, { message: 'Chọn lô trước khi phân bổ vị trí nguồn' });
export const createRequestBody = z.object({ idempotencyKey: key, sourceWarehouseId: oid, destinationWarehouseId: oid,
  reason, neededOn: z.iso.datetime({ offset: true }).optional(),
  lines: z.array(requestLine).min(1).max(100).refine(unique('productId')),
}).strict().refine((v) => v.sourceWarehouseId !== v.destinationWarehouseId);
const approvedQty = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).transform((v) => exact(v).toFixed());
// `reason` stays required for REJECT/REVISE; for APPROVE it may be omitted. `lines` optionally lowers the approved quantity per request line (0 drops the line).
export const reviewBody = z.object({ idempotencyKey: key, expectedVersion: version, decision: z.enum(['APPROVE', 'REJECT', 'REVISE']), reason: reason.optional(),
  lines: z.array(z.object({ lineId: oid, approvedQtyBase: approvedQty }).strict()).max(100).refine(unique('lineId')).optional(),
}).strict().refine((v) => v.decision === 'APPROVE' || !!v.reason, { message: 'Nhập lý do', path: ['reason'] })
  .refine((v) => v.decision === 'APPROVE' || !v.lines, { message: 'Chỉ chỉnh lượng khi duyệt', path: ['lines'] });
export const dispatchBody = z.object({ idempotencyKey: key, expectedVersion: version,
  // Required when a request line without a fixed lot would be supplied from several lots (tone/size may differ).
  acceptMixedLots: z.boolean().optional(),
  lines: z.array(z.object({ requestLineId: oid, sourceBalanceId: oid, stagingLocationId: oid, qtyBase: qty }).strict()).min(1).max(100),
}).strict();
export const requirementBody = z.object({ idempotencyKey: key, expectedVersion: version,
  // PICK only: the warehouse staff member who will pick and hand over (defaults to the creator).
  assigneeId: oid.optional(),
  // PICK only: typed name of the person who picks and hands over; stored on the TO header, not an account.
  pickerName: z.string().trim().min(1).max(160).optional(),
  // Omit destinations to open/reuse a waiting PUTAWAY task for a historical receipt.
  destinations: z.array(z.object({ receiptLineId: oid, locationId: oid }).strict()).max(100).refine(unique('receiptLineId')).optional(),
}).strict();
export const commandBody = z.object({ idempotencyKey: key, expectedVersion: version, recipientName:z.string().trim().min(1).max(160).optional(), vehiclePlate:z.string().trim().min(1).max(20).optional() }).strict();
export const taskConfirmBody=commandBody.extend({
  driverName:z.string().trim().min(1).max(160).optional(),driverPhone:z.string().trim().min(1).max(30).optional(),note:z.string().trim().min(1).max(500).optional(),
  // PICK only: quantity really picked per task line when it is lower than planned; needs shortReason.
  pickedLines:z.array(z.object({taskLineId:oid,pickedQtyBase:z.string().regex(/^\d{1,14}(\.\d{1,6})?$/)}).strict()).max(100).refine(unique('taskLineId')).optional(),
  // PICK only: the storekeeper's real bin (ô) split per request line. Replaces the planned split of every request line it names; unlisted bins drop to 0.
  allocations:z.array(z.object({requestLineId:oid,sourceBalanceId:oid,qtyBase:z.string().regex(/^\d{1,14}(\.\d{1,6})?$/)}).strict()).max(200).optional(),
  shortReason:z.string().trim().min(1).max(500).optional(),
  // PUTAWAY only. 30/11/2026: a receipt line may be split across several storage bins (qtyBase on every row of that line).
  // 09/12/2026: partial putaway: list only the lines stored now; their total may be below, never above, what remains.
  acceptedRackFit: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  destinations:z.array(z.object({receiptLineId:oid,locationId:oid,qtyBase:qty.optional(), measuredLoad}).strict()).min(1).max(200)
    .refine(rows=>new Set(rows.map(r=>r.receiptLineId+':'+r.locationId)).size===rows.length,{message:'Mỗi ô chỉ chọn một lần cho một dòng hàng'}).optional()});
// 09/12/2026 (Phase 5E): replace the PUTAWAY TO's active destination reservations; an empty list only releases them.
export const reserveDestinationsBody = z.object({ idempotencyKey: key, expectedVersion: version,
  destinations: z.array(z.object({ receiptLineId: oid, locationId: oid, qtyBase: qty }).strict()).max(200)
    .refine(rows => new Set(rows.map(r => r.receiptLineId + ':' + r.locationId)).size === rows.length, { message: 'Mỗi ô chỉ chọn một lần cho một dòng hàng' }),
}).strict();
// 09/12/2026: explicit release of one destination reservation (reason code; note required for OTHER).
export const releaseReservationParams = z.object({ id: documentIdentifier, reservationId: oid }).strict();
export const releaseReservationBody = z.object({ idempotencyKey: key, expectedVersion: version,
  reasonCode: z.enum(['PLAN_CHANGED', 'LOCATION_UNAVAILABLE', 'GOODS_NOT_READY', 'OTHER']), note: z.string().trim().max(500).optional(),
}).strict().refine(v => v.reasonCode !== 'OTHER' || !!v.note, { message: 'Nhập lý do khi chọn "Lý do khác"', path: ['note'] });
export const receiptBody = z.object({ idempotencyKey: key, expectedVersion: version,
  lines: z.array(z.object({ dispatchLineId: oid, locationId: oid, qtyBase: qty,
    qualityCode: z.enum(['GOOD', 'DAMAGED']), damageReason: z.string().trim().min(1).max(1000).optional(),
  }).strict().refine((v) => v.qualityCode !== 'DAMAGED' || Boolean(v.damageReason))).min(1).max(100),
}).strict();
export const updateRequestBody = createRequestBody.safeExtend({ expectedVersion: version });

export const cancelDispatchBody=z.object({idempotencyKey:key,expectedVersion:version,reason}).strict();
// 30/11/2026: edit a draft dispatch's quantity per line (0 drops the line); every current line is listed once.
export const updateDispatchBody=z.object({idempotencyKey:key,expectedVersion:version,lines:z.array(z.object({lineId:oid,qtyBase:approvedQty}).strict()).min(1).max(100).refine(unique('lineId'))}).strict();
export const partialCloseBody=z.object({idempotencyKey:key,expectedVersion:version,reason}).strict();
export const cancelRequestBody=z.object({idempotencyKey:key,expectedVersion:version,reason}).strict();

const listFields = {
  sourceWarehouseId: oid.optional(),
  destinationWarehouseId: oid.optional(),
  status: z.string().trim().max(180).regex(/^[A-Z_]+(?:,[A-Z_]+)*$/).transform(value => value.split(',')).optional(),
  ...movementListFields,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};
export const putawayListQuery = z.object({
  status: z.enum(['OPEN', 'PARTIAL', 'CONFIRMED', 'CANCELLED']).default('OPEN'),
  page: listFields.page, limit: listFields.limit, q: movementListFields.q,
}).strict();
export const listQuery = z.object(listFields).strict().refine(validDateRange, { message: 'from must be before to' });
export const dispatchListQuery = z.object({ ...listFields, receivable: z.enum(['true', 'false']).optional() })
  .strict().refine(validDateRange, { message: 'from must be before to' });
export const detailParams = z.object({ id: documentIdentifier }).strict();
// 09/12/2026: optional filter of the read-only putaway recommendation to one receipt line.
export const putawaySuggestionsQuery = z.object({ receiptLineId: oid.optional() }).strict();
export const optionsQuery = z.object({ warehouseId: oid.optional(), mode:z.enum(['stock','locations']).default('stock') }).strict();

const differenceLineId=z.string().regex(/^[a-f\d]{24}$/i),differenceKey=z.string().min(1).max(64),differenceQty=z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine(v=>exact(v).gt(0));
export const differenceProposalBody=z.object({idempotencyKey:differenceKey,expectedVersion:version,reason,lines:z.array(z.object({dispatchLineId:differenceLineId,qtyBase:differenceQty}).strict()).min(1).max(100).refine(rows=>new Set(rows.map(r=>r.dispatchLineId)).size===rows.length)}).strict();
export const differenceReviewBody=z.object({idempotencyKey:differenceKey,expectedVersion:version,decision:z.enum(['APPROVE','REJECT','REVISE']),reason,
 // RECEIVED: the missing goods arrived on a later receipt. WRITE_OFF: they are lost or destroyed in transit.
 resolution:z.enum(['RECEIVED','WRITE_OFF']).optional(),liableParty:z.enum(['SOURCE_WAREHOUSE','CARRIER','DESTINATION_WAREHOUSE','UNKNOWN']).optional(),receiptId:documentIdentifier.optional()}).strict()
 .refine(v=>v.decision!=='APPROVE'||(v.resolution??(v.receiptId?'RECEIVED':undefined))!==undefined,{message:'Chọn cách xử lý chênh lệch'})
 .refine(v=>v.decision!=='APPROVE'||(v.resolution??'RECEIVED')!=='RECEIVED'||Boolean(v.receiptId),{message:'Chọn phiếu nhận đối chiếu'})
 .refine(v=>v.decision!=='APPROVE'||v.resolution!=='WRITE_OFF'||Boolean(v.liableParty),{message:'Chọn bên chịu trách nhiệm hao hụt'});
