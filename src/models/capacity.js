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
/**
 * 09/12/2026: necessary dimension check for one base unit against a location, separate from volume.
 * Any axis-aligned orientation is allowed (sorted edges compared), so `fits=true` never claims the load
 * can be arranged physically; `fits=false` means one unit is larger than the location in some direction.
 * Returns null when a dimension is missing (volume rules report that case).
 */
export function fitsDimensions(product,location,warehouse) {
  const unit=[product?.lengthMm,product?.widthMm,product?.heightMm].map(n=>exact(n??0));
  const bin=[exact(location?.usableLengthMm??0),exact(location?.usableWidthMm??0),availableHeight(location??{},warehouse)];
  if([...unit,...bin].some(n=>!n.isFinite()||n.lte(0))) return null;
  const a=[...unit].sort((x,y)=>x.cmp(y)),b=[...bin].sort((x,y)=>x.cmp(y));
  return a.every((edge,index)=>edge.lte(b[index]));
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

const formatM3=volume=>exact(volume).div(1e9).toDecimalPlaces(3).toFixed();

// Validate post-operation quantities inside the stock transaction. 09/12/2026: a STORAGE location may hold
// several products and lots; occupied volume adds every positive balance (any product, lot, quality, owner).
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
  const key=String(location._id);
  used.set(key,(used.get(key)??exact(0)).plus(productVolume(product).mul(quantity)));
  const group=groups.get(key)??{location,warehouse,balance,balances:[],products:new Map(),batchIds:new Set()};
  const entry=group.products.get(String(product._id))??{product,quantity:exact(0)};
  entry.quantity=entry.quantity.plus(quantity);group.products.set(String(product._id),entry);
  group.batchIds.add(String(balance.batchId));group.balances.push(balance);groups.set(key,group);
 }
 for(const [key,group] of groups) {
  const {location,warehouse,balance,balances,products,batchIds}=group;
  const capacityVolume=locationVolume(location,warehouse),occupied=used.get(key);
  if(occupied.lte(capacityVolume)) continue;
  if(!destinations.has(key)&&balances.every(row=>row.fitAcceptedFor===rackGeometry(location))) continue;
  const excess=occupied.minus(capacityVolume).toFixed();
  let warning;
  if(products.size===1) {
   // One product (one or more lots): the quantity-based fields and message keep their earlier meaning.
   const [{product,quantity}]=[...products.values()];
   warning={location,balance,balances,...volumeCapacity(location,warehouse,product,occupied),quantityBase:quantity.toFixed(),occupiedVolumeMm3:occupied.toFixed(),excessVolumeMm3:excess,
    message:'Ô '+location.code+': vượt dung lượng vị trí; tối đa theo thể tích '+volumeCapacity(location,warehouse,product).maxQuantityBase+' '+product.baseUnit+', dự kiến '+quantity.toFixed()+' '+product.baseUnit+'.'};
  } else {
   // Several products: a single-product maximum would be misleading, so only volumes are reported.
   warning={location,balance,balances,capacityVolumeMm3:capacityVolume.toFixed(),unitVolumeMm3:null,maxQuantityBase:null,remainingQuantityBase:'0',quantityBase:null,productCount:products.size,
    occupiedVolumeMm3:occupied.toFixed(),excessVolumeMm3:excess,
    message:'Ô '+location.code+': vượt dung lượng vị trí; '+products.size+' mã hàng dự kiến chiếm '+formatM3(occupied)+' m³, sức chứa '+formatM3(capacityVolume)+' m³.'};
  }
  if(batchIds.size>1) warning.batchIds=[...batchIds].sort();
  if(onCapacityWarning&&destinations.has(key)) onCapacityWarning(warning); else throw new Error(warning.message);
 }
 return used;
}

const binOrder=(a,b)=>String(a.rackCode??'').localeCompare(String(b.rackCode??''))||(a.level??0)-(b.level??0)||(a.bay??0)-(b.bay??0)||
  String(a.code??'').localeCompare(String(b.code??''))||String(a.id).localeCompare(String(b.id));

/**
 * 09/12/2026: putaway priority of a bin for one demand (lower first).
 * 1 same product and lot, 2 same product other lot, 3 other products only, 4 empty.
 */
export function putawayPriority(bin,demand) {
  if(bin.batchIds?.has(String(demand.batchId))) return 1;
  if(bin.productIds?.has(String(demand.productId))) return 2;
  return bin.batchIds?.size||bin.productIds?.size ? 3 : 4;
}

/**
 * Pure best-fit allocation by volume (extracted 09/12/2026 from the BF04 destination check, same choices).
 * bins:    [{id, freeVolume, code?, rackCode?, level?, bay?, productIds?:Set, batchIds?:Set}]
 * demands: [{key, productId?, batchId?, qtyBase, unitVolume, eligible?:(bin)=>boolean}] in the order to serve.
 * options.priority(bin, demand) -> number: lower groups are always used before higher ones.
 * Inside a group the smallest bin that takes the whole remainder wins; otherwise the largest bin is filled
 * and the rest continues. Inputs are not mutated. Nothing is persisted.
 */
export function allocateBins(bins,demands,{priority=()=>0}={}) {
  const state=bins.map(bin=>({...bin,freeVolume:exact(String(bin.freeVolume)),productIds:new Set(bin.productIds??[]),batchIds:new Set(bin.batchIds??[])}));
  return demands.map(demand=>{
    const unit=exact(String(demand.unitVolume));
    let remaining=exact(String(demand.qtyBase));
    const parts=[];
    if(!unit.isFinite()||unit.lte(0)) return {key:demand.key,parts,unplacedQtyBase:remaining.toFixed()};
    while(remaining.gt(0)) {
      const open=state.map(bin=>({bin,capacity:bin.freeVolume.gt(0)?bin.freeVolume.div(unit).floor():exact(0)}))
        .filter(row=>row.capacity.gt(0)&&(!demand.eligible||demand.eligible(row.bin)));
      if(!open.length) break;
      const top=Math.min(...open.map(row=>priority(row.bin,demand)));
      const group=open.filter(row=>priority(row.bin,demand)===top).sort((a,b)=>a.capacity.cmp(b.capacity)||binOrder(a.bin,b.bin));
      const chosen=group.find(row=>row.capacity.gte(remaining))??group[group.length-1];
      const amount=remaining.lt(chosen.capacity)?remaining:chosen.capacity;
      chosen.bin.freeVolume=chosen.bin.freeVolume.minus(amount.mul(unit));
      if(demand.productId!=null) chosen.bin.productIds.add(String(demand.productId));
      if(demand.batchId!=null) chosen.bin.batchIds.add(String(demand.batchId));
      parts.push({binId:chosen.bin.id,qtyBase:amount.toFixed(),priority:top});
      remaining=remaining.minus(amount);
    }
    return {key:demand.key,parts,unplacedQtyBase:remaining.toFixed()};
  });
}
