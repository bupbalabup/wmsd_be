import * as m from '../../models/runtime.js';
import { ERROR_CODES, forbiddenError, validationError } from '../../shared/utils/ApiError.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { isCartonLine, loadCartonCodes } from '../../shared/utils/conversions.js';
import { checkVersion, command, saveVersion } from '../../shared/utils/document-command.js';
import { remainingReservation } from '../../shared/utils/stock.js';
import { addProductQuantity, assertNetDecrease } from '../../shared/utils/product-availability.js';
import { releaseReservationTree } from './reservation-tree.js';
import { availability, salesAvailabilityLine } from './sales-availability.js';
import { authorizeDraftReplay } from './sales-draft.service.js';
import { lineQuantities, salesGoodsIssues } from './sales-commitments.js';

function requireSimple(order) {
  if (order.header.flow !== 'SIMPLE') throw validationError('Thao tác chỉ áp dụng cho đơn bán theo luồng mới');
}

export async function authorizeSalesFulfillment(id, actor, session) {
  if (currentRole(actor)?.code !== 'SALES') throw forbiddenError('Chỉ Sales được thực hiện thao tác này');
  const order = await authorizeDraftReplay(id, actor, session);
  requireSimple(order);
  return order;
}

function simpleOrderCommand(user, id, input, code, permission, work, authorize = authorizeDraftReplay) {
  return command(user, code, permission, id, input, async (id, actor, session) => {
    requireSimple(await authorize(id, actor, session));
  }, async (session, actor) => {
    const order = await authorize(id, actor, session);
    checkVersion(order, input.expectedVersion);
    requireSimple(order);
    const statusBefore = order.workflowStatus;
    const extra = await work(order, session, actor);
    order.updatedBy = actor._id;
    const document = await saveVersion(order, input.expectedVersion, session);
    return { document, versionBefore: input.expectedVersion, statusBefore, ...extra };
  });
}

export function confirmSalesOrder(user, id, input) {
  return simpleOrderCommand(user, id, input, 'CONFIRM_SALES_ORDER', 'sales_order:update', async (order, session, actor) => {
    if (order.workflowStatus !== 'DRAFT') throw validationError('Đơn không còn ở trạng thái Nháp');

    const cartonCodes = await loadCartonCodes(session);
    const lines = order.items.map(item => salesAvailabilityLine(item, isCartonLine(item, cartonCodes)));
    const ordered = new Map();
    for (const line of lines) addProductQuantity(ordered, line.productId, line.orderedBase);
    await assertNetDecrease(ordered, session, {
      excludeOrderId: order._id,
      code: ERROR_CODES.SALES_SHORTAGE,
      formatLines: stock => availability(lines, stock),
    });
    order.workflowStatus = 'CONFIRMED';
    order.confirmedAt = new Date();
    order.confirmedBy = actor._id;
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

export function closeShortSalesOrder(user, id, input) {
  return simpleOrderCommand(user, id, input, 'CLOSE_SHORT_SALES_ORDER', 'sales_order:update', async (order, session, actor) => {
    if (order.workflowStatus !== 'PARTIAL') throw validationError('Chỉ chốt thiếu đơn đã giao một phần');
    const issues = await salesGoodsIssues(order, session).select('workflowStatus items').lean();
    if (issues.some(issue => issue.workflowStatus === 'DRAFT')) throw validationError('Đơn bán vẫn có phiếu xuất kho Nháp');
    const quantities = await lineQuantities(order, session, { issues });
    for (const item of order.items) {
      const left = quantities.get(String(item._id)).outstandingQtyBase;
      item.closedShortQtyBase = left.gt(0) ? left.toFixed() : '0';
    }
    order.workflowStatus = 'COMPLETED';
    order.shortClosedAt = new Date();
    order.shortClosedBy = actor._id;
    order.shortCloseReason = input.reason;
    return { reason: input.reason };
  }, authorizeSalesFulfillment);
}
