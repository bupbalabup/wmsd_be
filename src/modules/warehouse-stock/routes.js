import { Router } from 'express';
import { authenticate } from '../../middlewares/auth.js';
import { catchAsync } from '../../shared/utils/catchAsync.js';
import { formatApiResponse } from '../../shared/utils/ApiResponse.js';
import { validationError } from '../../shared/utils/ApiError.js';
import * as v from './validation.js';
import * as service from './service.js';
import { saveLayout, saveLayoutSchema } from './layout.js';
import { availabilitySummary, productAvailability } from './availability.js';
const router=Router();
const parse=(schema,data)=>{const result=schema.safeParse(data);if(!result.success)throw validationError('Thông tin hoặc bộ lọc không hợp lệ');return result.data;};
const get=(path,action)=>router.get(path,authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await action(req.user,parse(v.listQuery,req.query),req.params)})));
get('/warehouse-overview',user=>service.overview(user));
get('/warehouses',user=>service.options(user,'warehouse_location:read'));
get('/warehouse-catalogue',(user)=>service.warehouseList(user));
get('/warehouse-catalogue/:id',(user,q,params)=>service.warehouseDetail(user,parse(v.oid,params.id)));
// 09/12/2026: staged weight rollout — readiness report and the per-warehouse switch (MONITOR / ENFORCED).
get('/warehouse-catalogue/:id/weight-readiness',(user,q,params)=>service.warehouseWeightReadiness(user,parse(v.oid,params.id)));
router.post('/warehouse-catalogue/:id/weight-enforcement',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await service.setWeightEnforcement(req.user,parse(v.oid,req.params.id),parse(v.weightEnforcementBody,req.body))})));
get('/warehouse-catalogue/:id/products',(user,query,params)=>service.warehouseProducts(user,parse(v.oid,params.id),query));
router.put('/warehouse-catalogue/:id/layout',authenticate,catchAsync(async(req,res)=>{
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
get('/inventory',(user,query)=>service.inventory(user,query));
// 09/12/2026 (Phase 6A): available to sell by SKU and the sales orders holding stock. Read-only.
router.get('/inventory/availability',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await availabilitySummary(req.user,parse(v.availabilityQuery,req.query))})));
router.get('/inventory/availability/products/:productId',authenticate,catchAsync(async(req,res)=>formatApiResponse(res,{data:await productAvailability(req.user,parse(v.oid,req.params.productId),parse(v.availabilityQuery,req.query))})));
get('/inventory/:id',(user,q,params)=>service.inventoryDetail(user,parse(v.oid,params.id)));
get('/stock-movements/options',user=>service.options(user,'stock_movement:read'));
get('/stock-movements',(user,query)=>service.movements(user,query));
get('/stock-movements/:id',(user,q,params)=>service.movements(user,q,parse(v.oid,params.id)));
export default router;
