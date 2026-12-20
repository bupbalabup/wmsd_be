import { catalogName } from "./product-catalog.js";
import { z } from 'zod';
import { calendarDateString, decimalStringSchema, normalizeCode, objectIdString as oid } from '../../shared/utils/domain.js';
import { exact } from '../../models/model-utils.js';
import { UNIT_CODES } from '../../shared/utils/units.js';

const empty = z.object({}).strict();
const text = max => z.string().trim().min(1).max(max);
const decimal = decimalStringSchema({ positive: true, scale: 3 });
const fields = {
  name: text(200), manufacturerCode: text(100), categoryId: oid.optional(), categoryName: text(160).optional(), material: text(160).nullable().optional(),
  surface: text(100).nullable().optional(), origin: text(100).transform(value => catalogName("origin", value)).nullable().optional(), description: text(2000).nullable().optional(),
  baseUnit: z.enum(UNIT_CODES, { error: 'Đơn vị gốc không hợp lệ' }), wholeBaseUnits: z.boolean().default(true),
  lengthMm: decimal, widthMm: decimal, heightMm: decimal, color: text(160),
  // 13/12/2026: length, width, thickness and unit weight (kg per piece, at most 3 decimals) are all required.
  unitWeightKg: decimal,
};
const hasOneCategory = body => Boolean(body.categoryId) !== Boolean(body.categoryName);
const categoryIssue = { path: ['categoryId'], message: 'Chọn công dụng hoặc nhập tên công dụng mới' };
const timestamp = z.string().datetime({ offset: true });
const conversionDate = z.union([timestamp, calendarDateString]);
const conversionFactor = decimalStringSchema({ positive: true, scale: 12, precision: 24 });
const verificationReference = z.string().trim().max(500).nullish().transform(value => value || undefined);
const params = z.object({ id: oid }).strict();
const schema = (body = empty, query = empty, routeParams = params) => z.object({ body, query, params: routeParams });
const pager = (fallback, max = Number.MAX_SAFE_INTEGER) => z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().min(1).max(max)).default(fallback);
const productImageUrlSchema = z.string().trim().min(1).max(2048).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}, { message: 'Ảnh sản phẩm phải là URL HTTPS hợp lệ' });
const productImageUrlsSchema = z.array(productImageUrlSchema).max(5).refine(
  urls => new Set(urls).size === urls.length,
  { message: 'URL ảnh sản phẩm không được trùng lặp' },
).optional();

const unitCode = z.enum(UNIT_CODES, { error: 'Đơn vị quy đổi không hợp lệ' });

const conversionItemSchema = z.object({
  uomId: unitCode,
  basePerUnit: conversionFactor,
  validFrom: conversionDate.optional(),
  verificationReference,
}).strict();

const stockThresholdItemSchema = z.object({
  warehouseId: oid,
  minimumQty: decimalStringSchema({ allowZero: true }),
  targetQty: decimalStringSchema({ allowZero: true }).optional(),
}).strict().refine(
  item => item.targetQty == null || exact(item.targetQty).gte(exact(item.minimumQty)),
  { message: 'Định mức tồn tối đa (targetQty) phải lớn hơn hoặc bằng định mức tồn tối thiểu (minimumQty)' }
);

export const listProductsSchema = schema(empty, z.object({ page: pager(1), limit: pager(10, 100), search: z.string().trim().max(100).optional(), skuOrName: text(200).optional(), nominalSize: z.string().regex(/^\d{1,5}x\d{1,5}$/, 'Kích thước có dạng dàixrộng theo mm, ví dụ 600x600').optional(), categoryId: oid.optional(),
  origin: text(100).optional(), brand: text(100).optional(), material: text(160).optional(), surface: text(100).optional(),
  isActive: z.enum(['true', 'false']).transform(v => v === 'true').optional(),
  sortBy: z.enum(['createdAt', 'sku', 'name']).default('createdAt'), sortOrder: z.enum(['asc', 'desc']).default('desc'),
}).strict().refine(q => Number.isSafeInteger((q.page - 1) * q.limit)), empty);
export const productIdSchema = schema();
export const productOptionsSchema = schema(empty, empty, empty);
export const createProductSchema = schema(
  z.object({
    sku: text(60).transform(normalizeCode),
    conversions: z.array(conversionItemSchema).optional().default([]),
    stockThresholds: z.array(stockThresholdItemSchema).optional().default([]),
    imageUrls: productImageUrlsSchema,
    ...fields,
    manufacturerCode: fields.manufacturerCode.transform(value => catalogName("brand", value)),
  })
    .strict().refine(hasOneCategory, categoryIssue)
    .refine(
      b => {
        const uomIds = b.conversions.map(c => c.uomId);
        return new Set(uomIds).size === uomIds.length;
      },
      { message: 'Đơn vị quy đổi không được trùng lặp', path: ['conversions'] },
    )
    .refine(
      b => {
        const whIds = b.stockThresholds.map(t => t.warehouseId);
        return new Set(whIds).size === whIds.length;
      },
      { message: 'Kho cấu hình định mức tồn không được trùng lặp', path: ['stockThresholds'] },
    ),
  empty,
  empty,
);
export const updateProductSchema = schema(z.object({ expectedUpdatedAt: timestamp, imageUrls: productImageUrlsSchema, ...fields }).strict().refine(hasOneCategory, categoryIssue));
export const changeProductStatusSchema = schema(z.object({ expectedUpdatedAt: timestamp, isActive: z.boolean(), reason: text(2000) }).strict());
export const listPoliciesSchema = schema();
export const configurePolicySchema = schema(
  z.object({
    expectedUpdatedAt: timestamp.optional(),
    expectedVersion: z.number().int().optional(),
    minimumQty: decimalStringSchema().optional(),
    targetQty: decimalStringSchema().optional(),
    minimumQtyBase: decimalStringSchema().optional(),
    targetQtyBase: decimalStringSchema().optional(),
  }).strip().refine(b => b.minimumQty != null || b.minimumQtyBase != null, {
    message: 'Cần nhập số lượng tồn tối thiểu',
  }),
  empty,
  z.object({ id: oid, warehouseId: oid }).strict(),
);
export const listConversionsSchema = schema(
  empty,
  z.object({
    page: pager(1).optional(),
    limit: pager(50, 100).optional(),
    uomId: unitCode.optional(),
    productBatchId: z.union([oid, z.literal('null')]).optional(),
  }).strip(),
);
export const createConversionSchema = schema(
  z.object({
    productId: oid.optional(),
    expectedProductVersion: z.number().int().optional(),
    expectedUpdatedAt: z.string().optional(),
    uomId: unitCode,
    productBatchId: oid.nullable().optional(),
    basePerUnit: conversionFactor,
    validFrom: conversionDate,
    verificationReference,
  }).strip(),
);
