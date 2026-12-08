import { exact } from './model-utils.js';
export function availableHeight(location, warehouse) { return exact(location.rack?.heightMm ?? warehouse?.clearHeightMm ?? 0); }
export function rackGeometry(location) { return ['volume-v1',location._id,location.usableLengthMm,location.usableWidthMm,location.rack?.heightMm].join('/'); }
export function productVolume(product) {
  const dims=[product?.lengthMm,product?.widthMm,product?.heightMm].map(n=>exact(n??0));
  if(dims.some(n=>!n.isFinite()||n.lte(0))) throw new Error('Sản phẩm thiếu chiều dài, chiều rộng hoặc độ dày để tính sức chứa');
  return dims.reduce((v,n)=>v.mul(n),exact(1));
}
export function locationVolume(location,warehouse) {
  const dims=[exact(location.usableLengthMm??0),exact(location.usableWidthMm??0),availableHeight(location,warehouse)];
  if(dims.some(n=>!n.isFinite()||n.lte(0))) throw new Error('Ô '+location.code+': thiếu kích thước để tính sức chứa');
  return dims.reduce((v,n)=>v.mul(n),exact(1));
}
export function volumeCapacity(location,warehouse,product,occupied='0') {
  const capacity=locationVolume(location,warehouse),unit=productVolume(product),remaining=capacity.minus(String(occupied));
  return {capacityVolumeMm3:capacity.toFixed(),unitVolumeMm3:unit.toFixed(),maxQuantityBase:capacity.div(unit).floor().toFixed(0),remainingQuantityBase:(remaining.gt(0)?remaining.div(unit).floor():exact(0)).toFixed(0)};
}
export function assertBatchPackaging(batch, packaging) {
  const pairs = [
    ["piecesPerCarton", "baseUnitsPerPackage"],
    ["cartonLengthMm", "outerLengthMm"],
    ["cartonWidthMm", "outerWidthMm"],
    ["cartonHeightMm", "outerHeightMm"],
  ];
  for (const [a, b] of pairs)
    if (
      batch[a] == null ||
      packaging?.[b] == null ||
      !exact(batch[a]).eq(String(packaging[b]))
    ) {
      throw new Error(
        "Carton packaging differs from fixed batch specification",
      );
    }
}


// Validate post-operation quantities inside the stock transaction, with one lot per storage cell.
export function checkBinCapacity(data,destinations=new Set(),onCapacityWarning) {
 const used=new Map(),groups=new Map();
 const find=(name,id)=>data[name]?.find(row=>String(row._id)===String(id));
 for(const balance of data.inventory_balances) {
  const quantity=exact(balance.quantityBase);
  if(!quantity.isFinite()||quantity.lt(0)) throw new Error('Số lượng tồn không hợp lệ');
  if(quantity.isZero()) continue;
  const packaged=(balance.packagingPortions??[]).reduce((sum,row)=>sum.plus(String(row.quantityBase)),exact(0));
  if(!packaged.eq(quantity))throw new Error('Packaging quantity differs from physical balance');
  const point=find('stock_holding_points',balance.holdingPointId);
  if(!point) throw new Error('Missing holding point');
  if(point.type!=='LOCATION') continue;
  const location=find('warehouse_locations',point.locationId);
  if(!location) throw new Error('Missing location');
  const batch=find('product_batches',balance.batchId),product=batch&&find('products',batch.productId),warehouse=find('warehouses',location.warehouseId);
  const key=String(location._id),previous=groups.get(key);
  if(location.locationType==='STORAGE'&&previous&&String(previous.balance.batchId)!==String(balance.batchId)) throw new Error('Ô '+location.code+' đã chứa lô khác');
  used.set(key,(used.get(key)??exact(0)).plus(productVolume(product).mul(quantity)));
  const group=previous??{location,warehouse,product,balance,balances:[],quantity:exact(0)};
  group.balances.push(balance);group.quantity=group.quantity.plus(quantity);groups.set(key,group);
 }
 for(const [key,group] of groups) {
  const {location,warehouse,product,balance,balances,quantity}=group;
  const capacity=volumeCapacity(location,warehouse,product,used.get(key));
  if(used.get(key).lte(capacity.capacityVolumeMm3)) continue;
  if(!destinations.has(key)&&balances.every(row=>row.fitAcceptedFor===rackGeometry(location))) continue;
  const warning={location,balance,balances,...capacity,quantityBase:quantity.toFixed(),occupiedVolumeMm3:used.get(key).toFixed(),excessVolumeMm3:used.get(key).minus(capacity.capacityVolumeMm3).toFixed(),
   message:'Ô '+location.code+': vượt dung lượng vị trí; tối đa theo thể tích '+capacity.maxQuantityBase+' '+product.baseUnit+', dự kiến '+quantity.toFixed()+' '+product.baseUnit+'.'};
  if(onCapacityWarning&&destinations.has(key)) onCapacityWarning(warning); else throw new Error(warning.message);
 }
 return used;
}
