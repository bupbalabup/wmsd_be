import { Warehouse, WarehouseLocation, StockHoldingPoint, InventoryBalance, ProductBatch, Product, WarehouseTransferRequest, TransferDispatch,
  InternalTransferRequirement, TransferOrder, PurchaseReceipt, StockTransaction } from '../../models/runtime.js';
import { allocateBins, binRoom, locationVolume, productVolume } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { guardWarehouses, INBOUND_LOCATION_TYPES, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { activeDestinationReservations, locationLoads } from '../../shared/utils/location-space.js';
import { validationError } from '../../shared/utils/ApiError.js';
import { putawayProgress, taskPostings } from './putaway-progress.js';

const checked=(work)=>{try{return work();}catch(error){throw validationError(error.message);}};

/**
 * Free volume and contents of the eligible STORAGE locations of one warehouse (active, rack set up, not
 * stocktake-locked). 09/12/2026: a location may hold several products and lots; every positive balance
 * at it uses volume. Locations whose size is unknown are reported, not given unlimited room.
 * Phase 5D/5E (09/12/2026): room other putaway tasks reserved is not free (excludeTaskId keeps a task's own);
 * Weight (staged rollout, user decision 09/12/2026): in a warehouse with weightEnforcement ENFORCED, freeLoadKg is the
 * weight room of the location (0 when the limit or a product weight is missing). In MONITOR mode weight does not limit
 * the room (freeLoadKg undefined); `load` still reports the status so screens can warn.
 */
export async function storageBins(warehouseId, session, { strict = true, excludeTaskId } = {}) {
  const warehouse = await Warehouse.findById(warehouseId).session(session).lean();
  const slots = await WarehouseLocation.find({ warehouseId, isActive: true, locationType: 'STORAGE',
    rackSetupPending: { $ne: true } }).session(session).lean();
  const locked = await stocktakeLockedLocations(slots.map(slot => slot._id), session);
  const open = slots.filter(slot => !locked.has(String(slot._id)));
  const points = await StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: open.map(slot => slot._id) } }).session(session).lean();
  const held = await InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) }, quantityBase: { $gt: 0 } })
    .select('holdingPointId batchId quantityBase').session(session).lean();
  const batches = await ProductBatch.find({ _id: { $in: held.map(row => row.batchId) } }).select('productId').session(session).lean();
  const products = await Product.find({ _id: { $in: batches.map(row => row.productId) } }).session(session).lean();
  const loads = await locationLoads(open.map(slot => slot._id), session, { excludeTaskId });
  const enforced = warehouse?.weightEnforcement === 'ENFORCED';
  const bins = [], unknown = [];
  for (const slot of open) {
    let free;
    try { free = locationVolume(slot, warehouse); }
    catch (error) { if (strict) throw validationError(error.message); unknown.push(slot); continue; }
    const pointIds = new Set(points.filter(point => String(point.locationId) === String(slot._id)).map(point => String(point._id)));
    const productIds = new Set(), batchIds = new Set();
    let measurable = true;
    for (const balance of held.filter(row => pointIds.has(String(row.holdingPointId)))) {
      const batch = batches.find(row => String(row._id) === String(balance.batchId));
      const product = products.find(row => String(row._id) === String(batch?.productId));
      // Stock whose product has no dimensions leaves the free room unknown: the bin is not offered.
      try { free = free.minus(productVolume(product).mul(String(balance.quantityBase))); } catch { measurable = false; }
      batchIds.add(String(balance.batchId)); if (product) productIds.add(String(product._id));
    }
    const load = loads.get(String(slot._id));
    if (!measurable || load?.reservedVolumeMm3 == null) { unknown.push(slot); continue; }
    free = free.minus(load.reservedVolumeMm3);
    const freeLoadKg = enforced ? exact(load.remainingKg ?? 0) : undefined;
    bins.push({ id: String(slot._id), code: slot.code, rackCode: slot.rack?.code, level: slot.rack?.level, bay: slot.rack?.bay,
      freeVolume: free, freeLoadKg, load, productIds, batchIds, location: slot });
  }
  return { warehouse, bins, unknown, locked: slots.filter(slot => locked.has(String(slot._id))), enforced };
}

