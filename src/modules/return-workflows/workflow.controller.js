import { evidenceStorage } from '../../shared/utils/evidence-storage.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import * as v from './native.validation.js';
import * as service from './native.service.js';
import * as read from './native.read.js';
import { lookup } from './native.lookup.js';
import { returnActivity } from './return-activity.js';
import { traceRecords } from './native.trace.js';
import { listReturnInspections } from './inspection-list.js';
import { m, serialize, validationError, hasPermission } from './native.shared.js';

const send=fn=>catchAsync(async(req,res)=>{res.set('Cache-Control','no-store');formatApiResponse(res,{data:await fn(req)});});
export const options = send(req=>read.options(req.user,{compact:req.validated.query.compact==='true'}));
export const lookupRecords = catchAsync(async(req,res)=>{const result=await lookup(req.user,req.validated.query);res.set('Cache-Control','no-store');formatApiResponse(res,{data:result.items,meta:{total:result.total,page:result.page,limit:result.limit}});});
export const returnInspections = catchAsync(async (req, res) => {
 const { items, total, page, limit } = await listReturnInspections(req.user, req.validated.query);
 res.set('Cache-Control', 'no-store');
 formatApiResponse(res, { data: items, meta: { total, page, limit } });
});
export const context = send(async req=>{const doc=await read.parent(req.user,req.params.id);let canUpload=true;try{await read.parent(req.user,req.params.id,undefined,true);}catch(error){if(error.statusCode!==403)throw error;canUpload=false;}return {id:String(doc._id),version:doc.version,warehouseId:String(doc.header.warehouseId),canUpload};});
export const list = resource => catchAsync(async(req,res)=>{const result=await read.list(req.user,resource,req.validated.query);formatApiResponse(res,{data:result.items,meta:{total:result.total,page:result.page,limit:result.limit}});});
export const activity = resource => send(req=>returnActivity(req.user,resource,req.params.id,req.validated.query.documentId));
export const detail = resource => send(req=>read.detail(req.user,resource,req.params.id));
const create = (fn, file) => send(async req=>{
 if(file&&!req.file)throw validationError('Vui lòng đính kèm ảnh làm bằng chứng.');const stored=file?await read.storeFile(req.file):undefined;
 try { const result=await fn(req.user,req.body,stored); if(result.replayed&&stored)await evidenceStorage.destroy(stored.storageKey,stored.mediaType==='application/pdf'?'raw':'image');return result; }catch(error){if(stored&&[400,403,404,409,422].includes(error.statusCode))await evidenceStorage.destroy(stored.storageKey,stored.mediaType==='application/pdf'?'raw':'image').catch(()=>{});throw error;}
});
export const createCustomerReturn = create(service.createCustomerReturn, false);
export const createFailedDelivery = create(service.createFailedDelivery, true);
export const createSupplierReturn = create((user,body)=>service.createSupplierReturn(user,{...body,inspectionRequired:true}), false);
const command = fn => send(req=>fn(req.user,req.params.id,req.body));
export const reviewCustomerRequest = command(service.reviewCustomerRequest);
export const inspectCustomerReturn = command(service.inspectCustomerReturn);
export const reassessCustomerReturn = command((user, id, body) => service.inspectCustomerReturn(user, id, body, true));
export const receiveCustomerReturn = command(service.receiveCustomerReturn);
export const handBackCustomerReturn = command((user, id, body) => service.receiveCustomerReturn(user, id, body, true));
export const inspectFailedDelivery = command(service.inspectFailedDelivery);
export const receiveFailedDelivery = command(service.receiveFailedDelivery);
export const reviewSupplierRequest = command(service.reviewSupplierRequest);
export const supplierStockAction = step => command((user,id,input)=>service.supplierStockAction(step,user,id,input));
export const supplierAgreement = command(service.supplierAgreement);
export const dispatchSupplierReturn = command(service.dispatchSupplierReturn);
export const acknowledgeSupplierReturn = command(service.acknowledgeSupplierReturn);
export const closeSupplierReturn = command(service.closeSupplierReturn);
export const uploadEvidence = send(req=>read.uploadEvidence(req.user,req.params.id,req.file));
const evidenceFile = thumbnail => send(req=>{v.id.parse(req.params.evidenceId);return read.downloadEvidence(req.user,req.params.id,req.params.evidenceId,thumbnail);});
export const downloadEvidence = evidenceFile(false);
export const evidenceThumbnail = evidenceFile(true);
export const traceLot = send(req=>read.traceLot(req.user,req.params.id));
export const lotRecords = catchAsync(async(req,res)=>{const result=await traceRecords(req.user,req.params.id,req.validated.query);res.set('Cache-Control','no-store');formatApiResponse(res,{data:{items:result.items,lot:result.lot,kinds:result.kinds,statuses:result.statuses},meta:{total:result.total,page:result.page,limit:result.limit}});});
export const lotEvidence = send(async req=>{v.id.parse(req.params.evidenceId);const trace=await read.traceLot(req.user,req.params.id),attachment=trace.evidence.find(e=>e._id===req.params.evidenceId);if(!attachment)throw validationError('Tệp này không thuộc lô hàng đang xem. Hãy chọn lại tệp.');return read.downloadEvidence(req.user,attachment.ownerDocumentId,attachment._id);});
export const listExternalReferences = send(async req => {
  const warehouses = req.user.warehouseIds ?? [];
  const { page, limit } = req.validated.query;
  const refs = await m.ExternalReference.find({ warehouseId: { $in: warehouses } })
    .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
  const credits = refs.filter(row => row.referenceKind === 'CREDIT_NOTE');
  if (credits.length && hasPermission(req.user, 'customer_return:read')) {
    const ownOnly = hasPermission(req.user, 'customer_return:create') && !hasPermission(req.user, 'customer_return:inspect');
    const returns = await m.CustomerReturn.find({
      externalReferenceIds: { $in: credits.map(row => row._id) },
      'header.warehouseId': { $in: warehouses },
      ...(ownOnly && { createdBy: req.user._id }),
    }).select('externalReferenceIds header.warehouseId').lean();
    for (const credit of credits) {
      const source = returns.find(doc => doc.header.warehouseId.equals(credit.warehouseId)
        && doc.externalReferenceIds.some(id => id.equals(credit._id)));
      if (source) credit.returnId = source._id;
    }
  }
  return serialize(refs);
});
export const createHistoricalSource = send(async req=>{const stored=await read.storeFile(req.file);try{const result=await read.createHistoricalSource(req.user,req.body,stored);if(result.replayed)await evidenceStorage.destroy(stored.storageKey,stored.mediaType==='application/pdf'?'raw':'image');return result;}catch(error){if([400,403,404,409,422].includes(error.statusCode))await evidenceStorage.destroy(stored.storageKey,stored.mediaType==='application/pdf'?'raw':'image').catch(()=>{});throw error;}});
export const recordExternalReference = send(req=>read.recordExternalReference(req.user,req.body));

