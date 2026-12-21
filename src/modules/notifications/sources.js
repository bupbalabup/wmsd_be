import * as m from '../../models/runtime.js';
import { canAccessWarehouse, hasPermission } from '../../shared/utils/access.js';
import { same } from '../../shared/utils/document-command.js';
import { purchaseIdFilter } from '../../shared/utils/purchase-core.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { canReadReplenishment } from '../replenishments/replenishment.access.js';
import { canViewCustomerRequestIssue, inCustomerRequestScope } from '../customer-requests/customer-request.access.js';

const scoped = (permission, Model) => async (user, id) => {
  if (!hasPermission(user, permission)) return false;
  const doc = await Model.findById(id).select('header.warehouseId').lean();
  return Boolean(doc?.header?.warehouseId && canAccessWarehouse(user, doc.header.warehouseId));
};

async function canReadSalesGoodsIssue(user, id) {
  if (!hasPermission(user, 'goods_issue:read')) return false;
  const issue = await m.SalesGoodsIssue.findById(id)
    .select('workflowStatus createdBy header.fulfillmentMode header.warehouseId header.customerRequestId header.deliveryOrderId header.referenceNo header.issueKind items.details.outboundDeliveryLineId')
    .lean();
  if (!issue) return false;
  const role = currentRole(user)?.code;
  if (issue.header?.fulfillmentMode === 'DIRECT') {
    if (issue.workflowStatus === 'DRAFT' && !canViewCustomerRequestIssue(user, issue)) return false;
    if (!['OWNER', 'ACCOUNTANT'].includes(role) && !canAccessWarehouse(user, issue.header.warehouseId)) return false;
    const order = await m.CustomerRequest.findById(issue.header.customerRequestId)
      .select('createdBy header.warehouseId')
      .lean();
    if (!order) return false;
    return role === 'SALES' ? Boolean(await inCustomerRequestScope(user, order)) : true;
  }
  if (issue.header?.referenceNo) {
    if (role === 'SALES') {
      return same(issue.createdBy, user._id) &&
        issue.header.issueKind === 'SALE' &&
        canAccessWarehouse(user, issue.header.warehouseId);
    }
    return ['OWNER', 'ACCOUNTANT'].includes(role) || canAccessWarehouse(user, issue.header.warehouseId);
  }
  let deliveryId = issue.header?.deliveryOrderId;
  if (!deliveryId) {
    const lineIds = (issue.items ?? []).map(i => i.details?.outboundDeliveryLineId).filter(Boolean);
    if (!lineIds.length) return false;
    const deliveries = await m.DeliveryOrder.find({ 'items._id': { $in: lineIds } }).distinct('_id');
    if (deliveries.length !== 1) return false;
    [deliveryId] = deliveries;
  }
  const delivery = await m.DeliveryOrder.findById(deliveryId)
    .select('header.warehouseId header.issueRequestId items._id')
    .lean();
  if (!delivery) return false;
  if (!['OWNER', 'ACCOUNTANT', 'SALES'].includes(role) && !canAccessWarehouse(user, delivery.header?.warehouseId)) return false;
  if (!same(issue.header?.warehouseId, delivery.header?.warehouseId)) return false;
  const deliveryLineIds = new Set((delivery.items ?? []).map(i => String(i._id)));
  if ((issue.items ?? []).some(i => !deliveryLineIds.has(String(i.details?.outboundDeliveryLineId)))) return false;
  const request = await m.WarehouseIssueRequest.findById(delivery.header?.issueRequestId)
    .select('header.customerRequestId')
    .lean();
  if (!request) return false;
  const order = await m.CustomerRequest.findById(request.header?.customerRequestId)
    .select('createdBy header.warehouseId')
    .lean();
  if (!order || !(await inCustomerRequestScope(user, order))) return false;
  if (role === 'SALES' && !same(order.createdBy, user._id)) return false;
  return true;
}

const purchaseScoped = (permission, Model) => async (user, id) => {
  if (!hasPermission(user, permission)) return false;
  const doc = await Model.findOne(purchaseIdFilter(id)).select('header.warehouseId').lean();
  return Boolean(doc && (currentRole(user)?.code === 'ACCOUNTANT' || canAccessWarehouse(user, doc.header?.warehouseId)));
};

