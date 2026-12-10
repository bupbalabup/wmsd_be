import { measuredLoad } from '../../shared/utils/measured-load.validation.js';
import { z } from 'zod';
export const oid = z.string().regex(/^[a-f\d]{24}$/i).transform(v => v.toLowerCase());
const text = max => z.string().trim().min(1).max(max);
const dimension = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/).refine(v => Number(v) > 0);
// 09/12/2026 (Phase 6A): inventory availability filters; includeClosed also lists finished sales reservations.
export const availabilityQuery = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), q: text(100).optional(), warehouseId: oid.optional(), locationId: oid.optional(), productId: oid.optional(), batchId: oid.optional(), quality: z.enum(["GOOD","DAMAGED","PENDING","BLOCKED"]).optional(), ownerType: z.enum(["STORE","CUSTOMER","SUPPLIER"]).optional(), type: z.enum(["RECEIVING","STORAGE","STAGING","QUARANTINE","CUSTODY"]).optional(), includeClosed: z.enum(["true","false"]).optional() }).strict();
export const listQuery = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), limit: z.coerce.number().int().min(1).max(100).default(20), q: text(100).optional(), inStockOnly: z.literal('true').optional(), view: z.enum(['summary','full']).optional(), balanceId: oid.optional(), warehouseId: oid.optional(), locationId: oid.optional(), productId: oid.optional(), batchId: oid.optional(), quality: text(30).optional(), ownerType: z.enum(['STORE','CUSTOMER','SUPPLIER']).optional(), active: z.enum(['true','false']).optional(), type: z.enum(['RECEIVING','STORAGE','STAGING','QUARANTINE','CUSTODY']).optional(), operation: text(40).optional(), from: z.iso.datetime({offset:true}).optional(), to: z.iso.datetime({offset:true}).optional() }).strict().refine(q => !q.from || !q.to || new Date(q.from) <= new Date(q.to));
const locationDimension = z.union([dimension, z.number().positive().transform(value => String(value))]);
// 09/12/2026 (Phase 5D): maximum load in kg, positive, at most 3 decimals; null removes the limit.
const loadKg = /^\d{1,14}(\.\d{1,3})?$/;
const maxLoadKg = z.union([z.string(), z.number().transform(value => String(value))])
  .refine(v => loadKg.test(v) && Number(v) > 0, 'Tải trọng tối đa phải lớn hơn 0 kg, tối đa 3 chữ số thập phân').nullable().optional();
const layoutBinding = z.object({
  expectedUpdatedAt: z.iso.datetime({offset:true}),
  slotIds: z.array(text(80)).max(2000).refine(ids => new Set(ids).size === ids.length),
}).strict();
const rack = z.object({
  code: text(50).transform(value => value.toUpperCase()), level: z.number().int().positive(),
  bay: z.number().int().positive(), heightMm: z.coerce.number().int().positive(), liftMm: z.coerce.number().int().nonnegative().default(0),
}).strict().refine(value => Number(value.heightMm) > Number(value.liftMm), 'Khoảng nâng phải nhỏ hơn chiều cao tầng');
const location = { rack: rack.optional(), layoutBinding: layoutBinding.optional(), warehouseId: oid, code: text(50), name: text(160), areaCode: z.string().trim().max(50).optional(), locationType: z.enum(['RECEIVING','STORAGE','STAGING','QUARANTINE','CUSTODY']), usableLengthMm: locationDimension, usableWidthMm: locationDimension, maxLoadKg, description: z.string().trim().max(500).optional(), isPickable: z.boolean(), isActive: z.boolean() };
export const createBody = z.object({ ...location, idempotencyKey: text(64) }).strict().refine(v => !v.isPickable || v.locationType === 'STORAGE');
export const rackTierBody = z.object({
  warehouseId: oid, rackCode: text(50), level: z.number().int().positive(),
  bayCount: z.number().int().positive(), heightMm: z.number().int().positive(),
  liftMm: z.number().int().nonnegative().default(0), idempotencyKey: text(64),
}).strict().refine(v => v.liftMm < v.heightMm, 'Khoảng nâng phải nhỏ hơn chiều cao tầng');
const fullEditBody = z.object({ ...location, adoptLoad: z.object({ measuredLoad }).strict().optional(), expectedVersion: z.number().int().min(1), idempotencyKey: text(64) }).strict().refine(v => !v.isPickable || v.locationType === 'STORAGE');
const statusEditBody = z.object({ isActive: z.boolean(), expectedVersion: z.number().int().min(1), idempotencyKey: text(64) }).strict();
export const editBody = z.union([fullEditBody, statusEditBody]);
export const deleteBody = z.object({ expectedVersion: z.number().int().min(1), idempotencyKey: text(64) }).strict();
const warehouseDimension = z.union([dimension, z.number().positive().transform(value => String(value))]);
const warehouse = { code: text(60), name: text(160), address: z.string().trim().max(500).optional(), description: z.string().trim().max(500).optional(), lengthMm: warehouseDimension, widthMm: warehouseDimension, clearHeightMm: warehouseDimension, isActive: z.boolean() };
export const warehouseCreateBody = z.object({ ...warehouse, idempotencyKey: text(64) }).strict();
/** 09/12/2026: switch the warehouse weight policy (staged rollout); a reason is kept in the audit trail. */
export const weightEnforcementBody = z.object({ mode: z.enum(['MONITOR', 'ENFORCED']), reason: text(500),
  expectedUpdatedAt: z.iso.datetime({ offset: true }), idempotencyKey: text(64) }).strict();
export const warehouseEditBody = z.object({ ...warehouse, expectedUpdatedAt: z.iso.datetime({ offset: true }), idempotencyKey: text(64) }).strict().refine(v => v.code === undefined || v.code.length > 0);
export const rackCellsDeleteBody = z.object({
  warehouseId: oid, locationIds: z.array(oid).min(1).max(200).refine(ids => new Set(ids).size === ids.length, 'Ô chọn bị trùng'), idempotencyKey: text(64),
}).strict();
export const rackCreateBody = z.object({
  warehouseId: oid, rackCode: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_.]+$/, 'Mã kệ chỉ gồm chữ, số, dấu chấm hoặc gạch dưới'),
  locationIds: z.array(oid).min(1).max(100).refine(ids => new Set(ids).size === ids.length, 'Ô chọn bị trùng'),
  heightMm: z.number().int().positive(), liftMm: z.number().int().nonnegative().default(0), idempotencyKey: text(64),
}).strict().refine(v => v.liftMm < v.heightMm, 'Khoảng nâng phải nhỏ hơn chiều cao tầng');
// 09/12/2026: maximum load of one or several cells of one warehouse (design screen); null clears the limit.
export const locationsMaxLoadBody = z.object({
  warehouseId: oid, locationIds: z.array(oid).min(1).max(500).refine(ids => new Set(ids).size === ids.length, 'Ô chọn bị trùng'),
  maxLoadKg: maxLoadKg.refine(value => value !== undefined, 'Nhập tải trọng tối đa'), idempotencyKey: text(64),
}).strict();
