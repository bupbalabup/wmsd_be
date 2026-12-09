import * as m from '../../models/runtime.js';
import { ApiError, ERROR_CODES, validationError } from '../../shared/utils/ApiError.js';
import { isCartonLine, loadCartonCodes } from '../../shared/utils/conversions.js';
import { checkVersion, command, hash, saveVersion } from '../../shared/utils/document-command.js';
import { guardLocations, remainingReservation } from '../../shared/utils/stock.js';
import { stockQuantities } from '../../shared/utils/stock-availability-read.js';
import { releaseReservationTree } from './reservation-tree.js';
import { addProductStock, availability, salesAvailabilityLine, sellableCandidates } from './sales-availability.js';
import { authorizeDraftReplay } from './sales-draft.service.js';

function requireSimple(order) {
  if (order.header.flow !== 'SIMPLE') throw validationError('Thao tác chỉ áp dụng cho đơn bán theo luồng mới');
}

function simpleOrderCommand(user, id, input, code, permission, work) {
  return command(user, code, permission, id, input, async (id, actor, session) => {
    requireSimple(await authorizeDraftReplay(id, actor, session));
  }, async (session, actor, operationId) => {
    const order = await authorizeDraftReplay(id, actor, session);
    checkVersion(order, input.expectedVersion);
    requireSimple(order);
    const statusBefore = order.workflowStatus;
    const extra = await work(order, session, actor, operationId);
    order.updatedBy = actor._id;
    const document = await saveVersion(order, input.expectedVersion, session);
    return { document, versionBefore: input.expectedVersion, statusBefore, ...extra };
  });
}

function reservationPlan(order, lines, candidates) {
  const stock = new Map(), byProduct = new Map();
  for (const row of candidates) {
    addProductStock(stock, row.productId, row.free);
    if (!byProduct.has(row.productId)) byProduct.set(row.productId, []);
    byProduct.get(row.productId).push(row);
  }
  const details = availability(lines, stock);
  if (details.some(row => row.shortageBase !== '0')) {
    throw new ApiError(409, 'Không đủ hàng khả dụng', {
      code: ERROR_CODES.SALES_SHORTAGE, details: { lines: details },
    });
  }
  const plan = [];
  for (const [index, { productId, orderedBase }] of lines.entries()) {
    let left = orderedBase;
    for (const row of byProduct.get(productId) ?? []) {
      if (!left.gt(0)) break;
      if (!row.free.gt(0)) continue;
      const take = row.free.lt(left) ? row.free : left;
      plan.push({ ...row, itemId: order.items[index]._id, take });
      left = left.minus(take);
    }
  }
  return plan;
}

export function confirmSalesOrder(user, id, input) {
  return simpleOrderCommand(user, id, input, 'CONFIRM_SALES_ORDER', 'sales_order:update', async (order, session, actor, operationId) => {
    if (order.workflowStatus !== 'DRAFT') throw validationError('Đơn không còn ở trạng thái Nháp');

    const cartonCodes = await loadCartonCodes(session);
    const lines = order.items.map(item => salesAvailabilityLine(item, isCartonLine(item, cartonCodes)));
    const candidates = await sellableCandidates(lines.map(line => line.productId), session);
    const plan = reservationPlan(order, lines, candidates);
    await guardLocations(plan.map(row => row.locationId), session);

    const balances = await m.InventoryBalance.find({ _id: { $in: plan.map(row => row.balance._id) } })
      .select('quantityBase').session(session).lean();
    const stock = await stockQuantities(balances, session);
    const guarded = plan.flatMap(row => {
      const free = stock.get(String(row.balance._id))?.free;
      return free?.gt(0) ? [{ ...row, free }] : [];
    });
    const resultRefs = [];
    for (const { balance, itemId, take } of reservationPlan(order, lines, guarded)) {
      const reservation = await new m.StockReservation({
        demandRef: { documentType: 'sales_orders', documentId: order._id, itemId },
        balanceId: balance._id,
        reservedQty: take.toFixed(),
        creationKey: hash({ operationId, line: itemId, balance: balance._id }),
        createdBy: actor._id,
      }).save({ session });
      await m.InventoryBalance.updateOne({ _id: balance._id }, { $inc: { version: 1 } }, { session });
      resultRefs.push({ documentType: 'stock_reservations', documentId: reservation._id });
    }
    order.workflowStatus = 'CONFIRMED';
    order.confirmedAt = new Date();
    order.confirmedBy = actor._id;
    return { resultRefs };
  });
}

async function releaseOrderReservations(order, actor, session) {
  const demand = { 'demandRef.documentType': 'sales_orders', 'demandRef.documentId': order._id };
  const roots = await m.StockReservation.find({ ...demand, previousReservationId: null }).select('_id').session(session).lean();
  for (const root of roots) await releaseReservationTree(root._id, null, actor, session);

  const reservations = await m.StockReservation.find(demand).session(session).lean();
  if (reservations.some(row => remainingReservation(row).gt(0))) {
    throw validationError('Không thể nhả hết lượng hàng đã giữ của đơn');
  }
}

async function assertNoActiveIssue(order, session) {
  if (await m.SalesGoodsIssue.exists({
    'header.salesOrderId': order._id, workflowStatus: { $ne: 'CANCELLED' },
  }).session(session)) {
    throw validationError('Đơn bán đang có phiếu xuất kho');
  }
}

export function reopenSalesOrder(user, id, input) {
  return simpleOrderCommand(user, id, input, 'REOPEN_SALES_ORDER', 'sales_order:update', async (order, session, actor) => {
    if (order.workflowStatus !== 'CONFIRMED') throw validationError('Đơn không còn ở trạng thái Đã xác nhận');

    await assertNoActiveIssue(order, session);
    await releaseOrderReservations(order, actor, session);
    // saveVersion sets fields from the document, so clearing stored fields needs an explicit unset.
    await m.SalesOrder.updateOne({ _id: order._id }, { $unset: { confirmedAt: '', confirmedBy: '' } }, { session });
    order.confirmedAt = undefined;
    order.confirmedBy = undefined;
    order.workflowStatus = 'DRAFT';
  });
}

export function cancelSimpleSalesOrder(user, id, input) {
  return simpleOrderCommand(user, id, input, 'CANCEL_SALES_ORDER', 'sales_order:cancel', async (order, session, actor) => {
    if (!['DRAFT', 'CONFIRMED'].includes(order.workflowStatus)) {
      throw validationError('Chỉ có thể hủy đơn Nháp hoặc Đã xác nhận');
    }
    if (order.workflowStatus === 'CONFIRMED') {
      await assertNoActiveIssue(order, session);
      await releaseOrderReservations(order, actor, session);
    }
    order.workflowStatus = 'CANCELLED';
    order.cancelledAt = new Date();
    order.cancelledBy = actor._id;
    order.cancelReason = input.reason;
    return { reason: input.reason };
  });
}
