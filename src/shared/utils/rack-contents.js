import { StockHoldingPoint, InventoryBalance, ProductBatch, Product, Warehouse, Supplier } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { productVolume, volumeCapacity, locationVolume, binFillState } from '../../models/capacity.js';
import { rowsVolume } from './location-space.js';
const dimensionsOf = product => product && ({
 baseUnit: product.baseUnit,
 lengthMm: product.lengthMm?.toString(), widthMm: product.widthMm?.toString(), heightMm: product.heightMm?.toString(),
});

/**
 * Contents and occupied volume per STORAGE location. 09/12/2026: a location may hold several products and lots.
 * The top-level lot fields still describe the first lot (stable order) for existing readers; `lots` lists every
 * lot, and occupiedVolumeMm3/heightMm add the volume of every balance with its own product.
 * 09/12/2026 (phase 5A): `entries` lists every positive balance (product, lot, quality, owner, quantity, unit) and
 * capacityVolumeMm3/remainingVolumeMm3 are always given when the size is known, so readers such as the 3D view
 * show every lot and compare volumes instead of the first lot's quantity.
 */
export async function rackContents(locations) {
 const ids=locations.filter(row=>row.locationType==='STORAGE').map(row=>row._id),contents=new Map();
 if(!ids.length)return contents;
 const points=await StockHoldingPoint.find({locationId:{$in:ids}}).select('locationId').lean();
 const balances=await InventoryBalance.find({holdingPointId:{$in:points.map(row=>row._id)},quantityBase:{$gt:0}}).sort({_id:1}).lean();
 const batches=await ProductBatch.find({_id:{$in:balances.map(row=>row.batchId)}}).lean();
 const warehouses=await Warehouse.find({_id:{$in:locations.map(row=>row.warehouseId)}}).lean();
 const products=await Product.find({_id:{$in:batches.map(row=>row.productId)}}).lean();
 const ownerIds=type=>balances.filter(row=>row.ownerType===type&&row.ownerId).map(row=>row.ownerId);
 const suppliers=await Supplier.find({_id:{$in:ownerIds('SUPPLIER')}}).select('_id name').lean();
 const ownerName=balance=>balance.ownerType==='STORE'?null:
  suppliers.find(row=>String(row._id)===String(balance.ownerId))?.name??null;
 const groups=new Map();
 for(const balance of balances){
  const point=points.find(row=>String(row._id)===String(balance.holdingPointId));
  const location=locations.find(row=>String(row._id)===String(point?.locationId));if(!location)continue;
  const key=String(location._id),group=groups.get(key)??{location,balances:[]};
  group.balances.push(balance);groups.set(key,group);
 }
 for(const [key,{location,balances:held}] of groups){
  const warehouse=warehouses.find(row=>String(row._id)===String(location.warehouseId));
  const lots=new Map(),entries=[];let occupied=exact(0),unknown=false;
  for(const balance of held){
   const batch=batches.find(row=>String(row._id)===String(balance.batchId));
   const product=products.find(row=>String(row._id)===String(batch?.productId));
   const id=String(balance.batchId),lot=lots.get(id)??{batchId:id,lot:batch?.manufacturerLot,productId:product?String(product._id):undefined,
    productName:product?.name,sku:product?.sku,baseUnit:product?.baseUnit,piecesPerCarton:String(batch?.piecesPerCarton??1),quantityBase:exact(0),balanceIds:[],batch,product};
   lot.quantityBase=lot.quantityBase.plus(String(balance.quantityBase));lot.balanceIds.push(String(balance._id));lots.set(id,lot);
   const quantity=exact(String(balance.quantityBase));
   entries.push({balanceId:String(balance._id),productId:product?String(product._id):undefined,sku:product?.sku,productName:product?.name,
    productDimensions:dimensionsOf(product),
    batchId:id,lot:batch?.manufacturerLot,qualityStatus:balance.qualityStatus,ownerType:balance.ownerType,ownerName:ownerName(balance),
    quantityBase:quantity.toFixed(),baseUnit:product?.baseUnit,piecesPerCarton:String(batch?.piecesPerCarton??1),
    cartons:quantity.div(batch?.piecesPerCarton??1).floor().toNumber()});
   try{occupied=occupied.plus(productVolume(product).mul(quantity));}catch{unknown=true;}
  }
  const list=[...lots.values()],first=list[0],quantity=first.quantityBase;
  const row={balanceIds:held.map(balance=>String(balance._id)),batchId:first.batchId,lot:first.lot,
   quantityBase:quantity.toFixed(),piecesPerCarton:first.piecesPerCarton,baseUnit:first.baseUnit,
   cartons:quantity.div(first.batch?.piecesPerCarton??1).floor().toNumber(),productDimensions:dimensionsOf(first.product),
   lengthMm:String(location.usableLengthMm),widthMm:String(location.usableWidthMm),heightMm:'0',
   mixed:list.length>1,batchIds:list.map(lot=>lot.batchId),productIds:[...new Set(list.map(lot=>lot.productId).filter(Boolean))],
   lots:list.map(({batch,product,quantityBase,...lot})=>({...lot,quantityBase:quantityBase.toFixed(),cartons:quantityBase.div(batch?.piecesPerCarton??1).floor().toNumber()})),
   entries};
  try {
   if(unknown)throw new Error('unknown volume');
   const capacity=locationVolume(location,warehouse);
   Object.assign(row,volumeCapacity(location,warehouse,first.product,occupied),{occupiedVolumeMm3:occupied.toFixed(),
    heightMm:occupied.div(location.usableLengthMm).div(location.usableWidthMm).toFixed(),
    capacityVolumeMm3:capacity.toFixed(),remainingVolumeMm3:(capacity.gt(occupied)?capacity.minus(occupied):exact(0)).toFixed()});
   // Several products: a quantity of the first product would mislead, readers use the volumes above.
   if(new Set(row.productIds).size>1){row.maxQuantityBase=undefined;row.remainingQuantityBase=undefined;}
  }
  catch {row.capacityUnknown=true;}
  contents.set(key,row);
 }
 return contents;
}

