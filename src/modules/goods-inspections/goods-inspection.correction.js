import { GoodsInspection, GoodsArrival, SupplierReturn } from '../../models/runtime.js';
import { requirePermission } from '../../shared/utils/access.js';
import { validationError } from '../../shared/utils/ApiError.js';
import { command, checkVersion, saveVersion } from '../../shared/utils/document-command.js';
import { sourceLink } from '../../shared/utils/document-copy.js';
import { findPurchase, newDocument, evidenceFor, replayPurchase, activePo, lockOpenPo, markCancelled, inspectionReceipts, canReopen, canCorrect } from '../../shared/utils/purchase-core.js';
import { prepare, inspectionSource } from './goods-inspection.service.js';

function blocker(document, action, message) {
  return {
    documentType: document.constructor.collection.name,
    documentId: String(document._id),
    documentNo: document.documentNo,
    workflowStatus: document.workflowStatus,
    action,
    message,
  };
}

function receiptBlocker(document, suffix, label) {
  if (document.workflowStatus === 'DRAFT') return blocker(document, 'CANCEL_' + suffix, `Hủy ${label} ${document.documentNo}`);
  if (document.workflowStatus === 'POSTED') return blocker(document, 'REVERSE_' + suffix, `Đảo ${label} ${document.documentNo}`);
  return blocker(document, null, `${document.constructor.collection.name} ${document.documentNo} (${document.workflowStatus})`);
}

async function correctionBlockers(inspection, session) {
  const id = inspection._id;
  const resolved = ['CANCELLED', 'REVERSED'];
  const linked = await inspectionReceipts(id, session);
  const heldIds = new Set(linked.custody.map(receipt => String(receipt._id)));
  const isFromCustody = receipt => [...(receipt.sources ?? []), ...receipt.items.flatMap(item => item.sources ?? [])]
    .some(ref => ref.subjectCollection === 'custody_receipts' && heldIds.has(String(ref.documentId)));
  const receipts = linked.purchase.filter(receipt => !resolved.includes(receipt.workflowStatus));
  const ordered = [...receipts.filter(isFromCustody), ...receipts.filter(receipt => !isFromCustody(receipt))];
  const blockers = ordered.map(receipt => receiptBlocker(receipt, 'RECEIPT', 'phiếu nhập'));
  for (const receipt of linked.custody) {
    if (resolved.includes(receipt.workflowStatus)) continue;
    const row = receiptBlocker(receipt, 'CUSTODY', 'phiếu giữ hộ');
    if (row.action === 'REVERSE_CUSTODY') row.message += '. Nếu có phiếu nhập từ hàng giữ hộ, đảo phiếu nhập trước.';
    blockers.push(row);
  }
  const replacements = await GoodsInspection.find({
    'header.previousInspectionId': id, workflowStatus: { $ne: 'CANCELLED' },
  }).select('documentNo workflowStatus').sort('documentNo').session(session);
  for (const replacement of replacements) {
    blockers.push(blocker(replacement, 'USE_REPLACEMENT', `Đã có bản thay thế ${replacement.documentNo}`));
  }
  const returns = await SupplierReturn.find({
    'items.sources.documentId': id, workflowStatus: { $nin: ['CANCELLED', 'DRAFT'] },
  }).select('documentNo workflowStatus').sort('documentNo').session(session);
  for (const document of returns) {
    blockers.push(blocker(document, null, `supplier_returns ${document.documentNo} (${document.workflowStatus})`));
  }
  // Supplier returns can only be raised from posted receipts, so the receipt statuses already cover them for reopening.
  return { blockers, reversed: canCorrect(linked) };
}

const USE_REOPEN = 'Phiếu nhập chưa ghi tồn: dùng Mở lại phiếu kiểm';

export async function correctionPreflight(user, id) {
  requirePermission(user, 'goods_receipt_inspection:update');
  const inspection = await findPurchase(id, user, null, { kind: 'INSPECTION' });
  const inspectionVersion = inspection.version;
  if (inspection.workflowStatus !== 'CONFIRMED') {
    return { eligible: false, blockers: [], inspectionVersion, reason: 'Chỉ thay kết quả đã xác nhận' };
  }
  if (!await GoodsArrival.exists({ _id: inspection.header.arrivalId })) {
    return { eligible: false, blockers: [], inspectionVersion, reason: 'Thiếu hồ sơ hàng đến' };
  }
  const { blockers, reversed } = await correctionBlockers(inspection);
  if (!blockers.length && !reversed) return { eligible: false, blockers, inspectionVersion, reason: USE_REOPEN };
  return { eligible: blockers.length === 0, blockers, inspectionVersion };
}

