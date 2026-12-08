import { Warehouse, WarehouseLocation, StockHoldingPoint, InventoryBalance, ProductBatch, Product, WarehouseTransferRequest, TransferDispatch } from '../../models/runtime.js';
import { volumeCapacity } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { guardWarehouses, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { validationError } from '../../shared/utils/ApiError.js';

function slotCapacity(slot,warehouse,product){
  try{return exact(volumeCapacity(slot,warehouse,product).maxQuantityBase);}
  catch(error){throw validationError(error.message);}
}

// Plan against this transaction's snapshot. The receiver selects and rechecks the actual slots.
export async function checkDestinationSpace(warehouseId, lines, session) {
  await guardWarehouses([warehouseId], session);
  const warehouse = await Warehouse.findById(warehouseId).session(session).lean();
  const slots = await WarehouseLocation.find({ warehouseId, isActive: true, locationType: 'STORAGE',
    rackSetupPending: { $ne: true } }).session(session).lean();
  const ids = slots.map(slot => slot._id);
  const unavailable = await stocktakeLockedLocations(ids, session);
  const points = await StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: ids } }).session(session).lean();
  const occupied = await InventoryBalance.find({holdingPointId:{$in:points.map(point=>point._id)},quantityBase:{$gt:0}}).select('holdingPointId batchId quantityBase').session(session).lean();
  const allocated=new Map();
  for(const balance of occupied){
    const id=String(points.find(point=>String(point._id)===String(balance.holdingPointId)).locationId);
    const prior=allocated.get(id),lotId=String(balance.batchId);
    if(prior&&prior.lotId!==lotId){unavailable.add(id);continue;}
    allocated.set(id,{lotId,quantity:(prior?.quantity??exact(0)).plus(String(balance.quantityBase))});
  }

  // Debit space once for stock en route, then for the actual good stock waiting in receiving.
  const requests = await WarehouseTransferRequest.distinct('_id', {
    'header.destinationWarehouseId': warehouseId, workflowStatus: 'APPROVED'
  }).session(session);
  const transitLines = await TransferDispatch.distinct('items._id', {
    'header.requestId': { $in: requests }, workflowStatus: 'POSTED'
  }).session(session);
  const receivingIds = await WarehouseLocation.distinct('_id', { warehouseId, locationType: 'RECEIVING' }).session(session);
  const incomingPoints = await StockHoldingPoint.distinct('_id', { $or: [
    { type: 'IN_TRANSIT', dispatchLineId: { $in: transitLines } },
    { type: 'LOCATION', locationId: { $in: receivingIds } }
  ] }).session(session);
  const incoming = await InventoryBalance.find({ holdingPointId: { $in: incomingPoints }, quantityBase: { $gt: 0 },
    ownerType: 'STORE', qualityStatus: 'GOOD' }).select('quantityBase batchId').session(session).lean();
  const loads = [...incoming.map(balance => ({ lotId: balance.batchId, qtyBase: balance.quantityBase })), ...lines];
  const batches = await ProductBatch.find({ _id: { $in: loads.map(line => line.lotId) } }).session(session).lean();
  const products=await Product.find({_id:{$in:batches.map(row=>row.productId)}}).session(session).lean();
  const demands = loads.map(line => {
    const batch = batches.find(row => String(row._id) === String(line.lotId));
    const choices = slots.filter(slot => !unavailable.has(String(slot._id)) && (!allocated.has(String(slot._id)) || allocated.get(String(slot._id)).lotId===String(line.lotId)))
      .map(slot => ({ id: String(slot._id), capacity: slotCapacity(slot, warehouse, products.find(row=>String(row._id)===String(batch?.productId))) }))
      .filter(choice => choice.capacity.gt(0)).sort((a,b) => a.capacity.cmp(b.capacity) || a.id.localeCompare(b.id));
    return { line, choices };
  }).sort((a,b) => a.choices.length - b.choices.length || exact(b.line.qtyBase).cmp(String(a.line.qtyBase)));
  for (const {line, choices} of demands) {
    let remaining = exact(line.qtyBase);
    const free = choices.filter(choice => !unavailable.has(choice.id) && (!allocated.has(choice.id) || allocated.get(choice.id).lotId===String(line.lotId)))
      .map(choice=>({...choice,capacity:choice.capacity.minus(allocated.get(choice.id)?.quantity??0)})).filter(choice=>choice.capacity.gt(0));
    while (remaining.gt(0) && free.length) {
      const index = free.findIndex(choice => choice.capacity.gte(remaining));
      const [choice] = free.splice(index < 0 ? free.length - 1 : index, 1);
      const amount=remaining.lt(choice.capacity)?remaining:choice.capacity;
      allocated.set(choice.id,{lotId:String(line.lotId),quantity:(allocated.get(choice.id)?.quantity??exact(0)).plus(amount)});
      remaining = remaining.minus(amount);
    }
    if (remaining.gt(0)) throw validationError(
      `Kho đích ${warehouse?.code ?? ''}: chưa tìm được ô đủ dung lượng phù hợp cho ${remaining.toFixed()} ${line.baseUnitSnapshot ?? ''} của ${line.productNameSnapshot ?? line.lotId}. Kiểm tra kích thước sản phẩm, dung lượng vị trí hoặc giảm lượng xuất.`);
  }
}
