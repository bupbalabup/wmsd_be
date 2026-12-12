import * as s from '../return-workflows/native.shared.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';
import { addProductQuantity } from '../../shared/utils/product-availability.js';
import { ERROR_CODES, scopeError } from '../../shared/utils/ApiError.js';
import { canAccessWarehouse, hasPermission } from '../../shared/utils/access.js';
import { loadCartonCodes } from '../../shared/utils/conversions.js';
import { findUnit } from '../../shared/utils/units.js';
import { dto } from '../../shared/utils/persistence.js';
import { freeQuantity, guardLocations, remainingReservation, restorableDispatchBalances } from '../../shared/utils/stock.js';
import { cartonFactor, cartonFree, lineQuantities, netIssuedByLine, remainingSalesQuantity, SIMPLE_COMMITTED_STATUSES } from '../sales-orders/sales-commitments.js';
import { authorizeSalesFulfillment } from '../sales-orders/sales-status.service.js';
import { issueLineHolds, createIssueLineHold, releaseIssueLineHolds } from './direct-sales-holds.js';
import { sellableBalances, sortByWarehouseLotAge } from '../../shared/utils/sellable-stock.js';
const { m, exact, same, command, checkVersion, saveVersion, requireWarehouseAccess, requirePermission, validationError, notFoundError, sum } = s;
const role = user => currentRole(user)?.code;
const replay = (id, user, session) => access(user, id, session);
const active = doc => !['CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED'].includes(doc.workflowStatus);
const simple = order => order.header.flow === 'SIMPLE';
const canIssue = order => simple(order) ? SIMPLE_COMMITTED_STATUSES.includes(order.workflowStatus) : active(order);

export function canCancel(user, issue) {
  return issue.workflowStatus === 'DRAFT' && canAccessWarehouse(user, issue.header.warehouseId) && hasPermission(user, 'goods_issue:update');
}
// Stock already held on a balance for this request (delivery plan reservations); an issue of the request may use it.
async function heldForOrder(balanceId, orderId, session) {
  const rows = await m.StockReservation.find({ balanceId, 'demandRef.documentId': orderId }).session(session).lean();
  return rows.reduce((total, row) => { const left = remainingReservation(row); return left.gt(0) ? total.plus(left) : total; }, exact('0'));
}

export async function access(user, id, session, write = false) {
  const issue = await m.SalesGoodsIssue.findById(id).session(session);
  if (!issue || issue.header.fulfillmentMode !== 'DIRECT') throw notFoundError();
  const order = await m.SalesOrder.findById(issue.header.salesOrderId).session(session);
  if (!order || (role(user) === 'SALES' && !same(order.createdBy, user._id))) throw notFoundError();
  if (write || (simple(order) && role(user) === 'SALES') || !['OWNER', 'ACCOUNTANT', 'SALES'].includes(role(user))) {
    requireWarehouseAccess(user, issue.header.warehouseId);
  }
  return { issue, order };
}

export async function returnedQuantity(itemId, session) {
  const receipts = await m.FailedDeliveryReceipt.find({ workflowStatus: 'POSTED', 'items.details.salesIssueLineId': itemId }).session(session);
  let total = exact('0');
  for (const receipt of receipts) for (const row of receipt.items.filter(i => same(i.details.salesIssueLineId, itemId))) total = total.plus(await s.effectivePosted(receipt, row._id, session));
  return total;
}
export const confirmedQuantity = (issue, itemId) => sum((issue.customerReceipts || []).filter(r => same(r.issueLineId, itemId)), 'quantityBase');

export async function updateOrderProgress(order, session) {
  const issues = await m.SalesGoodsIssue.find({ 'header.salesOrderId': order._id, workflowStatus: 'POSTED' }).session(session);
  const completed = order.items.every(item => {
    const received = issues.reduce((n, issue) => n.plus(issue.items.filter(i => same(i.salesOrderItemId, item._id)).reduce((v, row) => v.plus(confirmedQuantity(issue, row._id)), exact('0'))), exact('0'));
    return received.plus(sum((order.cancellations || []).filter(c => same(c.salesOrderLineId, item._id)), 'cancelledQtyBase')).eq(String(item.qtyBase));
  });
  order.workflowStatus = completed ? issues.length ? 'DELIVERED' : 'CANCELLED' : issues.length ? 'PARTIAL' : 'OPEN';
}

async function remainingOrder(order, item, session) {
  const issues = await m.SalesGoodsIssue.find({
    workflowStatus: { $ne: 'CANCELLED' },
    'items.salesOrderItemId': item._id,
  }).session(session);
  const used = await netIssuedByLine(issues, session);
  return remainingSalesQuantity(order, item, used.get(String(item._id)));
}

