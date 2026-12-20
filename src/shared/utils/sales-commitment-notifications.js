import { Notification } from '../../models/runtime.js';
import { productAvailability } from './product-availability.js';
import { saigonDateOnly } from './domain.js';
import { createInAppNotification } from '../../modules/notifications/in-app.js';
import { committedOrders, postedOrderQuantities, remainingSalesQuantity } from './sales-commitments.js';

export async function notifyCommitmentShortage(productIds, session) {
  const orders = await committedOrders(productIds, session);
  if (!orders.length) return;
  const stock = await productAvailability(productIds, session);
  const issued = await postedOrderQuantities(orders, session);
  const day = saigonDateOnly();

  for (const order of orders) for (const item of order.items) {
    const productId = String(item.productId);
    if (!stock.get(productId)?.projected.lt(0) || !remainingSalesQuantity(order, item, issued.get(String(item._id))).gt(0)) continue;

    const eventKey = `SALES_COMMITMENT_SHORTAGE:${order._id}`;
    const dedupKey = `${eventKey}:${productId}:${day}`;
    // The PO command holds the product lock, so a second command sees this notification after retry.
    if (await Notification.exists({ dedupKey }).session(session)) continue;
    await createInAppNotification({
      recipientId: order.createdBy, type: 'SALES_SHORTAGE', eventKey, dedupKey,
      sourceType: 'customer_requests', sourceId: order._id, sourceVersion: order.version,
      title: `Yêu cầu khách hàng ${order.documentNo} thiếu nguồn hàng`,
      message: `${item.productNameSnapshot} thiếu nguồn hàng cho yêu cầu khách hàng. Mở yêu cầu để xem số lượng còn thiếu.`,
      session,
    });
  }
}
