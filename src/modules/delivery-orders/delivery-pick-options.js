import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { same } from '../../shared/utils/document-command.js';
import { transaction } from '../../shared/utils/persistence.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { validationError, notFoundError } from '../../shared/utils/ApiError.js';
import { freeQuantity, remainingReservation } from '../../shared/utils/stock.js';
import { syncAllocationChain } from '../sales-orders/reservation-tree.js';

// Before a delivery order exists, show the warehouse every location it can take each line from:
// the locations already held for this delivery (the FIFO suggestion), locations with free stock,
// and locations whose stock other documents hold (view only).
export async function getPickOptions(user, scheduleId, deliveryId) {
  requirePermission(user, 'delivery_order:create');
  return transaction(async session => {
    const schedule = await m.DeliverySchedule.findById(scheduleId).session(session);
    if (!schedule) throw notFoundError();
    const delivery = schedule.deliveries.id(deliveryId);
    if (!delivery) throw notFoundError();
    requireWarehouseAccess(user, delivery.warehouseId);
    if (delivery.status !== 'PLANNED') throw validationError('Chỉ chọn vị trí lấy hàng khi lần giao chưa có DO');
    const order = await m.SalesOrder.findById(schedule.salesOrderId).select('documentNo items.productNameSnapshot').session(session).lean();
    const frozen = await m.StocktakeLocationLock.find({ status: 'LOCKED' }).session(session).distinct('locationId');
    const locations = await m.WarehouseLocation.find({ warehouseId: delivery.warehouseId, _id: { $nin: frozen }, isActive: true, locationType: 'STORAGE', isPickable: true }).session(session).lean();
    const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } }).session(session).lean();
    const lots = new Map((await m.ProductBatch.find({ _id: { $in: delivery.lines.map(l => l.lotId) } }).select('manufacturerLot').session(session).lean()).map(l => [String(l._id), l.manufacturerLot]));
    const lines = [];
    for (const line of delivery.lines) {
      const current = [];
      for (const allocation of line.allocations) current.push(...(await syncAllocationChain(allocation.toObject ? allocation.toObject() : allocation, session)).allocations);
      const ownReservationIds = new Set(current.map(a => String(a.reservationId)));
      const heldHere = new Map();
      for (const a of current) heldHere.set(String(a.balanceId), (heldHere.get(String(a.balanceId)) ?? exact('0')).plus(exact(a.qtyBase)));
      const balances = await m.InventoryBalance.find({
        holdingPointId: { $in: points.map(p => p._id) }, batchId: line.lotId, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 },
      }).session(session).lean();
      const receipts = balances.length ? await m.StockTransaction.aggregate([
        { $unwind: '$movements' }, { $match: { 'movements.toBalanceId': { $in: balances.map(b => b._id) } } },
        { $group: { _id: '$movements.toBalanceId', firstReceivedAt: { $min: '$occurredAt' } } },
      ]).session(session) : [];
      const reservations = balances.length ? await m.StockReservation.find({ balanceId: { $in: balances.map(b => b._id) } }).session(session).lean() : [];
      const soIds = new Set(reservations.filter(r => r.demandRef?.documentType === 'sales_orders' && r.demandRef.documentId).map(r => String(r.demandRef.documentId)));
      const soNo = new Map((soIds.size ? await m.SalesOrder.find({ _id: { $in: [...soIds] } }).select('documentNo').session(session).lean() : []).map(o => [String(o._id), o.documentNo]));
      const sorted = balances.map(balance => {
        const point = points.find(p => same(p._id, balance.holdingPointId));
        return { balance, location: locations.find(l => same(l._id, point?.locationId)), firstReceivedAt: receipts.find(r => same(r._id, balance._id))?.firstReceivedAt ?? null };
      }).filter(x => x.location).sort((a, b) => (a.firstReceivedAt ? +new Date(a.firstReceivedAt) : Infinity) - (b.firstReceivedAt ? +new Date(b.firstReceivedAt) : Infinity) || String(a.balance._id).localeCompare(String(b.balance._id)));
      const selectable = [];
      const held = [];
      for (const { balance, location, firstReceivedAt } of sorted) {
        const own = reservations.filter(r => same(r.balanceId, balance._id) && ownReservationIds.has(String(r._id))).reduce((sum, r) => sum.plus(remainingReservation(r)), exact('0'));
        const free = (await freeQuantity(balance, session)).plus(own);
        const base = { balanceId: String(balance._id), locationId: String(location._id), locationCode: location.code, locationName: location.name };
        if (free.gt(0)) selectable.push({ ...base, availableQtyBase: free.toFixed(), currentQtyBase: (heldHere.get(String(balance._id)) ?? exact('0')).toFixed(), firstReceivedAt: firstReceivedAt ? new Date(firstReceivedAt).toISOString() : null });
        const others = reservations.filter(r => same(r.balanceId, balance._id) && !ownReservationIds.has(String(r._id))).map(r => ({ r, open: remainingReservation(r) })).filter(x => x.open.gt(0));
        if (others.length) {
          const grouped = new Map();
          for (const { r, open } of others) {
            const id = r.demandRef?.documentId ? String(r.demandRef.documentId) : '';
            const key = `${r.demandRef?.documentType ?? 'OTHER'}:${id}`;
            const prev = grouped.get(key) ?? { documentType: r.demandRef?.documentType ?? 'OTHER', soDocumentNo: r.demandRef?.documentType === 'sales_orders' ? (soNo.get(id) ?? id) : null, qtyBase: exact('0') };
            prev.qtyBase = prev.qtyBase.plus(open);
            grouped.set(key, prev);
          }
          held.push({ ...base, heldQtyBase: others.reduce((sum, x) => sum.plus(x.open), exact('0')).toFixed(), orders: [...grouped.values()].map(o => ({ ...o, qtyBase: o.qtyBase.toFixed() })) });
        }
      }
      const currentLocations = new Map((await m.WarehouseLocation.find({ _id: { $in: current.map(a => a.locationId) } }).select('code name').session(session).lean()).map(l => [String(l._id), l]));
      lines.push({
        soLineId: String(line.soLineId), productName: order?.items?.find(i => same(i._id, line.soLineId))?.productNameSnapshot ?? null,
        lotId: String(line.lotId), lotCode: lots.get(String(line.lotId)) ?? null, qtyBase: String(line.qtyBase),
        current: current.map(a => ({ balanceId: String(a.balanceId), locationId: String(a.locationId), locationCode: currentLocations.get(String(a.locationId))?.code ?? null, qtyBase: String(a.qtyBase) })),
        selectable, held,
      });
    }
    return { scheduleId: String(schedule._id), deliveryId: String(delivery._id), warehouseId: String(delivery.warehouseId), plannedOn: delivery.plannedOn, orderNo: order?.documentNo ?? String(schedule.salesOrderId), lines };
  });
}
