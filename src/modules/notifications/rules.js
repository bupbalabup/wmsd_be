import * as m from '../../models/runtime.js';
import { same } from '../../shared/utils/document-command.js';

const send = (title, permission, userId, warehouseId, message) => ({
  title, permission, userId, warehouseId, ...(message ? { message } : {}),
});
const requester = (title, doc) => send(title, null, doc.createdBy, doc.header?.warehouseId);
const slipMessage = (doc, detail) => [doc.documentNo, detail].filter(Boolean).join(' · ');
const stocktakeCounters = (title, doc, message) => {
  const userIds = doc.header?.assignedCounterIds ?? [];
  return userIds.length ? [{ title, permission: null, userIds, warehouseId: doc.header?.warehouseId, ...(message ? { message } : {}) }] : [];
};
const stocktakeOwners = (title, doc, message) => [
  send(title, 'stock_adjustment:post', null, doc.header?.warehouseId, message),
  ...(doc.createdBy ? [send(title, null, doc.createdBy, doc.header?.warehouseId, message)] : []),
];
const recountMessage = (doc) => {
  const count = doc.header?.recountLines?.length ?? 0;
  const note = doc.header?.recountLines?.find(row => row.note)?.note;
  const detail = [count ? `Cần đếm lại ${count} dòng` : '', note].filter(Boolean).join(': ');
  return slipMessage(doc, detail);
};
const submitted = ({ op }) => op.resultCode === 'SUBMITTED'
  ? [send('Yêu cầu bổ sung hàng chờ duyệt', 'replenishment_request:approve')] : [];
const po = title => () => [send(title, 'goods_receipt_inspection:create')];
const direct = title => async ({ doc }) => {
  if (doc.header.fulfillmentMode !== 'DIRECT') return [];
  const order = await m.SalesOrder.findById(doc.header.salesOrderId).select('createdBy');
  return order ? [send(title, null, order.createdBy, doc.header.warehouseId)] : [];
};

const putaway = ({ doc }) => [{
  ...send('Kho có yêu cầu cất hàng mới', 'stock_transfer:receive', null, doc.header.warehouseId, doc.documentNo),
  roleCode: 'WAREHOUSE', includeActor: true,
}];

async function customerReceiptNotice({ op, doc }) {
  const ref = op.resultRefs?.find(row => row.documentType === 'goods_receipts');
  const draft = ref && await m.CustomerReturnReceipt.findOne({
    _id: ref.documentId, 'header.returnId': doc._id, workflowStatus: 'DRAFT',
  }).select('_id version').lean();
  if (!draft) return [];
  return [{
    ...send('Phiếu nhập hàng khách trả chờ ghi nhận', 'customer_return:post'),
    includeActor: true,
    source: { sourceType: 'goods_receipts', sourceId: draft._id, sourceVersion: draft.version },
  }];
}

