import { AuditLog, ProductBatch } from '../../models/runtime.js';
import { serialize } from '../../shared/utils/persistence.js';
import { validationError } from '../../shared/utils/ApiError.js';

// Stored in the append-only audit entry in the same transaction as the receipt.
// Only receipt data is versioned. Never copy attachment contents or signed links.
const field = 'otherReceiptVersion';
export function receiptChanges(doc, restoredFrom) {
  if (doc.documentKind !== 'OTHER') return [];
  return [{ field, after: serialize({
    workflowStatus: doc.workflowStatus,
    reason: doc.header.reason,
    note: doc.note ?? '',
    items: doc.items,
    evidenceCount: doc.evidenceIds?.length ?? 0,
    restoredFrom,
  }) }];
}

// Điều kiện lọc các bản ghi AuditLog thành công có lưu snapshot phiên bản của đúng phiếu OTHER trong kho đó.
function filter(doc) {
  return {
    subjectType: 'goods_receipts', subjectId: doc._id, result: 'SUCCESS',
    warehouseIds: doc.header.warehouseId, 'changes.field': field,
  };
}

// Trích payload snapshot của phiếu OTHER nằm trong mảng changes của một bản ghi AuditLog.
const snapshot = event => event?.changes.find(change => change.field === field)?.after;

// Lấy lại nội dung phiếu OTHER từ AuditLog tại một phiên bản DRAFT cũ hơn để phục vụ khôi phục nháp.
export async function draftAt(doc, version, session) {
  if (version >= doc.version) throw validationError('Hãy chọn phiên bản nháp cũ hơn');
  const event = await AuditLog.findOne({ ...filter(doc), versionAfter: version }).session(session).lean();
  const saved = snapshot(event);
  if (saved?.workflowStatus !== 'DRAFT' || !saved.items?.length)
    throw validationError('Không tìm thấy bản nháp có thể khôi phục của phiếu này');
  return saved;
}

export async function receiptHistory(doc, { page, limit }) {
  const events = await AuditLog.find(filter(doc)).sort({ versionAfter: -1 })
    .skip((page - 1) * limit).limit(limit + 1).lean();
  const lots = new Set(events.flatMap(event => snapshot(event).items.map(item => item.lotId)));
  const batches = await ProductBatch.find({ _id: { $in: [...lots] } }).select('manufacturerLot piecesPerCarton').lean();
  const batchesById = new Map(batches.map(row => [String(row._id), row]));
  const items = events.map(event => {
    const saved = snapshot(event);
    return {
      version: event.versionAfter, action: event.action, at: event.occurredAt,
      actor: event.actorSnapshot?.username || String(event.actorId),
      actionReason: event.reason, restoredFrom: saved.restoredFrom,
      status: saved.workflowStatus, reason: saved.reason, note: saved.note,
      evidenceCount: saved.evidenceCount,
      lines: saved.items.map(line => {
        const batch = batchesById.get(String(line.lotId));
        return {
          id: line._id, product: line.productNameSnapshot, lot: batch?.manufacturerLot || line.lotId,
          quantity: line.enteredQty, unit: line.enteredUnit, quality: line.qualityCode,
          qtyBase: line.qtyBase != null ? String(line.qtyBase) : line.enteredQty,
          baseUnitSnapshot: line.baseUnitSnapshot || line.enteredUnit,
          packagingSnapshot: line.packagingSnapshot ?? (batch?.piecesPerCarton > 0
            ? { packageUnit: 'Hộp', baseUnitsPerPackage: String(batch.piecesPerCarton) }
            : undefined),
        };
      }),
    };
  });
  // Keep one extra entry for comparison across page boundaries.
  return { items: items.slice(0, limit), previous: items[limit], currentVersion: doc.version };
}