async function stockSource(user, balanceId, warehouseId, productId, lotId, session) {
  const ctx = await s.sourceContext(balanceId, session);
  requireWarehouseAccess(user, warehouseId);
  if (!same(ctx.location?.warehouseId, warehouseId) || !ctx.location.isActive || ctx.location.locationType !== 'STORAGE' || !ctx.location.isPickable
    || !same(ctx.product._id, productId) || (lotId && !same(ctx.batch._id, lotId)) || !ctx.product.isActive
    || ctx.batch.identificationStatus !== 'VERIFIED' || ctx.balance.ownerType !== 'STORE' || ctx.balance.qualityStatus !== 'GOOD') throw validationError('Nguồn tồn không đủ điều kiện xuất');
  return ctx;
}

async function draftIssue(order, warehouseId, actor, note, session) {
  const customerName = order.header?.customerName || order.header?.recipientName;
  const customerPhone = order.header?.customerPhone || order.header?.recipientPhone;
  return new m.SalesGoodsIssue({
    ...await nextDocumentFields(m.SalesGoodsIssue, 'GI', warehouseId, session),
    workflowStatus: 'DRAFT', version: 1, createdBy: actor._id, note,
    header: {
      warehouseId, fulfillmentMode: 'DIRECT', salesOrderId: order._id,
      ...(customerName && { customerName }),
      ...(customerPhone && { customerPhone }),
    },
    sources: [sourceLink(order)], items: [],
  });
}

async function appendIssueLine(issue, order, item, row, actor, key, session) {
  const isSimple = simple(order);
  const { balance, batch } = await stockSource(actor, row.sourceBalanceId, issue.header.warehouseId, item.productId, isSimple ? null : item.lotId, session);
  await s.assertWholeQuantity(item.productId, row.qtyBase, session);
  const quantity = exact(row.qtyBase);
  const free = await freeQuantity(balance, session);
  const usable = isSimple ? free : free.plus(await heldForOrder(balance._id, order._id, session))
    .minus(sum(issue.items.filter(i => same(i.sourceBalanceId, balance._id))));
  if (quantity.gt(usable)) throw validationError('Không đủ tồn tự do');
  issue.items.push(copyItem(item, row.qtyBase, {
    lineNo: issue.items.length + 1, lineKind: 'SALES_GOODS_ISSUE', details: {}, lotId: batch._id, sourceBalanceId: balance._id,
    enteredUnit: item.baseUnitSnapshot, baseUnitsPerUnit: '1', enteredQty: row.qtyBase, packagingSnapshot: balance.packagingPortions[0]?.packagingSnapshot,
    ...(!isSimple && {
      salePriceSnapshot: { saleUnit: item.enteredUnit, baseUnitsPerSaleUnit: item.baseUnitsPerUnit, unitSellingPrice: item.unitSellingPrice, salesOrderRevision: item.priceRevision },
    }),
    salesOrderItemId: item._id, sources: [sourceLink(order, item, row.qtyBase)],
  }));
  if (isSimple) await createIssueLineHold(issue, issue.items.at(-1), quantity, actor._id, key, session);
}

export function create(user, input) {
  return command(user, 'CREATE_DIRECT_ISSUE', 'goods_issue:create', input.salesOrderId, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho lập phiếu xuất từ yêu cầu mua hàng của khách');
    requireWarehouseAccess(actor, input.warehouseId);
    if (!await m.Warehouse.exists({ _id: input.warehouseId, isActive: true }).session(session)) throw validationError('Kho không hoạt động');
    const order = await m.SalesOrder.findById(input.salesOrderId).session(session);
    if (!order || !active(order)) throw validationError('Yêu cầu mua hàng của khách đã kết thúc');
    if (simple(order)) throw validationError('Sales tạo lệnh xuất kho trên đơn bán');
    checkVersion(order, input.expectedVersion);
    if (await m.WarehouseIssueRequest.exists({ 'header.salesOrderId': order._id, workflowStatus: { $nin: ['CANCELLED', 'CLOSED'] } }).session(session)) throw validationError('Đơn đang có yêu cầu xuất cũ; hoàn tất hoặc hủy yêu cầu trước');
    const issue = await draftIssue(order, input.warehouseId, actor, input.note, session);
    for (const row of input.lines) {
      const item = order.items.id(row.salesOrderLineId);
      if (!item) throw validationError('Dòng không thuộc yêu cầu mua hàng của khách');
      await s.lockSource(order, item, session);
      const planned = sum(issue.items.filter(i => same(i.salesOrderItemId, item._id)));
      if (exact(row.qtyBase).plus(planned).gt(await remainingOrder(order, item, session))) throw validationError('Vượt số lượng yêu cầu mua hàng của khách còn được xuất');
      await appendIssueLine(issue, order, item, row, actor, input.idempotencyKey, session);
    }
    await issue.save({ session });
    await saveVersion(order, order.version, session);
    return { document: issue };
  });
}

async function assertCartonQuantity(item, quantity, factor, session) {
  if (factor && !quantity.mod(factor).isZero()) {
    const unit = findUnit(item.enteredUnit);
    throw validationError(`Số ${unit?.name ?? item.enteredUnit} phải là số nguyên`);
  }
}

