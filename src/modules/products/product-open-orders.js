import { CustomerRequest, PurchaseOrder } from '../../models/runtime.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { COMMITTED_CUSTOMER_REQUEST_STATUSES } from '../../shared/utils/sales-commitments.js';

export const PRODUCT_HAS_CONFIRMED_ORDERS = 'PRODUCT_HAS_CONFIRMED_ORDERS';

/**
 * Confirmed orders still in progress that contain the product. An inactive product can no longer be issued or put
 * away, so stopping it would leave these orders stuck.
 */
export async function confirmedOrdersOfProduct(productId, session = null) {
  // One at a time: a transaction cannot start with two parallel operations.
  const requests = await CustomerRequest.find({ workflowStatus: { $in: COMMITTED_CUSTOMER_REQUEST_STATUSES }, 'items.productId': productId })
    .select('documentNo workflowStatus').sort({ createdAt: -1 }).session(session).lean();
  const purchases = await PurchaseOrder.find({ workflowStatus: { $in: ['OPEN', 'PARTIAL'] }, 'items.productId': productId })
    .select('documentNo workflowStatus').sort({ createdAt: -1 }).session(session).lean();
  const row = kind => order => ({ kind, id: String(order._id), documentNo: order.documentNo, status: order.workflowStatus });
  return [...requests.map(row('CUSTOMER_REQUEST')), ...purchases.map(row('PURCHASE_ORDER'))];
}

export async function assertNoConfirmedOrders(productId, session) {
  const orders = await confirmedOrdersOfProduct(productId, session);
  if (!orders.length) return;
  const shown = orders.slice(0, 5).map(order => order.documentNo).join(', ');
  const more = orders.length > 5 ? ` và ${orders.length - 5} đơn khác` : '';
  throw new ApiError(409, `Không thể ngừng bán: sản phẩm còn trong đơn đã xác nhận ${shown}${more}. Hãy hoàn tất hoặc hủy các đơn này trước.`,
    { code: PRODUCT_HAS_CONFIRMED_ORDERS, details: { orders } });
}
