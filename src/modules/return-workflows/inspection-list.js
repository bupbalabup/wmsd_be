import { forbiddenError } from '../../shared/utils/ApiError.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { exact, hasPermission, m, requireWarehouseAccess } from './native.shared.js';
import { quantityProgress } from './quantity-progress.js';

const supplierStates = ['READY', 'PARTIAL', 'ACKNOWLEDGED'];
const activeStatuses = ['DRAFT', 'CONFIRMED'];

function supplierFlow(doc) {
  const custody = doc.items.map(item =>
    item.details?.ownerType === 'SUPPLIER' ||
    item.sources?.some(source => source.subjectCollection === 'custody_receipts'));
  if (!custody.some(Boolean)) return 'STORE';
  return custody.every(Boolean) ? 'CUSTODY' : 'MIXED';
}

function customerRows(doc) {
  const batches = new Map();
  for (const record of doc.inspections ?? []) {
    // A confirmation writes one record per line at the same parent version.
    const key = record.returnVersion ?? String(record._id);
    if (!batches.has(key)) batches.set(key, { record, lineCount: 0 });
    batches.get(key).lineCount += 1;
  }
  const rows = [...batches.values()].map(({ record, lineCount }, index) => ({
    inspectionId: String(record._id), sequence: index + 1, status: 'CONFIRMED',
    recordedAt: record.inspectedAt, lineCount,
  }));
  const pending = doc.pendingInspection;
  if (pending && ['OPEN', 'INSPECTED'].includes(doc.workflowStatus)) {
    rows.push({
      status: 'DRAFT', sequence: rows.length + 1, recordedAt: pending.savedAt,
      editMode: pending.reassess ? 'reassess' : 'inspect', lineCount: pending.lines?.length ?? 0,
    });
  } else if (!pending && doc.workflowStatus === 'OPEN') {
    rows.push({ status: 'WAITING', editMode: 'inspect', lineCount: doc.items?.length ?? 0 });
  }
  return rows;
}

async function supplierDispatches(docs) {
  if (!docs.length) return new Map();
  const ids = docs.map(doc => doc._id);
  const [issues, releases] = await Promise.all([
    m.SupplierReturnIssue.find({ 'header.supplierReturnId': { $in: ids }, workflowStatus: 'POSTED' })
      .select('documentKind workflowStatus header.supplierReturnId items.qtyBase items.sources.itemId').lean(),
    m.CustodyRelease.find({ 'sources.documentId': { $in: ids }, workflowStatus: 'POSTED' })
      .select('documentKind workflowStatus sources.documentId items.qtyBase items.sources.itemId').lean(),
  ]);
  const byReturn = new Map();
  function append(id, doc) {
    const key = String(id);
    byReturn.set(key, [...(byReturn.get(key) ?? []), doc]);
  }
  for (const issue of issues) append(issue.header.supplierReturnId, issue);
  for (const release of releases) {
    for (const id of new Set((release.sources ?? []).map(link => String(link.documentId)))) append(id, release);
  }
  return byReturn;
}

