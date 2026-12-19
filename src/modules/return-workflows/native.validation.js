import { UNIT_CODES, CARTON_CODES } from '../../shared/utils/units.js';
import { documentIdentifier } from '../../shared/utils/document-id.validation.js';
import { z } from 'zod';
import { exact } from '../../models/model-utils.js';
import { PACKAGING_CONDITIONS } from '../../models/constants.js';
import { phoneKey } from '../../shared/utils/customer-phone.js';
export const id=z.string().regex(/^[a-f\d]{24}$/i);
export const qty=z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/).refine(v=>exact(v).gt(0)&&exact(v).lt('100000000000000'));
const factor=z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/).refine(v=>exact(v).gt(0)&&exact(v).lt('1000000000000'));
const zero=qty.or(z.string().regex(/^0(?:\.0{1,6})?$/).transform(()=> '0'));
const plannedDate=z.string().date().nullable().optional();
const note=z.string().trim().min(1).max(2000),key=z.string().trim().min(16).max(120);
const attachmentIds=z.array(id).max(20).refine(v=>new Set(v).size===v.length);
const optionalEvidenceIds=attachmentIds.default([]);
const evidenceIds=z.array(id).min(1).max(20).refine(v=>new Set(v).size===v.length);
const base={expectedVersion:z.number().int().min(1),idempotencyKey:key,note};
const unique=(shape)=>z.array(z.object(shape).strict()).min(1).max(100).refine(rows=>new Set(rows.map(r=>r.lineId??r.returnLineId??r.originLineId??r.salesIssueLineId??r.historicalExternalLineId)).size===rows.length,'Dòng nguồn bị lặp');
export const portions=z.array(z.object({packagingState:z.enum(['SEALED','OPEN','LOOSE']),quantityBase:qty,sealedPackCount:z.number().int().positive().optional(),measuredVolumeMm3:qty.optional(),packagingSnapshot:z.object({packageUnit: z.enum(CARTON_CODES),baseUnitsPerPackage:qty,outerLengthMm:z.number().int().positive(),outerWidthMm:z.number().int().positive(),outerHeightMm:z.number().int().positive()}).strict().optional()}).strict()).min(1).max(50).optional();
export const params=z.object({id:documentIdentifier});
export const listSchema=z.object({query:z.object({
 plannedFrom:z.string().date().optional(),plannedTo:z.string().date().optional(),
 compact:z.enum(['true','false']).optional(),page:z.coerce.number().int().min(1).default(1),limit:z.coerce.number().int().min(1).max(100).default(25),search:z.string().trim().max(100).optional(),status:z.string().max(180).regex(/^[A-Z_]+(?:,[A-Z_]+)*$/).transform(value=>value.split(',')).optional(),receivable:z.enum(['true','false']).optional(),supplierId:id.optional(),warehouseId:id.optional(),lotId:id.optional(),locationId:id.optional(),ownerPartyId:id.optional(),hasEvidence:z.enum(['yes','no']).optional(),unresolvedOnly:z.enum(['yes','no']).optional(),disposition:z.enum(['RELEASE','REGRADE','SCRAP','RETURN_SUPPLIER']).optional(),sourceKind:z.string().max(30).optional()}).strict()
 .refine(q=>!q.plannedFrom||!q.plannedTo||q.plannedFrom<=q.plannedTo,'Ngày kết thúc phải từ ngày bắt đầu')});
