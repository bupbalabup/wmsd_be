import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { validate } from '../../middlewares/validate.js';
import multer from 'multer';
import * as v from './native.validation.js';
import { resources, validationError } from './native.shared.js';
import * as controller from './workflow.controller.js';

const uploadSingleImage = multer({ storage: multer.memoryStorage(), defParamCharset: 'utf8', limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('file');
const router=Router();
const multipart=(req,_res,next)=>{try{if(typeof req.body.payload==='string')req.body=JSON.parse(req.body.payload);next();}catch{next(validationError('Biá»ƒu máº«u khÃ´ng há»£p lá»‡'));}};
router.get('/return-workflows/options',authenticate,validate(v.optionsSchema),controller.options);
router.get('/return-workflows/inspections', authenticate, validate(v.returnInspectionListSchema), controller.returnInspections);
router.get('/return-workflows/lookup',authenticate,validate(v.lookupSchema),controller.lookupRecords);
router.get('/return-workflows/:id/context',authenticate,checkPermission('external_reference:create'),validate(v.idSchema),controller.context);
for(const [resource,[,permission]] of Object.entries(resources)){
 router.get(`/${resource}`,authenticate,checkPermission(permission),validate(v.listSchema),controller.list(resource));
 router.get(`/${resource}/:id`,authenticate,checkPermission(permission),validate(v.idSchema),controller.detail(resource));
}
for(const [resource,permission,schema,handler,file] of [
 ['defects','defect:create',v.defectCreateSchema,controller.createDefect,true],
 ['customer-returns','customer_return:create',v.customerCreateSchema,controller.createCustomerReturn,false],
 ['failed-deliveries','failed_delivery:inspect',v.failedCreateSchema,controller.createFailedDelivery,true],
 ['supplier-returns','supplier_return:create',v.supplierCreateSchema,controller.createSupplierReturn,false],
])router.post(`/${resource}`,authenticate,checkPermission(permission),...(file?[uploadSingleImage,multipart]:[]),validate(schema),handler);
for(const [path,permission,schema,handler] of [
 ['defects/:id/proposals','defect:create',v.proposalSchema,controller.submitDefectProposal],
 ['defects/:id/decision','defect:approve',v.decisionSchema,controller.decideDefect],['defects/:id/execute','defect:execute',v.executeSchema,controller.executeDefect],
 ['customer-returns/:id/review','customer_return:review',v.requestReviewSchema,controller.reviewCustomerRequest],
 ['customer-returns/:id/inspect','customer_return:inspect',v.inspectionSchema,controller.inspectCustomerReturn],
 ['customer-returns/:id/reassess','customer_return:inspect',v.reassessSchema,controller.reassessCustomerReturn],
 ['customer-returns/:id/receipt','customer_return:post',v.receiptSchema,controller.receiveCustomerReturn],
 ['customer-returns/:id/handback','customer_return:post',v.dispatchSchema,controller.handBackCustomerReturn],
 ['failed-deliveries/:id/inspect','failed_delivery:inspect',v.failedInspectionSchema,controller.inspectFailedDelivery],['failed-deliveries/:id/receipt','failed_delivery:post',v.failedReceiptSchema,controller.receiveFailedDelivery],
 ['supplier-returns/:id/review','supplier_return:review',v.requestReviewSchema,controller.reviewSupplierRequest],
 ['supplier-returns/:id/agreement','supplier_return:record_agreement',v.agreementSchema,controller.supplierAgreement],['supplier-returns/:id/dispatch','supplier_return:dispatch',v.dispatchSchema,controller.dispatchSupplierReturn],
 ['supplier-returns/:id/acknowledgement','supplier_return:record_agreement',v.ackSchema,controller.acknowledgeSupplierReturn],['supplier-returns/:id/close','supplier_return:close',v.closeSchema,controller.closeSupplierReturn],
])router.post(`/${path}`,authenticate,checkPermission(permission),validate(schema),handler);
router.post('/return-workflows/:id/evidence',authenticate,validate(v.idSchema),uploadSingleImage,controller.uploadEvidence);
router.get('/return-workflows/:id/evidence/:evidenceId',authenticate,validate(v.idSchema),controller.downloadEvidence);
router.get('/lots/:id/trace',authenticate,validate(v.idSchema),controller.traceLot);
router.get('/lots/:id/trace/records',authenticate,validate(v.traceRecordsSchema),controller.lotRecords);
router.get('/lots/:id/trace/evidence/:evidenceId',authenticate,validate(v.idSchema),controller.lotEvidence);
router.get('/external-references',authenticate,checkPermission('external_reference:read'),validate(v.listSchema),controller.listExternalReferences);
router.post('/external-references/historical',authenticate,checkPermission('external_reference:create'),uploadSingleImage,multipart,validate(v.historicalSchema),controller.createHistoricalSource);
router.post('/external-references',authenticate,checkPermission('external_reference:create'),(req,_res,next)=>{req.params.id=req.body.documentId;next();},validate(v.externalSchema),controller.recordExternalReference);
export default router;

for(const [resource,permission,schema] of [
 ['supplier-returns','supplier_return:create',v.supplierDraftSchema],
 ['customer-returns','customer_return:create',v.customerDraftSchema],
]){
 for(const action of ['edit','submit','cancel']){
  router.post(`/${resource}/:id/draft/${action}`,authenticate,checkPermission(permission),
   validate(action==='cancel'?v.closeSchema:schema),controller.changeReturnDraft(resource,action));
 }
 router.post(`/${resource}/:id/withdraw`,authenticate,checkPermission(permission),validate(v.closeSchema),controller.withdrawReturn(resource));
 router.get(`/${resource}/:id/draft/review`,authenticate,checkPermission(permission),validate(v.idSchema),controller.reviewReturnDraft(resource));
}

for (const [step, schema] of [
 ['issue',v.supplierStockIssueSchema], ['pick',v.supplierStockPickSchema],
 ['pack',v.supplierStockPackSchema], ['post',v.supplierStockPostSchema],
]) router.post('/supplier-returns/:id/stock/'+step,authenticate,checkPermission('supplier_return:dispatch'),
 validate(schema),controller.supplierStockAction(step));

router.post('/supplier-returns/:id/inspection',authenticate,checkPermission('supplier_return:dispatch'),validate(v.supplierInspectionSchema),controller.recordSupplierInspection);
router.post('/supplier-returns/:id/inspection/undo',authenticate,checkPermission('supplier_return:dispatch'),validate(v.closeSchema),controller.undoSupplierInspection);
router.post('/supplier-returns/:id/inspection/cancel',authenticate,checkPermission('supplier_return:dispatch'),validate(v.closeSchema),controller.cancelSupplierInspection);

router.post('/customer-returns/:id/reverse-receipt',authenticate,checkPermission('customer_return:post'),validate(v.reverseReturnPostingSchema),controller.reverseCustomerReceipt);

router.post('/supplier-returns/:id/reverse-dispatch',authenticate,checkPermission('supplier_return:dispatch'),validate(v.reverseSupplierPostingSchema),controller.reverseSupplierDispatch);

router.get('/customer-returns/:id/reversal-preflight',authenticate,checkPermission('customer_return:post'),validate(v.reversalPreflightSchema),controller.returnReversalPreflight(false));
router.get('/supplier-returns/:id/reversal-preflight',authenticate,checkPermission('supplier_return:dispatch'),validate(v.reversalPreflightSchema),controller.returnReversalPreflight(true));

router.post('/customer-returns/:id/inspection/cancel',authenticate,checkPermission('customer_return:inspect'),validate(v.closeSchema),controller.cancelCustomerInspectionDraft);
router.post('/customer-returns/:id/inspection/replace',authenticate,checkPermission('customer_return:inspect'),validate(v.replaceCustomerInspectionSchema),controller.replaceCustomerInspection);
router.post('/customer-returns/:id/short-close',authenticate,checkPermission('customer_return:accept'),validate(v.closeSchema),controller.shortCloseCustomerReturn);

router.post('/customer-returns/:id/posting-draft',authenticate,checkPermission('customer_return:post'),validate(v.customerPostingDraftSchema),controller.saveCustomerPostingDraft);
router.post('/supplier-returns/:id/posting-draft',authenticate,checkPermission('supplier_return:dispatch'),validate(v.supplierPostingDraftSchema),controller.saveSupplierPostingDraft);
router.post('/customer-returns/:id/posting-draft/cancel',authenticate,checkPermission('customer_return:post'),validate(v.cancelPostingDraftSchema),controller.cancelReturnPostingDraft(false));
router.post('/supplier-returns/:id/posting-draft/cancel',authenticate,checkPermission('supplier_return:dispatch'),validate(v.cancelPostingDraftSchema),controller.cancelReturnPostingDraft(true));