async function canReadPutawayTask(user, id) {
  if (!hasPermission(user, 'stock_transfer:read') || !hasPermission(user, 'stock_transfer:receive')) return false;
  const task = await m.TransferOrder.findById(id)
    .select('header.warehouseId header.taskKind header.requirementId')
    .lean();
  if (!task || task.header?.taskKind !== 'PUTAWAY' || !task.header?.requirementId) return false;
  if (!canAccessWarehouse(user, task.header.warehouseId)) return false;
  return Boolean(await m.InternalTransferRequirement.exists({
    _id: task.header.requirementId,
    'header.warehouseId': task.header.warehouseId,
  }));
}

async function canReadReturnReceipt(user, id) {
  if (!hasPermission(user, 'customer_return:post') || !hasPermission(user, 'customer_return:read')) return false;
  const doc = await m.CustomerReturnReceipt.findById(id)
    .select('header.warehouseId header.returnId')
    .lean();
  if (!doc?.header?.warehouseId || !canAccessWarehouse(user, doc.header.warehouseId)) return false;
  if (currentRole(user)?.code === 'SALES') {
    return Boolean(await m.CustomerReturn.exists({ _id: doc.header.returnId, createdBy: user._id }));
  }
  return true;
}

export const sources = {
  sales_goods_issues: ['/goods-issues', canReadSalesGoodsIssue],
  replenishment_requests: ['/replenishments', async (user, id) => {
    if (!hasPermission(user, 'replenishment_request:read')) return false;
    const doc = await m.ReplenishmentRequest.findById(id)
      .select('workflowStatus createdBy header.warehouseId header.submittedAt')
      .lean();
    return Boolean(doc && canReadReplenishment(user, doc));
  }],
  purchase_orders: ['/purchase-orders', purchaseScoped('purchase_order:read', m.PurchaseOrder)],
  custody_receipts: ['/custody-receipts', purchaseScoped('goods_receipt_inspection:read', m.CustodyReceipt)],
  goods_receipts: ['/receipts', scoped('goods_receipt_other:read', m.GoodsReceipt)],
  transfer_orders: ['/transfer-tasks', canReadPutawayTask],
  stocktakes: ['/stocktakes', scoped('stocktake:read', m.Stocktake)],
  customer_returns: ['/returns', scoped('customer_return:read', m.CustomerReturn)],
  supplier_returns: ['/supplier-returns', scoped('supplier_return:read', m.SupplierReturn)],
  // Low-stock alerts (23/11/2026): readable by anyone who may read inventory; warehouse scope is checked on the item.
  // Commitment shortage alerts on customer requests (26/11/2026) sent in-app to Sales (order.createdBy).
  customer_requests: ['/customer-requests', async (user, id) => {
    if (!hasPermission(user, 'customer_request:read')) return false;
    const order = await m.CustomerRequest.findById(id).select('createdBy header.warehouseId header.externalReferenceId').lean();
    return Boolean(order && await inCustomerRequestScope(user, order));
  }],
  products: ['/products', async (user, id) => hasPermission(user, 'inventory:read') && Boolean(await m.Product.exists({ _id: id }))],
};

const isReturnReceipt = item => item.sourceType === 'goods_receipts' && ['INSPECT_CR', 'REASSESS_CR'].includes(item.type);
const inspectionPermissions = { inspect: 'customer_return:inspect', supplier: 'supplier_return:dispatch' };

export function notificationHref(item) {
  const path = sources[item.sourceType]?.[0];
  if (!path) return null;
  const href = path + '/' + encodeURIComponent(String(item.sourceId));
  if (isReturnReceipt(item)) return href + '?kind=CUSTOMER_RETURN';
  if (item.targetAction) return href + '?inspection=' + encodeURIComponent(item.targetAction);
  return href;
}

export function isOperationalNotification(item) {
  const href = notificationHref(item);
  if (!href) return false;
  const id = href.split(/[/?#]/)[2] ?? '';
  if (item.sourceType === 'sales_goods_issues') return /^(PXK|PXB|PXNCC|PXGH)-/i.test(id);
  if (item.sourceType === 'goods_receipts' && !isReturnReceipt(item)) return /^(PNM|PNK|PNKT|PNGHTB|PN%C4%90C|PNĐC)-/i.test(id);
  return true;
}

export async function canReadSource(user, item) {
  const source = sources[item.sourceType];
  if (!source || (item.warehouseIds?.length &&
      !item.warehouseIds.some(id => canAccessWarehouse(user, id)))) return false;
  if (item.targetAction && !hasPermission(user, inspectionPermissions[item.targetAction])) return false;
  try {
    if (isReturnReceipt(item)) return await canReadReturnReceipt(user, String(item.sourceId));
    return Boolean(await source[1](user, String(item.sourceId)));
  } catch (error) {
    if ([403, 404].includes(error.statusCode)) return false;
    throw error;
  }
}
