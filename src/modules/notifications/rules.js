import * as m from '../../models/runtime.js';

const send = (title, permission, userId, warehouseId, message) => ({
  title, permission, userId, warehouseId, ...(message ? { message } : {}),
});
const requester = (title, doc) => send(title, null, doc.createdBy, doc.header?.warehouseId);
const slipMessage = (doc, detail) => [doc.documentNo, detail].filter(Boolean).join(' · ');
const stocktakeCounters = (title, doc, message) => [{
  ...send(title, 'stocktake:update', null, doc.header.warehouseId, message),
  roleCode: 'WAREHOUSE',
}];
const stocktakeOwners = (title, doc, message) => [
  send(title, 'stock_adjustment:post', null, doc.header?.warehouseId, message),
  ...(doc.createdBy ? [send(title, null, doc.createdBy, doc.header?.warehouseId, message)] : []),
];
const recountMessage = (doc, context) => {
  const count = context?.recountCount ?? doc.header?.recountLines?.length ?? 0;
  const note = context?.note ?? doc.header?.recountLines?.find(row => row.note)?.note;
  const detail = [count ? `Cần đếm lại ${count} dòng` : 'Vui lòng kiểm tra các dòng cần đếm lại', note].filter(Boolean).join(': ');
  return slipMessage(doc, detail);
};
const po = title => () => [send(title, 'goods_receipt_inspection:create')];

async function directSalesContext(doc) {
  if (doc.header?.fulfillmentMode !== 'DIRECT') return null;
  const order = await m.CustomerRequest.findById(doc.header.customerRequestId)
    .select('createdBy documentNo').lean();
  const userIds = [...new Set([doc.createdBy, order?.createdBy].filter(Boolean).map(String))];
  return { order, userIds };
}

const putaway = ({ doc }) => [{
  ...send('Kho có yêu cầu cất hàng mới', 'stock_transfer:receive', null, doc.header.warehouseId, doc.documentNo),
  roleCode: 'WAREHOUSE', includeActor: true,
}];

