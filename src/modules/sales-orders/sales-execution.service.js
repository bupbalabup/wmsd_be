import { nextDocumentFields } from '../../shared/utils/document-number.js';
import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { command, checkVersion, saveVersion, same, hash } from '../../shared/utils/document-command.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';
import { dto, page, transaction } from '../../shared/utils/persistence.js';
import { requirePermission, requireWarehouseAccess, hasPermission } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { validationError, notFoundError } from '../../shared/utils/ApiError.js';
import { guardLocations, sourceContext, freeQuantity, locationAt, balanceAt, beginStock, moveStock, remainingReservation, verifyCapacity, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { orderSource, redactPrices } from './sales-read.service.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { issueSource } from '../goods-issues/goods-issue.service.js';
import { UNITS, UNIT_CODES } from '../../shared/utils/units.js';
const sum = (rows, field) => rows.reduce((n, row) => n.plus(String(row[field])), exact('0'));
function unique(rows, key) { if (new Set(rows.map(r => r[key])).size !== rows.length)
    throw validationError('Không được lặp dòng nguồn'); }
function positive(value) { if (!exact(value).gt(0))
    throw validationError('Số lượng phải lớn hơn 0'); }
function open(document) { if (['CANCELLED', 'COMPLETED', 'CLOSED', 'DELIVERED'].includes(document.workflowStatus))
    throw validationError('Chứng từ không còn mở'); }
const reference = (document, item) => ({ documentType: document.constructor.collection.name, documentId: document._id, itemId: item._id });
async function ownOrder(user, id, session) {
    const order = await orderSource(user, id, session, { replay: true });
    if (!same(order.createdBy, user._id))
        throw notFoundError();
    if (order.header?.flow === 'SIMPLE')
        throw validationError('Đơn bán theo luồng mới, dùng nút trên màn đơn bán');
    return order;
}
async function requestSource(user, id, session, own = false) {
    const request = await m.WarehouseIssueRequest.findById(id).session(session);
    if (!request)
        throw notFoundError();
    const order = await (own ? ownOrder : orderSource)(user, request.header.salesOrderId, session);
    return { request, order };
}
async function deliverySource(user, id, session) {
    const delivery = await m.DeliveryOrder.findById(id).session(session);
    if (!delivery)
        throw notFoundError();
    requireWarehouseAccess(user, delivery.header.warehouseId);
    const { request, order } = await requestSource(user, delivery.header.issueRequestId, session);
    return { delivery, request, order };
}
async function taskSource(user, id, session) {
    const task = await m.TransferOrder.findOne({ _id: id, 'header.taskKind': 'PICK', 'sources.subjectCollection': 'sales_goods_issues' }).session(session);
    if (!task)
        throw notFoundError();
    requireWarehouseAccess(user, task.header.warehouseId);
    return { task, ...await issueSource(user, task.sources[0].documentId, session) };
}
async function reopening(order, receiptLineId, quantity, session) {
    const receipt = await m.FailedDeliveryReceipt.findOne({ workflowStatus: 'POSTED', 'demandReopenings.receiptLineId': receiptLineId }).session(session);
    const row = receipt?.demandReopenings.find(r => same(r.receiptLineId, receiptLineId));
    if (!row || !order.items.id(row.salesOrderLineId))
        throw validationError('Không có lượng giao thất bại đã nhập lại');
    const posting = await m.StockTransaction.findOne({ _id: row.stockTransactionId, sourceId: receipt._id }).session(session);
    const posted = posting?.movements.filter(m => same(m.sourceLineId, receiptLineId)).reduce((n, m) => n.plus(String(m.quantityBase)), exact('0'));
    if (!posting || !same(receipt.stockTransactionId, posting._id) || !posted?.eq(String(row.reopenedQtyBase)) || await m.StockTransaction.exists({ reversedTransactionId: posting._id }).session(session))
        throw validationError('Nguồn tái mở chưa ghi tồn hợp lệ hoặc đã bị đảo');
    const cancelled = sum((order.cancellations || []).filter(c => same(c.reopeningReceiptLineId, receiptLineId)), 'cancelledQtyBase');
    const transferred = sum((receipt.commitmentTransfers || []).filter(c => same(c.reopeningReceiptLineId, receiptLineId)), 'quantityBase');
    if (exact(quantity).plus(cancelled).plus(transferred).gt(String(row.reopenedQtyBase)))
        throw validationError('Vượt lượng tái mở chưa dùng');
    return { receipt, row };
}
// Compare eligible physical sources inside the requested warehouse and lot scope.
async function fifoSources(warehouseId, productId, lotId, session) {
    const frozen = await m.StocktakeLocationLock.find({ status: 'LOCKED' }).session(session).distinct('locationId');
    const locations = await m.WarehouseLocation.find({ warehouseId, _id: { $nin: frozen }, isActive: true, locationType: 'STORAGE', isPickable: true }).session(session).lean();
    const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } }).session(session).lean();
    const batches = await m.ProductBatch.find({ productId, identificationStatus: 'VERIFIED', ...(lotId && { _id: lotId }) }).session(session).lean();
    const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map(p => p._id) }, batchId: { $in: batches.map(b => b._id) }, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 } }).session(session).lean();
    const receipts = await m.StockTransaction.aggregate([{ $unwind: '$movements' }, { $match: { 'movements.toBalanceId': { $in: balances.map(b => b._id) } } }, { $group: { _id: '$movements.toBalanceId', firstReceivedAt: { $min: '$occurredAt' } } }]).session(session);
    const candidates = [];
    for (const balance of balances) {
        if (!(await freeQuantity(balance, session)).gt(0)) continue;
        const firstReceivedAt = receipts.find(r => same(r._id, balance._id))?.firstReceivedAt;
        candidates.push({ id: String(balance._id), firstReceivedAt: firstReceivedAt || null });
    }
    return candidates.sort((a,b) => (a.firstReceivedAt ? +new Date(a.firstReceivedAt) : Infinity) - (b.firstReceivedAt ? +new Date(b.firstReceivedAt) : Infinity) || a.id.localeCompare(b.id));
}
export function createDelivery(user, input) {
    return command(user, 'CREATE_OUTBOUND_DELIVERY', 'outbound_delivery:create', input.issueRequestId, input, async (id, a, s) => { const d = await m.DeliveryOrder.findById(id).session(s); if (!d)
        throw notFoundError(); await requestSource(a, d.header.issueRequestId, s, true); requireWarehouseAccess(a, d.header.warehouseId); }, async (session, actor, operationId) => {
        const { request, order } = await requestSource(actor, input.issueRequestId, session, true);
        checkVersion(request, input.expectedVersion);
        open(request);
        open(order);
        requireWarehouseAccess(actor, input.warehouseId);
        const existing = await m.DeliveryOrder.find({ 'header.issueRequestId': request._id, workflowStatus: { $ne: 'CANCELLED' } }).session(session);
        const oldReturns = await m.FailedDeliveryReceipt.find({ 'demandReopenings.issueRequestLineId': { $in: request.items.map(i => i._id) }, workflowStatus: 'POSTED' }).session(session);
        const oldReuses = oldReturns.flatMap(r => r.commitmentTransfers || []);
        const delivery = new m.DeliveryOrder({ ...await nextDocumentFields(m.DeliveryOrder, 'OD', input.warehouseId, session), workflowStatus: 'RELEASED', version: 1, createdBy: actor._id, header: { warehouseId: input.warehouseId, issueRequestId: request._id, plannedOn: input.plannedOn, recipientName: input.recipientName, recipientPhone: input.recipientPhone, deliveryAddress: input.deliveryAddress, releasedBy: actor._id, releasedAt: new Date() }, items: [] });
        const quantities = new Map();
        for (const row of input.lines) {
            positive(row.qtyBase);
            const source = request.items.id(row.lineId);
            if (!source)
                throw validationError('Dòng không thuộc yêu cầu xuất');
            const ctx = await sourceContext(row.sourceBalanceId, session);
            if (!same(ctx.location?.warehouseId, input.warehouseId) || ctx.location.locationType !== 'STORAGE' || !ctx.location.isPickable || ctx.balance.ownerType !== 'STORE' || ctx.balance.qualityStatus !== 'GOOD' || ctx.batch.identificationStatus !== 'VERIFIED' || !same(ctx.product._id, source.productId) || (source.lotId && !same(source.lotId, ctx.batch._id)))
                throw validationError('Tồn không phù hợp dòng yêu cầu hoặc kho xuất');
            if (!ctx.product.isActive || (ctx.product.wholeBaseUnits && !exact(row.qtyBase).isInteger()))
                throw validationError('Lượng giao không đúng đơn vị gốc');
            if (ctx.balance.version !== row.sourceBalanceVersion)
                throw validationError('Tồn đã thay đổi, tải lại');
            await guardLocations([ctx.location._id], session);
            if (exact(row.qtyBase).gt(await freeQuantity(ctx.balance, session)))
                throw validationError('Không đủ lượng khả dụng');
            const candidates = await fifoSources(input.warehouseId, source.productId, source.lotId, session);
            const selected = candidates.find(c => c.id === row.sourceBalanceId);
            const oldest = candidates[0];
            if (oldest?.firstReceivedAt && selected && (!selected.firstReceivedAt || +new Date(oldest.firstReceivedAt) < +new Date(selected.firstReceivedAt)) && !input.fifoExceptionReason?.trim())
                throw validationError('Có nguồn tương thích nhận trước; chọn nguồn nhận trước hoặc ghi lý do ngoại lệ');
            const total = (quantities.get(row.lineId) || exact('0')).plus(row.qtyBase);
            quantities.set(row.lineId, total);
            const item = copyItem(source, row.qtyBase, { lineNo: delivery.items.length + 1, lineKind: 'OUTBOUND_DELIVERY', lotId: ctx.batch._id, details: { issueRequestLineId: source._id }, sources: [sourceLink(request, source, row.qtyBase)] });
            delivery.items.push(item);
            if (row.reopeningReceiptLineId) {
                const { receipt, row: back } = await reopening(order, row.reopeningReceiptLineId, row.qtyBase, session);
                if (!same(back.issueRequestLineId, source._id))
                    throw validationError('Sai yêu cầu của lượng giao bù');
                receipt.commitmentTransfers.push({ reopeningReceiptLineId: row.reopeningReceiptLineId, fromDeliveryOrderLineId: back.deliveryOrderLineId, toDeliveryOrderLineId: item._id, quantityBase: row.qtyBase, sourceVersion: receipt.version, targetVersion: 1, transferredBy: actor._id, transferredAt: new Date(), operationId });
                await saveVersion(receipt, receipt.version, session);
                quantities.set(row.lineId, total.minus(row.qtyBase));
            }
            // Other reservations are already deducted by freeQuantity; never reserve them twice.
            await new m.StockReservation({ demandRef: { documentType: 'sales_orders', documentId: order._id, itemId: source.details.salesOrderLineId }, executionRef: reference(delivery, item), balanceId: ctx.balance._id, reservedQty: row.qtyBase, creationKey: hash({ od: String(delivery._id), item: String(item._id) }), createdBy: actor._id }).save({ session });
            await m.InventoryBalance.updateOne({ _id: ctx.balance._id, version: ctx.balance.version }, { $inc: { version: 1 } }, { session });
        }
        for (const [id, quantity] of quantities) {
            const source = request.items.id(id), oldItems = existing.flatMap(d => d.items).filter(i => same(i.details.issueRequestLineId, id));
            const used = sum(oldItems, 'qtyBase').minus(sum(oldReuses.filter(r => oldItems.some(i => same(i._id, r.toDeliveryOrderLineId))), 'quantityBase'));
            if (quantity.plus(used).gt(String(source.qtyBase)))
                throw validationError('Vượt hạn mức yêu cầu xuất');
        }
        await delivery.save({ session });
        await saveVersion(request, request.version, session);
        await saveVersion(order, order.version, session);
        return { document: delivery, reason: input.fifoExceptionReason };
    });
}
export function createPicking(user, id, input) {
    return command(user, 'CREATE_SALES_PICKING', 'picking_task:create', id, input, async (id, a, s) => taskSource(a, id, s), async (session, actor) => {
        const { delivery, request, order } = await deliverySource(actor, id, session);
        checkVersion(delivery, input.expectedVersion);
        open(delivery);
        unique(input.lines, 'reservationId');
        const issue = new m.SalesGoodsIssue({ ...await nextDocumentFields(m.SalesGoodsIssue, 'GI', delivery.header.warehouseId, session), workflowStatus: 'DRAFT', version: 1, createdBy: actor._id, header: { warehouseId: delivery.header.warehouseId, deliveryOrderId: delivery._id }, items: [] });
        const task = new m.TransferOrder({ ...await nextDocumentFields(m.TransferOrder, 'PICK', delivery.header.warehouseId, session), workflowStatus: 'OPEN', version: 1, createdBy: actor._id, header: { warehouseId: delivery.header.warehouseId, taskKind: 'PICK', assignedTo: actor._id }, sources: [sourceLink(issue)], items: [] });
        for (const row of input.lines) {
            positive(row.qtyBase);
            const reservation = await m.StockReservation.findById(row.reservationId).session(session);
            const source = reservation && delivery.items.id(reservation.executionRef?.itemId);
            if (!source || !same(reservation.executionRef.documentId, delivery._id) || exact(row.qtyBase).gt(remainingReservation(reservation)))
                throw validationError('Lượng giữ không thuộc lệnh giao hoặc không đủ');
            const ctx = await sourceContext(reservation.balanceId, session);
            const dest = await locationAt(row.toLocationId, delivery.header.warehouseId, ['STAGING'], session);
            await guardLocations([ctx.location?._id, dest._id], session);
            if (!ctx.product.isActive || (ctx.product.wholeBaseUnits && !exact(row.qtyBase).isInteger()) || ctx.balance.ownerType !== 'STORE' || ctx.balance.qualityStatus !== 'GOOD' || ctx.batch.identificationStatus !== 'VERIFIED')
                throw validationError('Tồn không đủ điều kiện soạn');
            const wir = request.items.id(source.details.issueRequestLineId), so = wir && order.items.id(wir.details.salesOrderLineId);
            if (!so)
                throw validationError('Đứt chuỗi nguồn SO');
            const gi = copyItem(source, row.qtyBase, { lineNo: issue.items.length + 1, lineKind: 'SALES_GOODS_ISSUE', salesOrderItemId: so._id, details: { outboundDeliveryLineId: source._id }, salePriceSnapshot: { saleUnit: so.enteredUnit, baseUnitsPerSaleUnit: so.baseUnitsPerUnit, unitSellingPrice: so.unitSellingPrice, salesOrderRevision: so.priceRevision }, sources: [sourceLink(delivery, source, row.qtyBase)] });
            issue.items.push(gi);
            const pick = copyItem(gi, row.qtyBase, { lineNo: task.items.length + 1, lineKind: 'WAREHOUSE_TASK', details: { fromLocationId: ctx.location._id, toLocationId: dest._id, qualityCode: 'GOOD', sourceBalanceId: ctx.balance._id, sourceBalanceVersion: ctx.balance.version }, sources: [sourceLink(issue, gi, row.qtyBase)] });
            task.items.push(pick);
            reservation.movedQty = exact(reservation.movedQty).plus(row.qtyBase).toFixed();
            await saveVersion(reservation, reservation.version, session);
            await new m.StockReservation({ demandRef: reservation.demandRef, executionRef: reference(task, pick), balanceId: ctx.balance._id, reservedQty: row.qtyBase, previousReservationId: reservation._id, creationKey: hash({ task: String(task._id), line: String(pick._id) }), createdBy: actor._id }).save({ session });
        }
        await issue.save({ session });
        await task.save({ session });
        await saveVersion(delivery, delivery.version, session);
        return { document: task, resultRefs: [{ documentType: 'sales_goods_issues', documentId: issue._id }] };
    });
}
export function confirmPicking(user, id, input) {
    return command(user, 'CONFIRM_SALES_PICKING', 'picking_task:confirm', id, input, async (id, a, s) => taskSource(a, id, s), async (session, actor) => {
        const { task, issue } = await taskSource(actor, id, session);
        checkVersion(task, input.expectedVersion);
        if (!['OPEN', 'PARTIAL'].includes(task.workflowStatus))
            throw validationError('Tác vụ đã kết thúc');
        if (!same(task.header.assignedTo, actor._id))
            throw validationError('Chỉ người được giao soạn xác nhận');
        unique(input.lines, 'lineId');
        const posting = beginStock(task, actor, 'SALES_PICK', input), destinations = [];
        for (const row of input.lines) {
            positive(row.qtyBase);
            const item = task.items.id(row.lineId);
            if (!item)
                throw validationError('Dòng không thuộc tác vụ');
            const reservation = await m.StockReservation.findOne({ 'executionRef.documentId': task._id, 'executionRef.itemId': item._id, balanceId: item.details.sourceBalanceId }).session(session);
            if (!reservation || exact(row.qtyBase).gt(remainingReservation(reservation)))
                throw validationError('Vượt lượng còn phải soạn');
            const ctx = await sourceContext(reservation.balanceId, session);
            if (ctx.balance.qualityStatus !== 'GOOD' || ctx.balance.ownerType !== 'STORE' || !ctx.product.isActive || ctx.batch.identificationStatus !== 'VERIFIED' || !same(ctx.location?._id, item.details.fromLocationId) || !ctx.location?.isActive || !ctx.location.isPickable)
                throw validationError('Tồn nguồn không còn đủ điều kiện soạn');
            const target = await locationAt(item.details.toLocationId, task.header.warehouseId, ['STAGING'], session);
            if (target.locationType !== 'STAGING') throw validationError('Đích soạn không còn là vị trí tập kết');
            await guardLocations([item.details.fromLocationId, item.details.toLocationId], session);
            const dest = await balanceAt({ type: 'LOCATION', locationId: item.details.toLocationId }, ctx.balance, 'GOOD', session);
            reservation.movedQty = exact(reservation.movedQty).plus(row.qtyBase).toFixed();
            await saveVersion(reservation, reservation.version, session);
            await moveStock(ctx.balance._id, dest._id, row.qtyBase, item._id, posting, actor, session, { excludeTaskId: task._id, allowOpening: true });
            await new m.StockReservation({ demandRef: reservation.demandRef, executionRef: { documentType: 'sales_goods_issues', documentId: issue._id, itemId: item.sources[0].itemId }, balanceId: dest._id, reservedQty: row.qtyBase, previousReservationId: reservation._id, originMovementId: posting.movements.at(-1)._id, creationKey: hash({ posting: String(posting._id), item: String(item._id) }), createdBy: actor._id }).save({ session });
            destinations.push(item.details.toLocationId);
        }
        await verifyCapacity(destinations, session);
        await posting.save({ session });
        const remaining = await m.StockReservation.find({ 'executionRef.documentId': task._id }).session(session);
        task.workflowStatus = remaining.every(r => remainingReservation(r).isZero()) ? 'CONFIRMED' : 'PARTIAL';
        if (task.workflowStatus === 'CONFIRMED') {
            task.header.confirmedBy = actor._id;
            task.header.confirmedAt = new Date();
            issue.workflowStatus = 'PICKED';
            await saveVersion(issue, issue.version, session);
        }
        return { document: await saveVersion(task, input.expectedVersion, session), versionBefore: input.expectedVersion, stockTransactionId: posting._id };
    });
}
export async function listSalesOrders(user, query) {
    requirePermission(user, 'sales_order:read');
    const role = currentRole(user)?.code;
    const filter = { 'header.flow': 'SIMPLE' };
    if (!['OWNER', 'ACCOUNTANT', 'ADMIN'].includes(role)) filter.createdBy = user._id;
    if (query.q) {
        const pattern = new RegExp(escapeRegex(query.q), 'i');
        filter.$or = [{ documentNo: pattern }, { 'header.customerName': pattern }, { 'header.customerPhone': pattern }];
    }
    if (query.status) filter.workflowStatus = { $in: query.status.split(',') };
    return page(m.SalesOrder, filter, query, 'documentNo documentKind workflowStatus version createdAt header.customerName header.customerPhone header.neededOn header.flow');
}
export async function salesOptions(user) {
    if (!hasPermission(user, 'sales_order:create') && !hasPermission(user, 'delivery_order:create'))
        requirePermission(user, 'sales_order:create');
    const warehouseFilter = currentRole(user)?.code === 'OWNER' || hasPermission(user, 'sales_order:create') ? {} : { _id: { $in: user.warehouseIds || [] } };
    const warehouses = await m.Warehouse.find({ ...warehouseFilter, isActive: true }).lean();
    const ids = warehouses.map(w => w._id);
    const locations = await m.WarehouseLocation.find({ warehouseId: { $in: ids }, isActive: true }).lean();
    const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } }).lean();
    const balances = (await m.InventoryBalance.find({ holdingPointId: { $in: points.map(p => p._id) }, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 } }).lean());
    // Stocktake-locked locations stay listed but flagged, with nothing selectable (same for every role).
    const frozen = await stocktakeLockedLocations(locations.map(l => l._id));
    const frozenPoints = new Set(points.filter(p => frozen.has(String(p.locationId))).map(p => String(p._id)));
    const chronology = await m.StockTransaction.aggregate([{ $unwind: '$movements' }, { $match: { 'movements.toBalanceId': { $in: balances.map(b=>b._id) } } }, { $group: { _id: '$movements.toBalanceId', firstReceivedAt: { $min: '$occurredAt' } } }]);
    balances.sort((a,b)=>(+(chronology.find(r=>same(r._id,a._id))?.firstReceivedAt || 8640000000000000))-(+(chronology.find(r=>same(r._id,b._id))?.firstReceivedAt || 8640000000000000)));
    const conversions=await m.Conversion.find({uomId:{$in:UNIT_CODES},validFrom:{$lte:new Date()}}).sort({validFrom:-1}).lean();
    return { units:UNITS.map(({id,code,name,isCarton})=>({id,code,name,isCarton})), conversions:conversions.filter((c,index,all)=>all.findIndex(x=>same(x.productId,c.productId)&&String(x.productBatchId||'')===String(c.productBatchId||'')&&same(x.uomId,c.uomId))===index).map(dto), customers: [], products: (await m.Product.find({ isActive: true }).select('_id name sku baseUnit').lean()).map(dto), batches: (await m.ProductBatch.find({ identificationStatus: 'VERIFIED' }).select('-calibre').lean()).map(dto), warehouses: warehouses.map(dto), locations: locations.map(l => ({ ...dto(l), lockedByStocktake: frozen.has(String(l._id)) })), holdingPoints: points.map(dto), balances: await Promise.all(balances.map(async (b) => { const lockedByStocktake = frozenPoints.has(String(b.holdingPointId)); return { ...dto(b), firstReceivedAt: chronology.find(r=>same(r._id,b._id))?.firstReceivedAt?.toISOString() || null, lockedByStocktake, availableQtyBase: lockedByStocktake ? '0' : (await freeQuantity(b)).toFixed() }; })) };
}
export async function listPicking(user, query) { requirePermission(user, 'picking_task:read'); const filter = { 'header.taskKind': 'PICK', 'sources.subjectCollection': 'sales_goods_issues', 'header.warehouseId': { $in: user.warehouseIds || [] } }; if (currentRole(user)?.code === 'OWNER')
    delete filter['header.warehouseId']; if (query.warehouseId) {
    requireWarehouseAccess(user, query.warehouseId);
    filter['header.warehouseId'] = query.warehouseId;
} if (currentRole(user)?.code === 'SALES') {
    const orders = await m.SalesOrder.find({ createdBy: user._id }).distinct('_id');
    const requests = await m.WarehouseIssueRequest.find({ 'header.salesOrderId': { $in: orders } }).distinct('_id');
    const deliveries = await m.DeliveryOrder.find({ 'header.issueRequestId': { $in: requests } }).distinct('_id');
    const issues = await m.SalesGoodsIssue.find({ 'header.deliveryOrderId': { $in: deliveries } }).distinct('_id');
    filter['sources.documentId'] = { $in: issues };
} if (query.status)
    filter.workflowStatus = query.status; if (query.q)
    filter.documentNo = new RegExp(escapeRegex(query.q), 'i'); return page(m.TransferOrder, filter, query); }
export async function getPicking(user, id) { requirePermission(user, 'picking_task:read'); return transaction(async (session) => { const { task, issue, delivery } = await taskSource(user, id, session); const postings = await m.StockTransaction.find({ sourceId: task._id, operation: 'SALES_PICK' }).session(session); return { ...dto(task), issue: redactedIssue(user, issue), deliveryId: delivery ? String(delivery._id) : null, items: task.items.map(i => ({ ...dto(i), actualQtyBase: sum(postings.flatMap(p => p.movements).filter(v => same(v.sourceLineId, i._id)), 'quantityBase').toFixed() })) }; }); }
function redactedIssue(user, issue) { return ['OWNER', 'ACCOUNTANT', 'SALES'].includes(currentRole(user)?.code) ? dto(issue) : redactPrices(dto(issue)); }