export const changeReturnDraft = (resource, action) => command((user,id,body) =>
 service.changeReturnDraft(resource==='supplier-returns'?m.SupplierReturn:m.CustomerReturn,user,id,body,action));
export const withdrawReturn = resource => command((user,id,body) =>
 service.withdrawReturn(resource==='supplier-returns'?m.SupplierReturn:m.CustomerReturn,user,id,body));
export const reviewReturnDraft = resource => send(req =>
 service.reviewReturnDraft(resource==='supplier-returns'?m.SupplierReturn:m.CustomerReturn,req.user,req.params.id));

export const recordSupplierInspection=command(service.recordSupplierInspection);
export const undoSupplierInspection=command((user,id,input)=>service.changeSupplierInspection(user,id,input,true));
export const cancelSupplierInspection=command((user,id,input)=>service.changeSupplierInspection(user,id,input,false));

export const reverseCustomerReceipt=command(service.reverseCustomerReceipt);

export const reverseSupplierDispatch=command(service.reverseSupplierDispatch);

export const returnReversalPreflight = supplier => send(req=>service.returnReversalPreflight(req.user,req.params.id,req.validated.query.documentId,supplier));

export const cancelCustomerInspectionDraft=command(service.cancelCustomerInspectionDraft);
export const replaceCustomerInspection=command(service.replaceCustomerInspection);
export const shortCloseCustomerReturn=command(service.shortCloseCustomerReturn);

export const saveCustomerPostingDraft=command(service.saveCustomerPostingDraft);
export const saveSupplierPostingDraft=command(service.saveSupplierPostingDraft);
export const cancelReturnPostingDraft=supplier=>command((user,id,body)=>service.cancelReturnPostingDraft(user,id,body,supplier));