async function stagedPurchases(warehouseId, storageIds, session) {
  const stagingIds = await WarehouseLocation.distinct('_id', { warehouseId, locationType: 'STAGING' }).session(session);
  if (!stagingIds.length) return [];
  const staging = new Set(stagingIds.map(String));
  const requirements = await InternalTransferRequirement.find({
    'header.warehouseId': warehouseId, 'header.taskKind': 'PUTAWAY', workflowStatus: 'OPEN',
  }).select('header.sourceDocumentId').session(session).lean();
  const requirementByReceipt = new Map(requirements.map(row => [String(row.header.sourceDocumentId), row._id]));
  const receipts = await PurchaseReceipt.find({
    _id: { $in: requirements.map(row => row.header.sourceDocumentId) },
    workflowStatus: 'POSTED', 'items.destinationLocationId': { $in: stagingIds },
  }).select('items stockTransactionId documentKind').session(session).lean();
  if (!receipts.length) return [];
  const reservedByLine = new Map();
  for (const row of await activeDestinationReservations(storageIds, session)) {
    const key = `${row.taskId}/${row.receiptLineId}`;
    reservedByLine.set(key, (reservedByLine.get(key) ?? exact(0)).plus(row.openQty));
  }
  const remainingByBalance = new Map();
  const reservedByBalance = new Map();
  for (const receipt of receipts) {
    const requirementId = requirementByReceipt.get(String(receipt._id));
    const task = await TransferOrder.findOne({ 'header.requirementId': requirementId, workflowStatus: { $in: ['OPEN', 'PARTIAL'] } })
      .select('items._id items.sources').session(session).lean();
    if (!task) continue;
    const posting = await StockTransaction.findById(receipt.stockTransactionId).select('movements.sourceLineId movements.toBalanceId').session(session).lean();
    const progress = putawayProgress(task, receipt, await taskPostings(task._id, session));
    for (const [index, item] of receipt.items.entries()) {
      if (!staging.has(String(item.destinationLocationId))) continue;
      const balanceId = posting?.movements.find(move => String(move.sourceLineId) === String(item._id))?.toBalanceId;
      if (!balanceId) continue;
      const id = String(balanceId);
      remainingByBalance.set(id, (remainingByBalance.get(id) ?? exact(0)).plus(progress[index].remainingQtyBase));
      const reserved = reservedByLine.get(`${task._id}/${item._id}`) ?? exact(0);
      reservedByBalance.set(id, (reservedByBalance.get(id) ?? exact(0)).plus(reserved));
    }
  }
  if (!remainingByBalance.size) return [];
  const balances = await InventoryBalance.find({
    _id: { $in: [...remainingByBalance.keys()] }, quantityBase: { $gt: 0 }, ownerType: 'STORE', qualityStatus: 'GOOD',
  }).select('batchId quantityBase').session(session).lean();
  return balances.flatMap(balance => {
    const id = String(balance._id);
    const remaining = remainingByBalance.get(id);
    const stock = exact(String(balance.quantityBase));
    const qtyBase = (remaining.lt(stock) ? remaining : stock).minus(reservedByBalance.get(id));
    return qtyBase.gt(0) ? [{ lotId: balance.batchId, qtyBase: qtyBase.toFixed() }] : [];
  });
}

// Plan against this transaction's snapshot. The receiver selects and rechecks the actual slots.
export async function checkDestinationSpace(warehouseId, lines, session) {
  await guardWarehouses([warehouseId], session);
  const { warehouse, bins } = await storageBins(warehouseId, session);
  // Same choices as before 09/12/2026: ties between bins of equal room go by location id.
  const plain = bins.map(({ id, freeVolume, freeLoadKg }) => ({ id, freeVolume, freeLoadKg }));

  // Include incoming purchases waiting in staging without counting stock staged for dispatch.
  const requests = await WarehouseTransferRequest.distinct('_id', {
    'header.destinationWarehouseId': warehouseId, workflowStatus: 'APPROVED'
  }).session(session);
  const transitLines = await TransferDispatch.distinct('items._id', {
    'header.requestId': { $in: requests }, workflowStatus: 'POSTED'
  }).session(session);
  // 09/12/2026 (user decision): good stock is received into staging only, so staged stock counts as waiting for putaway.
  // That also counts picked outbound stock there, which only makes the check stricter.
  const receivingIds = await WarehouseLocation.distinct('_id', { warehouseId, locationType: { $in: INBOUND_LOCATION_TYPES } }).session(session);
  const incomingPoints = await StockHoldingPoint.distinct('_id', { $or: [
    { type: 'IN_TRANSIT', dispatchLineId: { $in: transitLines } },
    { type: 'LOCATION', locationId: { $in: receivingIds } }
  ] }).session(session);
  const incoming = await InventoryBalance.find({ holdingPointId: { $in: incomingPoints }, quantityBase: { $gt: 0 },
    ownerType: 'STORE', qualityStatus: 'GOOD' }).select('quantityBase batchId').session(session).lean();
  const staged = await stagedPurchases(warehouseId, plain.map(bin => bin.id), session);
  const loads = [...incoming.map(balance => ({ lotId: balance.batchId, qtyBase: balance.quantityBase })), ...staged, ...lines];
  const batches = await ProductBatch.find({ _id: { $in: loads.map(line => line.lotId) } }).session(session).lean();
  const products=await Product.find({_id:{$in:batches.map(row=>row.productId)}}).session(session).lean();
  const demands = loads.map((line, index) => {
    const batch = batches.find(row => String(row._id) === String(line.lotId));
    const product = products.find(row=>String(row._id)===String(batch?.productId));
    const unitVolume = checked(() => productVolume(product)), unitWeightKg = product?.unitWeightKg == null ? undefined : String(product.unitWeightKg);
    const choices = plain.filter(bin => binRoom(bin, unitVolume, unitWeightKg).gt(0)).length;
    return { key: index, line, choices, unitVolume, unitWeightKg, qtyBase: exact(String(line.qtyBase)) };
  }).sort((a,b) => a.choices - b.choices || b.qtyBase.cmp(a.qtyBase));
  const plan = allocateBins(plain, demands);
  for (const result of plan) {
    if (!exact(result.unplacedQtyBase).gt(0)) continue;
    const { line } = demands.find(demand => demand.key === result.key);
    throw validationError(
      `Kho đích ${warehouse?.code ?? ''}: chưa tìm được ô đủ dung lượng hoặc tải trọng phù hợp cho ${result.unplacedQtyBase} ${line.baseUnitSnapshot ?? ''} của ${line.productNameSnapshot ?? line.lotId}. Kiểm tra kích thước sản phẩm, dung lượng vị trí hoặc giảm lượng xuất.`);
  }
}