async function salesShelfSources(productIds, warehouseId, session, { includeHeld } = {}) {
  const activeProducts = await m.Product.distinct('_id', { _id: { $in: productIds }, isActive: true }).session(session);
  return sellableBalances({ productIds: activeProducts, warehouseIds: [warehouseId], includeHeld }, session);
}

function pickableQuantity(sources, factor) {
  return sources.reduce((total, row) => total.plus(cartonFree(row.free, factor)), exact(0));
}

/** Carton size a goods issue line records for this stock: the balance's snapshot, else the lot's. */
function sourceCartonSize({ balance, batch }) {
  return Number(balance.packagingPortions?.[0]?.packagingSnapshot?.baseUnitsPerPackage ?? batch.piecesPerCarton) || null;
}

/** Shelf stock per lot in picking order, so the client can count cartons with each lot's own carton size. */
function shelfLots(sources, factor) {
  const lots = new Map();
  for (const source of sources) {
    const { batch, free } = source;
    const quantity = cartonFree(free, factor);
    if (!quantity.gt(0)) continue;
    const lotId = String(batch._id);
    const lot = lots.get(lotId) ?? { lotId, lotCode: batch.manufacturerLot, piecesPerCarton: sourceCartonSize(source), quantity: exact(0) };
    lot.quantity = lot.quantity.plus(quantity);
    lots.set(lotId, lot);
  }
  return [...lots.values()].map(({ quantity, ...lot }) => ({ ...lot, qtyBase: quantity.toFixed() }));
}

async function salesIssueWarehouse(user, session) {
  const assigned = user?.warehouseIds ?? [];
  if (!assigned.length) return { error: scopeError('Bạn chưa được phân công kho xuất') };
  const active = await m.Warehouse.find({ _id: { $in: assigned }, isActive: true })
    .select('_id').limit(2).session(session).lean();
  if (active.length > 1) return { error: validationError('Bạn đang được phân công nhiều kho hoạt động. Cần đúng một kho để lập lệnh xuất.') };
  if (!active.length) return { error: validationError('Kho được phân công không còn hoạt động.') };
  return { warehouseId: active[0]._id };
}

export async function salesIssueAvailability(user, order, session) {
  const isCreator = same(user._id, order.createdBy);
  const creator = isCreator ? user : await m.User.findById(order.createdBy).select('warehouseIds').session(session);
  const { warehouseId, error } = await salesIssueWarehouse(creator, session);
  if (error && isCreator) return { warehouseError: error.message };
  const sources = warehouseId && canAccessWarehouse(user, warehouseId)
    ? await sortByWarehouseLotAge(await salesShelfSources(order.items.map(item => item.productId), warehouseId, session), session) : [];
  const groups = Map.groupBy(sources, row => row.productId);
  const cartonCodes = await loadCartonCodes(session);
  const byLine = read => new Map(order.items.map(item => [String(item._id),
    read(groups.get(String(item.productId)) ?? [], cartonFactor(item, cartonCodes))]));
  return { pickable: byLine(pickableQuantity), lots: byLine(shelfLots) };
}

