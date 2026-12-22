import { eligible, checkDependentDocuments } from '../stock-reversals/stock-reversal.service.js';
import { transferCustodyStock } from '../custody/custody-stock.js';
import { newDocument } from '../../shared/utils/purchase-core.js';
import { copyItem } from '../../shared/utils/document-copy.js';
import { notifyStockLoss } from '../../shared/utils/sales-commitment-notifications.js';
import { restorableDispatchBalances } from '../../shared/utils/stock.js';
import { m, beginStock, savePosted, saveVersion, guardLocations, source, sourceContext, receiveStock, verifyCapacity, exact, same, validationError, returnDocumentUnits, returnPackagingSnapshot } from './native.shared.js';

export async function eligibleCustomerReceipt(receipt, actor, session) {
  const { original, locations, portionIds, requirement, pendingTask } = await eligible(receipt, actor, session);
  if (original.movements.some(move => !portionIds.get(String(move._id))?.length)) {
    throw validationError('Phiếu nhập thiếu thông tin quy cách gốc để hoàn tác');
  }
  return { original, locations, portionIds, requirement, pendingTask };
}

export async function reverseCustomerReceiptStock(parent, receipt, input, actor, session) {
  const { original, locations, portionIds, requirement, pendingTask } = await eligibleCustomerReceipt(receipt, actor, session);
  await guardLocations(locations, session);
  const reversal = await newDocument(m.StockReversal, 'REV', actor, {
    originalTransactionId: original._id,
    sourceDocument: { documentType: receipt.constructor.collection.name, documentId: receipt._id, revision: receipt.version },
    sourceVersion: receipt.version, warehouseIds: [parent.header.warehouseId],
    requestedBy: actor._id, requestedAt: new Date(), reason: input.note,
  }, []);
  for (const [index, move] of original.movements.entries()) {
    const line = receipt.items.id(move.sourceLineId);
    reversal.items.push(copyItem(line, move.quantityBase, {
      ...await returnDocumentUnits(line, session), lineNo: index + 1,
      sources: [{ subjectCollection: 'stock_transactions', documentId: original._id, itemId: move._id, relationCode: 'REVERSES' }],
    }));
  }
  reversal.sources = [source(parent, null, 'REVERSAL')];
  reversal.evidenceIds = input.evidenceIds;
  const posting = beginStock(reversal, actor, 'REVERSAL', input);
  posting.reversedTransactionId = original._id;
  for (const move of [...original.movements].reverse()) {
    const item = reversal.items.find(row => row.sources.some(link => same(link.itemId, move._id)));
    await transferCustodyStock(move.toBalanceId, null, item, posting, actor, session, portionIds.get(String(move._id)));
  }
  await savePosted(reversal, posting, actor, session);
  if (pendingTask) {
    for (const document of [pendingTask, requirement]) {
      document.workflowStatus = 'CANCELLED';
      document.cancelReason = input.note;
      document.cancelledAt = new Date();
      document.cancelledBy = actor._id;
      await saveVersion(document, document.version, session);
    }
  }
  receipt.workflowStatus = 'REVERSED';
  await saveVersion(receipt, receipt.version, session);
  await notifyStockLoss(posting, `Đảo phiếu nhập ${receipt.documentNo}`, session);
  return reversal;
}