export const idSchema=z.object({params});
export const optionsSchema=z.object({query:z.object({compact:z.enum(['true','false']).optional()}).strict()});
export const returnInspectionListSchema = z.object({ query: z.object({
 page: z.coerce.number().int().min(1).max(10000).default(1),
 limit: z.coerce.number().int().min(1).max(50).default(10),
 search: z.string().trim().max(100).optional(),
 warehouseId: id.optional(),
 flow: z.enum(['CUSTOMER', 'STORE', 'CUSTODY', 'MIXED']).optional(),
 status: z.enum(['WAITING', 'DRAFT', 'CONFIRMED', 'DISPATCHED', 'CANCELLED']).optional(),
}).strict() });
export const traceRecordsSchema = z.object({ params, query: z.object({
  section: z.enum(['documents', 'movements', 'reservations', 'evidence', 'history']),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(25).default(10),
  q: z.string().trim().max(120).optional(),
  kind: z.string().trim().max(100).optional(),
  status: z.string().trim().max(60).optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
}).strict().refine(q => !q.from || !q.to || q.from <= q.to, { message: 'Ngày kết thúc phải từ ngày bắt đầu trở đi' }) });
export const lookupSchema=z.object({query:z.object({
 kind:z.enum(['suppliers','lots','locations','balances','sources','documents','document-lines','evidence','stocktakes','holds','return-orders','supplier-stock-products']),
 page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(25).default(10),
 search:z.string().trim().max(100).optional(),warehouseId:id.optional(),supplierId:id.optional(),lotId:id.optional(),balanceId:id.optional(),documentId:documentIdentifier.optional(),customerRequestId:documentIdentifier.optional(),
 withoutCustomerRequest:z.literal('true').optional(),
 productId:id.optional(),stockOrderPick:z.enum(['true','lots']).optional(),
 customerPhone:z.string().trim().max(30).refine(v=>Boolean(phoneKey(v)),'Số điện thoại không hợp lệ').optional(),
 purpose:z.enum(['customer-returns','failed-deliveries','supplier-returns','defects','external-references']).optional(),
 sourceKind:z.enum(['RECEIPT','ISSUE','CUSTOMER_RETURN']).optional(),locationKinds:z.string().regex(/^(STAGING|RECEIVING|STORAGE|QUARANTINE|CUSTODY)(,(STAGING|RECEIVING|STORAGE|QUARANTINE|CUSTODY))*$/).optional(),
}).strict().refine(q=>!q.stockOrderPick||(q.kind==='balances'&&q.warehouseId&&q.supplierId&&q.productId),'Chọn kho, nhà cung cấp và sản phẩm để lấy hàng trả').refine(q=>q.kind!=='return-orders'||Boolean(q.warehouseId||q.customerRequestId||q.customerPhone),'Nhập số điện thoại hoặc chọn chứng từ').refine(q=>!(q.customerRequestId||q.withoutCustomerRequest)||(q.kind==='return-orders'&&q.customerRequestId&&!q.withoutCustomerRequest)||(q.kind==='sources'&&q.purpose==='customer-returns'&&!q.sourceKind&&!(q.customerRequestId&&q.withoutCustomerRequest)),'Chọn bộ lọc yêu cầu mua phù hợp cho khách trả hàng').refine(query=>query.kind!=='sources'||Boolean(query.purpose&&query.purpose!=='external-references'&&(query.purpose!=='defects'||query.sourceKind)),'Chọn mục đích và loại nguồn hợp lệ')});
const mutation=body=>z.object({params,body:z.object(body).strict()});
const legacySupplierBody=z.object({idempotencyKey:key,inspectionRequired:z.literal(true).optional(),saveDraft:z.literal(true).optional(),plannedDate,warehouseId:id,supplierId:id,relatedStocktakeId:documentIdentifier.optional(),note,lines:unique({originLineId:id,balanceId:id,defectHoldId:id.optional(),qtyBase:qty})}).strict();
const stockSupplierBody=z.object({
 stockOrder:z.literal(true),idempotencyKey:key,plannedDate,saveDraft:z.literal(true).optional(),warehouseId:id,supplierId:id,note,
 lines:z.array(z.object({productId:id,qtyBase:qty,unitReturnPrice:zero}).strict()).min(1).max(100),
}).strict();
export const supplierCreateSchema=z.object({body:z.union([stockSupplierBody,legacySupplierBody])});
export const supplierStockIssueSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key});
export const supplierStockPickSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key,
 lines:z.array(z.object({lineId:id,balanceId:id,qtyBase:qty,cartonQtyBase:zero.optional()}).strict()).min(1).max(100)});