export function replaceInspection(user, id, input) {
  return command(user, 'REPLACE_GOODS_INSPECTION', 'goods_receipt_inspection:update', id, input, replayPurchase, async (session, actor) => {
    const { inspection, arrival } = await inspectionSource(actor, id, session);
    checkVersion(inspection, input.expectedVersion);
    if (inspection.workflowStatus !== 'CONFIRMED') throw validationError('Chỉ thay kết quả đã xác nhận');
    const { blockers, reversed } = await correctionBlockers(inspection, session);
    if (blockers.length) throw validationError(`Cần xử lý ${blockers.length} chứng từ trước khi sửa kết quả kiểm`, blockers);
    if (!reversed) throw validationError(USE_REOPEN);
    await evidenceFor(actor, inspection, input.evidenceIds, session);
    const po = await activePo(actor, arrival.header.purchaseOrderId, input.expectedPoVersion, session);
    await lockOpenPo(po, session);
    const newArrival = await newDocument(GoodsArrival, 'ARR', actor, {
      ...arrival.header.toObject(), recordedAt: undefined, arrivedAt: new Date(input.arrivedAt),
      deliveryReference: input.deliveryReference, deliveredBy: input.deliveredBy,
    });
    const document = await newDocument(GoodsInspection, 'INS', actor, {
      arrivalId: newArrival._id, warehouseId: arrival.header.warehouseId,
      previousInspectionId: inspection._id, correctionReason: input.reason, participants: [actor._id],
    });
    newArrival.sources = [sourceLink(po), sourceLink(arrival, null, null, 'CORRECTION')];
    document.sources = [sourceLink(newArrival), sourceLink(inspection, null, null, 'REPLACES')];
    await prepare(po, input, actor, session, newArrival, document);
    await newArrival.save({ session });
    await document.save({ session });
    await saveVersion(inspection, inspection.version, session);
    return { document, reason: input.reason };
  });
}

export function reopenInspection(user, id, input) {
  return command(user, 'REOPEN_INSPECTION', 'goods_receipt_inspection:update', id, input, replayPurchase, async (session, actor) => {
    const { inspection, arrival } = await inspectionSource(actor, id, session);
    checkVersion(inspection, input.expectedVersion);
    if (inspection.workflowStatus !== 'CONFIRMED') throw validationError('Chỉ mở lại phiếu kiểm đã xác nhận');
    if (await GoodsInspection.exists({ 'header.previousInspectionId': inspection._id, workflowStatus: { $ne: 'CANCELLED' } }).session(session))
      throw validationError('Phiếu kiểm đã có bản thay thế');
    const linked = await inspectionReceipts(inspection._id, session);
    const receipts = [...linked.purchase, ...linked.custody];
    if (!canReopen(linked)) {
      const blocking = receipts.filter(row => !['DRAFT', 'CANCELLED'].includes(row.workflowStatus));
      const hint = blocking.some(row => row.workflowStatus === 'POSTED')
        ? 'GR đã ghi tồn phải đảo phiếu'
        : 'Phiếu nhập đã ghi tồn rồi đảo: dùng Sửa kết quả kiểm';
      throw validationError(`${hint}. Chứng từ chặn: ${blocking.map(row => row.documentNo).join(', ')}`,
        blocking.map(row => receiptBlocker(row, row.constructor.collection.name === 'custody_receipts' ? 'CUSTODY' : 'RECEIPT', 'phiếu')));
    }
    // Checked after the receipts: a fully received PO should still be told to reverse them.
    const po = await activePo(actor, arrival.header.purchaseOrderId, input.expectedPoVersion, session);
    for (const receipt of receipts.filter(row => row.workflowStatus === 'DRAFT')) {
      markCancelled(receipt, actor, input.reason);
      await saveVersion(receipt, receipt.version, session);
    }
    inspection.workflowStatus = 'DRAFT';
    inspection.header.confirmedBy = undefined;
    inspection.header.confirmedAt = undefined;
    arrival.workflowStatus = 'DRAFT';
    arrival.header.recordedAt = undefined;
    await saveVersion(arrival, arrival.version, session);
    await saveVersion(po, po.version, session);
    return {
      document: await saveVersion(inspection, input.expectedVersion, session),
      versionBefore: input.expectedVersion,
      reason: input.reason,
    };
  });
}
