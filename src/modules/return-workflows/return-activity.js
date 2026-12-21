import { m, scoped, resources, ref, same, notFoundError, requirePermission } from './native.shared.js';

// Keep only fields shared by all readers of a return. In particular, never copy
// source prices, customer contact details or attachment metadata into a snapshot.
export function returnSnapshot(doc) {
  return {
    id: String(doc._id), version: doc.version, status: doc.workflowStatus,
    plannedDate: doc.header.plannedDate, note: doc.note,
    lines: doc.items.map(item => ({
      product: item.productNameSnapshot || String(item.productId),
      quantity: String(item.qtyBase), unit: item.baseUnitSnapshot, reason: item.details?.reason,
    })),
  };
}

export function voucherResult(docs, cancelled = []) {
  return {
    resultRefs: docs.map(doc => ref(doc)),
    auditChanges: [...docs, ...cancelled].map(doc => ({ field: 'returnVoucher', after: returnSnapshot(doc) })),
  };
}

async function linkedVoucher(user, parent, supplier, id) {
  const filter = { _id: id, 'header.warehouseId': parent.header.warehouseId };
  if (supplier) requirePermission(user, 'goods_issue:read');
  const doc = supplier
    ? await m.SupplierReturnIssue.findOne({ ...filter, 'header.supplierReturnId': parent._id }) ??
      await m.CustodyRelease.findOne({ ...filter, 'header.ownerType': 'SUPPLIER',
        sources: { $elemMatch: { subjectCollection: m.SupplierReturn.collection.name, documentId: parent._id } } })
    : await m.CustomerReturnReceipt.findOne({ ...filter, 'header.returnId': parent._id });
  if (!doc) throw notFoundError();
  return doc;
}

const byId = rows => new Map(rows.map(row => [String(row._id), row]));

export async function returnActivity(user, resource, id, documentId) {
  const [Model, permission] = resources[resource];
  const parent = await scoped(Model, id, user, undefined, permission);
  const supplier = resource === 'supplier-returns';
  const voucher = documentId && await linkedVoucher(user, parent, supplier, documentId);
  const doc = voucher || parent;
  const subject = { subjectType: Model.collection.name, subjectId: parent._id };
  const audits = await m.AuditLog.find(subject)
    .select('actorType actorId actorSnapshot action result reason operationId occurredAt versionBefore versionAfter changes')
    .sort({ occurredAt: 1, _id: 1 }).lean();
  const operations = await m.OperationRecord.find({ ...subject, _id: { $in: audits.map(a => a.operationId).filter(Boolean) } })
    .select('resultCode resultRefs decisionId').lean();
  const [users, decisions, reversals] = await Promise.all([
    m.User.find({ _id: { $in: [doc.createdBy, ...audits.map(a => a.actorId)].filter(Boolean) } })
      .select('fullName username roleId').populate('roleId', 'code name').lean(),
    m.ApprovalHistory.find({ ...subject, decisionScope: supplier ? 'SUPPLIER_RETURN_REQUEST' : 'CUSTOMER_RETURN_REQUEST',
      _id: { $in: operations.map(op => op.decisionId).filter(Boolean) } }).select('decision reason').lean(),
    voucher ? m.StockReversal.find({ 'header.sourceDocument.documentId': voucher._id,
      'sources.documentId': parent._id }).select('_id').lean() : [],
  ]);
  const people = byId(users), commands = byId(operations), reviews = byId(decisions);
  function actor(id, snapshot) {
    if (!id) return null;
    const person = people.get(String(id));
    return { id: String(id), name: person?.fullName || person?.username || snapshot?.username || null,
      username: person?.username ?? snapshot?.username ?? null, roleCode: snapshot?.roleCode ?? person?.roleId?.code ?? null,
      roleName: person?.roleId?.name ?? null };
  }

  const events = [];
  let previous;
  for (const audit of audits) {
    const op = commands.get(String(audit.operationId));
    const change = audit.changes?.find(row => voucher
      ? row.field === 'returnVoucher' && same(row.after?.id, voucher._id)
      : row.field === 'returnRequest');
    const linked = voucher && op?.resultRefs?.find(link =>
      link.documentType === voucher.constructor.collection.name && same(link.documentId, voucher._id));
    if (voucher && !change && !linked && !op?.resultRefs?.some(link =>
      reversals.some(reversal => same(link.documentId, reversal._id)))) continue;
    const review = reviews.get(String(op?.decisionId));
    const after = change?.after;
    // A prior voucher snapshot is valid only when the two revisions are consecutive.
    const before = voucher && previous && previous.version + 1 === after?.version ? previous : change?.before;
    events.push({
      id: String(audit._id), action: audit.action, at: audit.occurredAt,
      actor: audit.actorType === 'SYSTEM' ? null : actor(audit.actorId, audit.actorSnapshot),
      result: audit.result, decision: review?.decision, reason: review?.reason || audit.reason,
      statusAfter: voucher ? after?.status : op?.resultCode,
      versionBefore: voucher ? before?.version : audit.versionBefore,
      versionAfter: voucher ? after?.version ?? linked?.revision : audit.versionAfter,
      before, after,
    });
    previous = after;
  }
  const code = supplier ? 'SR' : 'CR';
  const created = voucher ? events.some(event => event.versionAfter === 1 ||
    ['CREATE_SR_ISSUE', 'INSPECT_CR', 'CONFIRM_INSPECT_SR', 'INSPECT_AND_RECEIVE_CR'].includes(event.action))
    : events.some(event => ['CREATE_' + code, 'DRAFT_' + code].includes(event.action));
  if (!created && doc.createdAt) events.unshift({ id: 'created', action: voucher ? 'CREATE_RETURN_VOUCHER' : 'CREATE_' + code,
    at: doc.createdAt, actor: actor(doc.createdBy), versionAfter: 1 });
  return { id: String(doc._id), events: events.reverse() };
}