/** Summarise destination holds without exposing transfer orders or treating planned stock as a pallet. */
export function mapCapacity(location, warehouse, contents, load) {
 const capacityVolumeMm3 = storageCapacityVolume(location, warehouse);
 const reserved = load?.reserved ?? [];
 if (!reserved.length) return { contents, capacityVolumeMm3 };
 const groups = new Map();
 let nextReservationExpiry;
 for (const row of reserved) {
   const kind = row.taskKind ?? 'OTHER';
   if (!groups.has(kind)) groups.set(kind, []);
   groups.get(kind).push(row);
   if (!nextReservationExpiry || row.expiresAt < nextReservationExpiry) nextReservationExpiry = row.expiresAt;
 }
 const reservationGroups = Array.from(groups, ([taskKind, rows]) => ({
   taskKind, orderCount: new Set(rows.map(row => row.taskId)).size, volumeMm3: rowsVolume(rows)?.toFixed() ?? null,
 }));
 const info = { capacityVolumeMm3, reservationGroups, nextReservationExpiry };
 if (!capacityVolumeMm3 || contents?.capacityUnknown || load.reservedVolumeMm3 == null) {
   return { ...info, contents: contents && { ...contents, remainingVolumeMm3: undefined, remainingQuantityBase: undefined } };
 }
 const free = exact(capacityVolumeMm3).minus(contents?.occupiedVolumeMm3 ?? '0').minus(load.reservedVolumeMm3);
 const remaining = free.gt(0) ? free : exact(0);
 if (contents) {
   return { ...info, contents: { ...contents, remainingVolumeMm3: remaining.toFixed(),
     remainingQuantityBase: contents.maxQuantityBase == null ? undefined : remaining.div(contents.unitVolumeMm3).floor().toFixed(0) } };
 }
 // An empty bin has a meaningful piece count only when all holds refer to one product.
 const product = reserved[0].product;
 if (product && reserved.every(row => String(row.product?._id) === String(product._id))) {
   return { ...info, reservedProduct: { sku: product.sku, baseUnit: product.baseUnit,
     remainingQuantityBase: remaining.div(productVolume(product)).floor().toFixed(0) } };
 }
 return info;
}

/**
 * 19/12/2026 (user request): fill state of a STORAGE location on the 3D map (binFillState). `load` is the locationLoads
 * entry read with includeReservations, so occupied and reserved rows carry their products (volume and unit weight).
 */
export function binFill(location, warehouse, contents, load) {
 if(location.locationType!=='STORAGE')return undefined;
 const rows=[...(load?.occupied??[]),...(load?.reserved??[])].filter(row=>row.product);
 const products=new Map(rows.map(row=>[String(row.product._id),row.product]));
 const units=[...products.values()].map(product=>{
  let volumeMm3=null;try{volumeMm3=productVolume(product).toFixed();}catch{/* missing size: unknown unit volume */}
  return {volumeMm3,weightKg:product.unitWeightKg==null?null:String(product.unitWeightKg)};
 });
 const fill=binFillState({hasStock:Boolean(contents),capacityVolumeMm3:storageCapacityVolume(location,warehouse),
  occupiedVolumeMm3:contents?(contents.capacityUnknown?null:contents.occupiedVolumeMm3):'0',reservedVolumeMm3:load?load.reservedVolumeMm3:'0',
  units,load});
 const [only]=products.values();
 return {...fill,baseUnit:products.size===1?only.baseUnit:null};
}

/** Capacity of a STORAGE location in mm³, or undefined when its size is not set up (phase 5A, empty locations too). */
export function storageCapacityVolume(location,warehouse) {
 if(location.locationType!=='STORAGE')return undefined;
 try{return locationVolume(location,warehouse).toFixed();}catch{return undefined;}
}
