import { z } from 'zod';
import { calendarDateString, decimalStringSchema, objectIdString as oid, saigonDateOnly } from '../../shared/utils/domain.js';
const empty = z.object({}).strict();
const params = z.object({ id: oid }).strict();
const pager = (fallback, max = Number.MAX_SAFE_INTEGER) => z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().min(1).max(max)).default(fallback);
const paging = { page: pager(1), limit: pager(10, 100) };
const dimension = decimalStringSchema({ positive: true, scale: 3 });
const label = z.string().trim().min(1).max(20).nullable().optional();
const stacking = z.object({
  cartonsPerLayer: z.number().int().positive(), maxLayers: z.number().int().positive(),
  lengthMm: dimension, widthMm: dimension, baseHeightMm: dimension, layerHeightMm: dimension,
}).strict();
const fields = { stacking: stacking.optional(), manufacturerLot: z.string().trim().toUpperCase().min(1).max(100).transform(value => value.replace(/\s+/g, ' ')), identificationStatus: z.enum(['VERIFIED','UNKNOWN']), tone: label, calibre: label,
  verificationReference: z.string().trim().min(1).max(500).nullable().optional(), notes: z.string().trim().min(1).max(500).nullable().optional(),
  manufacturedOn: calendarDateString.refine(value => value <= saigonDateOnly(), 'Ngày sản xuất không được sau hôm nay').nullable().optional(), piecesPerCarton: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  cartonLengthMm: dimension, cartonWidthMm: dimension, cartonHeightMm: dimension };
const request = (body, query = empty, routeParams = params) => z.object({ body, query, params: routeParams });
export const listLotsSchema = request(empty, z.object({ ...paging, productId: oid.optional(), manufacturerLot: z.string().max(100).optional(),
  tone: z.string().max(20).optional(), calibre: z.string().max(20).optional(),
  identificationStatus: fields.identificationStatus.optional(), warehouseId: oid.optional() }).strict().refine(q => Number.isSafeInteger((q.page - 1) * q.limit)), empty);
export const lotIdSchema = request(empty);
// QĐ-01: a verified lot is identified from the carton label, so tone and calibre are mandatory.
export const createLotSchema = request(z.object({ productId: oid, ...fields }).strict().superRefine((lot, context) => {
  if (lot.identificationStatus !== 'VERIFIED') return;
  for (const [field, label] of [['tone', 'tông màu'], ['calibre', 'cỡ gạch']])
    if (!lot[field]) context.addIssue({ code: 'custom', path: [field], message: `Lô đã xác minh phải có ${label}` });
}), empty, empty);
export const updateLotSchema = request(z.object(fields).partial().extend({ expectedUpdatedAt: z.string().datetime({ offset: true }) }).strict());
export const lotMovementsSchema = request(empty, z.object(paging).strict().refine(q => Number.isSafeInteger((q.page - 1) * q.limit)));