export const rules = {
  POST_GOODS_ISSUE: direct('Hàng đã xuất kho, chờ xác nhận khách nhận'),
  RECEIVE_UNDELIVERED_ISSUE: direct('Hàng chưa giao đã nhập lại kho'),
  CREATE_REPLENISHMENT: submitted,
  SUBMIT_REPLENISHMENT: submitted,
  UPDATE_REPLENISHMENT: ({ op, doc }) => op.statusBefore === 'APPROVED' ? [
    send('Đề nghị đã duyệt được sửa, chờ duyệt lại', 'replenishment_request:approve', null, doc.header?.warehouseId, doc.documentNo),
    send('Đề nghị đã sửa sau duyệt, tạm chưa lập đơn được', 'purchase_order:create', null, doc.header?.warehouseId, doc.documentNo),
  ] : [],
  REVIEW_REPLENISHMENT: ({ op, doc }) => [
    requester('Yêu cầu bổ sung hàng đã có quyết định', doc),
    ...(op.resultCode === 'APPROVED' ? [send('Có thể lập đơn mua hàng', 'purchase_order:create')] : []),
  ],
  CONFIRM_PURCHASE_ORDER: po('Đơn mua hàng đã xác nhận'),
  RESCHEDULE_PO_EXPECTED_ON: po('Đơn mua hàng đã đổi ngày dự kiến'),
  REOPEN_PURCHASE_ORDER: po('Đơn mua hàng đã mở lại để nhận tiếp'),
  POST_PURCHASE_CUSTODY: () => [send('Hàng giữ hộ chờ quyết định', 'purchase_custody:decide')],
  DECIDE_PURCHASE_CUSTODY: () => [send('Hàng giữ hộ đã có quyết định xử lý', 'purchase_custody:execute')],
  SUBMIT_OTHER_RECEIPT: ({ op }) => op.resultCode === 'PENDING_APPROVAL'
    ? [send('Phiếu nhập khác chờ duyệt', 'goods_receipt_other:approve')] : [],
  APPROVE_OTHER_RECEIPT: ({ op, doc }) => [op.resultCode === 'APPROVED'
    ? send('Phiếu nhập khác đã duyệt, chờ ghi nhập', 'goods_receipt_other:post', doc.createdBy)
    : requester('Phiếu nhập khác đã có quyết định', doc)],
  CREATE_TRANSFER_REQUEST: () => [send('Yêu cầu điều chuyển chờ duyệt', 'stock_transfer:approve')],
  REVIEW_TRANSFER_REQUEST: ({ op, doc }) => op.resultCode === 'APPROVED'
    ? [send('Yêu cầu đã duyệt, chờ xuất điều chuyển', 'stock_transfer:dispatch', null, doc.header.sourceWarehouseId)]
    : [requester('Yêu cầu điều chuyển đã có quyết định', doc)],
  CONFIRM_TRANSFER_TASK: ({ original, doc }) => original.header.taskKind === 'PICK'
    ? [send('Hàng điều chuyển đã xuất, chờ kho đích nhận', 'stock_transfer:receive', null, doc.header.destinationWarehouseId)] : [],
  RECEIVE_TRANSFER: putaway,
  POST_PURCHASE_RECEIPT: putaway,
  RECEIVE_GOODS_INSPECTION: putaway,
  CREATE_TRANSFER_REQUIREMENT: putaway,
  REPORT_TRANSFER_DIFFERENCE: () => [send('Chênh lệch điều chuyển chờ xem xét', 'stock_transfer:approve_variance')],
  REVIEW_TRANSFER_DIFFERENCE: ({ original }) => [requester('Chênh lệch điều chuyển đã có quyết định', original)],
  CREATE_STOCKTAKE: ({ doc }) => stocktakeCounters('Phiếu kiểm kê mới được phân công', doc, slipMessage(doc, doc.header?.reason)),
  GENERATE_STOCKTAKE_FROM_PLAN: ({ doc }) => stocktakeCounters('Phiếu kiểm kê định kỳ mới được tạo', doc, slipMessage(doc, doc.header?.reason)),
  UPDATE_STOCKTAKE: ({ doc }) => stocktakeCounters('Phiếu kiểm kê được phân công đã cập nhật', doc, slipMessage(doc, doc.header?.reason)),
  ACTIVATE_STOCKTAKE: ({ doc }) => [
    ...stocktakeOwners('Phiếu kiểm kê đã bắt đầu đếm', doc, slipMessage(doc, 'Đã khóa vị trí kiểm kê')),
    ...stocktakeCounters('Phiếu kiểm kê đã bắt đầu đếm', doc, slipMessage(doc, 'Đã khóa vị trí kiểm kê')),
  ],
  RECONCILE_STOCKTAKE: ({ doc }) => stocktakeOwners('Phiếu kiểm kê chờ duyệt chênh lệch', doc, slipMessage(doc, doc.header?.reason)),
  RECOUNT_STOCKTAKE_LINES: ({ doc }) => stocktakeCounters('Phiếu kiểm kê được yêu cầu đếm lại', doc, recountMessage(doc)),
  CLOSE_STOCKTAKE: ({ doc }) => stocktakeCounters(
    doc.workflowStatus === 'COMPLETED' ? 'Phiếu kiểm kê đã được duyệt và hoàn tất' : 'Phiếu kiểm kê đã được duyệt một phần chênh lệch',
    doc,
    slipMessage(doc, doc.header?.reason),
  ),
  CANCEL_STOCKTAKE: ({ doc }) => {
    const message = slipMessage(doc, doc.cancelReason ? `Lý do: ${doc.cancelReason}` : '');
    return [
      ...stocktakeCounters('Phiếu kiểm kê đã bị hủy', doc, message),
      ...(doc.createdBy ? [send('Phiếu kiểm kê đã bị hủy', null, doc.createdBy, doc.header?.warehouseId, message)] : []),
    ];
  },
  SUBMIT_STOCKTAKE_PLAN: () => [send('Phương án kiểm kê chờ duyệt', 'stock_adjustment:approve')],
  REVIEW_STOCKTAKE_PLAN: async ({ op }) => {
    const decision = await m.ApprovalHistory.findById(op.decisionId).select('requestedBy decision');
    return decision?.requestedBy ? [send(decision.decision === 'APPROVE'
      ? 'Phương án kiểm kê đã duyệt, có thể thực hiện' : 'Phương án kiểm kê đã có quyết định', null, decision.requestedBy)] : [];
  },
  CREATE_CR: () => [send('Đề nghị khách trả chờ chủ cửa hàng duyệt', 'customer_return:review')],
  SUBMIT_DRAFT_CR: () => [send('Đề nghị khách trả chờ chủ cửa hàng duyệt', 'customer_return:review')],
  REVIEW_CR_REQUEST: ({ op, doc }) => op.resultCode === 'OPEN'
    ? [requester('Đề nghị khách trả đã được duyệt', doc), { ...send('Phiếu khách trả chờ kiểm tra', 'customer_return:inspect'), targetAction: 'inspect' }]
    : [requester('Đề nghị khách trả được trả lại để sửa', doc)],
  INSPECT_CR: customerReceiptNotice,
  INSPECT_AND_RECEIVE_CR: ({ op, doc }) => op.resultRefs?.some(row => row.documentType === 'goods_receipts')
    ? [requester('Đã ghi nhận hàng khách trả', doc)] : [],
  REASSESS_CR: customerReceiptNotice,
  RECEIVE_CR: ({ op, doc }) => op.resultCode === 'COMPLETED' ? [requester('Đã ghi nhận hàng khách trả', doc)] : [],
  HANDBACK_CR: ({ doc }) => [requester('Đã bàn giao lại hàng cho khách', doc)],
  PROPOSE_DEFECT: () => [send('Phương án xử lý hàng lỗi chờ duyệt', 'defect:approve')],
  DECIDE_DEFECT: async ({ op }) => {
    const decision = await m.ApprovalHistory.findById(op.decisionId).select('requestedBy decision');
    return decision ? [
      ...(decision.requestedBy ? [send('Phương án xử lý hàng lỗi đã có quyết định', null, decision.requestedBy)] : []),
      ...(decision.decision === 'APPROVE' ? [send('Phương án hàng lỗi đã duyệt, chờ thực hiện', 'defect:execute')] : []),
    ] : [];
  },
  CREATE_SR: () => [send('Đề nghị trả nhà cung cấp chờ chủ cửa hàng duyệt', 'supplier_return:review')],
  SUBMIT_DRAFT_SR: () => [send('Đề nghị trả nhà cung cấp chờ chủ cửa hàng duyệt', 'supplier_return:review')],
  REVIEW_SR_REQUEST: ({ op, doc }) => op.resultCode === 'AGREEMENT_PENDING'
    ? [requester('Đề nghị trả nhà cung cấp đã được duyệt', doc), send('Phiếu trả nhà cung cấp chờ thỏa thuận', 'supplier_return:record_agreement')]
    : op.resultCode === 'READY'
      ? [requester('Đơn trả nhà cung cấp đã được duyệt', doc), send('Đơn trả nhà cung cấp chờ tạo phiếu xuất', 'supplier_return:dispatch')]
      : [requester('Đề nghị trả nhà cung cấp được trả lại để sửa', doc)],
  AGREEMENT_SR: ({ op, doc }) => op.resultCode === 'READY'
    ? [{ ...send('Phiếu trả nhà cung cấp chờ kiểm hàng', 'supplier_return:dispatch'),
      ...(doc.header.inspectionRequired && { targetAction: 'supplier' }) }] : [],
  DISPATCH_SR: () => [send('Đã xuất hàng trả nhà cung cấp, chờ biên nhận', 'supplier_return:record_agreement')],
  ACK_SR: ({ doc }) => [requester('Nhà cung cấp đã phản hồi phiếu trả hàng', doc)],
  CLOSE_SR: ({ op, doc }) => op.resultCode === 'COMPLETED'
    ? [requester('Phiếu trả nhà cung cấp đã đóng', doc)] : [],
};

