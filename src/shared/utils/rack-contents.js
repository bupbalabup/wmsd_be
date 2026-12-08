import { StockHoldingPoint, InventoryBalance, ProductBatch, Product, Warehouse, Supplier, Customer } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { productVolume, volumeCapacity, locationVolume } from '../../models/capacity.js';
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
 const [suppliers,customers]=await Promise.all([
  Supplier.find({_id:{$in:ownerIds('SUPPLIER')}}).select('_id name').lean(),
  Customer.find({_id:{$in:ownerIds('CUSTOMER')}}).select('_id name').lean()]);
 const ownerName=balance=>balance.ownerType==='STORE'?null:
  [...suppliers,...customers].find(row=>String(row._id)===String(balance.ownerId))?.name??null;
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
    batchId:id,lot:batch?.manufacturerLot,qualityStatus:balance.qualityStatus,ownerType:balance.ownerType,ownerName:ownerName(balance),
    quantityBase:quantity.toFixed(),baseUnit:product?.baseUnit,piecesPerCarton:String(batch?.piecesPerCarton??1),
    cartons:quantity.div(batch?.piecesPerCarton??1).floor().toNumber()});
   try{occupied=occupied.plus(productVolume(product).mul(quantity));}catch{unknown=true;}
  }
  const list=[...lots.values()],first=list[0],quantity=first.quantityBase;
  const row={balanceIds:held.map(balance=>String(balance._id)),batchId:first.batchId,lot:first.lot,
   quantityBase:quantity.toFixed(),piecesPerCarton:first.piecesPerCarton,baseUnit:first.baseUnit,
   cartons:quantity.div(first.batch?.piecesPerCarton??1).floor().toNumber(),productDimensions:first.product?{baseUnit:first.product.baseUnit,lengthMm:String(first.product.lengthMm),widthMm:String(first.product.widthMm),heightMm:String(first.product.heightMm)}:undefined,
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

/** Capacity of a STORAGE location in mm³, or undefined when its size is not set up (phase 5A, empty locations too). */
export function storageCapacityVolume(location,warehouse) {
 if(location.locationType!=='STORAGE')return undefined;
 try{return locationVolume(location,warehouse).toFixed();}catch{return undefined;}
}
