import * as m from '../../models/runtime.js';
import { dto } from '../../shared/utils/persistence.js';
import { canAccessWarehouse, hasPermission } from '../../shared/utils/access.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { transferDispatchScope } from '../transfers/transfer.service.js';

// User decision 30/11/2026: transfer dispatches (PXĐC) are listed under "Phiếu xuất kho" so a draft can be opened from
// there and cancelled on its detail page. Visibility follows the transfer read scope (stock_transfer:read, request
// warehouses); the detail itself is read from /warehouse-transfers/dispatches/:id.
export async function transferIssueQueries(user, query, common, session) {
  if (!hasPermission(user, 'stock_transfer:read') || currentRole(user)?.code === 'SALES') return [];
  if (query.deliveryOrderId || query.salesOrderId || query.issueRequestId) return [];
  if (query.warehouseId && !canAccessWarehouse(user, query.warehouseId)) return [];
  const { 'header.warehouseId': _warehouse, ...rest } = common;
  const scope = await transferDispatchScope(user);
  const requests = query.sourceRequest
    ? await m.WarehouseTransferRequest.find({ _id: scope['header.requestId'], documentNo: new RegExp(escapeRegex(query.sourceRequest), 'i') }).session(session).distinct('_id')
    : null;
  return [[m.TransferDispatch, {
    ...rest, ...scope,
    ...(requests && { 'header.requestId': { $in: requests } }),
    ...(query.warehouseId && { 'header.sourceWarehouseId': query.warehouseId }),
  }]];
}

export async function presentTransferIssue(dispatch, session) {
  const warehouse = await m.Warehouse.findById(dispatch.header.sourceWarehouseId).select('code name').session(session);
  const request = await m.WarehouseTransferRequest.findById(dispatch.header.requestId).select('documentNo').session(session);
  return {
    id: String(dispatch._id), documentNo: dispatch.documentNo, workflowStatus: dispatch.workflowStatus, version: dispatch.version,
    occurredAt: dispatch.occurredAt ?? dispatch.header.dispatchedAt, createdAt: dispatch.createdAt,
    warehouse: dto(warehouse),
    transferRequest: request && { id: String(request._id), documentNo: request.documentNo },
    header: { issueKind: 'TRANSFER', referenceNo: request?.documentNo },
  };
}
