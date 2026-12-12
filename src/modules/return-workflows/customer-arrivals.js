import * as s from './native.shared.js';

export const multiArrival = doc => doc.header?.arrivalMode === 'MULTIPLE';

export const activeInspections = doc => {
  const replaced = new Set((doc.inspectionCorrections ?? []).map(row => row.returnVersion));
  return (doc.inspections ?? []).filter(row => !replaced.has(row.returnVersion));
};

export const activeReturnLines = doc => {
  const retired = new Set((doc.inspectionCorrections ?? []).flatMap(row => row.retiredLineIds.map(String)));
  return doc.items.filter(item => !retired.has(String(item._id)));
};

export const unarrivedLines = doc => {
  const inspected = new Set(activeInspections(doc).map(row => String(row.returnLineId)));
  return activeReturnLines(doc).filter(item => !inspected.has(String(item._id)));
};

export const pendingCorrection = doc => {
  const version = doc.inspections.at(-1)?.returnVersion;
  return doc.inspectionCorrections?.find(row => row.returnVersion === version);
};

export const currentArrival = doc => {
  const version = doc.inspections.at(-1)?.returnVersion;
  return pendingCorrection(doc) ? [] : doc.inspections.filter(row => row.returnVersion === version);
};

export function correctionState(doc, receipts) {
  if (!multiArrival(doc) || doc.pendingInspection || doc.shortClosure ||
      !['INSPECTED', 'ACCEPTED', 'PARTIAL', 'REJECTED', 'OPEN', 'COMPLETED'].includes(doc.workflowStatus)) return;
  const arrival = currentArrival(doc);
  if (!arrival.length) return;
  const inspections = new Set(arrival.map(row => String(row._id)));
  const blockers = receipts.filter(receipt => receipt.workflowStatus === 'DRAFT' ||
    (receipt.workflowStatus === 'POSTED' && receipt.items.some(item => inspections.has(String(item.inspectionId)))));
  const handback = doc.handbacks?.some(row => arrival.some(record => s.same(record.returnLineId, row.returnLineId)));
  return {
    inspectionVersion: arrival[0].returnVersion,
    ...(handback && { reason: 'Đợt này đã bàn giao hàng lại cho khách. Cần đối chiếu riêng.' }),
    blockers: blockers.map(receipt => ({
      id: String(receipt._id), documentNo: receipt.documentNo, status: receipt.workflowStatus,
    })),
  };
}

export async function reopenArrival(doc, state, actor, session, reason) {
  const retiredLineIds = [];
  for (const inspection of currentArrival(doc)) {
    const item = doc.items.id(inspection.returnLineId);
    const claim = item && await s.m.ReturnQuantityClaim.findOne({ requestLineId: item._id }).session(session);
    if (!claim || !s.remainingClaim(claim).eq(String(item.qtyBase))) {
      throw s.validationError('Cần đối chiếu hạn mức của đợt kiểm trước khi sửa');
    }
    if (!inspection.arrivalSourceLineId) continue;
    const root = doc.items.id(inspection.arrivalSourceLineId);
    if (!root) throw s.validationError('Không tìm thấy dòng đề nghị gốc của đợt kiểm');
    const qty = s.remainingClaim(claim);
    await s.resolveClaim(item._id, qty, 'RELEASED', doc, actor, session);
    await s.reacquireClaim(root._id, qty, doc, actor, session);
    resizeArrivalLine(root, s.exact(root.qtyBase).plus(qty).toFixed());
    retiredLineIds.push(item._id);
  }
  doc.inspectionCorrections ??= [];
  doc.inspectionCorrections.push({
    returnVersion: state.inspectionVersion, retiredLineIds, reason,
    correctedBy: actor._id, correctedAt: new Date(),
  });
  if (doc.arrivalExceptionPending) doc.arrivalExceptionPending = false;
  doc.workflowStatus = 'OPEN';
}

function resizeArrivalLine(item, quantity) {
  item.set({ qtyBase: quantity, enteredQty: quantity, enteredUnit: item.baseUnitSnapshot, baseUnitsPerUnit: '1' });
  for (const link of item.sources) link.linkedQty = quantity;
}