export function createFromSalesOrder(user, id, input) {
  return command(user, 'CREATE_SALES_ORDER_GOODS_ISSUE', 'sales_order:update', id, input, async (issueId, actor, session) => {
    await authorizeSalesFulfillment(id, actor, session);
    await access(actor, issueId, session, true);
  }, async (session, actor) => {
    const order = await authorizeSalesFulfillment(id, actor, session);
    checkVersion(order, input.expectedVersion);
    if (!canIssue(order)) throw validationError('Chỉ lập lệnh xuất cho đơn đã xác nhận hoặc giao một phần');
    const { warehouseId, error } = await salesIssueWarehouse(actor, session);
    if (error) throw error;

    const quantities = await lineQuantities(order, session);
    const cartonCodes = await loadCartonCodes(session);
    const requested = [];
    for (const row of input.lines) {
      const item = order.items.id(row.salesOrderLineId);
      if (!item) throw validationError('Dòng không thuộc đơn bán');
      const quantity = exact(row.qtyBase);
      const factor = cartonFactor(item, cartonCodes);
      await s.lockSource(order, item, session);
      if (quantity.gt(quantities.get(String(item._id)).orderableQtyBase)) throw validationError('Vượt số lượng đơn bán còn được lập lệnh xuất');
      await assertCartonQuantity(item, quantity, factor, session);
      requested.push({ item, quantity, factor });
    }
    const sources = await sortByWarehouseLotAge(await salesShelfSources(requested.map(row => row.item.productId), warehouseId, session), session);
    const groups = Map.groupBy(sources, row => row.productId);
    const allocations = [];
    const shortages = [];
    for (const { item, quantity, factor } of requested) {
      const candidates = groups.get(String(item.productId)) ?? [];
      const pickable = pickableQuantity(candidates, factor);
      if (quantity.gt(pickable)) {
        shortages.push({ lineId: String(item._id), productId: String(item.productId), requestedQtyBase: quantity.toFixed(), pickableQtyBase: pickable.toFixed() });
        continue;
      }
      for (const { source, qty } of suggestLots(candidates, quantity, factor)) {
        source.free = source.free.minus(qty);
        allocations.push({ item, locationId: source.locationId, sourceBalanceId: source.balance._id, qtyBase: qty.toFixed() });
      }
    }
    if (shortages.length) throw new s.ApiError(409, 'Không đủ tồn tự do trên kệ để lập lệnh xuất', {
      code: ERROR_CODES.SALES_PICKABLE_SHORTAGE, details: { lines: shortages },
    });
    if (allocations.length > 100) throw validationError('Một phiếu xuất được tối đa 100 dòng sau khi chia theo ô');
    await guardLocations(allocations.map(row => row.locationId), session);
    const issue = await draftIssue(order, warehouseId, actor, input.note, session);
    for (const row of allocations) await appendIssueLine(issue, order, row.item, row, actor, input.idempotencyKey, session);
    await issue.save({ session });
    await saveVersion(order, input.expectedVersion, session);
    return { document: issue };
  });
}
export async function post(issue, order, actor, input, session) {
  const isSimple = simple(order);
  const orderLabel = isSimple ? 'đơn bán' : 'yêu cầu mua hàng của khách';
  if (issue.workflowStatus !== 'DRAFT' || !canIssue(order)) throw validationError(`Phiếu hoặc ${orderLabel} không còn cho phép xuất`);
  const quantities = isSimple ? await lineQuantities(order, session, { postingIssue: issue }) : null;
  const posting = s.beginStock(issue, actor, 'PGI', input);
  for (const item of issue.items) {
    const soItem = order.items.id(item.salesOrderItemId);
    if (!soItem) throw validationError(`Dòng ${orderLabel} không tồn tại`);
    await s.lockSource(order, soItem, session);
    const remaining = isSimple ? quantities.get(String(soItem._id)).orderableQtyBase : await remainingOrder(order, soItem, session);
    if (remaining.lt(0)) throw validationError(`Số lượng ${orderLabel} đã thay đổi`);
    await stockSource(actor, item.sourceBalanceId, issue.header.warehouseId, item.productId, item.lotId, session);
    if (isSimple) {
      const holds = await issueLineHolds(issue, item, session);
      for (const hold of holds) {
        hold.consumedQty = exact(hold.consumedQty).plus(remainingReservation(hold)).toFixed();
        hold.updatedBy = actor._id;
        await saveVersion(hold, hold.version, session);
      }
    }
    await s.takeStock(item.sourceBalanceId, String(item.qtyBase), item._id, posting, actor, session, {
      allowOpening: true,
      ...(!isSimple && { reservationDocumentId: order._id }),
    });
  }
  await posting.save({ session });
  issue.workflowStatus = 'POSTED'; issue.postedAt = new Date(); issue.occurredAt = issue.postedAt; issue.postedBy = actor._id; issue.stockTransactionId = posting._id;
  issue.header.issuedToName = isSimple ? order.header.customerName : input.recipientName;
  issue.header.issuedAt = issue.postedAt; issue.header.issuedBy = actor._id;
  if (isSimple) {
    issue.header.completedAt = issue.postedAt;
    issue.header.completedBy = actor._id;
    issue.customerReceipts = issue.items.map(item => ({
      issueLineId: item._id, quantityBase: item.qtyBase, recipientName: order.header.customerName,
      receivedAt: issue.postedAt, recordedAt: issue.postedAt, recordedBy: actor._id, evidenceIds: [],
    }));
  }
  order.workflowStatus = isSimple && [...quantities.values()].every(line => line.outstandingQtyBase.isZero()) ? 'COMPLETED' : 'PARTIAL';
  await saveVersion(order, order.version, session);
  return posting;
}
/** Quantity of an issue line handed over and not yet settled as received or brought back. */
async function openQuantity(issue, item, session) {
  return (await s.effectivePosted(issue, item._id, session)).minus(confirmedQuantity(issue, item._id)).minus(await returnedQuantity(item._id, session)).minus(await s.claimTotal(item._id, 'FD', session));
}
const assertOpen = issue => { if (issue.header.completedAt) throw validationError('Phiếu xuất đã hoàn tất, không sửa được'); };
const assertDeliveryFlow = order => { if (simple(order)) throw validationError('Phiếu của đơn SIMPLE hoàn tất khi xuất kho'); };

