import * as s from '../return-workflows/native.shared.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';
import { dto } from '../../shared/utils/persistence.js';
import { freeQuantities, freeQuantity, remainingReservation, restorableDispatchBalances, stocktakeLockedLocations } from '../../shared/utils/stock.js';
const { m, exact, same, command, checkVersion, saveVersion, requireWarehouseAccess, requirePermission, validationError, notFoundError, sum } = s;
const role = user => currentRole(user)?.code;
const replay = (id, user, session) => access(user, id, session);
const active = doc => !['CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED'].includes(doc.workflowStatus);
const simple = order => order.header.flow === 'SIMPLE';
const simpleIssueStatuses = ['CONFIRMED', 'PARTIAL'];
const canIssue = order => simple(order) ? simpleIssueStatuses.includes(order.workflowStatus) : active(order);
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
  if (write || !['OWNER', 'ACCOUNTANT', 'SALES'].includes(role(user))) requireWarehouseAccess(user, issue.header.warehouseId);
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

async function remainingOrder(order, item, session, { exclude, postedOnly } = {}) {
  const issues = await m.SalesGoodsIssue.find({
    workflowStatus: postedOnly ? 'POSTED' : { $ne: 'CANCELLED' },
    'items.salesOrderItemId': item._id,
    ...(exclude && { _id: { $ne: exclude } }),
  }).session(session);
  let used = exact('0');
  for (const issue of issues) for (const row of issue.items.filter(i => same(i.salesOrderItemId, item._id))) {
    used = used.plus(issue.workflowStatus === 'POSTED' ? await s.effectivePosted(issue, row._id, session) : String(row.qtyBase));
    used = used.minus(await returnedQuantity(row._id, session));
  }
  return exact(item.qtyBase).minus(used).minus(sum((order.cancellations || []).filter(c => same(c.salesOrderLineId, item._id)), 'cancelledQtyBase'));
}

const simpleDemand = order => ({ 'demandRef.documentType': 'sales_orders', 'demandRef.documentId': order._id });

async function releaseExcessHolds(issue, order, actor, session) {
  for (const lineId of new Set(issue.items.map(row => String(row.salesOrderItemId)))) {
    const item = order.items.id(lineId);
    const issuedNow = sum(issue.items.filter(row => same(row.salesOrderItemId, lineId)));
    const left = (await remainingOrder(order, item, session, { postedOnly: true })).minus(issuedNow);
    const reservations = await m.StockReservation.find({ ...simpleDemand(order), 'demandRef.itemId': item._id })
      .sort({ createdAt: -1, _id: -1 }).session(session);
    let excess = reservations.reduce((total, row) => total.plus(remainingReservation(row)), exact('0')).minus(left);
    // An alternative pick can leave more stock held than the line still needs.
    for (const row of reservations) {
      if (!excess.gt(0)) break;
      const open = remainingReservation(row);
      if (!open.gt(0)) continue;
      const release = open.lt(excess) ? open : excess;
      row.releasedQty = exact(row.releasedQty).plus(release).toFixed();
      row.updatedBy = actor._id;
      await saveVersion(row, row.version, session);
      excess = excess.minus(release);
    }
  }
}