// Accept the old field for clients retrying a command sent before automatic staging.
export const supplierStockPackSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key,stagingLocationId:id.optional()});
export const supplierStockPostSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key});
export const agreementSchema=mutation({...base,evidenceIds:optionalEvidenceIds,reference:note,lines:unique({lineId:id,qtyBase:zero})});
export const dispatchSchema=mutation({...base,evidenceIds:optionalEvidenceIds,recipientName:note,postingDraftId:documentIdentifier.optional(),lines:unique({lineId:id,qtyBase:qty})});
export const ackSchema=mutation({...base,evidenceIds:optionalEvidenceIds,supersedesAcknowledgementId:documentIdentifier.optional(),lines:unique({lineId:id,qtyBase:qty,outcome:z.enum(['ACCEPTED','REJECTED','DAMAGED'])})});
export const replaceCustomerInspectionSchema=mutation({...base,inspectionVersion:z.number().int().positive()});
export const requestReviewSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key,decision:z.enum(['APPROVE','REVISE']),reason:note.optional()});
export const closeSchema=mutation({...base,shortClose:z.literal(true).optional()});
const receiptFields={...base,note:note.optional(),lines:unique({lineId:id,qtyBase:qty,locationId:id,qualityCode:z.enum(['GOOD','DAMAGED','BLOCKED']),portions})};
export const receiptSchema=mutation({...receiptFields,evidenceIds:optionalEvidenceIds});
export const failedReceiptSchema=mutation({...receiptFields,evidenceIds});
export const failedCreateSchema=z.object({body:z.object({idempotencyKey:key,warehouseId:id,note,lines:unique({salesIssueLineId:id,qtyBase:qty,holderName:note.optional()})}).strict()});
export const failedInspectionSchema=mutation({...base,evidenceIds,lines:unique({lineId:id,qtyBase:qty,qualityCode:z.enum(['GOOD','DAMAGED','BLOCKED']),packagingCondition:z.enum(PACKAGING_CONDITIONS)})});
export const assessment={returnLineId:id,qtyReceived:zero,packagingCondition:z.enum(PACKAGING_CONDITIONS),installationStatus:z.enum(['UNUSED','INSTALLED','UNKNOWN']),damageCause:z.enum(['NONE','CUSTOMER','SUPPLIER','OTHER','UNKNOWN']),deadlineStatus:z.enum(['WITHIN','EXCEEDED','NOT_APPLICABLE','UNKNOWN']),deadlineReference:note.optional(),assessmentReason:note,portions};
const customerInspectionLine=z.union([z.object({
 returnLineId:id,qtyReceived:zero,qualityCode:z.enum(['GOOD','DAMAGED']),packagingCondition:z.enum(PACKAGING_CONDITIONS),
 assessmentReason:note.optional(),portions,
}).strict(),z.object(assessment).strict()]);
export const inspectionSchema=mutation({...base,saveDraft:z.literal(true).optional(),receiveNow:z.literal(true).optional(),evidenceIds:optionalEvidenceIds,custodyLocationId:id.optional(),lines:z.array(customerInspectionLine).min(1).max(100)});
export const reassessSchema=mutation({...base,saveDraft:z.literal(true).optional(),evidenceIds:optionalEvidenceIds,lines:z.array(customerInspectionLine).min(1).max(100).refine(rows=>new Set(rows.map(row=>row.returnLineId)).size===rows.length,'Dòng nguồn bị lặp')});
export const customerCreateSchema=z.object({body:z.object({idempotencyKey:key,saveDraft:z.literal(true).optional(),arrivalMode:z.literal('MULTIPLE').optional(),plannedDate,warehouseId:id,customerRequestId:documentIdentifier.optional(),customerRequestReference:z.string().trim().max(100).optional(),customerName:z.string().trim().min(1).max(160).optional(),customerPhone:z.string().trim().max(30).optional(),note:z.string().trim().max(2000).optional(),lines:z.array(z.object({salesIssueLineId:id.optional(),historicalExternalLineId:id.optional(),lotId:id.optional(),qtyBase:qty,cartonQtyBase:zero.optional(),reason:note,plannedDate}).strict()).min(1).max(100).refine(rows=>rows.every(r=>Boolean(r.salesIssueLineId)!==Boolean(r.historicalExternalLineId)),'Chọn đúng một nguồn')}).strict()});
export const decisionSchema=mutation({expectedVersion:base.expectedVersion,idempotencyKey:key,decision:z.enum(['APPROVE','REJECT']),reason:note,lines:unique({lineId:id,qtyBase:zero}).optional(),approvedQty:qty.optional(),planId:documentIdentifier.optional()});
export const executeSchema=mutation({...base,evidenceIds,planId:documentIdentifier.optional(),lines:unique({lineId:id,qtyBase:qty,locationId:id.optional()}).optional()});
export const defectCreateSchema=z.object({body:z.object({idempotencyKey:key,warehouseId:id,balanceId:id,quantity:qty,sourceKind:z.enum(['RECEIPT','ISSUE','STOCKTAKE','CUSTOMER_RETURN','MANUAL']),sourceLineId:id.optional(),stocktakeId:documentIdentifier.optional(),reason:note,disposition:z.object({outcome:z.enum(['RELEASE','REGRADE','SCRAP']),targetQuality:z.enum(['GOOD','DAMAGED','BLOCKED']).optional(),quantity:qty,reason:note}).strict().optional()}).strict().refine(v=>v.sourceKind==='STOCKTAKE'?!!v.stocktakeId&&!v.disposition:true,'Phương án không đúng phạm vi kiểm kê').refine(v=>!v.disposition||exact(v.quantity).eq(v.disposition.quantity),'Lượng phương án khác lượng chặn')});
export const externalSchema=mutation({...base,documentId:documentIdentifier,sourceSystem:z.string().trim().min(1).max(50),referenceKind:z.enum(['INVOICE','CREDIT_NOTE','REFUND','RECONCILIATION','HISTORICAL_DELIVERY']),referenceNo:z.string().trim().min(1).max(100),referenceDate:z.iso.datetime(),sourceVersion:z.string().max(100).optional(),correlationId:z.string().trim().min(1).max(100),evidenceId:id,status:z.enum(['RECORDED','VERIFIED','DISPUTED']),customerName:z.string().trim().min(1).max(160).optional(),warehouseId:id.optional(),lines:unique({lineId:id,qtyBase:qty,lotId:id.optional(),baseUnitsPerUnit:factor.optional(),enteredUnit:z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }).optional(),returnedQty:zero.optional()})});
export const historicalSchema=z.object({body:z.object({idempotencyKey:key,sourceSystem:z.string().trim().min(1).max(50),referenceNo:z.string().trim().min(1).max(100),referenceDate:z.iso.datetime(),correlationId:z.string().trim().min(1).max(100),customerName:z.string().trim().min(1).max(160),customerPhone:z.string().trim().max(30).optional(),warehouseId:id,note,lines:z.array(z.object({lineKey:z.string().max(100).optional(),productId:id,lotId:id,qtyBase:qty,enteredUnit:z.enum(UNIT_CODES, { error: 'Đơn vị không hợp lệ' }),baseUnitsPerUnit:factor,returnedQty:zero.optional()}).strict()).min(1).max(100).refine(rows=>new Set(rows.map(r=>r.lineKey??r.lotId)).size===rows.length)}).strict()});
export const proposalSchema=mutation({...base,evidenceIds,lines:z.array(z.object({lineId:id,qtyBase:qty,outcome:z.enum(['RELEASE','REGRADE','SCRAP']),targetQuality:z.enum(['GOOD','DAMAGED','BLOCKED']).optional()}).strict()).min(1).max(100)});