export async function updateDraft(issue, order, actor, input, session) {
  if (issue.workflowStatus !== 'DRAFT') throw validationError('Chỉ sửa phiếu nháp');
  requireWarehouseAccess(actor, issue.header.warehouseId);
  if (simple(order)) {
    await updateSimpleDraft(issue, order, actor, input, session);
  } else {
    for (const row of input.lines) {
      const item = issue.items.id(row.lineId);
      if (!item) throw validationError('Dòng không thuộc phiếu');
      const soItem = order.items.id(item.salesOrderItemId);
      if (!soItem) throw validationError('Dòng yêu cầu mua hàng của khách không tồn tại');
      await s.lockSource(order, soItem, session);
      await s.assertWholeQuantity(item.productId, row.qtyBase, session);
      const { balance } = await stockSource(actor, item.sourceBalanceId, issue.header.warehouseId, item.productId, item.lotId, session);
      if (exact(row.qtyBase).gt((await remainingOrder(order, soItem, session)).plus(String(item.qtyBase)))) throw validationError('Vượt số lượng yêu cầu mua hàng của khách còn được xuất');
      const others = sum(issue.items.filter(i => same(i.sourceBalanceId, item.sourceBalanceId) && !same(i._id, item._id)));
      if (exact(row.qtyBase).plus(others).gt((await freeQuantity(balance, session)).plus(await heldForOrder(balance._id, order._id, session)))) throw validationError('Không đủ tồn tự do');
      setIssueLineQuantity(item, order, soItem, row.qtyBase);
    }
  }
  if (input.note !== undefined) issue.note = input.note;
  issue.updatedBy = actor._id;
}

function setIssueLineQuantity(item, order, soItem, quantity) {
  item.qtyBase = quantity;
  item.enteredQty = quantity;
  item.sources = [sourceLink(order, soItem, quantity)];
}

async function updateSimpleDraft(issue, order, actor, input, session) {
  const quantities = await lineQuantities(order, session);
  const cartonCodes = await loadCartonCodes(session);
  const updates = new Map();
  const deltas = new Map();
  for (const row of input.lines) {
    const item = issue.items.id(row.lineId);
    if (!item) throw validationError('Dòng không thuộc phiếu');
    const soItem = order.items.id(item.salesOrderItemId);
    if (!soItem) throw validationError('Dòng đơn bán không tồn tại');
    const quantity = exact(row.qtyBase);
    await s.lockSource(order, soItem, session);
    await s.assertWholeQuantity(item.productId, row.qtyBase, session);
    await assertCartonQuantity(soItem, quantity, cartonFactor(soItem, cartonCodes), session);
    addProductQuantity(deltas, soItem._id, quantity.minus(String(item.qtyBase)));
    updates.set(row.lineId, row);
  }
  for (const [lineId, delta] of deltas) {
    if (delta.gt(quantities.get(lineId).orderableQtyBase)) throw validationError('Vượt số lượng đơn bán còn được lập lệnh xuất');
  }

  const groups = Map.groupBy(issue.items.map(item => {
    const row = updates.get(String(item._id));
    const source = row?.sourceBalanceId ?? item.sourceBalanceId;
    return { item, row, source, sameSource: same(source, item.sourceBalanceId), quantity: exact(row?.qtyBase ?? item.qtyBase) };
  }), entry => `${entry.item.salesOrderItemId}:${entry.source}`);
  const locations = [];
  const changes = [];
  for (const group of groups.values()) {
    if (!group.some(entry => entry.row)) continue;
    group.sort((a, b) => Number(b.sameSource) - Number(a.sameSource) || a.item.lineNo - b.item.lineNo);
    const [kept] = group;
    const ctx = await stockSource(actor, kept.source, issue.header.warehouseId, kept.item.productId, null, session);
    locations.push(ctx.location._id);
    const quantity = group.reduce((total, entry) => total.plus(entry.quantity), exact(0));
    const original = exact(kept.item.qtyBase);
    const retained = !kept.sameSource ? exact(0) : kept.quantity.lt(original) ? kept.quantity : original;
    for (const entry of group) {
      if (!entry.sameSource) {
        const old = await s.sourceContext(entry.item.sourceBalanceId, session);
        if (!old.location) throw validationError('Không xác định được ô nguồn cũ');
        locations.push(old.location._id);
      }
    }
    changes.push({ group, kept, ctx, retained, quantity });
  }

  await guardLocations(locations, session);
  for (const { group, kept, retained } of changes) {
    for (const entry of group) {
      const holds = await issueLineHolds(issue, entry.item, session);
      const released = exact(entry.item.qtyBase).minus(entry === kept ? retained : 0);
      await releaseIssueLineHolds(holds, released, entry.item.sourceBalanceId, actor._id, session);
    }
  }
  for (const { group, kept, ctx, retained, quantity } of changes) {
    const { item } = kept;
    const added = quantity.minus(retained);
    if (added.gt(0) && added.gt(await freeQuantity(ctx.balance, session))) throw validationError('Không đủ tồn tự do');
    if (!kept.sameSource) {
      item.sourceBalanceId = ctx.balance._id;
      item.lotId = ctx.batch._id;
      item.packagingSnapshot = ctx.balance.packagingPortions[0]?.packagingSnapshot;
    }
    setIssueLineQuantity(item, order, order.items.id(item.salesOrderItemId), quantity.toFixed());
    if (added.gt(0)) await createIssueLineHold(issue, item, added, actor._id, input.idempotencyKey, session);
    for (const removed of group.slice(1)) issue.items.pull(removed.item._id);
  }
}