export async function eligibleSupplierDispatch(parent, dispatch, session) {
  if (dispatch.workflowStatus !== 'POSTED' || dispatch.acknowledgements?.length) {
    throw validationError('Phiếu xuất chưa ghi sổ hoặc đã có biên nhận NCC');
  }
  const original = await m.StockTransaction.findById(dispatch.stockTransactionId).session(session);
  if (!original?.movements.length || await m.StockTransaction.exists({ reversedTransactionId: original._id }).session(session)) {
    throw validationError('Giao dịch gốc không thể hoàn tác');
  }
  await checkDependentDocuments(dispatch, false, session);
  const locations = [];
  for (const move of original.movements) {
    const stock = move.fromBalanceId && await sourceContext(move.fromBalanceId, session);
    const dispatchLine = dispatch.items.id(move.sourceLineId);
    const sourceLine = parent.items.id(dispatchLine?.sources.find(link => same(link.documentId, parent._id))?.itemId);
    if (!stock?.location || !sourceLine ||
        !same(stock.location.warehouseId, parent.header.warehouseId) || !same(stock.balance.batchId, sourceLine.lotId) ||
        !same(stock.balance._id, sourceLine.details.sourceBalanceId) || stock.balance.ownerType !== sourceLine.details.ownerType ||
        (stock.balance.ownerType === 'SUPPLIER' && !same(stock.balance.ownerId, parent.header.supplierId)) || move.toBalanceId ||
        !move.dispatchPortions?.length || !move.dispatchReservations) {
      throw validationError('Không đủ thông tin nguồn, quy cách hoặc giữ chỗ để hoàn tác');
    }
    if (await m.StocktakeCount.exists({ locationId: stock.location._id, recordedAt: { $gte: original.recordedAt } }).session(session)) {
      throw validationError('Vị trí nguồn đã kiểm kê sau khi xuất');
    }
    locations.push(stock.location._id);
  }
  return { original, locations };
}

export async function reverseSupplierDispatchStock(parent, dispatch, input, actor, session) {
  const { original, locations } = await eligibleSupplierDispatch(parent, dispatch, session);
  await guardLocations(locations, session);
  const reversal = await newDocument(m.StockReversal, 'REV', actor, {
    originalTransactionId: original._id,
    sourceDocument: { documentType: dispatch.constructor.collection.name, documentId: dispatch._id, revision: dispatch.version },
    sourceVersion: dispatch.version, warehouseIds: [parent.header.warehouseId],
    requestedBy: actor._id, requestedAt: new Date(), reason: input.note,
  }, []);
  for (const [index, move] of original.movements.entries()) {
    const line = dispatch.items.id(move.sourceLineId);
    reversal.items.push(copyItem(line, move.quantityBase, {
      ...await returnDocumentUnits(line, session), lineNo: index + 1,
      sources: [{ subjectCollection: 'stock_transactions', documentId: original._id, itemId: move._id, relationCode: 'REVERSES' }],
    }));
  }
  reversal.sources = [source(parent, null, 'REVERSAL')];
  reversal.evidenceIds = input.evidenceIds;
  const posting = beginStock(reversal, actor, 'REVERSAL', input);
  posting.reversedTransactionId = original._id;
  const partialBalances = await restorableDispatchBalances(original, session);
  for (const move of original.movements) {
    const item = reversal.items.find(row => row.sources.some(link => same(link.itemId, move._id)));
    const { balance } = await sourceContext(move.fromBalanceId, session);
    const portions = [];
    for (const portion of move.dispatchPortions) {
      portions.push({ ...portion.toObject(),
        packagingSnapshot: await returnPackagingSnapshot(portion.packagingSnapshot, item.productId, item.lotId, session) });
    }
    await receiveStock(balance, item, portions, posting, actor, session,
      undefined, { restorePartialDispatch: partialBalances.has(String(balance._id)) });
    for (const debit of move.dispatchReservations) {
      const reservation = await m.StockReservation.findOne({
        _id: debit.reservationId, balanceId: balance._id, 'demandRef.documentId': parent._id,
      }).session(session);
      if (!reservation || exact(reservation.consumedQty).lt(String(debit.quantity))) {
        throw validationError('Giữ chỗ nguồn đã thay đổi');
      }
      reservation.consumedQty = exact(reservation.consumedQty).minus(String(debit.quantity)).toFixed();
      reservation.version++;
      await reservation.save({ session });
    }
  }
  await verifyCapacity(locations, session, locations);
  await savePosted(reversal, posting, actor, session);
  dispatch.workflowStatus = 'REVERSED';
  await saveVersion(dispatch, dispatch.version, session);
  return reversal;
}
