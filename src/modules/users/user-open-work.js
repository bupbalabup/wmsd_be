import * as m from '../../models/runtime.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { OPEN_SALES_ISSUE_STATUSES } from '../../shared/utils/sales-commitments.js';

const LIMIT = 50;
// `shared`: warehouse work is often continued by someone other than its creator, so a user who
// has acted on the document is also in the middle of it.
const SOURCES = [
  { Model: m.ReplenishmentRequest, statuses: ['DRAFT', 'SUBMITTED', 'APPROVED'] },
  { Model: m.PurchaseOrder, statuses: ['DRAFT', 'OPEN', 'PARTIAL'] },
  { Model: m.CustomerRequest, statuses: ['DRAFT', 'PENDING_APPROVAL', 'CONFIRMED', 'PARTIAL'] },
  { Model: m.SalesGoodsIssue, statuses: OPEN_SALES_ISSUE_STATUSES, shared: true },
  { Model: m.CustomerReturn, statuses: ['DRAFT', 'PENDING_APPROVAL', 'OPEN', 'INSPECTED', 'ACCEPTED', 'PARTIAL'] },
  { Model: m.SupplierReturn, statuses: ['DRAFT', 'PENDING_APPROVAL', 'AGREEMENT_PENDING', 'READY', 'ISSUE_DRAFT', 'PICKED', 'PACKED', 'PARTIAL', 'DISPATCHED', 'ACKNOWLEDGED'] },
  { Model: m.SupplierReturnIssue, statuses: ['DRAFT'] },
  { Model: m.GoodsInspection, statuses: ['DRAFT'] },
  { Model: m.GoodsReceipt, statuses: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'] },
  { Model: m.CustodyRelease, statuses: ['DRAFT'] },
  { Model: m.TransferOrder, statuses: ['OPEN', 'PARTIAL'], shared: true, assigned: true },
  { Model: m.Stocktake, statuses: ['PLANNED', 'COUNTING', 'RECONCILING'], shared: true },
  { Model: m.OpeningStock, statuses: ['DRAFT'] },
];

/** Unfinished documents of one account, shown to the administrator before the account is locked. */
export async function userOpenWork(id) {
  const user = await m.User.findById(id).select('_id').lean();
  if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
  const groups = await Promise.all(SOURCES.map(async ({ Model, statuses, shared, assigned }) => {
    const subjectType = Model.collection.name;
    const handled = shared ? await m.OperationRecord.distinct('subjectId', { actorId: user._id, subjectType }) : [];
    const filter = { workflowStatus: { $in: statuses }, $or: [{ createdBy: user._id },
      ...(assigned ? [{ 'header.assignedTo': user._id }] : []), ...(handled.length ? [{ _id: { $in: handled } }] : [])] };
    const [rows, total] = await Promise.all([
      Model.find(filter).select('documentNo documentKind workflowStatus header.taskKind createdAt').sort({ createdAt: -1 }).limit(LIMIT).lean(),
      Model.countDocuments(filter),
    ]);
    return { total, items: rows.map(row => ({ id: String(row._id), type: subjectType, kind: row.header?.taskKind ?? row.documentKind ?? null,
      documentNo: row.documentNo, status: row.workflowStatus, createdAt: row.createdAt })) };
  }));
  return { total: groups.reduce((sum, group) => sum + group.total, 0),
    items: groups.flatMap(group => group.items).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, LIMIT) };
}