/** After handover and before completion: record how much the customer really takes on each line. */
export function setDeliveredQuantities(user, id, input) {
  return command(user, 'SET_ISSUE_DELIVERED_QTY', 'goods_issue:update', id, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho cập nhật số lượng thực giao');
    const { issue, order } = await access(actor, id, session, true);
    assertDeliveryFlow(order);
    checkVersion(issue, input.expectedVersion);
    if (issue.workflowStatus !== 'POSTED') throw validationError('Phiếu chưa bàn giao cho tài xế');
    assertOpen(issue);
    for (const row of input.lines) {
      const item = issue.items.id(row.lineId); if (!item) throw validationError('Dòng không thuộc phiếu');
      await s.assertWholeQuantity(item.productId, row.qtyBase, session);
      if (exact(row.qtyBase).gt(await openQuantity(issue, item, session))) throw validationError('Số lượng thực giao vượt lượng đã bàn giao');
      item.deliveredQtyBase = row.qtyBase;
    }
    issue.updatedBy = actor._id;
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}

/**
 * Complete a handed-over direct issue (26/11/2026): the delivered quantity of each line is recorded as received by the
 * customer, what the customer did not take goes back as good stock to the line's source location, and the issue locks.
 */
export function complete(user, id, input) {
  return command(user, 'COMPLETE_DIRECT_ISSUE', 'goods_issue:post', id, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho hoàn tất phiếu xuất');
    const { issue, order } = await access(actor, id, session, true);
    assertDeliveryFlow(order);
    checkVersion(issue, input.expectedVersion);
    if (issue.workflowStatus !== 'POSTED') throw validationError('Phiếu chưa bàn giao cho tài xế');
    assertOpen(issue);
    const now = new Date();
    const back = [];
    for (const item of issue.items) {
      await s.lockSource(issue, item, session);
      const open = await openQuantity(issue, item, session);
      if (!open.gt(0)) continue;
      const wanted = item.deliveredQtyBase == null ? open : exact(String(item.deliveredQtyBase));
      const taken = wanted.gt(open) ? open : wanted;
      if (taken.gt(0)) {
        issue.customerReceipts ??= [];
        issue.customerReceipts.push({ issueLineId: item._id, quantityBase: taken.toFixed(), recipientName: input.recipientName || order.header?.customerName || 'Khách hàng', receivedAt: now, recordedBy: actor._id, recordedAt: now, evidenceIds: [] });
      }
      if (open.minus(taken).gt(0)) back.push({ item, qtyBase: open.minus(taken).toFixed() });
    }
    let posting;
    const resultRefs = [];
    if (back.length) {
      const dispatch = issue.stockTransactionId && await m.StockTransaction.findOne({ _id: issue.stockTransactionId, sourceId: issue._id }).session(session);
      const restorable = await restorableDispatchBalances(dispatch, session);
      const receipt = await s.envelope(m.FailedDeliveryReceipt, actor, { warehouseId: issue.header.warehouseId, goodsIssueId: issue._id, receivedAt: now, receivedBy: actor._id }, [], 'DRAFT', 'Khách không lấy hết, nhập lại khi hoàn tất phiếu xuất');
      posting = s.beginStock(receipt, actor, 'GR_FD', input);
      for (const { item, qtyBase } of back) {
        const ctx = await s.sourceContext(item.sourceBalanceId, session);
        if (!ctx.location) throw validationError('Không xác định được vị trí lấy hàng để nhập lại');
        receipt.items.push(copyItem(item, qtyBase, { lineNo: receipt.items.length + 1, lineKind: 'FAILED_DELIVERY_RECEIPT', details: { salesIssueLineId: item._id }, sources: [sourceLink(issue, item, qtyBase, 'UNDELIVERED_RETURN')],
          ...await s.returnDocumentUnits(item, session) }));
        const restoreBalanceId = restorable.has(String(item.sourceBalanceId)) ? item.sourceBalanceId : undefined;
        await s.postIn(receipt, receipt.items.at(-1), actor, session, posting, { locationId: ctx.location._id, qualityCode: 'GOOD' }, { restoreBalanceId });
      }
      await s.savePosted(receipt, posting, actor, session);
      resultRefs.push(s.ref(receipt));
    }
    issue.header.completedAt = now; issue.header.completedBy = actor._id; issue.updatedBy = actor._id;
    const document = await saveVersion(issue, input.expectedVersion, session);
    await updateOrderProgress(order, session);
    await saveVersion(order, order.version, session);
    return { document, versionBefore: input.expectedVersion, ...(posting && { stockTransactionId: posting._id }), resultRefs };
  });
}
export function confirmCustomerReceipt(user, id, input) {
  return command(user, 'CONFIRM_ISSUE_CUSTOMER_RECEIPT', 'delivery_confirmation:confirm', id, input, replay, async (session, actor) => {
    if (!['SALES', 'OWNER'].includes(role(actor))) throw new s.ApiError(403, 'Nhân viên bán hàng hoặc chủ cửa hàng xác nhận khách nhận hàng');
    const { issue, order } = await access(actor, id, session);
    assertDeliveryFlow(order);
    checkVersion(issue, input.expectedVersion);
    if (issue.workflowStatus !== 'POSTED') throw validationError('Phiếu chưa ghi xuất');
    assertOpen(issue);
    if (new Date(input.receivedAt) > new Date() || new Date(input.receivedAt) < issue.postedAt) throw validationError('Thời điểm nhận phải từ lúc xuất kho đến hiện tại');
    await s.evidence(issue, input.evidenceIds, session);
    for (const row of input.lines) {
      const item = issue.items.id(row.lineId); if (!item) throw validationError('Dòng không thuộc phiếu');
      await s.assertWholeQuantity(item.productId, row.qtyBase, session);
      await s.lockSource(issue, item, session);
      if (confirmedQuantity(issue, item._id).plus(row.qtyBase).plus(await returnedQuantity(item._id, session)).plus(await s.claimTotal(item._id, 'FD', session)).gt(await s.effectivePosted(issue, item._id, session))) throw validationError('Vượt lượng đã xuất chưa khách nhận');
      issue.customerReceipts ??= [];
      issue.customerReceipts.push({ issueLineId: item._id, quantityBase: row.qtyBase, recipientName: input.recipientName, receivedAt: input.receivedAt, recordedBy: actor._id, recordedAt: new Date(), evidenceIds: input.evidenceIds });
    }
    const document = await saveVersion(issue, input.expectedVersion, session);
    await updateOrderProgress(order, session);
    await saveVersion(order, order.version, session);
    return { document, versionBefore: input.expectedVersion };
  });
}
export function receiveUndelivered(user, id, input) {
  return command(user, 'RECEIVE_UNDELIVERED_ISSUE', 'failed_delivery:post', id, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho nhận lại hàng chưa giao');
    const { issue, order } = await access(actor, id, session, true);
    assertDeliveryFlow(order);
    checkVersion(issue, input.expectedVersion);
    if (issue.workflowStatus !== 'POSTED') throw validationError('Phiếu chưa ghi xuất');
    assertOpen(issue);
    await s.evidence(issue, input.evidenceIds, session);
    const receipt = await s.envelope(m.FailedDeliveryReceipt, actor, { warehouseId: issue.header.warehouseId, goodsIssueId: issue._id, receivedAt: new Date(), receivedBy: actor._id }, [], 'DRAFT', input.reason);
    const posting = s.beginStock(receipt, actor, 'GR_FD', input);
    for (const row of input.lines) {
      const item = issue.items.id(row.lineId); if (!item) throw validationError('Dòng không thuộc phiếu');
      await s.lockSource(issue, item, session);
      if (exact(row.qtyBase).plus(confirmedQuantity(issue, item._id)).plus(await returnedQuantity(item._id, session)).plus(await s.claimTotal(item._id, 'FD', session)).gt(await s.effectivePosted(issue, item._id, session))) throw validationError('Vượt lượng chưa khách nhận');
      await s.assertWholeQuantity(item.productId, row.qtyBase, session);
      receipt.items.push(copyItem(item, row.qtyBase, { lineNo: receipt.items.length + 1, lineKind: 'FAILED_DELIVERY_RECEIPT', details: { salesIssueLineId: item._id }, sources: [sourceLink(issue, item, row.qtyBase, 'UNDELIVERED_RETURN')],
        ...await s.returnDocumentUnits(item, session) }));
      await s.postIn(receipt, receipt.items.at(-1), actor, session, posting, row);
    }
    receipt.evidenceIds = input.evidenceIds;
    await s.savePosted(receipt, posting, actor, session);
    await saveVersion(order, order.version, session);
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion, stockTransactionId: posting._id, resultRefs: [s.ref(receipt)] };
  });
}

