import { Warehouse, WarehouseLocation, StockHoldingPoint, InventoryBalance, ProductBatch, WarehouseTransferRequest, TransferDispatch } from '../../models/runtime.js';
import { availableHeight, estimateCartonCapacity } from '../../models/capacity.js';
import { exact } from '../../models/model-utils.js';
import { guardWarehouses, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { validationError } from '../../shared/utils/ApiError.js';

function slotCapacity(slot, warehouse, batch, balance) {
  const zero = exact(0);
  if (!slot.usableLengthMm || !slot.usableWidthMm || !warehouse?.clearHeightMm ||
      !batch?.cartonLengthMm || !batch.cartonWidthMm || !batch.cartonHeightMm || !batch.piecesPerCarton) return zero;
  if (availableHeight(slot, warehouse).lte(0)) return zero;
  const grid = estimateCartonCapacity(slot, warehouse, batch);
  if (!grid.fits) return zero;
  const byGrid = exact(grid.cartonsInEmptyBinByGrid).mul(batch.piecesPerCarton);
  if (!slot.rack) return byGrid;
  const size = batch.stacking ?? balance?.measuredLoad;
  if (!size) return zero;
  const length = exact(slot.usableLengthMm), width = exact(slot.usableWidthMm);
  const fits = (length.gte(String(size.lengthMm)) && width.gte(String(size.widthMm))) ||
    (length.gte(String(size.widthMm)) && width.gte(String(size.lengthMm)));
  if (!fits) return zero;
  const height = availableHeight(slot, warehouse);
  if (!batch.stacking) return height.gte(String(size.heightMm)) ? exact(balance.quantityBase) : zero;
  const layers = height.minus(String(size.baseHeightMm)).div(String(size.layerHeightMm)).floor();
  if (layers.lte(0)) return zero;
  const stackLimit = (layers.gt(size.maxLayers) ? exact(size.maxLayers) : layers)
    .mul(size.cartonsPerLayer).mul(batch.piecesPerCarton);
  return stackLimit.lt(byGrid) ? stackLimit : byGrid;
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
  const occupied = await InventoryBalance.distinct('holdingPointId', {
    holdingPointId: { $in: points.map(point => point._id) }, quantityBase: { $gt: 0 }
  }).session(session);
  const occupiedIds = new Set(occupied.map(String));
  for (const point of points) if (occupiedIds.has(String(point._id))) unavailable.add(String(point.locationId));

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
    ownerType: 'STORE', qualityStatus: 'GOOD' }).select('quantityBase batchId measuredLoad').session(session).lean();
  const loads = [...incoming.map(balance => ({ lotId: balance.batchId, qtyBase: balance.quantityBase, balance })), ...lines];
  const batches = await ProductBatch.find({ _id: { $in: loads.map(line => line.lotId) } }).session(session).lean();
  const sources = await InventoryBalance.find({ _id: { $in: lines.map(line => line.details.sourceBalanceId) } })
    .select('measuredLoad quantityBase').session(session).lean();
  const demands = loads.map(line => {
    const batch = batches.find(row => String(row._id) === String(line.lotId));
    const balance = line.balance ?? sources.find(row => String(row._id) === String(line.details.sourceBalanceId));
    const choices = slots.filter(slot => !unavailable.has(String(slot._id)))
      .map(slot => ({ id: String(slot._id), capacity: slotCapacity(slot, warehouse, batch, balance) }))
      .filter(choice => choice.capacity.gt(0)).sort((a,b) => a.capacity.cmp(b.capacity) || a.id.localeCompare(b.id));
    return { line, choices };
  }).sort((a,b) => a.choices.length - b.choices.length || exact(b.line.qtyBase).cmp(String(a.line.qtyBase)));
  for (const {line, choices} of demands) {
    let remaining = exact(line.qtyBase);
    const free = choices.filter(choice => !unavailable.has(choice.id));
    while (remaining.gt(0) && free.length) {
      const index = free.findIndex(choice => choice.capacity.gte(remaining));
      const [choice] = free.splice(index < 0 ? free.length - 1 : index, 1);
      unavailable.add(choice.id);
      remaining = remaining.minus(choice.capacity);
    }
    if (remaining.gt(0)) throw validationError(
      `Kho đích ${warehouse?.code ?? ''}: chưa tìm được ô trống phù hợp cho ${remaining.toFixed()} ${line.baseUnitSnapshot ?? ''} của ${line.productNameSnapshot ?? line.lotId}. Kiểm tra vị trí, quy cách xếp hoặc giảm lượng xuất.`);
  }
}