export async function listReturnInspections(user, query) {
  const inspectCustomer = hasPermission(user, 'customer_return:inspect') && hasPermission(user, 'customer_return:read');
  const inspectSupplier = hasPermission(user, 'supplier_return:dispatch') && hasPermission(user, 'supplier_return:read');
  if (!inspectCustomer && !inspectSupplier) throw forbiddenError();
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  const scope = query.warehouseId ? { 'header.warehouseId': query.warehouseId }
    : currentRole(user)?.code === 'OWNER' ? {} : { 'header.warehouseId': { $in: user.warehouseIds ?? [] } };
  if (query.search) {
    const escaped = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    scope.documentNo = { $regex: escaped, $options: 'i' };
  }
  const includeWaiting = !query.status || query.status === 'WAITING';
  const customerHistory = { 'inspections.0': { $exists: true } };
  const customerDraft = { pendingInspection: { $ne: null }, workflowStatus: { $in: ['OPEN', 'INSPECTED'] } };
  const supplierHistory = { 'preDispatchInspections.0': { $exists: true } };
  const supplierWaiting = { 'header.inspectionRequired': true, workflowStatus: { $in: supplierStates },
    items: { $elemMatch: { 'details.agreedQty': { $gt: 0 } } },
    preDispatchInspections: { $not: { $elemMatch: { status: { $in: activeStatuses } } } },
  };
  const [customers, suppliers] = await Promise.all([
    inspectCustomer && (!query.flow || query.flow === 'CUSTOMER')
      ? m.CustomerReturn.find({ ...scope, $or: [customerHistory, customerDraft, ...(includeWaiting ? [{ workflowStatus: 'OPEN' }] : [])] })
        .select('documentNo workflowStatus header.warehouseId updatedAt createdAt items._id inspections._id inspections.returnVersion inspections.inspectedAt pendingInspection.savedAt pendingInspection.reassess pendingInspection.lines.returnLineId').lean()
      : [],
    inspectSupplier && query.flow !== 'CUSTOMER'
      ? m.SupplierReturn.find({ ...scope, $or: [supplierHistory, ...(includeWaiting ? [supplierWaiting] : [])] })
        .select('documentNo workflowStatus header.warehouseId header.inspectionRequired updatedAt createdAt items._id items.qtyBase items.details.ownerType items.details.agreedQty items.details.shortClosedQty items.sources.subjectCollection preDispatchInspections._id preDispatchInspections.status preDispatchInspections.inspectedAt preDispatchInspections.lines.itemId').lean()
      : [],
  ]);
  const records = [];
  function append(doc, flow, rows) {
    if (query.flow && flow !== query.flow && !(flow === 'MIXED' && ['STORE', 'CUSTODY'].includes(query.flow))) return;
    for (const row of rows) {
      if (query.status && row.status !== query.status) continue;
      records.push({
        ...row, flow, returnId: String(doc._id), returnNo: doc.documentNo,
        warehouseId: String(doc.header.warehouseId),
        recordedAt: row.recordedAt ?? doc.updatedAt ?? doc.createdAt,
      });
    }
  }
  for (const doc of customers) append(doc, 'CUSTOMER', customerRows(doc));
  const waiting = includeWaiting ? suppliers.filter(doc =>
    doc.header.inspectionRequired && supplierStates.includes(doc.workflowStatus) &&
    !doc.preDispatchInspections?.some(record => activeStatuses.includes(record.status))) : [];
  const dispatches = await supplierDispatches(waiting);
  const awaiting = new Set(waiting.filter(doc =>
    quantityProgress('supplier-returns', doc, dispatches.get(String(doc._id)))
      .some(line => exact(line.remaining).gt(0))).map(doc => String(doc._id)));
  for (const doc of suppliers) {
    const rows = (doc.preDispatchInspections ?? []).map((record, index) => ({
      inspectionId: String(record._id), sequence: index + 1, status: record.status,
      recordedAt: record.inspectedAt, lineCount: record.lines?.length ?? 0,
      ...(record.status === 'DRAFT' && supplierStates.includes(doc.workflowStatus) && { editMode: 'supplier' }),
    }));
    if (awaiting.has(String(doc._id))) {
      rows.push({ status: 'WAITING', editMode: 'supplier', lineCount: doc.items.length });
    }
    append(doc, supplierFlow(doc), rows);
  }
  records.sort((a, b) => (+new Date(b.recordedAt || 0) - +new Date(a.recordedAt || 0)) ||
    b.returnNo.localeCompare(a.returnNo) || (b.sequence ?? 0) - (a.sequence ?? 0));
  const start = (query.page - 1) * query.limit;
  const items = records.slice(start, start + query.limit);
  const warehouses = await m.Warehouse.find({ _id: { $in: [...new Set(items.map(row => row.warehouseId))] } })
    .select('code name').lean();
  const warehouseById = new Map(warehouses.map(warehouse => [String(warehouse._id), warehouse]));
  return {
    items: items.map(row => {
      const warehouse = warehouseById.get(row.warehouseId);
      return { ...row, warehouseCode: warehouse?.code, warehouseName: warehouse?.name };
    }),
    total: records.length, page: query.page, limit: query.limit,
  };
}