async function stockSource(user, balanceId, warehouseId, productId, lotId, session) {
  const ctx = await s.sourceContext(balanceId, session);
  requireWarehouseAccess(user, warehouseId);
  if (!same(ctx.location?.warehouseId, warehouseId) || ctx.location.locationType !== 'STORAGE' || !ctx.location.isPickable
    || !same(ctx.product._id, productId) || (lotId && !same(ctx.batch._id, lotId)) || !ctx.product.isActive
    || ctx.batch.identificationStatus !== 'VERIFIED' || ctx.balance.ownerType !== 'STORE' || ctx.balance.qualityStatus !== 'GOOD') throw validationError('Nguồn tồn không đủ điều kiện xuất');
  return ctx;
}
export function create(user, input) {
  return command(user, 'CREATE_DIRECT_ISSUE', 'goods_issue:create', input.salesOrderId, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho lập phiếu xuất từ yêu cầu mua hàng của khách');
    requireWarehouseAccess(actor, input.warehouseId);
    if (!await m.Warehouse.exists({ _id: input.warehouseId, isActive: true }).session(session)) throw validationError('Kho không hoạt động');
    const order = await m.SalesOrder.findById(input.salesOrderId).session(session);
    if (!order || !active(order)) throw validationError('Yêu cầu mua hàng của khách đã kết thúc');
    if (!canIssue(order)) throw validationError('Đơn bán phải được xác nhận trước khi xuất kho');
    checkVersion(order, input.expectedVersion);
    if (await m.WarehouseIssueRequest.exists({ 'header.salesOrderId': order._id, workflowStatus: { $nin: ['CANCELLED', 'CLOSED'] } }).session(session)) throw validationError('Đơn đang có yêu cầu xuất cũ; hoàn tất hoặc hủy yêu cầu trước');
    const issue = new m.SalesGoodsIssue({ ...await nextDocumentFields(m.SalesGoodsIssue, 'GI', input.warehouseId, session), workflowStatus: 'DRAFT', version: 1, createdBy: actor._id, note: input.note,
      header: { warehouseId: input.warehouseId, fulfillmentMode: 'DIRECT', salesOrderId: order._id, customerId: order.header.customerId }, sources: [sourceLink(order)], items: [] });
    for (const row of input.lines) {
      const item = order.items.id(row.salesOrderLineId);
      if (!item) throw validationError('Dòng không thuộc yêu cầu mua hàng của khách');
      await s.lockSource(order, item, session);
      const planned = sum(issue.items.filter(i => same(i.salesOrderItemId, item._id)));
      if (exact(row.qtyBase).plus(planned).gt(await remainingOrder(order, item, session))) throw validationError('Vượt số lượng yêu cầu mua hàng của khách còn được xuất');
      await s.assertWholeQuantity(item.productId, row.qtyBase, session);
      const ctx = await stockSource(actor, row.sourceBalanceId, input.warehouseId, item.productId, item.lotId, session);
      const usable = (await freeQuantity(ctx.balance, session)).plus(await heldForOrder(ctx.balance._id, order._id, session));
      if (exact(row.qtyBase).plus(sum(issue.items.filter(i => same(i.sourceBalanceId, row.sourceBalanceId)))).gt(usable)) throw validationError('Không đủ tồn tự do');
      issue.items.push(copyItem(item, row.qtyBase, { lineNo: issue.items.length + 1, lineKind: 'SALES_GOODS_ISSUE', details: {}, lotId: ctx.batch._id, sourceBalanceId: ctx.balance._id,
        enteredUnit: item.baseUnitSnapshot, baseUnitsPerUnit: '1', enteredQty: row.qtyBase, packagingSnapshot: ctx.balance.packagingPortions[0]?.packagingSnapshot,
        ...(simple(order) ? {} : {
          salePriceSnapshot: { saleUnit: item.enteredUnit, baseUnitsPerSaleUnit: item.baseUnitsPerUnit, unitSellingPrice: item.unitSellingPrice, salesOrderRevision: item.priceRevision },
        }),
        salesOrderItemId: item._id, sources: [sourceLink(order, item, row.qtyBase)] }));
    }
    await issue.save({ session });
    await saveVersion(order, order.version, session);
    return { document: issue };
  });
}
export async function post(issue, order, actor, input, session) {
  if (issue.workflowStatus !== 'DRAFT' || !canIssue(order)) throw validationError('Phiếu hoặc yêu cầu mua hàng của khách không còn cho phép xuất');
  const posting = s.beginStock(issue, actor, 'PGI', input);
  for (const item of issue.items) {
    const soItem = order.items.id(item.salesOrderItemId);
    if (!soItem) throw validationError('Dòng yêu cầu mua hàng của khách không tồn tại');
    await s.lockSource(order, soItem, session);
    if ((await remainingOrder(order, soItem, session)).lt(0)) throw validationError('Số lượng yêu cầu mua hàng của khách đã thay đổi');
    await stockSource(actor, item.sourceBalanceId, issue.header.warehouseId, item.productId, item.lotId, session);
    // Consumes the request's own holds on the balance first, so planned stock is not counted twice.
    await s.takeStock(item.sourceBalanceId, String(item.qtyBase), item._id, posting, actor, session, { allowOpening: true, reservationDocumentId: order._id });
  }
  if (simple(order)) await releaseExcessHolds(issue, order, actor, session);
  await posting.save({ session });
  issue.workflowStatus = 'POSTED'; issue.postedAt = new Date(); issue.postedBy = actor._id; issue.stockTransactionId = posting._id;
  issue.header.issuedToName = input.recipientName;
  issue.header.issuedAt = new Date(); issue.header.issuedBy = actor._id;
  order.workflowStatus = 'PARTIAL';
  await saveVersion(order, order.version, session);
  return posting;
}
/** Quantity of an issue line handed over and not yet settled as received or brought back. */
async function openQuantity(issue, item, session) {
  return (await s.effectivePosted(issue, item._id, session)).minus(confirmedQuantity(issue, item._id)).minus(await returnedQuantity(item._id, session)).minus(await s.claimTotal(item._id, 'FD', session));
}
const assertOpen = issue => { if (issue.header.completedAt) throw validationError('Phiếu xuất đã hoàn tất, không sửa được'); };

