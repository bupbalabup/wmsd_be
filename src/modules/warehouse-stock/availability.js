// Inventory availability (Phase 6A, 09/12/2026): read-only view of on-hand stock split into
// sales reservations, other commitments, blocked stock and available to sell, plus the sales
// orders holding stock. It reuses stockQuantities() and the sellableBalances() eligibility rules;
// it never writes and never adds a second reservation calculation.
import * as m from '../../models/runtime.js';
import { exact, ExactDecimal } from '../../models/model-utils.js';
import { isOwner, requirePermission, requireWarehouseAccess, hasPermission } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { remainingReservation, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { stockQuantities } from '../../shared/utils/stock-availability-read.js';
import { notFoundError } from '../../shared/utils/ApiError.js';

const ZERO = exact('0');
const text = value => value.toFixed();
const add = (a, b) => a.plus(b);
const min = (a, b) => (a.lt(b) ? a : b);
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byId = rows => new Map(rows.map(row => [String(row._id), row]));

/** Why a balance cannot be sold; null when it follows the sellableBalances() rules. */
export function blockReason({ balance, batch, product, location, warehouse, locked }) {
  if (balance.ownerType !== 'STORE') return 'CUSTODY';
  if (balance.qualityStatus !== 'GOOD') return `QUALITY_${balance.qualityStatus}`;
  if (batch.identificationStatus !== 'VERIFIED') return 'UNVERIFIED_LOT';
  if (!warehouse.isActive || !location.isActive || !product.isActive) return 'INACTIVE';
  if (locked) return 'STOCKTAKE_LOCK';
  if (location.locationType === 'STAGING') return 'AWAITING_PUTAWAY';
  if (location.locationType !== 'STORAGE') return `LOCATION_${location.locationType}`;
  if (!location.isPickable) return 'NOT_PICKABLE';
  return null;
}

/**
 * Splits one balance into disjoint parts that add up to its on-hand quantity.
 * Sellable stock: sales reservations, other commitments (other reservations and uncovered
 * picking tasks), defect holds as blocked, and the authoritative free quantity as available.
 * Unsellable stock: reservations still count as reserved, the rest is blocked.
 */
export function splitBalance(onHand, amounts, salesReserved, reason) {
  const sales = min(salesReserved, onHand);
  const otherReserved = ExactDecimal.max(0, amounts.reserved.minus(salesReserved));
  if (reason) {
    const other = min(otherReserved.plus(amounts.pending), onHand.minus(sales));
    return { onHand, salesReserved: sales, otherCommitted: other, blocked: onHand.minus(sales).minus(other), available: ZERO, overCommitted: ZERO };
  }
  const blocked = min(amounts.held, onHand.minus(sales));
  const other = min(otherReserved.plus(amounts.pending), onHand.minus(sales).minus(blocked));
  const available = ExactDecimal.max(0, amounts.free);
  // free = onHand - reserved - pending - held; a negative value means commitments exceed the stock.
  return { onHand, salesReserved: sales, otherCommitted: other, blocked, available, overCommitted: ExactDecimal.max(0, amounts.free.neg()) };
}

const emptyTotals = () => ({ onHand: ZERO, salesReserved: ZERO, otherCommitted: ZERO, blocked: ZERO, available: ZERO, overCommitted: ZERO });
const addTotals = (target, part) => { for (const key of Object.keys(target)) target[key] = add(target[key], part[key]); return target; };
const totalsDto = totals => ({
  onHandQtyBase: text(totals.onHand), salesReservedQtyBase: text(totals.salesReserved), otherCommittedQtyBase: text(totals.otherCommitted),
  blockedQtyBase: text(totals.blocked), availableQtyBase: text(totals.available), overCommittedQtyBase: text(totals.overCommitted),
});

async function scope(user, query, session) {
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  const warehouses = await m.Warehouse.find({
    ...(isOwner(user) ? {} : { _id: { $in: user.warehouseIds || [] } }), ...(query.warehouseId && { _id: query.warehouseId }),
  }).select('_id code name isActive').session(session).lean();
  const locations = await m.WarehouseLocation.find({
    warehouseId: { $in: warehouses.map(row => row._id) }, ...(query.locationId && { _id: query.locationId }), ...(query.type && { locationType: query.type }),
  }).select('_id warehouseId code name locationType isActive isPickable').session(session).lean();
  const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(row => row._id) } })
    .select('_id locationId').session(session).lean();
  return { warehouses: byId(warehouses), locations: byId(locations), points };
}