export async function resolveSource(event, op) {
  if (rules[event.eventType] === putaway) {
    const taskId = event.eventType === 'CREATE_TRANSFER_REQUIREMENT'
      ? op.resultRefs?.some(row => row.documentType === 'internal_transfer_requirements') && event.sourceId
      : op.resultRefs?.find(row => row.documentType === 'transfer_orders')?.documentId;
    if (!taskId) return null;
    const doc = await m.TransferOrder.findOne({ _id: taskId, 'header.taskKind': 'PUTAWAY', workflowStatus: 'OPEN' }).lean();
    if (!doc) return null;
    return { doc, sourceType: 'transfer_orders', sourceId: doc._id, sourceVersion: doc.version };
  }
  const Model = Object.values(m).find(Model => Model?.collection?.name === event.sourceType);
  const original = await Model?.findById(event.sourceId).lean();
  if (!original) return null;
  let doc = original;
  let sourceType = event.sourceType;
  let sourceId = original._id;
  let sourceVersion = event.sourceVersion;
  if (event.eventType === 'GENERATE_STOCKTAKE_FROM_PLAN') {
    const ref = op.resultRefs?.find(row => row.documentType === 'stocktakes');
    doc = ref ? await m.Stocktake.findById(ref.documentId).lean() : null;
    sourceType = 'stocktakes';
    sourceId = doc?._id;
    sourceVersion = doc?.version;
  } else if (event.eventType.endsWith('STOCKTAKE_PLAN')) {
    sourceType = 'stocktakes';
  } else if (['transfer_orders', 'stock_discrepancies'].includes(sourceType)) {
    let dispatchId = original.header.dispatchId ?? original.header.sourceRef?.documentId;
    if (sourceType === 'transfer_orders') {
      if (original.header.taskKind !== 'PICK') return null;
      const requirement = await m.InternalTransferRequirement.findById(original.header.requirementId).lean();
      dispatchId = requirement?.header.sourceDocumentId;
    }
    const dispatch = await m.TransferDispatch.findById(dispatchId).lean();
    doc = await m.WarehouseTransferRequest.findById(dispatch?.header.requestId).lean();
    sourceType = 'warehouse_transfer_requests';
    sourceId = doc?._id;
    sourceVersion = doc?.version;
  }
  if (!sourceId) return null;
  return { original, doc, sourceType, sourceId, sourceVersion };
}
