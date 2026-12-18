import * as m from '../../models/runtime.js';
import { canAccessWarehouse, hasPermission } from '../../shared/utils/access.js';
import { getReceiptByKind } from '../goods-receipts/goods-receipt.service.js';
import { getIssue } from '../goods-issues/goods-issue.service.js';
import { getPurchaseOrder } from '../purchase-orders/purchase-order.service.js';
import { readRequest } from '../replenishments/replenishment.commands.js';
import { getPutawayTask } from '../putaway/putaway.service.js';
import { getStocktake } from '../stocktake-closure/stocktake-closure.service.js';
import { getDocument } from '../po-receiving/purchase-read.service.js';
import { inCustomerRequestScope } from '../customer-requests/customer-request.access.js';

const scoped = (permission, Model) => async (user, id) => {
  if (!hasPermission(user, permission)) return false;
  const doc = await Model.findById(id).select('header.warehouseId').lean();
  return Boolean(doc?.header?.warehouseId && canAccessWarehouse(user, doc.header.warehouseId));
};

export const sources = {
  sales_goods_issues: ['/goods-issues', getIssue],
  replenishment_requests: ['/replenishments', async (user, id) =>
    hasPermission(user, 'replenishment_request:read') && readRequest(id, user)],
  purchase_orders: ['/purchase-orders', getPurchaseOrder],
  custody_receipts: ['/custody-receipts', (user, id) => getDocument(user, id, 'CUSTODY_RECEIPT')],
  goods_receipts: ['/receipts', scoped('goods_receipt_other:read', m.GoodsReceipt)],
  transfer_orders: ['/transfer-tasks', getPutawayTask],
  stocktakes: ['/stocktakes', getStocktake],
  customer_returns: ['/returns', scoped('customer_return:read', m.CustomerReturn)],
  supplier_returns: ['/supplier-returns', scoped('supplier_return:read', m.SupplierReturn)],
  defect_reports: ['/defective-goods', scoped('defect:read', m.DefectReport)],
  // Low-stock alerts (23/11/2026): readable by anyone who may read inventory; warehouse scope is checked on the item.
  // Shortage alerts on customer purchase requests (26/11/2026) for Owner and Accountant.
  customer_requests: ['/customer-requests', async (user, id) => {
    if (!hasPermission(user, 'customer_request:read')) return false;
    const order = await m.CustomerRequest.findById(id).select('createdBy').lean();
    return Boolean(order && inCustomerRequestScope(user, order));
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
    if (isReturnReceipt(item)) return hasPermission(user, 'customer_return:post') &&
      Boolean(await getReceiptByKind(user, 'customer-return', String(item.sourceId)));
    return Boolean(await source[1](user, String(item.sourceId)));
  } catch (error) {
    if ([403, 404].includes(error.statusCode)) return false;
    throw error;
  }
}