/** Loads scoped balances with their product, lot, location and quantity split. */
async function availabilityRows(user, query, { includeEmpty = false } = {}, session) {
  const ctx = await scope(user, query, session);
  if (!ctx.points.length) return { rows: [], balances: [] };
  const sales = currentRole(user)?.code === 'SALES';
  let productFilter = query.productId ? { _id: query.productId } : {};
  if (query.q) {
    const regex = new RegExp(escape(query.q), 'i');
    productFilter = { ...productFilter, $or: [{ sku: regex }, { name: regex }] };
  }
  const products = await m.Product.find({ ...productFilter, ...(sales && { isActive: true }) })
    .select('_id sku name baseUnit isActive').session(session).lean();
  const batches = await m.ProductBatch.find({
    productId: { $in: products.map(row => row._id) }, ...(query.batchId && { _id: query.batchId }), ...(sales && { identificationStatus: 'VERIFIED' }),
  }).select('_id productId manufacturerLot identificationStatus').session(session).lean();
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: ctx.points.map(row => row._id) }, batchId: { $in: batches.map(row => row._id) },
    ...(!includeEmpty && { quantityBase: { $gt: 0 } }),
    ...(query.quality && { qualityStatus: query.quality }), ...(query.ownerType && { ownerType: query.ownerType }),
    ...(sales && { ownerType: 'STORE', qualityStatus: 'GOOD' }),
  }).select('_id holdingPointId batchId quantityBase qualityStatus ownerType').session(session).lean();
  const positive = balances.filter(row => exact(row.quantityBase).gt(0));
  const quantities = await stockQuantities(positive, session);
  const salesReservations = positive.length ? await m.StockReservation.find({
    balanceId: { $in: positive.map(row => row._id) }, 'demandRef.documentType': 'sales_orders',
  }).select('balanceId reservedQty consumedQty releasedQty movedQty').session(session).lean() : [];
  const salesByBalance = new Map();
  for (const row of salesReservations) {
    const key = String(row.balanceId);
    salesByBalance.set(key, add(salesByBalance.get(key) ?? ZERO, ExactDecimal.max(0, remainingReservation(row))));
  }
  const pointById = byId(ctx.points), batchById = byId(batches), productById = byId(products);
  const locked = await stocktakeLockedLocations(ctx.points.map(row => row.locationId), session);
  const rows = positive.map(balance => {
    const location = ctx.locations.get(String(pointById.get(String(balance.holdingPointId)).locationId));
    const warehouse = ctx.warehouses.get(String(location.warehouseId));
    const batch = batchById.get(String(balance.batchId)), product = productById.get(String(batch.productId));
    const reason = blockReason({ balance, batch, product, location, warehouse, locked: locked.has(String(location._id)) });
    const split = splitBalance(exact(balance.quantityBase), quantities.get(String(balance._id)), salesByBalance.get(String(balance._id)) ?? ZERO, reason);
    return { balance, batch, product, location, warehouse, reason, split };
  });
  return { rows, balances };
}

const productDto = product => ({ productId: String(product._id), sku: product.sku, name: product.name, unit: product.baseUnit, isActive: product.isActive });