/** Draft direct issue: change line quantities within the request remainder and the usable stock of the source. */
export async function updateDraft(issue, order, actor, input, session) {
  if (issue.workflowStatus !== 'DRAFT') throw validationError('Chỉ sửa phiếu nháp');
  requireWarehouseAccess(actor, issue.header.warehouseId);
  const changedLines = new Set();
  for (const row of input.lines) {
    const item = issue.items.id(row.lineId); if (!item) throw validationError('Dòng không thuộc phiếu');
    const soItem = order.items.id(item.salesOrderItemId); if (!soItem) throw validationError('Dòng yêu cầu mua hàng của khách không tồn tại');
    await s.lockSource(order, soItem, session);
    await s.assertWholeQuantity(item.productId, row.qtyBase, session);
    const ctx = await stockSource(actor, item.sourceBalanceId, issue.header.warehouseId, item.productId, item.lotId, session);
    if (!simple(order)) {
      // Give this row's current quantity back before checking the change.
      if (exact(row.qtyBase).gt((await remainingOrder(order, soItem, session)).plus(String(item.qtyBase)))) throw validationError('Vượt số lượng yêu cầu mua hàng của khách còn được xuất');
    }
    changedLines.add(String(soItem._id));
    const others = sum(issue.items.filter(i => same(i.sourceBalanceId, item.sourceBalanceId) && !same(i._id, item._id)));
    if (exact(row.qtyBase).plus(others).gt((await freeQuantity(ctx.balance, session)).plus(await heldForOrder(ctx.balance._id, order._id, session)))) throw validationError('Không đủ tồn tự do');
    item.qtyBase = row.qtyBase; item.enteredQty = row.qtyBase;
    item.sources = [sourceLink(order, soItem, row.qtyBase)];
  }
  if (simple(order)) {
    for (const lineId of changedLines) {
      const planned = sum(issue.items.filter(row => same(row.salesOrderItemId, lineId)));
      if (planned.gt(await remainingOrder(order, order.items.id(lineId), session, { exclude: issue._id }))) {
        throw validationError('Vượt số lượng yêu cầu mua hàng của khách còn được xuất');
      }
    }
  }
  if (input.note !== undefined) issue.note = input.note;
  issue.updatedBy = actor._id;
}

/** After handover and before completion: record how much the customer really takes on each line. */
export function setDeliveredQuantities(user, id, input) {
  return command(user, 'SET_ISSUE_DELIVERED_QTY', 'goods_issue:update', id, input, replay, async (session, actor) => {
    if (role(actor) === 'SALES') throw new s.ApiError(403, 'Kho cập nhật số lượng thực giao');
    const { issue } = await access(actor, id, session, true);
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

export async function options(user, query) {
  requirePermission(user, 'goods_issue:create');
  return s.transaction(async session => {
    const warehouses = await m.Warehouse.find({ isActive: true, ...(role(user) !== 'OWNER' && { _id: { $in: user.warehouseIds || [] } }) }).select('code name').session(session);
    const orders = await m.SalesOrder.find({
      $or: [
        { 'header.flow': { $ne: 'SIMPLE' }, workflowStatus: { $nin: ['CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED'] } },
        { 'header.flow': 'SIMPLE', workflowStatus: { $in: simpleIssueStatuses } },
      ],
      ...(role(user) === 'SALES' && { createdBy: user._id }),
    }).sort({ createdAt: -1 }).limit(100).session(session);
    const choices = [];
    const held = await m.StockReservation.find({ 'demandRef.documentId': { $in: orders.map(order => order._id) } }).session(session).lean();
    const lots = new Map((await m.ProductBatch.find({ _id: { $in: orders.flatMap(order => order.items.map(item => item.lotId)).filter(Boolean) } }).select('manufacturerLot').session(session).lean()).map(lot => [String(lot._id), lot.manufacturerLot]));
    for (const order of orders) {
      if (await m.WarehouseIssueRequest.exists({ 'header.salesOrderId': order._id, workflowStatus: { $nin: ['CANCELLED', 'CLOSED'] } }).session(session)) continue;
      const lines = [];
      for (const item of order.items) {
        const left = await remainingOrder(order, item, session);
        if (!left.gt(0)) continue;
        // Stock held for this line per balance; the form adds it to the free stock of that balance.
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
    const locations = await m.WarehouseLocation.find({ warehouseId: { $in: warehouses.map(w => w._id) }, isActive: true, locationType: 'STORAGE', isPickable: true }).session(session);
    const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } }).session(session);
    const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map(p => p._id) }, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 } }).session(session);
    const batches = await m.ProductBatch.find({ _id: { $in: balances.map(b => b.batchId) }, identificationStatus: 'VERIFIED' }).session(session);
    const stockSources = [], frozen = await stocktakeLockedLocations(locations.map(l => l._id), session);
    // One batch of queries for every balance instead of several per balance (the per-balance loop took over a minute on Atlas).
    const free = await freeQuantities(balances, session);
    for (const balance of balances) {
      const batch = batches.find(b => same(b._id, balance.batchId)); if (!batch) continue;
      const point = points.find(p => same(p._id, balance.holdingPointId)), location = locations.find(l => same(l._id, point.locationId));
      if (frozen.has(String(location._id))) continue; // locked by a stocktake: nothing selectable
      const available = free.get(String(balance._id)) ?? exact('0');
      const heldHere = held.some(r => same(r.balanceId, balance._id) && remainingReservation(r).gt(0));
      if (!available.gt(0) && !heldHere) continue;
      stockSources.push({ id: String(balance._id), productId: String(batch.productId), lotId: String(batch._id), warehouseId: String(location.warehouseId), label: location.code + ' · ' + batch.manufacturerLot + ' · ' + available.toFixed(), availableQtyBase: available.toFixed() });
    }
    return { warehouses: warehouses.map(dto), orders: choices, stockSources };
  });
}