function suggestLots(sources, required, factor) {
  const candidates = sources.map(source => ({ source, free: cartonFree(source.free, factor) })).filter(row => row.free.gt(0));
  const lots = new Map();
  for (const { source, free } of candidates) addProductQuantity(lots, source.batch._id, free);
  const adequate = [...lots].find(([, quantity]) => quantity.gte(required))?.[0];
  const preferred = adequate ? candidates.filter(row => same(row.source.batch._id, adequate)) : candidates;
  const allocations = [];
  let left = required;
  for (const { source, free } of preferred) {
    if (!left.gt(0)) break;
    const qty = free.lt(left) ? free : left;
    allocations.push({ source, qty });
    left = left.minus(qty);
  }
  return allocations;
}

export async function draftSourceOptions(issue, order, reservations, session) {
  if (!await m.Warehouse.exists({ _id: issue.header.warehouseId, isActive: true }).session(session)) return new Map();
  const sources = await sortByWarehouseLotAge(await salesShelfSources(
    issue.items.map(item => item.productId), issue.header.warehouseId, session, { includeHeld: true },
  ), session);
  const groups = Map.groupBy(sources, source => source.productId);
  const cartonCodes = await loadCartonCodes(session);
  return new Map(issue.items.map(item => {
    const own = reservations.filter(row => same(row.executionRef?.itemId, item._id) && same(row.balanceId, item.sourceBalanceId))
      .reduce((total, row) => total.plus(remainingReservation(row)), exact(0));
    const soItem = order.items.id(item.salesOrderItemId);
    const factor = soItem && cartonFactor(soItem, cartonCodes);
    const options = (groups.get(String(item.productId)) ?? []).flatMap(source => {
      const free = same(item.sourceBalanceId, source.balance._id) ? source.free.plus(own) : source.free;
      const available = cartonFree(free, factor);
      if (!available.gt(0)) return [];
      return [{
        id: String(source.balance._id), locationId: String(source.locationId), locationCode: source.locationCode,
        lotId: String(source.batch._id), lotCode: source.batch.manufacturerLot, piecesPerCarton: sourceCartonSize(source), availableQtyBase: available.toFixed(),
        label: `${source.locationCode} · ${source.batch.manufacturerLot} · ${available.toFixed()}`,
      }];
    });
    options.sort((a, b) => Number(same(b.lotId, item.lotId)) - Number(same(a.lotId, item.lotId)));
    return [String(item._id), options];
  }));
}