/** GET /inventory/availability — totals and one row per SKU (paged). */
export async function availabilitySummary(user, query) {
  requirePermission(user, 'inventory:read');
  const { rows } = await availabilityRows(user, query);
  // Base units differ between products, so totals are kept per unit and never added across units.
  const totals = new Map(), groups = new Map();
  for (const row of rows) {
    const unit = row.product.baseUnit ?? "";
    if (!totals.has(unit)) totals.set(unit, emptyTotals());
    addTotals(totals.get(unit), row.split);
    const key = String(row.product._id);
    if (!groups.has(key)) groups.set(key, { product: row.product, totals: emptyTotals(), lots: new Set(), warehouses: new Set(), byLocationType: new Map(), blockedByReason: new Map() });
    const group = groups.get(key);
    addTotals(group.totals, row.split);
    group.lots.add(String(row.batch._id));
    group.warehouses.add(String(row.warehouse._id));
    const type = row.location.locationType;
    group.byLocationType.set(type, add(group.byLocationType.get(type) ?? ZERO, row.split.onHand));
    if (row.split.blocked.gt(0)) {
      const reason = row.reason ?? 'DEFECT_HOLD';
      group.blockedByReason.set(reason, add(group.blockedByReason.get(reason) ?? ZERO, row.split.blocked));
    }
  }
  const items = [...groups.values()]
    .sort((a, b) => String(a.product.sku).localeCompare(String(b.product.sku)))
    .map(group => ({
      ...productDto(group.product), ...totalsDto(group.totals), lotCount: group.lots.size, warehouseCount: group.warehouses.size,
      onHandByLocationType: Object.fromEntries([...group.byLocationType].map(([type, qty]) => [type, text(qty)])),
      blockedByReason: Object.fromEntries([...group.blockedByReason].map(([reason, qty]) => [reason, text(qty)])),
    }));
  const start = (query.page - 1) * query.limit;
  return { summary: { byUnit: [...totals].map(([unit, sum]) => ({ unit, ...totalsDto(sum) })), skuCount: items.length }, items: items.slice(start, start + query.limit), total: items.length, page: query.page, limit: query.limit, capturedAt: new Date().toISOString() };
}

const reservationStatus = row => {
  const remaining = remainingReservation(row), reserved = exact(row.reservedQty);
  if (remaining.gt(0)) return remaining.lt(reserved) ? 'PARTIAL' : 'ACTIVE';
  for (const [field, status] of [['consumedQty', 'CONSUMED'], ['releasedQty', 'RELEASED'], ['movedQty', 'MOVED']]) if (exact(row[field]).eq(reserved)) return status;
  return 'CLOSED';
};

/** GET /inventory/availability/products/:productId — distribution by warehouse, location and lot, and the sales orders holding it. */
export async function productAvailability(user, productId, query) {
  requirePermission(user, 'inventory:read');
  const scoped = { ...query, productId };
  const { rows, balances } = await availabilityRows(user, scoped, { includeEmpty: true });
  const product = await m.Product.findById(productId).select('_id sku name baseUnit isActive').lean();
  if (!product || (currentRole(user)?.code === 'SALES' && !product.isActive)) throw notFoundError();
  const totals = rows.reduce((sum, row) => addTotals(sum, row.split), emptyTotals());
  const locations = rows
    .sort((a, b) => String(a.warehouse.code).localeCompare(String(b.warehouse.code)) || String(a.location.code).localeCompare(String(b.location.code)))
    .map(row => ({
      balanceId: String(row.balance._id), warehouseId: String(row.warehouse._id), warehouse: row.warehouse.name, warehouseCode: row.warehouse.code,
      locationId: String(row.location._id), location: row.location.code, locationType: row.location.locationType,
      batchId: String(row.batch._id), lot: row.batch.manufacturerLot, quality: row.balance.qualityStatus, ownerType: row.balance.ownerType,
      blockReason: row.reason ?? (row.split.blocked.gt(0) ? 'DEFECT_HOLD' : null), ...totalsDto(row.split),
    }));
  const reservations = await salesReservations(user, balances, rows, query.includeClosed === 'true');
  return { product: productDto(product), summary: totalsDto(totals), locations, reservations, capturedAt: new Date().toISOString() };
}

