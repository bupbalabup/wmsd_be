import { StockHoldingPoint, InventoryBalance, ProductBatch, Product, Warehouse } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { productVolume, volumeCapacity, locationVolume } from '../../models/capacity.js';
/**
 * Contents and occupied volume per STORAGE location. 09/12/2026: a location may hold several products and lots.
 * The top-level lot fields still describe the first lot (stable order) for existing readers; `lots` lists every
 * lot, and occupiedVolumeMm3/heightMm add the volume of every balance with its own product.
 */
export async function rackContents(locations) {
 const ids=locations.filter(row=>row.locationType==='STORAGE').map(row=>row._id),contents=new Map();
 if(!ids.length)return contents;
 const points=await StockHoldingPoint.find({locationId:{$in:ids}}).select('locationId').lean();
 const balances=await InventoryBalance.find({holdingPointId:{$in:points.map(row=>row._id)},quantityBase:{$gt:0}}).sort({_id:1}).lean();
 const batches=await ProductBatch.find({_id:{$in:balances.map(row=>row.batchId)}}).lean();
 const warehouses=await Warehouse.find({_id:{$in:locations.map(row=>row.warehouseId)}}).lean();
 const products=await Product.find({_id:{$in:batches.map(row=>row.productId)}}).lean();
 const groups=new Map();
 for(const balance of balances){
  const point=points.find(row=>String(row._id)===String(balance.holdingPointId));
  const location=locations.find(row=>String(row._id)===String(point?.locationId));if(!location)continue;
  const key=String(location._id),group=groups.get(key)??{location,balances:[]};
  group.balances.push(balance);groups.set(key,group);
 }
 for(const [key,{location,balances:held}] of groups){
  const warehouse=warehouses.find(row=>String(row._id)===String(location.warehouseId));
  const lots=new Map();let occupied=exact(0),unknown=false;
  for(const balance of held){
   const batch=batches.find(row=>String(row._id)===String(balance.batchId));
   const product=products.find(row=>String(row._id)===String(batch?.productId));
   const id=String(balance.batchId),lot=lots.get(id)??{batchId:id,lot:batch?.manufacturerLot,productId:product?String(product._id):undefined,
    productName:product?.name,sku:product?.sku,baseUnit:product?.baseUnit,piecesPerCarton:String(batch?.piecesPerCarton??1),quantityBase:exact(0),balanceIds:[],batch,product};
   lot.quantityBase=lot.quantityBase.plus(String(balance.quantityBase));lot.balanceIds.push(String(balance._id));lots.set(id,lot);
   try{occupied=occupied.plus(productVolume(product).mul(String(balance.quantityBase)));}catch{unknown=true;}
  }
  const list=[...lots.values()],first=list[0],quantity=first.quantityBase;
  const row={balanceIds:held.map(balance=>String(balance._id)),batchId:first.batchId,lot:first.lot,
   quantityBase:quantity.toFixed(),piecesPerCarton:first.piecesPerCarton,baseUnit:first.baseUnit,
   cartons:quantity.div(first.batch?.piecesPerCarton??1).floor().toNumber(),productDimensions:first.product?{baseUnit:first.product.baseUnit,lengthMm:String(first.product.lengthMm),widthMm:String(first.product.widthMm),heightMm:String(first.product.heightMm)}:undefined,
   lengthMm:String(location.usableLengthMm),widthMm:String(location.usableWidthMm),heightMm:'0',
   mixed:list.length>1,batchIds:list.map(lot=>lot.batchId),productIds:[...new Set(list.map(lot=>lot.productId).filter(Boolean))],
   lots:list.map(({batch,product,quantityBase,...lot})=>({...lot,quantityBase:quantityBase.toFixed(),cartons:quantityBase.div(batch?.piecesPerCarton??1).floor().toNumber()}))};
  try {
   if(unknown)throw new Error('unknown volume');
   Object.assign(row,volumeCapacity(location,warehouse,first.product,occupied),{occupiedVolumeMm3:occupied.toFixed(),
    heightMm:occupied.div(location.usableLengthMm).div(location.usableWidthMm).toFixed()});
   if(row.mixed)row.capacityVolumeMm3=locationVolume(location,warehouse).toFixed();
  }
  catch {row.capacityUnknown=true;}
  contents.set(key,row);
 }
 return contents;
}