export function combineAcceptedCartonsAndPieces(lines) {
  const candidates = lines.filter(row => row.qualityCode === 'GOOD' &&
    ['SEALED', 'LOOSE'].includes(row.packagingCondition) && s.exact(row.qtyReceived).gt(0));
  const groups = Map.groupBy(candidates, row => JSON.stringify([row.returnLineId, row.assessmentReason]));
  const replacements = new Map();
  for (const rows of groups.values()) {
    if (new Set(rows.map(row => row.packagingCondition)).size < 2) continue;
    const portions = rows.flatMap(row => row.portions ?? [{ packagingState: row.packagingCondition, quantityBase: row.qtyReceived }]);
    if (portions.length > 50 || rows.some(row => row.portions && (
      !s.sum(row.portions, 'quantityBase').eq(row.qtyReceived) ||
      row.portions.some(portion => portion.packagingState !== row.packagingCondition)
    ))) continue;
    const [first, ...rest] = rows;
    replacements.set(first, { ...first, packagingCondition: 'UNKNOWN', qtyReceived: s.sum(rows, 'qtyReceived').toFixed(), portions });
    for (const row of rest) replacements.set(row, null);
  }
  return lines.flatMap(row => replacements.has(row) ? replacements.get(row) ?? [] : row);
}

export async function allocateArrival(doc, actor, session, operationId, lines) {
  const unarrived = new Map(unarrivedLines(doc).map(item => [String(item._id), item]));
  const processed = [];
  const groups = Map.groupBy(lines, row => row.returnLineId);
  for (const [id, rows] of groups) {
    const original = unarrived.get(id);
    if (!original) throw s.validationError('Dòng này đã được kiểm ở một đợt trước');
    const total = s.sum(rows, 'qtyReceived');
    if (total.gt(String(original.qtyBase))) throw s.validationError('Tổng các phần vượt lượng khách chưa mang đến');
    for (const row of rows) await s.assertWholeQuantity(original.productId, row.qtyReceived, session);
    if (total.gt(0)) processed.push({ original, rows: rows.filter(row => s.exact(row.qtyReceived).gt(0)), total });
  }
  if (!processed.length) throw s.validationError('Nhập lượng thực nhận cho ít nhất một dòng');
  if (!operationId) return lines;

  const allocated = [];
  for (const { original, rows, total } of processed) {
    const balance = s.exact(original.qtyBase).minus(total);
    const basis = { ...original.toObject(), enteredUnit: original.baseUnitSnapshot, baseUnitsPerUnit: '1' };
    const claim = await s.m.ReturnQuantityClaim.findOne({ requestLineId: original._id }).session(session);
    if (!claim || s.remainingClaim(claim).lt(total)) throw s.validationError('Không đủ hạn mức đã giữ cho dòng trả');
    for (const [index, row] of rows.entries()) {
      if (balance.isZero() && index === rows.length - 1) {
        resizeArrivalLine(original, row.qtyReceived);
        allocated.push(row);
        continue;
      }
      const child = await s.copyReturnLine(basis, row.qtyReceived, doc.items.length + 1, {
        lineKind: original.lineKind, details: basis.details, sources: basis.sources.map(link => ({ ...link, linkedQty: row.qtyReceived })),
      }, session);
      doc.items.push(child);
      await s.resolveClaim(original._id, row.qtyReceived, 'RELEASED', doc, actor, session);
      await new s.m.ReturnQuantityClaim({ claimKind: 'CR', requestLineId: child._id, sourceKind: claim.sourceKind,
        sourceLineId: claim.sourceLineId, claimedQtyBase: row.qtyReceived, createdBy: actor._id, operationId,
        version: 1, events: [] }).save({ session });
      allocated.push({ ...row, returnLineId: String(child._id), arrivalSourceLineId: original._id });
    }
    if (balance.gt(0)) resizeArrivalLine(original, balance.toFixed());
  }
  return allocated;
}

export async function settleArrival(doc, approval, session) {
  const decisions = approval.reviewedContent.items;
  const claims = await s.m.ReturnQuantityClaim.find({ requestLineId: { $in: decisions.map(row => row._id) } }).session(session);
  const unreturned = decisions.some(row => s.sum(row.inspection.portions, 'quantityBase').minus(row.approvedQtyBase)
    .gt(s.sum((doc.handbacks ?? []).filter(back => s.same(back.returnLineId, row._id)), 'quantityBase')));
  const unposted = decisions.some(row => {
    const claim = claims.find(candidate => s.same(candidate.requestLineId, row._id));
    return s.exact(row.approvedQtyBase).gt(claim ? s.receivedClaim(claim) : 0);
  });
  if (unposted || unreturned) {
    doc.workflowStatus = decisions.some(row => s.exact(row.approvedQtyBase).gt(0)) ? 'PARTIAL' : 'REJECTED';
    return;
  }
  doc.workflowStatus = unarrivedLines(doc).length && !doc.shortClosure ? 'OPEN' : 'COMPLETED';
}
