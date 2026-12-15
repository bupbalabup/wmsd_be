import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { validate } from '../../middlewares/validate.js';
import { productOptionParamsSchema, productSearchSchema } from '../../shared/utils/product-options.validation.js';
import { getProductOption, searchProductOptions } from '../../shared/utils/product-options.js';
import { detailParams, outboundQuery, salesOrderListQuery, createOrderSchema, updateSimpleOrderSchema,
  cancelSimpleOrderSchema, closeShortSchema, createSalesGoodsIssueSchema, salesAvailabilitySchema, simpleStatusSchema } from './sales.validation.js';
import { createSalesOrder } from './sales-create.service.js';
import { updateDraftSalesOrder } from './sales-draft.service.js';
import { checkSalesAvailability } from './sales-availability.js';
import { cancelSimpleSalesOrder, closeShortSalesOrder, confirmSalesOrder, reopenSalesOrder } from './sales-status.service.js';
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
const updateOrder = [checkPermission('sales_order:update'), validate(updateSimpleOrderSchema), runStatus(updateDraftSalesOrder)];
salesOrderRouter.put('/:id', ...updateOrder);
salesOrderRouter.post('/:id/update', ...updateOrder);
salesOrderRouter.post('/:id/cancel', checkPermission('sales_order:cancel'), validate(cancelSimpleOrderSchema), runStatus(cancelSimpleSalesOrder));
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