export async function options(user, query) {
  requirePermission(user, 'goods_issue:create');
  return s.transaction(async session => {
    const warehouses = await m.Warehouse.find({ isActive: true, ...(role(user) !== 'OWNER' && { _id: { $in: user.warehouseIds || [] } }) }).select('code name').session(session);
    const orders = await m.SalesOrder.find({
      ...(query.salesOrderId && { _id: query.salesOrderId }),
      'header.flow': { $ne: 'SIMPLE' }, workflowStatus: { $nin: ['CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED'] },
      ...(role(user) === 'SALES' && { createdBy: user._id }),
    }).sort({ createdAt: -1 }).limit(100).session(session);
    const choices = [];
    const held = await m.StockReservation.find({ 'demandRef.documentId': { $in: orders.map(order => order._id) } }).session(session).lean();
    const lots = new Map((await m.ProductBatch.find({ _id: { $in: orders.flatMap(order => order.items.map(item => item.lotId)).filter(Boolean) } }).select('manufacturerLot').session(session).lean()).map(lot => [String(lot._id), lot.manufacturerLot]));
    const productIds = [...new Set(orders.flatMap(order => order.items.map(item => String(item.productId))))];
    const warehouseIds = warehouses.map(w => w._id).filter(id => !query.warehouseId || same(id, query.warehouseId));
    const sources = await sortByWarehouseLotAge(await sellableBalances({ productIds, warehouseIds, includeHeld: held.length > 0 }, session), session);
    for (const order of orders) {
      if (await m.WarehouseIssueRequest.exists({ 'header.salesOrderId': order._id, workflowStatus: { $nin: ['CANCELLED', 'CLOSED'] } }).session(session)) continue;
      const lines = [];
      for (const item of order.items) {
        const left = await remainingOrder(order, item, session);
        if (!left.gt(0)) continue;
        // Only scheduled sales use the order's own holds as a source.
        const heldByBalance = {};
        for (const row of held.filter(r => same(r.demandRef?.itemId, item._id))) {
          const qty = remainingReservation(row);
          if (qty.gt(0)) heldByBalance[String(row.balanceId)] = exact(heldByBalance[String(row.balanceId)] ?? '0').plus(qty).toFixed();
        }
        lines.push({ id: String(item._id), productId: String(item.productId), lotId: item.lotId && String(item.lotId), lotCode: item.lotId ? lots.get(String(item.lotId)) ?? null : null,
          name: item.productNameSnapshot, unit: item.baseUnitSnapshot, enteredUnit: item.enteredUnit, baseUnitsPerUnit: String(item.baseUnitsPerUnit),
          orderedQtyBase: String(item.qtyBase), remainingQtyBase: left.toFixed(), heldByBalance });
      }
      if (lines.length) choices.push({ id: String(order._id), documentNo: order.documentNo, version: order.version, customerName: order.header?.customerName ?? null, lines });
    }
    const legacyHeldBalances = new Set(held.filter(row => remainingReservation(row).gt(0)).map(row => String(row.balanceId)));
    const stockSources = sources.filter(row => row.free.gt(0) || legacyHeldBalances.has(String(row.balance._id)))
      .map(({ balance, batch, productId, warehouseId, locationCode, free }) => ({
        id: String(balance._id), productId, lotId: String(batch._id), warehouseId: String(warehouseId),
        label: `${locationCode} · ${batch.manufacturerLot} · ${free.toFixed()}`, availableQtyBase: free.toFixed(),
      }));
    return { warehouses: warehouses.map(dto), orders: choices, stockSources };
  });
}
