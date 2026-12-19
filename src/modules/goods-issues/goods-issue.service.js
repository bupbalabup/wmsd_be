import * as direct from './direct-sales.service.js';
import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { command, checkVersion, saveVersion, same, hash } from '../../shared/utils/document-command.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';
import { dto, transaction } from '../../shared/utils/persistence.js';
import { requirePermission, requireWarehouseAccess, hasPermission, isOwner } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { validationError, notFoundError, forbiddenError } from '../../shared/utils/ApiError.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { guardLocations, sourceContext, beginStock, remainingReservation } from '../../shared/utils/stock.js';
import { takeStock } from '../return-workflows/native.shared.js';
import { authorizeCustomerRequestRead } from '../customer-requests/customer-request.access.js';
import { redactPrices } from '../../shared/utils/redact-prices.js';
import { effectiveQuantities } from '../../shared/utils/stock-ledger-read.js';
import { findSupplierIssue, presentSupplierIssue, supplierIssueQueries } from './supplier-issue.read.js';
import { findUnit } from '../../shared/utils/units.js';

const active = doc => !['CANCELLED', 'CLOSED', 'COMPLETED', 'DELIVERED'].includes(doc.workflowStatus);
const ref = (doc, item) => ({ documentType: doc.constructor.collection.name, documentId: doc._id, itemId: item._id });
const manual = issue => !!issue.header.referenceNo;
const sales = actor => currentRole(actor)?.code === 'SALES';
async function deliverySource(actor, id, session, write = false) {
  const delivery = await m.DeliveryOrder.findById(id).session(session);
  if (!delivery) throw notFoundError();
  if (write || !['OWNER', 'ACCOUNTANT', 'SALES'].includes(currentRole(actor)?.code)) requireWarehouseAccess(actor, delivery.header.warehouseId);
  const request = await m.WarehouseIssueRequest.findById(delivery.header.issueRequestId).session(session);
  if (!request) throw notFoundError();
  const order = await authorizeCustomerRequestRead(actor, request.header.customerRequestId, session);
  if (write && (!active(delivery) || !active(request) || !active(order))) throw validationError('Chứng từ nguồn đã kết thúc');
  return { delivery, request, order };
}
export async function issueSource(actor, id, session, write = false) {
  const issue = await m.SalesGoodsIssue.findById(id).session(session);
  if (!issue) throw notFoundError();
  if (issue.header.fulfillmentMode === 'DIRECT') return direct.access(actor, id, session, write);
  if (manual(issue)) {
    if (sales(actor)) {
      if (!same(issue.createdBy, actor._id) || issue.header.issueKind !== 'SALE') throw notFoundError();
      requireWarehouseAccess(actor, issue.header.warehouseId);
    } else if (write || !['OWNER', 'ACCOUNTANT'].includes(currentRole(actor)?.code)) requireWarehouseAccess(actor, issue.header.warehouseId);
    return { issue };
  }
  let deliveryId = issue.header.deliveryOrderId;
  if (!deliveryId) {
    const deliveries = await m.DeliveryOrder.find({ 'items._id': { $in: issue.items.map(i => i.details?.outboundDeliveryLineId).filter(Boolean) } }).session(session).distinct('_id');
    if (deliveries.length !== 1) throw notFoundError('Không xác định được lệnh giao nguồn của phiếu');
    [deliveryId] = deliveries;
  }
  const context = await deliverySource(actor, deliveryId, session, write);
  if (!same(issue.header.warehouseId, context.delivery.header.warehouseId)) throw validationError('Kho phiếu xuất không khớp nguồn');
  if (issue.items.some(i => !context.delivery.items.id(i.details?.outboundDeliveryLineId))) throw validationError('Dòng phiếu xuất không khớp lệnh giao nguồn');
  return { issue, ...context };
}
const replay = async (id, actor, session) => {
  const context = await issueSource(actor, id, session);
  if (!manual(context.issue) || !sales(actor)) requireWarehouseAccess(actor, context.issue.header.warehouseId);
  return context;
};
const tasksFor = (id, session) => m.TransferOrder.find({ 'sources.subjectCollection': 'sales_goods_issues', 'sources.documentId': id }).session(session);
async function reservationsFor(id, session) {
  return m.StockReservation.find({ 'executionRef.documentId': id }).session(session);
}
async function eligible(reservation, item, warehouseId, session, kind = 'STORAGE') {
  const ctx = await sourceContext(reservation.balanceId, session);
  if (!ctx.product.isActive || ctx.batch.identificationStatus !== 'VERIFIED' || !same(ctx.product._id, item.productId)
    || (item.lotId && !same(item.lotId, ctx.batch._id)) || ctx.balance.qualityStatus !== 'GOOD' || ctx.balance.ownerType !== 'STORE'
    || !same(ctx.location?.warehouseId, warehouseId) || ctx.location.locationType !== kind || (kind === 'STORAGE' && !ctx.location.isPickable)) {
    throw validationError('Hàng, lô hoặc vị trí không còn đủ điều kiện xuất');
  }
  await guardLocations([ctx.location._id], session);
  return ctx;
}
async function moveReservation(parent, document, item, quantity, actor, session) {
  if (exact(quantity).gt(remainingReservation(parent))) throw validationError('Vượt số lượng giữ hàng còn lại');
  parent.movedQty = exact(parent.movedQty).plus(quantity).toFixed();
  await saveVersion(parent, parent.version, session);
  return new m.StockReservation({ demandRef: parent.demandRef, executionRef: ref(document, item), balanceId: parent.balanceId,
    reservedQty: quantity, previousReservationId: parent._id, createdBy: actor._id,
    creationKey: hash({ document: String(document._id), line: String(item._id), parent: String(parent._id) }),
  }).save({ session });
}
export function approveIssue(user, id, input) {
  return command(user, 'APPROVE_GOODS_ISSUE', 'goods_issue:approve', id, input, replay, async (session, actor) => {
    if (!isOwner(actor)) throw forbiddenError('Chỉ Store Owner được duyệt phiếu xuất');
    const { issue } = await issueSource(actor, id, session, true);
    checkVersion(issue, input.expectedVersion);
    if (!manual(issue) || issue.workflowStatus !== 'PENDING_APPROVAL' || same(issue.createdBy, actor._id)) throw validationError('Phiếu không ở trạng thái chờ người khác duyệt');
    issue.workflowStatus = 'DRAFT'; issue.approvedBy = actor._id; issue.approvedAt = new Date();
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}
export function updateIssue(user, id, input) {
  return command(user, 'UPDATE_GOODS_ISSUE', 'goods_issue:update', id, input, replay, async (session, actor) => {
    const { issue, delivery, order } = await issueSource(actor, id, session, true);
    checkVersion(issue, input.expectedVersion);
    const isDirect = issue.header.fulfillmentMode === 'DIRECT';
    if (!isDirect && input.lines.some(row => row.sourceBalanceId)) throw validationError('Chỉ phiếu xuất từ yêu cầu khách hàng được đổi ô nguồn');
    if (isDirect) {
      await direct.updateDraft(issue, order, actor, input, session);
      return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
    }
    if (!manual(issue) && sales(actor)) throw forbiddenError('Sales không sửa phiếu xuất từ lệnh giao');
    if (!(manual(issue) && sales(actor) ? issue.workflowStatus === 'PENDING_APPROVAL' : issue.workflowStatus === 'DRAFT') || (await tasksFor(id, session)).length) throw validationError('Chỉ sửa phiếu trước khi lập lệnh soạn và đúng trạng thái');
    if (input.lines.length !== issue.items.length) throw validationError('Cập nhật đủ các dòng đã lập');
    const reservations = await reservationsFor(id, session);
    if (manual(issue)) {
      for (const row of input.lines) {
        const item = issue.items.id(row.lineId), product = item && await m.Product.findOne({ _id: item.productId, isActive: true }).session(session);
        if (!item || !product || (product.wholeBaseUnits && !exact(row.qtyBase).isInteger())) throw validationError('Dòng hoặc số lượng không hợp lệ');
        item.qtyBase = row.qtyBase; item.enteredQty = row.qtyBase; item.enteredUnit = item.baseUnitSnapshot; item.baseUnitsPerUnit = '1'; item.packagingSnapshot = undefined;
      }
      if (input.note !== undefined) issue.note = input.note;
      issue.updatedBy = actor._id;
      return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
    }
    for (const row of input.lines) {
      const item = issue.items.id(row.lineId), own = reservations.find(r => same(r.executionRef.itemId, row.lineId));
      if (!item || !own) throw validationError('Dòng không thuộc phiếu xuất');
      const ctx = await eligible(own, item, issue.header.warehouseId, session);
      if (ctx.product.wholeBaseUnits && !exact(row.qtyBase).isInteger()) throw validationError('Số lượng phải nguyên đơn vị gốc');
      const parent = await m.StockReservation.findById(own.previousReservationId).session(session);
      if (!parent || !same(parent.executionRef?.documentId, delivery._id)) throw validationError('Không tìm thấy giữ hàng nguồn');
      const delta = exact(row.qtyBase).minus(String(item.qtyBase));
      if (delta.gt(remainingReservation(parent))) throw validationError('Vượt lượng còn lại của lệnh giao');
      parent.movedQty = exact(parent.movedQty).plus(delta).toFixed();
      await saveVersion(parent, parent.version, session);
      own.reservedQty = row.qtyBase;
      await saveVersion(own, own.version, session);
      const changed = copyItem(item, row.qtyBase, { _id: item._id, lineKind: item.lineKind, details: item.details.toObject(), customerRequestItemId: item.customerRequestItemId, salePriceSnapshot: item.salePriceSnapshot,
        sources: [sourceLink(delivery, delivery.items.id(item.details.outboundDeliveryLineId), row.qtyBase)] });
      issue.items[issue.items.indexOf(item)] = changed;
    }
    if (input.note !== undefined) issue.note = input.note;
    issue.updatedBy = actor._id;
    await saveVersion(delivery, delivery.version, session);
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}
export function cancelIssue(user, id, input) {
  return command(user, 'CANCEL_GOODS_ISSUE', 'goods_issue:update', id, input, replay, async (session, actor) => {
    const { issue, delivery } = await issueSource(actor, id, session, true);
    checkVersion(issue, input.expectedVersion);
    if (!manual(issue) && issue.header.fulfillmentMode !== 'DIRECT' && sales(actor)) {
      throw forbiddenError('Sales không hủy phiếu xuất từ lệnh giao');
    }
    const tasks = await tasksFor(id, session);
    const cancellable = issue.header.fulfillmentMode === 'DIRECT' ? direct.canCancel(actor, issue)
      : manual(issue) && sales(actor) ? issue.workflowStatus === 'PENDING_APPROVAL' : issue.workflowStatus === 'DRAFT';
    if (!cancellable || tasks.some(t => !['OPEN', 'CANCELLED'].includes(t.workflowStatus))
      || await m.StockTransaction.exists({ sourceId: { $in: tasks.map(t => t._id) } }).session(session)) throw validationError('Không thể hủy sau khi đã bắt đầu soạn');
    const reservations = await m.StockReservation.find({ 'executionRef.documentId': { $in: [issue._id, ...tasks.map(t => t._id)] } }).session(session);
    for (const own of reservations) {
      const amount = remainingReservation(own);
      if (!amount.gt(0)) continue;
      if (manual(issue) || issue.header.fulfillmentMode === 'DIRECT') {
        own.releasedQty = exact(own.releasedQty).plus(amount).toFixed();
        await saveVersion(own, own.version, session);
        if (issue.header.fulfillmentMode === 'DIRECT') {
          await m.InventoryBalance.updateOne({ _id: own.balanceId }, { $inc: { version: 1 } }, { session });
        }
        continue;
      }
      let root = own;
      const seen = new Set();
      while (!same(root.executionRef?.documentId, delivery._id)) {
        if (seen.has(String(root._id))) throw validationError('Giữ hàng nguồn không hợp lệ');
        seen.add(String(root._id));
        root = await m.StockReservation.findById(root.previousReservationId).session(session);
        if (!root) throw validationError('Không tìm thấy giữ hàng nguồn');
      }
      root.movedQty = exact(root.movedQty).minus(amount).toFixed();
      await saveVersion(root, root.version, session);
      own.releasedQty = exact(own.releasedQty).plus(amount).toFixed();
      await saveVersion(own, own.version, session);
    }
    for (const task of tasks.filter(t => t.workflowStatus === 'OPEN')) { task.workflowStatus = 'CANCELLED'; await saveVersion(task, task.version, session); }
    issue.workflowStatus = 'CANCELLED'; issue.cancelledBy = actor._id; issue.cancelledAt = new Date(); issue.cancelReason = input.reason;
    if (delivery) await saveVersion(delivery, delivery.version, session);
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion, reason: input.reason };
  });
}
export function releaseIssue(user, id, input) {
  return command(user, 'RELEASE_GOODS_ISSUE', 'goods_issue:update', id, input, replay, async (session, actor) => {
    const { issue, order } = await issueSource(actor, id, session, true);
    if (issue.header.fulfillmentMode !== 'DIRECT') throw validationError('Chỉ phát hành phiếu xuất bán lập từ yêu cầu khách hàng');
    checkVersion(issue, input.expectedVersion);
    await direct.release(issue, order, actor, session);
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}
export function postIssue(user, id, input) {
  return command(user, 'POST_GOODS_ISSUE', 'goods_issue:post', id, input, replay, async (session, actor) => {
    const { issue, delivery, order } = await issueSource(actor, id, session, true);
    if (sales(actor)) throw forbiddenError('Sales không xác nhận xuất kho');
    requireWarehouseAccess(actor, issue.header.warehouseId);
    checkVersion(issue, input.expectedVersion);
    if (issue.header.fulfillmentMode !== 'DIRECT' && !input.recipientName) {
      throw validationError('Nhập tên người nhận');
    }
    if (issue.header.fulfillmentMode === 'DIRECT') {
      const posting = await direct.post(issue, order, actor, input, session);
      await saveVersion(issue, input.expectedVersion, session);
      return { document: issue, versionBefore: input.expectedVersion, stockTransactionId: posting._id };
    }
    const tasks = await tasksFor(id, session);
    if (issue.workflowStatus !== 'PICKED' || !tasks.length || tasks.some(t => t.workflowStatus !== 'CONFIRMED')) throw validationError('Cần soạn xong trước khi ghi xuất');
    const reservations = await reservationsFor(id, session);
    const posting = beginStock(issue, actor, issue.header.issueKind === 'OTHER' ? 'OTHER_ISSUE' : 'PGI', input);
    for (const item of issue.items) {
      const own = reservations.filter(r => same(r.executionRef.itemId, item._id) && remainingReservation(r).gt(0));
      if (!own.reduce((n, r) => n.plus(remainingReservation(r)), exact('0')).eq(String(item.qtyBase))) throw validationError('Lượng đã soạn không khớp phiếu xuất');
      for (const reservation of own) {
        await eligible(reservation, item, issue.header.warehouseId, session, 'STAGING');
        const quantity = remainingReservation(reservation).toFixed();
        reservation.consumedQty = exact(reservation.consumedQty).plus(quantity).toFixed();
        await saveVersion(reservation, reservation.version, session);
        await takeStock(reservation.balanceId, quantity, item._id, posting, actor, session, { allowOpening: true });
      }
    }
    await posting.save({ session });
    issue.handovers ??= [];
    issue.handovers.push({ ...await nextDocumentFields(m.SalesGoodsIssue, 'HO', issue.header.warehouseId, session),
      workflowStatus: 'CONFIRMED', version: 1, createdBy: actor._id,
      header: { relatedDocumentId: issue._id, recipientName: input.recipientName, vehiclePlate: input.vehiclePlate, handedOverAt: new Date(), confirmedBy: actor._id },
      items: issue.items.map((item, index) => copyItem(item, item.qtyBase, { lineNo: index + 1, sources: [sourceLink(issue, item, item.qtyBase)] })) });
    issue.workflowStatus = 'POSTED'; issue.postedAt = new Date(); issue.postedBy = actor._id;
    issue.header.issuedAt = issue.postedAt; issue.header.issuedBy = actor._id; issue.occurredAt = issue.postedAt; issue.stockTransactionId = posting._id;
    if (delivery) await saveVersion(delivery, delivery.version, session);
    if (order) await saveVersion(order, order.version, session);
    return { document: await saveVersion(issue, input.expectedVersion, session), versionBefore: input.expectedVersion, stockTransactionId: posting._id };
  });
}

async function readableDeliveries(user, query = {}, session) {
  const role = currentRole(user)?.code;
  const orders = await m.CustomerRequest.find({ ...(role === 'SALES' && { createdBy: user._id }), ...(query.customerRequestId && { _id: query.customerRequestId }) }).session(session).distinct('_id');
  const requests = await m.WarehouseIssueRequest.find({ 'header.customerRequestId': { $in: orders }, ...(query.issueRequestId && { _id: query.issueRequestId }),
    ...(query.sourceRequest && { documentNo: new RegExp(escapeRegex(query.sourceRequest), 'i') }),
    ...(!['OWNER', 'ACCOUNTANT', 'SALES', 'WAREHOUSE'].includes(role) && { 'header.requestedWarehouseId': { $in: user.warehouseIds || [] } }),
  }).session(session).distinct('_id');
  return m.DeliveryOrder.find({ 'header.issueRequestId': { $in: requests },
    ...(!['OWNER', 'ACCOUNTANT', 'SALES'].includes(role) && { 'header.warehouseId': { $in: user.warehouseIds || [] } }),
    ...(query.deliveryOrderId && { _id: query.deliveryOrderId }),
  }).session(session);
}
async function present(issue, context, session) {
  const warehouse = await m.Warehouse.findById(issue.header.warehouseId).select('code name').session(session);
  const customerName = context.order?.header?.customerName || context.order?.header?.recipientName || undefined;
  const customerPhone = context.order?.header?.customerPhone || context.order?.header?.recipientPhone || undefined;
  const deliveryAddress = context.order?.header?.deliveryAddressSnapshot || undefined;
  const presented = redactPrices(dto(issue));
  if (context.order && presented.header) {
    if (!presented.header.customerName && customerName) presented.header.customerName = customerName;
    if (!presented.header.customerPhone && customerPhone) presented.header.customerPhone = customerPhone;
  }
  const occurredAt = presented.occurredAt ?? presented.postedAt;
  return { ...presented, ...(occurredAt !== undefined && { occurredAt }), warehouse: warehouse && dto(warehouse), manualReference: manual(issue),
    deliveryOrder: context.delivery ? { id: String(context.delivery._id), documentNo: context.delivery.documentNo } : null,
    issueRequest: context.request ? { id: String(context.request._id), documentNo: context.request.documentNo } : null,
    customerRequest: context.order ? {
      id: String(context.order._id),
      documentNo: context.order.documentNo,
      ...(customerName && { customerName }),
      ...(customerPhone && { customerPhone }),
      ...(deliveryAddress && { deliveryAddress }),
    } : null };
}
export async function listIssues(user, query) {
  requirePermission(user, 'goods_issue:read');
  return transaction(async session => {
    const deliveries = await readableDeliveries(user, query, session);
    const manualFilter = { 'header.referenceNo': { $exists: true },
      ...(sales(user) ? { createdBy: user._id, 'header.issueKind': 'SALE', 'header.warehouseId': { $in: user.warehouseIds || [] } } : !['OWNER', 'ACCOUNTANT'].includes(currentRole(user)?.code) ? { 'header.warehouseId': { $in: user.warehouseIds || [] } } : {}),
      ...(query.sourceRequest && { 'header.referenceNo': new RegExp(escapeRegex(query.sourceRequest), 'i') }),
      ...((query.deliveryOrderId || query.customerRequestId || query.issueRequestId) && { _id: { $in: [] } }) };
    const directOrders = await m.CustomerRequest.find({ ...(sales(user) && { createdBy: user._id }), ...(query.customerRequestId && { _id: query.customerRequestId }), ...(query.sourceRequest && { documentNo: new RegExp(escapeRegex(query.sourceRequest), 'i') }) }).select('_id').session(session).lean();
    const directFilter = { 'header.fulfillmentMode': 'DIRECT', 'header.customerRequestId': { $in: directOrders.map(order => order._id) },
      // 19/12/2026: drafts stay private to their creator until released.
      $or: [{ workflowStatus: { $ne: 'DRAFT' } }, { createdBy: user._id }],
      ...(!['OWNER', 'ACCOUNTANT'].includes(currentRole(user)?.code) && { 'header.warehouseId': { $in: user.warehouseIds || [] } }),
      ...((query.deliveryOrderId || query.issueRequestId) && { _id: { $in: [] } }) };
    const common = {
      ...(query.warehouseId && { 'header.warehouseId': query.warehouseId }) };
    if (query.status) common.workflowStatus = query.status.includes(',') ? { $in: query.status.split(',') } : query.status;
    if (query.deliveryFrom || query.deliveryTo) {
      common['header.plannedDeliveryOn'] = {
        ...(query.deliveryFrom && { $gte: new Date(query.deliveryFrom + 'T00:00:00+07:00') }),
        ...(query.deliveryTo && { $lte: new Date(query.deliveryTo + 'T23:59:59.999+07:00') }),
      };
    }
    if (query.q) common.documentNo = new RegExp(escapeRegex(query.q), 'i');
    const dateRange = query.from || query.to ? { ...(query.from && { $gte: new Date(query.from) }), ...(query.to && { $lte: new Date(query.to) }) } : null;
    if (dateRange) common.occurredAt = dateRange;
    const { occurredAt: _date, ...salesCommon } = common;
    const scopeOr = [directFilter, { 'header.deliveryOrderId': { $in: deliveries.map(d => d._id) } },
      { 'header.deliveryOrderId': { $exists: false }, 'header.referenceNo': { $exists: false }, 'items.details.outboundDeliveryLineId': { $in: deliveries.flatMap(d => d.items.map(i => i._id)) } }, manualFilter];
    const filter = dateRange
      ? {
        ...salesCommon,
        $and: [
          { $or: scopeOr },
          { $or: [{ occurredAt: dateRange }, { occurredAt: { $exists: false }, postedAt: dateRange }, { occurredAt: null, postedAt: dateRange }] },
        ],
      }
      : { ...salesCommon, $or: scopeOr };
    const start = (query.page - 1) * query.limit;
    const stores = await supplierIssueQueries(user, query, common, session);
    const kind = query.issueKind;
    const sources = !kind ? [[m.SalesGoodsIssue, filter], ...stores]
      : kind === 'SUPPLIER_RETURN' ? stores.filter(([model]) => model === m.SupplierReturnIssue)
      : kind === 'SUPPLIER_CUSTODY_RELEASE' ? stores.filter(([model]) => model === m.CustodyRelease)
      : [[m.SalesGoodsIssue, { ...filter, 'header.issueKind': kind === 'SALE' ? { $ne: 'OTHER' } : kind }]];
    const matches = [];
    let total = 0;
    for (const [model, criteria] of sources) {
      const count = await model.countDocuments(criteria).session(session);
      total += count;
      if (count) matches.push([model, criteria]);
    }
    const candidates = [];
    for (const [model, criteria] of matches) {
      const rows = await model.find(criteria).select('_id createdAt').sort({ createdAt: -1, _id: -1 })
        .skip(matches.length === 1 ? start : 0).limit(matches.length === 1 ? query.limit : start + query.limit).session(session).lean();
      candidates.push(...rows.map(row => ({ ...row, model })));
    }
    // Match MongoDB's descending sort, including historical ObjectId identifiers.
    candidates.sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0) ||
      Number(typeof a._id === 'string') - Number(typeof b._id === 'string') ||
      Buffer.compare(Buffer.from(String(b._id)), Buffer.from(String(a._id))));
    const pageStart = matches.length === 1 ? 0 : start;
    const items = [];
    for (const { model, _id } of candidates.slice(pageStart, pageStart + query.limit)) {
      if (model === m.SalesGoodsIssue) {
        const context = await issueSource(user, _id, session);
        items.push(await present(context.issue, context, session));
      } else {
        items.push(await presentSupplierIssue(await model.findById(_id).session(session), session));
      }
    }
    return { items, total, page: query.page, limit: query.limit };
  });
}
export async function getIssue(user, id) {
  requirePermission(user, 'goods_issue:read');
  return transaction(async session => {
    const supplierIssue = /^(PXNCC|PXGH|GI_SUPPLIER_RETURN|CUSTODY_RELEASE)-/i.test(String(id)) || /^[a-f\d]{24}$/i.test(String(id))
      ? await findSupplierIssue(user, id, session) : null;
    if (supplierIssue) return supplierIssue;
    const context = await issueSource(user, id, session), { issue } = context;
    const isDirect = issue.header.fulfillmentMode === 'DIRECT';
    const tasks = await tasksFor(id, session);
    const postings = await m.StockTransaction.find({ sourceId: { $in: tasks.map(t => t._id) }, operation: 'SALES_PICK' }).session(session);
    const confirmedWithoutLedger = tasks.filter(t => t.workflowStatus === 'CONFIRMED' && !postings.some(p => same(p.sourceId, t._id))).flatMap(t => t.items);
    const issuePostings = await m.StockTransaction.find({ sourceId: issue._id, reversedTransactionId: { $exists: false } }).session(session);
    const issued = await effectiveQuantities([issue], session);
    const lots = await m.ProductBatch.find({ _id: { $in: [...issue.items.map(i => i.lotId), ...tasks.flatMap(t => t.items.map(i => i.lotId))].filter(Boolean) } }).session(session);
    const locationIds = tasks.flatMap(t => t.items.flatMap(i => [i.details.fromLocationId, i.details.toLocationId]));
    const reservations = await reservationsFor(id, session);
    const balances = await m.InventoryBalance.find({ _id: { $in: [...issue.items.map(i => i.sourceBalanceId).filter(Boolean), ...reservations.map(r => r.balanceId), ...issuePostings.flatMap(p => p.movements.map(v => v.fromBalanceId))] } }).session(session);
    const points = await m.StockHoldingPoint.find({ _id: { $in: balances.map(b => b.holdingPointId) } }).session(session);
    const locations = await m.WarehouseLocation.find({ _id: { $in: [...locationIds, ...points.map(p => p.locationId)] } }).session(session);
    const rows = issue.items.map(item => {
      const work = tasks.flatMap(t => t.items).filter(i => i.sources.some(s => same(s.documentId, issue._id) && same(s.itemId, item._id)));
      const picked = postings.flatMap(p => p.movements).filter(v => work.some(i => same(i._id, v.sourceLineId)));
      const reservedSources = isDirect ? [] : reservations.filter(r => same(r.executionRef.itemId, item._id)).map(r => r.balanceId);
      const sourceBalances = [...(item.sourceBalanceId ? [item.sourceBalanceId] : []), ...reservedSources, ...issuePostings.flatMap(p => p.movements.filter(v => same(v.sourceLineId, item._id)).map(v => v.fromBalanceId))];
      const sourceLocations = work.length ? work.map(i => i.details.fromLocationId) : sourceBalances.map(balanceId => points.find(p => same(p._id, balances.find(b => same(b._id, balanceId))?.holdingPointId))?.locationId);
      const labels = ids => [...new Set(ids.map(id => locations.find(l => same(l._id, id))?.code).filter(Boolean))];
      // Historical full confirmations may predate SALES_PICK ledger records.
      const prepared = work.length ? picked.reduce((n, p) => n.plus(String(p.quantityBase)), exact('0'))
        .plus(confirmedWithoutLedger.filter(i => work.some(w => same(w._id, i._id))).reduce((n, i) => n.plus(String(i.qtyBase)), exact('0'))).toFixed() : issue.workflowStatus === 'POSTED' ? null : '0';
      return { ...redactPrices(dto(item)), enteredUnitName: findUnit(item.enteredUnit)?.name ?? item.enteredUnit,
        baseUnitName: findUnit(item.baseUnitSnapshot)?.name ?? item.baseUnitSnapshot,
        lotLabel: [...new Set(lots.filter(l => same(l._id, item.lotId) || work.some(w => same(w.lotId, l._id))).map(l => l.manufacturerLot))].join(', ') || 'Chọn khi soạn',
        sourceLocations: labels(sourceLocations), stagingLocations: labels(work.map(i => i.details.toLocationId)), preparedQtyBase: prepared, issuedQtyBase: issued.get(String(item._id))?.toFixed() ?? '0' };
    });
    if (isDirect) {
      // 26/11/2026: request line unit (carton) so the issue screen can show and edit quantities in cartons.
      const requestItems = context.order.items;
      for (const row of rows) {
        const requestItem = requestItems.find(item => same(item._id, row.customerRequestItemId));
        row.saleUnit = requestItem?.enteredUnit ?? row.baseUnitSnapshot;
        row.saleUnitName = findUnit(requestItem?.enteredUnit)?.name ?? row.saleUnit;
        row.baseUnitsPerSaleUnit = requestItem ? String(requestItem.baseUnitsPerUnit) : '1';
        row.customerReceivedQtyBase = direct.confirmedQuantity(issue, row.id || row._id).toFixed();
        row.undeliveredReturnedQtyBase = (await direct.returnedQuantity(row.id || row._id, session)).toFixed();
        row.unconfirmedQtyBase = exact(row.issuedQtyBase).minus(row.customerReceivedQtyBase).minus(row.undeliveredReturnedQtyBase).toFixed();
      }
      const canEdit = direct.canEditDraft(user, issue) || direct.canWorkIssue(user, issue, 'goods_issue:update');
      if (canEdit) {
        const options = await direct.draftSourceOptions(issue, context.order, reservations, session);
        for (const row of rows) row.sourceOptions = options.get(row.id) ?? [];
      }
      const receipts = await m.FailedDeliveryReceipt.find({ 'items.details.salesIssueLineId': { $in: issue.items.map(i => i._id) }, workflowStatus: 'POSTED' }).session(session);
      return { ...await present(issue, context, session), items: rows, tasks: [], stagingLocations: [], undeliveredReceipts: receipts.map(dto),
        capabilities: { canEdit, canEditDeliveryDate: direct.canEditDraft(user, issue), canRelease: direct.canEditDraft(user, issue),
          canCancel: direct.canCancel(user, issue), canCreatePicking: false,
          canPost: direct.canWorkIssue(user, issue, 'goods_issue:post') } };
    }
    const operate = isOwner(user) || (user.warehouseIds || []).some(w => same(w, issue.header.warehouseId));
    const mayEdit = sales(user)
      ? manual(issue) && same(issue.createdBy, user._id) && issue.workflowStatus === 'PENDING_APPROVAL'
      : operate && issue.workflowStatus === 'DRAFT';
    const canEdit = mayEdit && hasPermission(user, 'goods_issue:update') && !tasks.length;
    const canCancel = mayEdit && hasPermission(user, 'goods_issue:update') && tasks.every(t => ['OPEN', 'CANCELLED'].includes(t.workflowStatus)) && !postings.length;
    // Warehouse Staff no longer create pickings or manual issues; older drafts are only posted or cancelled.
    const stagingLocations = [];
    const stockSources = [];
    return { ...await present(issue, context, session), items: rows, stockSources, stagingLocations: stagingLocations.map(dto), tasks: tasks.map(t => ({ id: String(t._id), documentNo: t.documentNo, workflowStatus: t.workflowStatus, version: t.version, assignedTo: String(t.header.assignedTo),
      canConfirm: operate && hasPermission(user, 'picking_task:confirm') && same(t.header.assignedTo, user._id) && ['OPEN', 'PARTIAL'].includes(t.workflowStatus),
      items: t.items.map(i => ({ ...redactPrices(dto(i)), baseUnitName: findUnit(i.baseUnitSnapshot)?.name ?? i.baseUnitSnapshot,
        lotLabel: lots.find(l => same(l._id, i.lotId))?.manufacturerLot ?? '—',
        sourceLocation: locations.find(l => same(l._id, i.details.fromLocationId))?.code ?? '—', stagingLocation: locations.find(l => same(l._id, i.details.toLocationId))?.code ?? '—',
        actualQtyBase: confirmedWithoutLedger.some(c => same(c._id, i._id)) ? String(i.qtyBase) : postings.filter(p => same(p.sourceId, t._id)).flatMap(p => p.movements).filter(v => same(v.sourceLineId, i._id)).reduce((n, v) => n.plus(String(v.quantityBase)), exact('0')).toFixed() })) })),
      capabilities: { canEdit, canCancel, canApprove: isOwner(user) && hasPermission(user, 'goods_issue:approve') && issue.workflowStatus === 'PENDING_APPROVAL' && !same(issue.createdBy, user._id), canCreatePicking: false,
        canPost: operate && hasPermission(user, 'goods_issue:post') && issue.workflowStatus === 'PICKED' && tasks.length > 0 && tasks.every(t => t.workflowStatus === 'CONFIRMED') } };
  });
}
