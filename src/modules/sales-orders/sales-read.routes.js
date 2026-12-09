import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { ApiError, notFoundError } from '../../shared/utils/ApiError.js';
import { SalesOrder } from '../../models/runtime.js';
import { validate } from '../../middlewares/validate.js';
import { same } from '../../shared/utils/document-command.js';
import { productOptionParamsSchema, productSearchSchema } from '../../shared/utils/product-options.validation.js';
import { getProductOption, searchProductOptions } from '../../shared/utils/product-options.js';
import { detailParams, outboundQuery, salesOrderListQuery, createOrderSchema, evidenceParams, updateOrderBody, updateSimpleOrderSchema,
  cancelOrderBody, cancelSimpleOrderSchema, closeShortSchema, createSalesGoodsIssueSchema, salesAvailabilitySchema, simpleStatusSchema } from './sales.validation.js';
import { createSalesOrder, uploadSourceEvidence } from './sales-create.service.js';
import { updateDraftSalesOrder } from './sales-draft.service.js';
import { updateSalesOrderSchedule, cancelSalesOrder } from './sales-schedule.service.js';
import { checkSalesAvailability } from './sales-availability.js';
import { cancelSimpleSalesOrder, closeShortSalesOrder, confirmSalesOrder, reopenSalesOrder } from './sales-status.service.js';
import { uploadSingleImage } from '../../middlewares/upload.js';
import * as service from './sales-read.service.js';
import * as execution from './sales-execution.service.js';
import * as schemas from './sales-execution.validation.js';
import { confirmIssuePicking } from '../goods-issues/goods-issue.controller.js';
import { createFromSalesOrder } from '../goods-issues/direct-sales.service.js';

const parse = (schema, value) => {
  const result = schema.safeParse(value);
  if (!result.success) throw new ApiError(400, 'ID hoặc bộ lọc không hợp lệ');
  return result.data;
};
export const salesOrderRouter = Router();
salesOrderRouter.use(authenticate);
salesOrderRouter.get('/options', catchAsync(async (req,res) => formatApiResponse(res,{data:await execution.salesOptions(req.user)})));
const productOptionAccess = { permission: 'sales_order:create' };
salesOrderRouter.get('/options/products', checkPermission(productOptionAccess.permission), validate(productSearchSchema), catchAsync(async (req, res) => {
  const data = await searchProductOptions(req.user, req.validated.query.q, productOptionAccess);
  formatApiResponse(res, { data });
}));
salesOrderRouter.get('/options/products/:productId', checkPermission(productOptionAccess.permission), validate(productOptionParamsSchema), catchAsync(async (req, res) => {
  const data = await getProductOption(req.user, req.validated.params.productId, productOptionAccess);
  formatApiResponse(res, { data });
}));
salesOrderRouter.get('/', checkPermission('sales_order:read'), catchAsync(async(req,res)=>formatApiResponse(res,{data:await execution.listSalesOrders(req.user,parse(salesOrderListQuery,req.query))})));
for (const [path, permission, schema, handler] of [
  ['update-remainder','sales_order:update',schemas.updateSalesBody,execution.updateSalesOrder],
  ['cancel-remainder','sales_order:update',schemas.cancelSalesBody,execution.cancelSalesRemainder],
  ['issue-requests','issue_request:create',schemas.issueRequestBody,execution.createIssueRequest],
]) salesOrderRouter.post(`/:id/${path}`,checkPermission(permission),catchAsync(async(req,res)=>formatApiResponse(res,{data:await handler(req.user,parse(detailParams,req.params).id,parse(schema,req.body))})));
const upload = (req, res, next) => uploadSingleImage(req, res, (error) => next(error?.name === 'MulterError' ? new ApiError(400, 'Ảnh tối đa 5 MB, gửi đúng một file ở trường file') : error));
salesOrderRouter.post('/source-evidence', checkPermission('sales_order:create'), upload, catchAsync(async (req, res) => {
  formatApiResponse(res, { statusCode: 201, data: await uploadSourceEvidence(req.user, req.file) });
}));
salesOrderRouter.get('/:id/evidence/:evidenceId', checkPermission('sales_order:read'), catchAsync(async (req, res) => {
  const params = parse(evidenceParams, req.params);
  res.set('Cache-Control', 'no-store');
  formatApiResponse(res, { data: await service.getSalesEvidence(req.user, params.id, params.evidenceId) });
}));
salesOrderRouter.post('/', checkPermission('sales_order:create'), validate(createOrderSchema), catchAsync(async (req, res) => {
  const data = await createSalesOrder(req.user, req.validated.body);
  formatApiResponse(res, { statusCode: data.replayed ? 200 : 201, data });
}));
salesOrderRouter.post('/availability', checkPermission('sales_order:create'), validate(salesAvailabilitySchema), catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await checkSalesAvailability(req.user, req.validated.body) });
}));
const runStatus = handler => catchAsync(async (req, res) => {
  const { params, body } = req.validated;
  formatApiResponse(res, { data: await handler(req.user, params.id, body) });
});
salesOrderRouter.post('/:id/confirm', checkPermission('sales_order:update'), validate(simpleStatusSchema), runStatus(confirmSalesOrder));
salesOrderRouter.post('/:id/reopen', checkPermission('sales_order:update'), validate(simpleStatusSchema), runStatus(reopenSalesOrder));
salesOrderRouter.post('/:id/close-short', checkPermission('sales_order:update'), validate(closeShortSchema), runStatus(closeShortSalesOrder));
salesOrderRouter.post('/:id/goods-issues', checkPermission('sales_order:update'), validate(createSalesGoodsIssueSchema), catchAsync(async (req, res) => {
  const { params, body } = req.validated;
  const data = await createFromSalesOrder(req.user, params.id, body);
  formatApiResponse(res, { statusCode: data.replayed ? 200 : 201, data });
}));
const validateSimpleUpdate = validate(updateSimpleOrderSchema);
const updateSimpleOrder = catchAsync(async (req, res) => {
  const { params, body } = req.validated;
  const data = await updateDraftSalesOrder(req.user, params.id, body);
  formatApiResponse(res, { data });
});
const updateOrder = catchAsync(async (req, res, next) => {
  const { id } = parse(detailParams, req.params);
  const order = await SalesOrder.findById(id).select('header.flow createdBy').lean();
  if (!order) throw notFoundError();
  if (order.header?.flow === 'SIMPLE') {
    if (!same(order.createdBy, req.user._id)) throw notFoundError();
    return validateSimpleUpdate(req, res, error => error ? next(error) : updateSimpleOrder(req, res, next));
  }
  const data = await updateSalesOrderSchedule(req.user, id, parse(updateOrderBody, req.body));
  formatApiResponse(res, { data });
});
salesOrderRouter.put('/:id', checkPermission('sales_order:update'), updateOrder);
salesOrderRouter.post('/:id/update', checkPermission('sales_order:update'), updateOrder);
const validateSimpleCancel = validate(cancelSimpleOrderSchema);
const cancelSimpleOrder = runStatus(cancelSimpleSalesOrder);
salesOrderRouter.post('/:id/cancel', checkPermission('sales_order:cancel'), catchAsync(async (req, res, next) => {
  const { id } = parse(detailParams, req.params);
  const order = await SalesOrder.findById(id).select('header.flow createdBy').lean();
  if (order?.header?.flow === 'SIMPLE') {
    if (!same(order.createdBy, req.user._id)) throw notFoundError();
    return validateSimpleCancel(req, res, error => error ? next(error) : cancelSimpleOrder(req, res, next));
  }
  formatApiResponse(res, { data: await cancelSalesOrder(req.user, id, parse(cancelOrderBody, req.body)) });
}));
salesOrderRouter.get('/:id', checkPermission('sales_order:read'), catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.getSalesOrder(req.user, parse(detailParams, req.params).id) });
}));

