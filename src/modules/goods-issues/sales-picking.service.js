import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { requireWarehouseAccess } from '../../shared/utils/access.js';
import { checkVersion, command, hash, same, saveVersion } from '../../shared/utils/document-command.js';
import {
  balanceAt,
  beginStock,
  guardLocations,
  locationAt,
  moveStock,
  remainingReservation,
  sourceContext,
  verifyCapacity,
} from '../../shared/utils/stock.js';
import { issueSource } from './goods-issue.service.js';

async function taskSource(user, id, session) {
  const task = await m.TransferOrder.findOne({
    _id: id,
    'header.taskKind': 'PICK',
    'sources.subjectCollection': 'sales_goods_issues',
  }).session(session);
  if (!task) throw notFoundError();
  requireWarehouseAccess(user, task.header.warehouseId);
  return { task, ...(await issueSource(user, task.sources[0].documentId, session)) };
}

export function confirmPicking(user, id, input) {
  return command(
    user,
    'CONFIRM_SALES_PICKING',
    'picking_task:confirm',
    id,
    input,
    async (taskId, actor, session) => taskSource(actor, taskId, session),
    async (session, actor) => {
      const { task, issue } = await taskSource(actor, id, session);
      checkVersion(task, input.expectedVersion);
      if (issue.header.fulfillmentMode === 'DIRECT') {
        throw validationError('Phiếu xuất từ yêu cầu khách hàng ghi sổ trực tiếp, không xác nhận soạn hàng');
      }
      if (!['OPEN', 'PARTIAL'].includes(task.workflowStatus)) {
        throw validationError('Tác vụ đã kết thúc');
      }
      if (!same(task.header.assignedTo, actor._id)) {
        throw validationError('Chỉ người được giao soạn xác nhận');
      }
      if (new Set(input.lines.map((row) => row.lineId)).size !== input.lines.length) {
        throw validationError('Không được lặp dòng nguồn');
      }
      const posting = beginStock(task, actor, 'SALES_PICK', input);
      const destinations = [];
      for (const row of input.lines) {
        if (!exact(row.qtyBase).gt(0)) throw validationError('Số lượng phải lớn hơn 0');
        const item = task.items.id(row.lineId);
        if (!item) throw validationError('Dòng không thuộc tác vụ');
        const reservation = await m.StockReservation.findOne({
          'executionRef.documentId': task._id,
          'executionRef.itemId': item._id,
          balanceId: item.details.sourceBalanceId,
        }).session(session);
        if (!reservation || exact(row.qtyBase).gt(remainingReservation(reservation))) {
          throw validationError('Vượt lượng còn phải soạn');
        }
        const ctx = await sourceContext(reservation.balanceId, session);
        if (
          ctx.balance.qualityStatus !== 'GOOD' ||
          ctx.balance.ownerType !== 'STORE' ||
          !ctx.product.isActive ||
          ctx.batch.identificationStatus !== 'VERIFIED' ||
          !same(ctx.location?._id, item.details.fromLocationId) ||
          !ctx.location?.isActive ||
          !ctx.location.isPickable
        ) {
          throw validationError('Tồn nguồn không còn đủ điều kiện soạn');
        }
        const target = await locationAt(item.details.toLocationId, task.header.warehouseId, ['STAGING'], session);
        if (target.locationType !== 'STAGING') throw validationError('Đích soạn không còn là vị trí tập kết');
        await guardLocations([item.details.fromLocationId, item.details.toLocationId], session);
        const dest = await balanceAt({ type: 'LOCATION', locationId: item.details.toLocationId }, ctx.balance, 'GOOD', session);
        reservation.movedQty = exact(reservation.movedQty).plus(row.qtyBase).toFixed();
        await saveVersion(reservation, reservation.version, session);
        await moveStock(ctx.balance._id, dest._id, row.qtyBase, item._id, posting, actor, session, {
          excludeTaskId: task._id,
          allowOpening: true,
        });
        await new m.StockReservation({
          demandRef: reservation.demandRef,
          executionRef: { documentType: 'sales_goods_issues', documentId: issue._id, itemId: item.sources[0].itemId },
          balanceId: dest._id,
          reservedQty: row.qtyBase,
          previousReservationId: reservation._id,
          originMovementId: posting.movements.at(-1)._id,
          creationKey: hash({ posting: String(posting._id), item: String(item._id) }),
          createdBy: actor._id,
        }).save({ session });
        destinations.push(item.details.toLocationId);
      }
      await verifyCapacity(destinations, session);
      await posting.save({ session });
      const remaining = await m.StockReservation.find({ 'executionRef.documentId': task._id }).session(session);
      task.workflowStatus = remaining.every((r) => remainingReservation(r).isZero()) ? 'CONFIRMED' : 'PARTIAL';
      if (task.workflowStatus === 'CONFIRMED') {
        task.header.confirmedBy = actor._id;
        task.header.confirmedAt = new Date();
        issue.workflowStatus = 'PICKED';
        await saveVersion(issue, issue.version, session);
      }
      return {
        document: await saveVersion(task, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        stockTransactionId: posting._id,
      };
    },
  );
}