export const supplierDraftSchema=z.object({params,body:z.union([
 stockSupplierBody.extend({expectedVersion:base.expectedVersion}),legacySupplierBody.extend({expectedVersion:base.expectedVersion}),
])});
export const customerDraftSchema=mutation({...customerCreateSchema.shape.body.shape,expectedVersion:base.expectedVersion});

const supplierInspectionFacts={condition:note,qualityCode:z.enum(['GOOD','DAMAGED']).optional(),packagingCondition:z.enum(PACKAGING_CONDITIONS).optional()};
export const supplierInspectionSchema=mutation({...base,evidenceIds:optionalEvidenceIds,saveDraft:z.literal(true).optional(),
 lines:unique({lineId:id,qtyBase:zero,...supplierInspectionFacts,parts:z.array(z.object({qtyBase:qty,...supplierInspectionFacts}).strict()).min(2).max(20).optional()})});

export const reverseReturnPostingSchema=mutation({...base,documentId:documentIdentifier,evidenceIds:optionalEvidenceIds});

export const reverseSupplierPostingSchema=mutation({...base,documentId:documentIdentifier,evidenceIds:optionalEvidenceIds,confirmedOnSite:z.literal(true)});

export const reversalPreflightSchema=z.object({params,query:z.object({documentId:documentIdentifier})});
export const cancelPostingDraftSchema=mutation({...base,documentId:documentIdentifier.optional()});

const postingDraftBase={...base,note:note.optional(),evidenceIds:evidenceIds.or(z.tuple([])).optional()};
export const customerPostingDraftSchema=mutation({...postingDraftBase,
 lines:unique({lineId:id,qtyBase:qty,locationId:id.optional(),qualityCode:z.enum(['GOOD','DAMAGED','BLOCKED']).optional()})});
export const supplierPostingDraftSchema=mutation({...postingDraftBase,recipientName:z.string().trim().min(1).max(160).optional(),postingDraftId:documentIdentifier.optional(),lines:unique({lineId:id,qtyBase:qty})});
