// 12/12/2026: inter-warehouse transfer (BF04) was removed from the product (backup branch backup/warehouse-transfer-bf04).
// The historical v8 fixture still carries one transfer scenario. It is dropped here, before the transform, together with
// every record that hangs off it, and the stock it moved is moved back so balances still equal the posted movements.
const TRANSFER_KINDS = new Set(['TRANSFER_REQUEST', 'TRANSFER_DISPATCH', 'MWTR', 'DISCREPANCY']);
const key = value => String(value);

export function dropTransferScenario(source) {
  const documents = source.business_documents;
  const removed = new Set(documents.filter(row => TRANSFER_KINDS.has(row.documentKind)).map(row => key(row._id)));
  // Warehouse tasks and handovers that belong to the transfer: linked to a removed document (either direction).
  let grew = true;
  while (grew) {
    grew = false;
    for (const link of source.document_links ?? []) {
      const parent = key(link.parentDocumentId), child = key(link.childDocumentId);
      for (const [from, to] of [[parent, child], [child, parent]]) {
        if (!removed.has(from) || removed.has(to)) continue;
        const target = documents.find(row => key(row._id) === to);
        if (target && ['TO', 'HANDOVER'].includes(target.documentKind)) { removed.add(to); grew = true; }
      }
    }
  }
  const lineIds = new Set((source.document_lines ?? []).filter(row => removed.has(key(row.documentId))).map(row => key(row._id)));
  // Stock: undo the movements of removed documents so the final balances stay consistent.
  const batches = new Set((source.posting_batches ?? []).filter(row => removed.has(key(row.documentId))).map(row => key(row._id)));
  const balances = new Map((source.stock_balances ?? []).map(row => [key(row._id), row]));
  const add = (row, delta) => { if (row) row.qtyBase = delta(row.qtyBase); };
  const Decimal128 = source.stock_balances?.[0]?.qtyBase?.constructor;
  const plus = (value, qty, sign) => Decimal128.fromString(String(Number(String(value)) + sign * Number(String(qty))));
  for (const movement of (source.stock_movements ?? []).filter(row => batches.has(key(row.batchId)))) {
    if (movement.toBalanceId) add(balances.get(key(movement.toBalanceId)), value => plus(value, movement.qtyBase, -1));
    if (movement.fromBalanceId) add(balances.get(key(movement.fromBalanceId)), value => plus(value, movement.qtyBase, +1));
  }
  // Holding points that only existed for goods in transit.
  const transitAccounts = new Set((source.stock_accounts ?? []).filter(row => row.transitDispatchLineId && lineIds.has(key(row.transitDispatchLineId))).map(row => key(row._id)));
  const gone = rows => (rows ?? []).filter(row => !(
    removed.has(key(row.documentId ?? row.parentDocumentId)) || removed.has(key(row.childDocumentId ?? '')) ||
    batches.has(key(row.batchId ?? '')) || lineIds.has(key(row.sourceLineId ?? '')) || lineIds.has(key(row.targetLineId ?? '')) ||
    lineIds.has(key(row.lineId ?? '')) || lineIds.has(key(row.demandLineId ?? '')) || lineIds.has(key(row.executionLineId ?? ''))));
  source.stock_balances = source.stock_balances.filter(row => !transitAccounts.has(key(row.accountId)));
  source.stock_accounts = source.stock_accounts.filter(row => !transitAccounts.has(key(row._id)));
  for (const name of ['document_lines', 'document_links', 'line_links', 'posting_batches', 'stock_movements', 'approvals', 'audit_events',
    'business_operations', 'outbox_events', 'evidence_refs', 'reservations', 'demand_supply_allocations']) {
    if (source[name]) source[name] = gone(source[name]);
  }
  source.business_documents = documents.filter(row => !removed.has(key(row._id)));
  return source;
}