/** Sales reservations on the scoped balances of one product, grouped by sales order. */
async function salesReservations(user, balances, rows, includeClosed) {
  if (!balances.length) return { orders: [], total: { reservedQtyBase: '0', remainingQtyBase: '0' }, customerVisible: false };
  const reservations = await m.StockReservation.find({ balanceId: { $in: balances.map(row => row._id) }, 'demandRef.documentType': 'sales_orders' })
    .select('_id demandRef balanceId reservedQty consumedQty releasedQty movedQty createdAt').sort({ createdAt: 1, _id: 1 }).lean();
  const visible = includeClosed ? reservations : reservations.filter(row => remainingReservation(row).gt(0));
  const orders = await m.SalesOrder.find({ _id: { $in: [...new Set(visible.map(row => row.demandRef.documentId))] } })
    .select('_id documentNo workflowStatus header.customerId header.customerName header.neededOn').lean();
  const customerVisible = hasPermission(user, 'sales_order:read');
  const customerIds = orders.filter(order => !order.header?.customerName && order.header?.customerId).map(order => order.header.customerId);
  const customers = customerVisible && customerIds.length ? byId(await m.Customer.find({ _id: { $in: customerIds } }).select('_id code name').lean()) : new Map();
  const orderById = new Map(orders.map(order => [String(order._id), order]));
  const balanceRows = new Map(rows.map(row => [String(row.balance._id), row]));
  const balanceById = byId(balances);
  const lots = byId(await m.ProductBatch.find({ _id: { $in: balances.map(row => row.batchId) } }).select('_id manufacturerLot').lean());
  const groups = new Map();
  let reserved = ZERO, remaining = ZERO;
  for (const row of visible) {
    const orderId = String(row.demandRef.documentId), order = orderById.get(orderId);
    if (!groups.has(orderId)) {
      const customer = order?.header?.customerId ? customers.get(String(order.header.customerId)) : null;
      groups.set(orderId, {
        salesOrderId: orderId, documentNo: order?.documentNo ?? orderId, status: order?.workflowStatus ?? null, neededOn: order?.header?.neededOn ?? null,
        customerId: customerVisible && order?.header?.customerId ? String(order.header.customerId) : null,
        customerName: customerVisible ? (order?.header?.customerName ?? customer?.name ?? null) : null,
        reservedQtyBase: ZERO, remainingQtyBase: ZERO, lines: [],
      });
    }
    const group = groups.get(orderId), open = ExactDecimal.max(0, remainingReservation(row));
    const placed = balanceRows.get(String(row.balanceId)), balance = balanceById.get(String(row.balanceId));
    group.reservedQtyBase = add(group.reservedQtyBase, exact(row.reservedQty));
    group.remainingQtyBase = add(group.remainingQtyBase, open);
    reserved = add(reserved, exact(row.reservedQty)); remaining = add(remaining, open);
    group.lines.push({
      reservationId: String(row._id), salesOrderItemId: row.demandRef.itemId ? String(row.demandRef.itemId) : null,
      lot: lots.get(String(balance?.batchId))?.manufacturerLot ?? null, warehouse: placed?.warehouse.name ?? null, location: placed?.location.code ?? null,
      reservedQtyBase: String(row.reservedQty), consumedQtyBase: String(row.consumedQty), releasedQtyBase: String(row.releasedQty), movedQtyBase: String(row.movedQty),
      remainingQtyBase: text(open), status: reservationStatus(row), createdAt: row.createdAt, expiresAt: null,
    });
  }
  return {
    orders: [...groups.values()].map(group => ({ ...group, reservedQtyBase: text(group.reservedQtyBase), remainingQtyBase: text(group.remainingQtyBase) })),
    total: { reservedQtyBase: text(reserved), remainingQtyBase: text(remaining) }, customerVisible,
  };
}
