import { z } from 'zod';
import { Warehouse, WarehouseLocation } from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { forbiddenError, validationError, versionConflict } from '../../shared/utils/ApiError.js';
import { transaction } from '../../shared/utils/persistence.js';
import { appendAudit } from '../../shared/utils/audit.js';
import { rectanglesOverlap, applicationIssues, palletIssues, heightWarnings } from './layout-geometry.js';
import { oid } from './validation.js';
import { locationTypeForFunction, createLocationsForNewSlots, syncLocationSizesFromLayout } from './service.js';

const point = z.object({ x: z.number().finite().min(0).max(1000), y: z.number().finite().min(0).max(1000) }).strict();
const id=z.string().trim().min(1).max(80),name=z.string().trim().min(1).max(120),size=z.number().finite().min(0.01).max(1000);
const functionList = z.array(z.object({ id, name }).strict()).max(100).refine(
  rows => new Set(rows.map(row => row.id)).size === rows.length
    && new Set(rows.map(row => row.name.normalize().toLocaleLowerCase('vi'))).size === rows.length,
  'Chức năng bị trùng mã hoặc tên',
);
const palletPlan=z.object({rows:z.number().int().min(1).max(100),columns:z.number().int().min(1).max(100),palletWidth:size,palletLength:size,gap:z.number().min(0).max(100),margin:z.number().min(0).max(100)}).strict();
const layerItem=z.object({id,productCode:name,lotCode:name,cartons:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict();
const palletLayer=z.object({id,height:z.number().finite().min(0.01).max(100),items:z.array(layerItem).min(1).max(100)}).strict();
const palletSchema=z.object({id:id,code:name,x:z.number().finite().min(0).max(1000),y:z.number().finite().min(0).max(1000),width:size,length:size,baseHeight:size,stackHeight:z.number().min(0).max(100),actualHeight:z.number().min(0).max(100).optional(),measuredCargoHeight:z.number().finite().min(0).max(100).optional(),layers:z.array(palletLayer).max(100).optional(),planned:z.boolean().optional()}).strict();
const slotSchema=z.object({id,name,x:z.number().finite().min(0).max(1000),y:z.number().finite().min(0).max(1000),width:size,length:size,locationId:oid.optional(),palletPlan:palletPlan.optional(),pallets:z.array(palletSchema).max(100).optional()}).strict();
const zoneSchema=z.object({id,name,x:z.number().finite().min(-1000).max(1000),y:z.number().finite().min(-1000).max(1000),width:size,length:size,rotation:z.number().finite().min(-360).max(360),color:z.string().regex(/^#[0-9a-fA-F]{6}$/),functionId:z.union([id,z.literal('')]),maxHeight:z.number().positive().max(100).optional(),slots:z.array(slotSchema).max(500)}).strict();
export const layoutSchema = z.object({
  points: z.array(point).min(3).max(100),
  height: z.number().positive().max(100),
  doors: z.array(z.object({ edge: z.number().int().min(0), offset: z.number().min(0), width: z.number().positive(), height: z.number().positive() }).strict()).max(100),
  maxStackHeight:z.number().positive().max(100).optional(),
  functions:functionList.optional(),
  zones:z.array(zoneSchema).max(100).optional(),
}).strict().superRefine((layout, context) => {
  const points = layout.points;
  const cross = (a,b,c) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
  const inside = (a,b,c) => c.x >= Math.min(a.x,b.x)-1e-8 && c.x <= Math.max(a.x,b.x)+1e-8 && c.y >= Math.min(a.y,b.y)-1e-8 && c.y <= Math.max(a.y,b.y)+1e-8;
  const intersect = (a,b,c,d) => {
    const abC=cross(a,b,c), abD=cross(a,b,d), cdA=cross(c,d,a), cdB=cross(c,d,b);
    return abC*abD<0&&cdA*cdB<0 || Math.abs(abC)<1e-8&&inside(a,b,c) || Math.abs(abD)<1e-8&&inside(a,b,d) || Math.abs(cdA)<1e-8&&inside(c,d,a) || Math.abs(cdB)<1e-8&&inside(c,d,b);
  };
  const fail = message => context.addIssue({ code: 'custom', message });
  palletIssues(layout).forEach(fail);
  const functions=layout.functions||[],zones=layout.zones||[],limit=layout.maxStackHeight??layout.height;
  if(limit>layout.height)fail('Giới hạn xếp hàng không được cao hơn tường kho');
  if(new Set(zones.map(zone=>zone.id)).size!==zones.length)fail('Mã khu vực bị trùng');
  const allSlots=zones.flatMap(zone=>zone.slots);
  const allPallets=allSlots.flatMap(slot=>slot.pallets||[]);
  if(new Set(allPallets.map(pallet=>pallet.id)).size!==allPallets.length||new Set(allPallets.map(pallet=>pallet.code.toLocaleLowerCase('vi'))).size!==allPallets.length)fail('Mã pallet bị trùng');
  if(allSlots.length>2000||new Set(allSlots.map(slot=>slot.id)).size!==allSlots.length)fail('Ô bị trùng mã hoặc vượt giới hạn 2000 ô');
  zones.forEach((zone,index)=>{
    const fn = functions.find(item => item.id === zone.functionId);
    if (locationTypeForFunction(fn?.name) === 'RECEIVING') {
      const [slot] = zone.slots;
      if (zone.slots.length !== 1 || slot.x !== 0 || slot.y !== 0 || slot.width !== zone.width || slot.length !== zone.length)
        fail(`Khu nhận hàng ${zone.name} phải có đúng một ô phủ toàn bộ khu vực.`);
    }
    if(zone.functionId&&!functions.some(f=>f.id===zone.functionId))fail(`Chức năng của khu vực ${zone.name} không tồn tại`);
    if(zone.maxHeight!==undefined&&zone.maxHeight>limit)fail(`Giới hạn chiều cao khu vực ${zone.name} vượt giới hạn kho`);
    if(zones.some((other,j)=>j<index&&rectanglesOverlap(zone,other)))fail('Các khu vực không được chồng lấn');
    if(new Set(zone.slots.map(slot=>slot.name.toLocaleLowerCase('vi'))).size!==zone.slots.length)fail('Tên ô bị trùng trong khu vực');
    zone.slots.forEach((slot,i)=>{if(zone.slots.some((other,j)=>j<i&&rectanglesOverlap(slot,other)))fail('Các ô trong cùng khu vực không được chồng lấn');});
  });
  let area=0;
  points.forEach((a,i) => {
    const b=points[(i+1)%points.length]; area+=a.x*b.y-b.x*a.y;
    if(Math.hypot(a.x-b.x,a.y-b.y)<0.01) fail('Cạnh phải dài ít nhất 1 cm');
    for(let j=i+1;j<points.length;j++) if(j!==i+1 && !(i===0&&j===points.length-1) && intersect(a,b,points[j],points[(j+1)%points.length])) fail('Đường bao không được tự cắt');
  });
  if(Math.abs(area)<0.02) fail('Mặt bằng phải có diện tích dương');
  layout.doors.forEach((door,index) => {
    const a=points[door.edge], b=points[(door.edge+1)%points.length];
    if(!a||!b||door.offset+door.width>Math.hypot(a.x-b.x,a.y-b.y)+1e-8||door.height>layout.height) fail('Cửa phải nằm trong tường');
    if(layout.doors.some((other,j)=>j<index&&other.edge===door.edge&&door.offset<other.offset+other.width&&other.offset<door.offset+door.width)) fail('Các cửa không được chồng nhau');
  });
});
export const saveLayoutFunctionsSchema = z.object({
  warehouseId: oid,
  expectedUpdatedAt: z.iso.datetime(),
  functions: functionList,
}).strict();

const activeDraft = { isActive: true, layout3d: { $type: 'object' } };
const catalogueFields = 'name updatedAt layout3d.functions layout3d.zones.functionId layout3dApplied.zones.functionId';
function catalogue(warehouse) {
  const zones = [...(warehouse.layout3d?.zones ?? []), ...(warehouse.layout3dApplied?.zones ?? [])];
  return {
    warehouseId: String(warehouse._id),
    warehouseName: warehouse.name,
    updatedAt: warehouse.updatedAt,
    functions: (warehouse.layout3d?.functions ?? []).map(({ id, name }) => ({ id, name })),
    usedIds: [...new Set(zones.map(zone => zone.functionId).filter(Boolean))],
  };
}

export async function getLayoutFunctions(user) {
  requirePermission(user, 'warehouse_layout_function:update');
  const warehouse = await Warehouse.findOne({ ...activeDraft, _id: { $in: user.warehouseIds ?? [] } })
    .select(catalogueFields).lean();
  return warehouse ? catalogue(warehouse) : null;
}

export async function saveLayoutFunctions(user, { warehouseId, expectedUpdatedAt, functions }) {
  requirePermission(user, 'warehouse_layout_function:update');
  requireWarehouseAccess(user, warehouseId);
  const filter = { ...activeDraft, _id: warehouseId, updatedAt: new Date(expectedUpdatedAt) };
  const conflict = () => versionConflict('Thiết kế kho đã thay đổi hoặc không còn khả dụng. Hãy tải lại trước khi lưu.');
  return transaction(async session => {
    const warehouse = await Warehouse.findOne(filter).select(catalogueFields).session(session).lean();
    if (!warehouse) throw conflict();
    const before = catalogue(warehouse);
    const previousNames = new Map(before.functions.map(row => [row.id, row.name]));
    const nextNames = new Map(functions.map(row => [row.id, row.name]));
    if (before.usedIds.some(id => previousNames.get(id) !== nextNames.get(id))) {
      throw validationError('Không thể đổi hoặc xóa chức năng đang dùng trong bản nháp hoặc sơ đồ đã áp dụng.');
    }
    const updatedAt = new Date(Math.max(Date.now(), filter.updatedAt.getTime() + 1));
    const result = await Warehouse.updateOne(filter, { $set: { 'layout3d.functions': functions, updatedAt } },
      { session, timestamps: false, runValidators: true });
    if (!result.matchedCount) throw conflict();
    await appendAudit({
      actorId: user._id, action: 'UPDATE_WAREHOUSE_LAYOUT_FUNCTIONS', entityType: 'warehouses',
      entityId: warehouseId, warehouseIds: [warehouseId], session,
      changes: [{ field: 'layout3d.functions', before: before.functions, after: functions }],
    });
    return { ...before, functions, updatedAt };
  });
}

export const saveLayoutSchema=z.object({layout:layoutSchema,expectedUpdatedAt:z.string().datetime(),apply:z.boolean().optional(),createLocationForSlots:z.array(id).max(2000).optional()}).strict();
export async function saveLayout(user,id,input) {
  requirePermission(user,'warehouse_location:update'); requireWarehouseAccess(user,id);
  // Legacy layouts may carry hand-drawn goods. The operational scene reads inventory.
  for (const zone of input.layout.zones ?? []) for (const slot of zone.slots) {
    delete slot.pallets;
    delete slot.palletPlan;
  }
  return transaction(async session => {
    const previous=await Warehouse.findOne({_id:id,updatedAt:new Date(input.expectedUpdatedAt)}).session(session);
    if(!previous)throw validationError('Kho đã thay đổi hoặc không tồn tại. Hãy tải lại trước khi lưu.');
    const saved = previous.layout3d?.functions ?? [], submitted = input.layout.functions ?? [];
    if (saved.length !== submitted.length || saved.some((row, i) => row.id !== submitted[i].id || row.name !== submitted[i].name)) {
      throw forbiddenError('Chỉ quản trị viên được sửa danh mục chức năng khu vực trong phần cài đặt.');
    }
    const issues=applicationIssues(input.layout);
    if(input.apply&&issues.length)throw validationError(issues.join(' '));
    const linkedSlots=(input.layout.zones||[]).flatMap(zone=>zone.slots).filter(slot=>slot.locationId);
    if(linkedSlots.length){
      const previousLinks=new Map((previous.layout3d?.zones||[]).flatMap(zone=>zone.slots).map(slot=>[slot.id,slot.locationId]));
      const ids=[...new Set(linkedSlots.map(slot=>slot.locationId))];
      const locations=await WarehouseLocation.find({_id:{$in:ids},warehouseId:id}).select('_id isActive rack').session(session).lean();
      const activeById=new Map(locations.map(location=>[String(location._id),location.isActive!==false]));
      const columns=new Set();
      const byId=new Map(locations.map(row=>[String(row._id),row]));
      for(const slot of linkedSlots){
        const rack=byId.get(slot.locationId)?.rack;
        if (rack) {
          const key=JSON.stringify([rack.code,rack.bay]);
          if(columns.has(key))throw validationError('Mỗi cột ô của kệ chỉ có một hình chiếu trên mặt bằng');
          columns.add(key);
        }
        if(!activeById.has(slot.locationId))throw validationError(`Ô ${slot.name}: hãy chọn vị trí thuộc kho này hoặc bỏ gán.`);
        if(!activeById.get(slot.locationId)&&previousLinks.get(slot.id)!==slot.locationId)throw validationError(`Ô ${slot.name}: vị trí đã ngừng hoạt động. Hãy chọn vị trí khác.`);
      }
    }
    const fresh=await createLocationsForNewSlots(user,id,input.layout,previous.layout3d,session,input.createLocationForSlots);
    const timestamp=new Date(Math.max(Date.now(),Date.parse(input.expectedUpdatedAt)+1));
    const changes={layout3d:input.layout,updatedAt:timestamp,...(input.apply&&{layout3dApplied:input.layout,layout3dAppliedAt:timestamp})};
    const result=await Warehouse.findOneAndUpdate({_id:id,updatedAt:new Date(input.expectedUpdatedAt)},{$set:changes},{new:true,runValidators:true,session,timestamps:false});
    if(!result) throw validationError('Kho đã thay đổi hoặc không tồn tại. Hãy tải lại trước khi lưu.');
    await appendAudit({actorId:user._id,action:input.apply?'APPLY_WAREHOUSE_LAYOUT':'SAVE_WAREHOUSE_LAYOUT',entityType:'warehouses',entityId:id,warehouseIds:[id],session});
    const sizes=await syncLocationSizesFromLayout(user,id,input.layout,previous.layout3d,session);
    const warnings=[...heightWarnings(input.layout),...fresh.warnings,...sizes.skipped.map(code=>`Vị trí ${code} gắn nhiều ô nên không tự đồng bộ kích thước; hãy cập nhật kích thước vị trí thủ công.`)];
    return { layout: result.layout3d, updatedAt: result.updatedAt,appliedAt:result.layout3dAppliedAt,issues,warnings,syncedLocations:sizes.synced,createdLocations:fresh.created };
  });
}
