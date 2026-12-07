import { m, exact, sum, same, envelope, copyReturnLine, source, saveVersion, validationError } from './native.shared.js';

export const customerPostingDraft = (parent, session) =>
  m.CustomerReturnReceipt.findOne({ 'header.returnId': parent._id, workflowStatus: 'DRAFT' }).session(session);

export async function supplierPostingDrafts(parent, session) {
  const store = await m.SupplierReturnIssue.findOne({ 'header.supplierReturnId': parent._id, workflowStatus: 'DRAFT' }).session(session);
  const custody = await m.CustodyRelease.findOne({ 'sources.documentId': parent._id, 'header.ownerType': 'SUPPLIER', workflowStatus: 'DRAFT' }).session(session);
  return [store, custody];
}

export function requireSelectedSupplierDraft(parent, input, drafts) {
  if (!input.postingDraftId) return;
  const [store, custody] = drafts;
  const selected = drafts.find(draft => draft && same(draft._id, input.postingDraftId));
  const ownerType = selected === store ? 'STORE' : 'SUPPLIER';
  if (!selected || (store && custody) || input.lines.some(row => parent.items.id(row.lineId)?.details.ownerType !== ownerType)) {
    throw validationError('Phiếu xuất nháp hoặc nhóm hàng đã thay đổi. Tải lại chứng từ.');
  }
}

export async function prepareCustomerPosting(parent, actor, session, rows, input = {}) {
  const prior = await customerPostingDraft(parent, session);
  if (prior && !input.replaceDraft) return prior;
  const draft = prior ?? await envelope(m.CustomerReturnReceipt, actor,
    { warehouseId: parent.header.warehouseId, returnId: parent._id }, [], 'DRAFT');
  draft.items = [];
  for (const [index, row] of rows.entries()) {
    const item = parent.items.id(row.lineId);
    if (!item) throw validationError('Dòng không thuộc đề nghị trả');
    const inspection = parent.inspections.findLast(record => same(record.returnLineId, item._id));
    draft.items.push(await copyReturnLine(item, row.qtyBase, index + 1, {
      ...(inspection && { inspectionId: inspection._id }),
      ...(row.locationId && { destinationLocationId: row.locationId }),
      ...(row.qualityCode && { qualityCode: row.qualityCode }),
      sources: [source(parent, item, 'ACCEPTED_RETURN', row.qtyBase)],
    }, session));
  }
  if (input.replaceDraft) {
    draft.note = input.note || '';
    draft.evidenceIds = input.evidenceIds ?? [];
  }
  return prior ? saveVersion(draft, draft.version, session) : draft.save({ session });
}

export async function prepareSupplierPostings(parent, actor, session, rows, input = {}) {
  const [store, custody] = await supplierPostingDrafts(parent, session);
  const result = [];
  const checked = parent.preDispatchInspections?.findLast(record => record.status === 'CONFIRMED');
  for (const ownerType of ['STORE', 'SUPPLIER']) {
    const lines = rows.filter(row => parent.items.id(row.lineId)?.details.ownerType === ownerType);
    if (!lines.length) continue;
    const prior = ownerType === 'STORE' ? store : custody;
    if (prior && !input.replaceDraft) { result.push(prior); continue; }
    const warehouseId = parent.header.warehouseId;
    const draft = prior ?? await envelope(ownerType === 'STORE' ? m.SupplierReturnIssue : m.CustodyRelease, actor,
      ownerType === 'STORE' ? { warehouseId, supplierReturnId: parent._id }
        : { warehouseId, ownerType, ownerId: parent.header.supplierId }, [], 'DRAFT');
    draft.sources = [source(parent, null, 'SUPPLIER_RETURN')];
    draft.items = [];
    for (const [index, row] of supplierDispatchParts(lines, checked).entries()) {
      const item = parent.items.id(row.lineId);
      draft.items.push(await copyReturnLine(item, row.qtyBase, index + 1, { ...(row.condition && { note: row.condition }), sources: [source(parent, item, 'SUPPLIER_DISPATCH', row.qtyBase)] }, session));
    }
    if (input.replaceDraft) {
      draft.note = input.note || '';
      draft.evidenceIds = input.evidenceIds ?? [];
      if (ownerType === 'STORE') draft.header.receivedByName = input.recipientName || '';
      else draft.header.recipientName = input.recipientName || '';
    }
    result.push(prior ? await saveVersion(draft, draft.version, session) : await draft.save({ session }));
  }
  if (checked && result.length) {
    checked.draftDispatchIds = [...new Set([...(checked.draftDispatchIds ?? []), ...result.map(draft => String(draft._id))])];
  }
  return result;
}

export function supplierDispatchParts(lines, inspection) {
  return lines.flatMap(row => {
    const checked = inspection?.lines.find(line => same(line.itemId, row.lineId));
    return checked?.parts?.length
      ? checked.parts.map(part => ({ lineId: row.lineId, qtyBase: String(part.qtyBase), condition: part.condition }))
      : [{ ...row, condition: checked?.condition }];
  });
}

export async function cancelPostingDrafts(drafts, actor, note, session) {
  for (const draft of drafts.filter(Boolean)) {
    draft.workflowStatus = 'CANCELLED';
    draft.cancelledAt = new Date();
    draft.cancelledBy = actor._id;
    draft.cancelReason = note;
    await saveVersion(draft, draft.version, session);
  }
}

export function validateCheckedDispatch(parent, inspection, lines, prior) {
  if (parent.items.some(item => item.details.agreedQty == null)) {
    throw validationError('Kế toán cần xác minh tất cả dòng trước khi xuất hàng');
  }
  if (parent.header.inspectionRequired || inspection) {
    const checked = inspection?.lines.filter(row => exact(row.qtyBase).gt(0)) ?? [];
    if (!checked.length || checked.length !== lines.length ||
        lines.some(row => !checked.some(line => same(line.itemId, row.lineId) && exact(line.qtyBase).eq(row.qtyBase)))) {
      throw validationError('Thực xuất phải khớp phiếu kiểm đã chốt');
    }
  }
  for (const row of lines) {
    const item = parent.items.id(row.lineId);
    if (!item) throw validationError('Dòng không thuộc đề nghị trả');
    const agreed = parent.agreements.filter(entry => same(entry.itemId, item._id)).at(-1);
    const posted = sum(prior.flatMap(issue => issue.items).filter(line => line.sources.some(link => same(link.itemId, item._id))));
    if (!agreed || posted.plus(row.qtyBase).gt(String(agreed.agreedQtyBase))) {
      throw validationError('Vượt thỏa thuận còn lại');
    }
  }
}