export const outboundDeliveryRouter = Router();
outboundDeliveryRouter.use(authenticate, checkPermission('outbound_delivery:read'));
outboundDeliveryRouter.post('/',checkPermission('outbound_delivery:create'),catchAsync(async(req,res)=>formatApiResponse(res,{statusCode:201,data:await execution.createDelivery(req.user,parse(schemas.deliveryBody,req.body))})));
outboundDeliveryRouter.post('/:id/picking-tasks',checkPermission('picking_task:create'),catchAsync(async(req,res)=>formatApiResponse(res,{statusCode:201,data:await execution.createPicking(req.user,parse(detailParams,req.params).id,parse(schemas.pickingBody,req.body))})));
outboundDeliveryRouter.get('/', catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.listOutboundDeliveries(req.user, parse(outboundQuery, req.query)) });
}));
outboundDeliveryRouter.get('/:id', catchAsync(async (req, res) => {
  formatApiResponse(res, { data: await service.getOutboundDelivery(req.user, parse(detailParams, req.params).id) });
}));

export const pickingRouter=Router();
pickingRouter.use(authenticate);
pickingRouter.get('/',checkPermission('picking_task:read'),catchAsync(async(req,res)=>formatApiResponse(res,{data:await execution.listPicking(req.user,parse(outboundQuery,req.query))})));
pickingRouter.get('/:id',checkPermission('picking_task:read'),catchAsync(async(req,res)=>formatApiResponse(res,{data:await execution.getPicking(req.user,parse(detailParams,req.params).id)})));
pickingRouter.post('/:id/confirm',checkPermission('picking_task:confirm'),(req,_res,next)=>{
  req.validated={params:parse(detailParams,req.params),body:parse(schemas.confirmPickingBody,req.body)};
  next();
},confirmIssuePicking);
