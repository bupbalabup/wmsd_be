import { StockHoldingPoint, InventoryBalance, ProductBatch, Product, Warehouse } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { productVolume, volumeCapacity } from '../../models/capacity.js';
export async function rackContents(locations) {
 const ids=locations.filter(row=>row.locationType==='STORAGE').map(row=>row._id),contents=new Map();
 if(!ids.length)return contents;
 const points=await StockHoldingPoint.find({locationId:{$in:ids}}).select('locationId').lean();
 const balances=await InventoryBalance.find({holdingPointId:{$in:points.map(row=>row._id)},quantityBase:{$gt:0}}).lean();
 const batches=await ProductBatch.find({_id:{$in:balances.map(row=>row.batchId)}}).lean();
 const warehouses=await Warehouse.find({_id:{$in:locations.map(row=>row.warehouseId)}}).lean();
 const products=await Product.find({_id:{$in:batches.map(row=>row.productId)}}).lean();
 for(const balance of balances){
  const point=points.find(row=>String(row._id)===String(balance.holdingPointId));
  const location=locations.find(row=>String(row._id)===String(point?.locationId));if(!location)continue;
  const key=String(location._id),batch=batches.find(row=>String(row._id)===String(balance.batchId));
  const product=products.find(row=>String(row._id)===String(batch?.productId)),previous=contents.get(key);
  const quantity=exact(balance.quantityBase).plus(previous?.quantityBase??0);
  const row={balanceIds:[...(previous?.balanceIds??[]),String(balance._id)],batchId:String(batch?._id),lot:batch?.manufacturerLot,
   quantityBase:quantity.toFixed(),piecesPerCarton:String(batch?.piecesPerCarton??1),baseUnit:product?.baseUnit,
   cartons:quantity.div(batch?.piecesPerCarton??1).floor().toNumber(),productDimensions:product?{baseUnit:product.baseUnit,lengthMm:String(product.lengthMm),widthMm:String(product.widthMm),heightMm:String(product.heightMm)}:undefined,
   lengthMm:String(location.usableLengthMm),widthMm:String(location.usableWidthMm),heightMm:'0'};
  try {const occupied=productVolume(product).mul(quantity);Object.assign(row,volumeCapacity(location,warehouses.find(row=>String(row._id)===String(location.warehouseId)),product,occupied),{occupiedVolumeMm3:occupied.toFixed(),heightMm:occupied.div(location.usableLengthMm).div(location.usableWidthMm).toFixed()});}
  catch {row.capacityUnknown=true;}
  contents.set(key,row);
 }
 return contents;
}
