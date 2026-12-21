import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import checkPermission from '../../middlewares/permission.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { validationError } from '../../shared/utils/ApiError.js';
import * as v from './validation.js';
import * as service from './service.js';
import { getLayoutFunctions, saveLayoutFunctions, saveLayoutFunctionsSchema, saveLayout, saveLayoutSchema } from './layout.js';
const router=Router();
const parse=(schema,data)=>{const result=schema.safeParse(data);if(!result.success)throw validationError('Thông tin hoặc bộ lọc không hợp lệ');return result.data;};
const get = (path, action, schema = v.listQuery) => router.get(path, authenticate, catchAsync(async (req, res) => {
  const query = parse(schema, req.query);
  formatApiResponse(res, { data: await action(req.user, query, req.params) });
}));
get('/warehouse-overview',user=>service.overview(user));
get('/warehouses',user=>service.options(user,'warehouse_location:read'));
get('/warehouse-catalogue',(user)=>service.warehouseList(user));
get('/warehouse-catalogue/:id',(user,q,params)=>service.warehouseDetail(user,parse(v.oid,params.id)));
// 09/12/2026: staged weight rollout — readiness report and the per-warehouse switch (MONITOR / ENFORCED).
get('/warehouse-catalogue/:id/weight-readiness',(user,q,params)=>service.warehouseWeightReadiness(user,parse(v.oid,params.id)));
router.post('/warehouse-catalogue/:id/weight-enforcement',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.setWeightEnforcement(req.user,parse(v.oid,req.params.id),parse(v.weightEnforcementBody,req.body))})));
get('/warehouse-catalogue/:id/products',(user,query,params)=>service.warehouseProducts(user,parse(v.oid,params.id),query));
router.get('/warehouse-layout-functions', authenticate, catchAsync(async (req, res) => {
  // Keep data:null explicit when no assigned warehouse has a draft.
  res.json({ success: true, message: 'Success', data: await getLayoutFunctions(req.user) });
}));
router.put('/warehouse-layout-functions', authenticate, checkPermission('warehouse_layout_function:update'), catchAsync(async (req, res) => {
  const body = saveLayoutFunctionsSchema.safeParse(req.body);
  if (!body.success) throw validationError(body.error.issues[0]?.message || 'Danh mục chức năng không hợp lệ');
  formatApiResponse(res, { data: await saveLayoutFunctions(req.user, body.data) });
}));
router.put('/warehouse-catalogue/:id/layout',authenticate,checkPermission('warehouse_location:update'),catchAsync(async(req,res)=>{
  const body=saveLayoutSchema.safeParse(req.body);
  if(!body.success)throw validationError(body.error.issues[0]?.message||'Thiết kế không hợp lệ');
  formatApiResponse(res,{data:await saveLayout(req.user,parse(v.oid,req.params.id),body.data)});
}));
get('/warehouse-locations',(user,query)=>service.locations(user,query));
router.post('/warehouse-locations/rack',authenticate,catchAsync(async(req,res)=>{
  const body=v.rackCreateBody.safeParse(req.body);
  if (!body.success) throw validationError(body.error.issues[0].message);
  formatApiResponse(res,{data:await service.createRack(req.user,body.data)});
}));
router.post('/warehouse-locations/rack-cells/delete',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.deleteRackCells(req.user,parse(v.rackCellsDeleteBody,req.body))})));
router.post('/warehouse-locations/max-load',authenticate,catchAsync(async(req,res)=>{
  const body=v.locationsMaxLoadBody.safeParse(req.body);
  if (!body.success) throw validationError(body.error.issues[0].message);
  formatApiResponse(res,{data:await service.setLocationsMaxLoad(req.user,body.data)});
}));
router.post('/warehouse-locations/rack-tier',authenticate,catchAsync(async(req,res)=>{
  const body=v.rackTierBody.safeParse(req.body);
  if (!body.success) throw validationError(body.error.issues[0].message);
  formatApiResponse(res,{data:await service.createRackTier(req.user,body.data)});
}));
get('/warehouse-locations/:id',(user,q,params)=>service.locationDetail(user,parse(v.oid,params.id)));
router.post('/warehouse-locations',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.saveLocation(req.user,null,parse(v.createBody,req.body))})));
router.delete('/warehouse-locations/:id',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.deleteLocation(req.user,parse(v.oid,req.params.id),parse(v.deleteBody,req.body))})));
router.patch('/warehouse-locations/:id',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.saveLocation(req.user,parse(v.oid,req.params.id),parse(v.editBody,req.body))})));
router.post('/warehouse-catalogue',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.saveWarehouse(req.user,null,parse(v.warehouseCreateBody,req.body))})));
router.patch('/warehouse-catalogue/:id',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.saveWarehouse(req.user,parse(v.oid,req.params.id),parse(v.warehouseEditBody,req.body))})));
get('/inventory/options',user=>service.options(user,'inventory:read'));
get('/inventory', service.inventory);
get('/inventory/export', service.inventory, v.inventoryExportQuery);
router.get('/inventory/lookup', authenticate, catchAsync(async (req, res) => {
  const { productIds } = parse(v.stockLookupQuery, req.query);
  formatApiResponse(res, { data: await service.stockLookup(req.user, productIds) });
}));
get('/inventory/:id',(user,q,params)=>service.inventoryDetail(user,parse(v.oid,params.id)));
get('/stock-movements/options',(user,query)=>service.options(user,'stock_movement:read',query.view));
get('/stock-movements',(user,query)=>service.movements(user,query));
get('/stock-movements/:id',(user,q,params)=>service.movements(user,q,parse(v.oid,params.id)));
export default router;