async function putawayNoticeFromRefs({ op }) {
  const taskId = op.resultRefs?.find(row => row.documentType === 'transfer_orders')?.documentId;
  if (!taskId) return [];
  const task = await m.TransferOrder.findOne({
    _id: taskId, 'header.taskKind': 'PUTAWAY', workflowStatus: 'OPEN',
  }).lean();
  if (!task) return [];
  return [{
    ...send('Kho có yêu cầu cất hàng mới', 'stock_transfer:receive', null, task.header.warehouseId, task.documentNo),
    roleCode: 'WAREHOUSE',
    includeActor: true,
    source: { sourceType: 'transfer_orders', sourceId: task._id, sourceVersion: task.version },
  }];
}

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
  RELEASE_GOODS_ISSUE: async ({ doc }) => {
    if (doc.header?.fulfillmentMode !== 'DIRECT') return [];
    const order = await m.CustomerRequest.findById(doc.header.customerRequestId)
      .select('documentNo').lean();
    return [{
      ...send(
        'Phiếu xuất bán chờ xuất kho',
        'goods_issue:post',
        null,
        doc.header.warehouseId,
        slipMessage(doc, order?.documentNo ? `Từ ${order.documentNo}` : ''),
      ),
      roleCode: 'WAREHOUSE',
    }];
  },
  CANCEL_GOODS_ISSUE: async ({ doc }) => {
    const ctx = await directSalesContext(doc);
    if (!ctx?.userIds.length) return [];
    const detail = [
      ctx.order?.documentNo ? `Từ ${ctx.order.documentNo}` : '',
      doc.cancelReason ? `Lý do: ${doc.cancelReason}` : '',
    ].filter(Boolean).join(' · ');
    return [{
      ...send('Phiếu xuất bán đã bị hủy', null, null, doc.header.warehouseId, slipMessage(doc, detail)),
      userIds: ctx.userIds,
    }];
  },
  POST_GOODS_ISSUE: async ({ doc }) => {
    const ctx = await directSalesContext(doc);
    if (!ctx?.userIds.length) return [];
    return [{
      ...send(
        'Hàng đã xuất kho',
        null,
        null,
        doc.header.warehouseId,
        slipMessage(doc, ctx.order?.documentNo ? `Từ ${ctx.order.documentNo}` : ''),
      ),
      userIds: ctx.userIds,
    }];
  },
  UPDATE_REPLENISHMENT: ({ op, doc }) => op.statusBefore === 'APPROVED' ? [
    send('Đề nghị đã sửa sau duyệt, tạm chưa lập đơn được', 'purchase_order:create', null, doc.header?.warehouseId, doc.documentNo),
  ] : [],
  REVIEW_REPLENISHMENT: ({ op }) =>
    op.resultCode === 'APPROVED'
      ? [send('Có thể lập đơn mua hàng', 'purchase_order:create')]
      : [],
  CONFIRM_PURCHASE_ORDER: po('Đơn mua hàng đã xác nhận'),
  RESCHEDULE_PO_EXPECTED_ON: po('Đơn mua hàng đã đổi ngày dự kiến'),
  REOPEN_PURCHASE_ORDER: po('Đơn mua hàng đã mở lại để nhận tiếp'),
  POST_PURCHASE_CUSTODY: () => [send('Hàng giữ hộ chờ quyết định', 'purchase_custody:decide')],
  DECIDE_PURCHASE_CUSTODY: () => [send('Hàng giữ hộ đã có quyết định xử lý', 'purchase_custody:execute')],
  SUBMIT_OTHER_RECEIPT: ({ op }) => op.resultCode === 'PENDING_APPROVAL'
    ? [send('Phiếu nhập khác chờ duyệt', 'goods_receipt_other:approve')] : [],
  APPROVE_OTHER_RECEIPT: ({ op, doc }) => [op.resultCode === 'APPROVED'
    ? send('Phiếu nhập khác đã duyệt, chờ ghi nhập', 'goods_receipt_other:post', null, doc.header.warehouseId)
    : send('Phiếu nhập khác đã trả về nháp', 'goods_receipt_other:create', null, doc.header.warehouseId)],
  POST_PURCHASE_RECEIPT: putaway,
  POST_OTHER_RECEIPT: putaway,
  RECEIVE_GOODS_INSPECTION: putaway,
  CREATE_TRANSFER_REQUIREMENT: putaway,
  CREATE_STOCKTAKE: ({ doc }) => stocktakeCounters('Kho có phiếu kiểm kê mới', doc, slipMessage(doc, doc.header?.reason)),
  GENERATE_STOCKTAKE_FROM_PLAN: ({ doc }) => stocktakeCounters('Phiếu kiểm kê định kỳ mới được tạo', doc, slipMessage(doc, doc.header?.reason)),
  UPDATE_STOCKTAKE: ({ doc }) => stocktakeCounters('Phiếu kiểm kê đã cập nhật', doc, slipMessage(doc, doc.header?.reason)),
  ACTIVATE_STOCKTAKE: ({ doc }) => [
    ...stocktakeOwners('Thủ kho đã kích hoạt phiếu kiểm kho', doc,
      slipMessage(doc, (doc.header.activatedByName || 'Thủ kho') + ' đã khóa các vị trí và bắt đầu kiểm đếm.')),
    ...stocktakeCounters('Phiếu kiểm kê đã bắt đầu đếm', doc, slipMessage(doc, 'Đã khóa vị trí kiểm kê')),
  ],
  RECONCILE_STOCKTAKE: ({ doc, notificationContext }) => {
    const count = notificationContext?.recountCount ?? 0;
    const counter = notificationContext?.counterName || 'Thủ kho';
    const title = count ? 'Thủ kho đã gửi lại kết quả kiểm đếm' : 'Thủ kho đã gửi kết quả kiểm đếm';
    const detail = count ? `${counter} đã đếm lại ${count} dòng.` : `${counter} đã hoàn tất kiểm đếm.`;
    return stocktakeOwners(title, doc, slipMessage(doc, detail + ' Mở phiếu để đối chiếu kết quả.'));
  },
  RECOUNT_STOCKTAKE_LINES: ({ doc, notificationContext }) =>
    stocktakeCounters('Chủ cửa hàng yêu cầu đếm lại', doc, recountMessage(doc, notificationContext)),
  CLOSE_STOCKTAKE: ({ doc }) => stocktakeCounters(
    doc.workflowStatus === 'COMPLETED' ? 'Phiếu kiểm kê đã được ghi nhận và hoàn tất' : 'Kết quả kiểm kê đã được cập nhật',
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
  CREATE_CR: () => [send('Đề nghị khách trả chờ chủ cửa hàng duyệt', 'customer_return:review')],
  SUBMIT_DRAFT_CR: () => [send('Đề nghị khách trả chờ chủ cửa hàng duyệt', 'customer_return:review')],
  REVIEW_CR_REQUEST: ({ op, doc }) => op.resultCode === 'OPEN'
    ? [requester('Đề nghị khách trả đã được duyệt', doc), { ...send('Phiếu khách trả chờ kiểm tra', 'customer_return:inspect'), targetAction: 'inspect' }]
    : [requester(op.resultCode === 'REJECTED' ? 'Đề nghị khách trả đã bị từ chối' : 'Chủ cửa hàng yêu cầu sửa đề nghị khách trả', doc)],
  INSPECT_CR: customerReceiptNotice,
  INSPECT_AND_RECEIVE_CR: async ({ op, doc }) => [
    ...(op.resultRefs?.some(row => row.documentType === 'goods_receipts')
      ? [requester('Đã ghi nhận hàng khách trả', doc)] : []),
    ...(await putawayNoticeFromRefs({ op })),
  ],
  REASSESS_CR: customerReceiptNotice,
  RECEIVE_CR: async ({ op, doc }) => [
    ...(op.resultCode === 'COMPLETED' ? [requester('Đã ghi nhận hàng khách trả', doc)] : []),
    ...(await putawayNoticeFromRefs({ op })),
  ],
  HANDBACK_CR: ({ doc }) => [requester('Đã bàn giao lại hàng cho khách', doc)],
  CREATE_SR: () => [send('Đề nghị trả nhà cung cấp chờ chủ cửa hàng duyệt', 'supplier_return:review')],
  SUBMIT_DRAFT_SR: () => [send('Đề nghị trả nhà cung cấp chờ chủ cửa hàng duyệt', 'supplier_return:review')],
  REVIEW_SR_REQUEST: ({ op, doc }) => op.resultCode === 'AGREEMENT_PENDING'
    ? [requester('Đề nghị trả nhà cung cấp đã được duyệt', doc), send('Phiếu trả nhà cung cấp chờ thỏa thuận', 'supplier_return:record_agreement')]
    : op.resultCode === 'READY'
      ? [requester('Đơn trả nhà cung cấp đã được duyệt', doc), send('Đơn trả nhà cung cấp chờ tạo phiếu xuất', 'supplier_return:dispatch')]
      : [requester(op.resultCode === 'REJECTED' ? 'Đề nghị trả nhà cung cấp đã bị từ chối' : 'Chủ cửa hàng yêu cầu sửa đề nghị trả nhà cung cấp', doc)],
  AGREEMENT_SR: ({ op, doc }) => op.resultCode === 'READY'
    ? [{ ...send('Phiếu trả nhà cung cấp chờ kiểm hàng', 'supplier_return:dispatch'),
      ...(doc.header.inspectionRequired && { targetAction: 'supplier' }) }] : [],
  DISPATCH_SR: () => [send('Đã xuất hàng trả nhà cung cấp, chờ biên nhận', 'supplier_return:record_agreement')],
  POST_SR: ({ doc }) => [requester('Đã xuất trả hàng nhà cung cấp', doc)],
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
  // All receipt types share a collection. The first exported discriminator only finds customer returns.
  const Model = event.sourceType === 'goods_receipts'
    ? m.GoodsReceipt
    : Object.values(m).find(Model => Model?.collection?.name === event.sourceType);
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
  }
  if (!sourceId) return null;
  return { original, doc, sourceType, sourceId, sourceVersion };
}
