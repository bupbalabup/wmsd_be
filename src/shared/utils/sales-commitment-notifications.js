import { InventoryBalance, Notification, Product, ProductBatch, User } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { canAccessWarehouse, hasPermission } from './access.js';
import { currentRole } from './userRole.js';
import { lockProducts, productAvailability } from './product-availability.js';
import { saigonDateOnly } from './domain.js';
import { createInAppNotification } from '../../modules/notifications/in-app.js';
import { committedOrders, postedOrderQuantities, remainingSalesQuantity } from './sales-commitments.js';

export async function notifyCommitmentShortage(productIds, session) {
  const orders = await committedOrders(productIds, session);
  if (!orders.length) return;
  const stock = await productAvailability(productIds, session);
  const issued = await postedOrderQuantities(orders, session);
  const creatorIds = [...new Set(orders.map((order) => order.createdBy).filter(Boolean).map(String))];
  const recipients = creatorIds.length
    ? await User.find({ _id: { $in: creatorIds } })
        .select('_id isActive roleId warehouseIds')
        .populate('roleId')
        .session(session)
        .lean()
    : [];
  const recipientById = new Map(recipients.map((user) => [String(user._id), user]));
  const day = saigonDateOnly();

  for (const order of orders) {
    const recipient = recipientById.get(String(order.createdBy));
    if (!recipient?.isActive || !hasPermission(recipient, 'notification:read')) continue;
    const warehouseIds = order.header?.warehouseId ? [order.header.warehouseId] : [];
    for (const item of order.items) {
      const productId = String(item.productId);
      if (!stock.get(productId)?.projected.lt(0) || !remainingSalesQuantity(order, item, issued.get(String(item._id))).gt(0)) continue;

      const eventKey = `SALES_COMMITMENT_SHORTAGE:${order._id}`;
      const dedupKey = `${eventKey}:${productId}:${day}`;
      // The PO command holds the product lock, so a second command sees this notification after retry.
      if (await Notification.exists({ dedupKey }).session(session)) continue;
      await createInAppNotification({
        recipientId: recipient._id, type: 'SALES_SHORTAGE', eventKey, dedupKey,
        sourceType: 'customer_requests', sourceId: order._id, sourceVersion: order.version,
        warehouseIds,
        title: `Yêu cầu khách hàng ${order.documentNo} thiếu nguồn hàng`,
        message: `${item.productNameSnapshot} thiếu nguồn hàng cho yêu cầu khách hàng. Mở yêu cầu để xem số lượng còn thiếu.`,
        session,
      });
    }
  }
}

/** Net sellable stock (store-owned, good) a posting removed, by product. */
async function lostProducts(posting, session) {
  const ids = posting.movements.flatMap((move) => [move.fromBalanceId, move.toBalanceId]).filter(Boolean);
  const balances = await InventoryBalance.find({ _id: { $in: ids }, ownerType: 'STORE', qualityStatus: 'GOOD' })
    .select('batchId').session(session).lean();
  const batches = await ProductBatch.find({ _id: { $in: balances.map((row) => row.batchId) } })
    .select('productId').session(session).lean();
  const productOfBatch = new Map(batches.map((row) => [String(row._id), String(row.productId)]));
  const productOf = new Map(balances.map((row) => [String(row._id), productOfBatch.get(String(row.batchId))]));
  const lost = new Map();
  const add = (balanceId, quantity) => {
    const productId = balanceId && productOf.get(String(balanceId));
    if (productId) lost.set(productId, (lost.get(productId) ?? exact(0)).plus(quantity));
  };
  for (const move of posting.movements) {
    add(move.fromBalanceId, String(move.quantityBase));
    add(move.toBalanceId, exact(String(move.quantityBase)).negated());
  }
  return [...lost].filter(([, quantity]) => quantity.gt(0)).map(([productId]) => productId);
}

const MAX_LISTED_ORDERS = 10;

/**
 * Tells Sales which confirmed customer requests are affected when a posting (stocktake, supplier return, receipt
 * reversal) leaves less stock than already promised. Incoming purchases do not hide the loss. One notification per
 * request, to its creator, or to the warehouse's Sales Staff when the creator can no longer handle it.
 * Call after the posting and its documents are saved, in the same transaction.
 */
export async function notifyStockLoss(posting, cause, session) {
  if (!posting?.movements.length) return;
  const lost = await lostProducts(posting, session);
  if (!lost.length) return;
  // Serializes with customer request confirmation, which checks availability under the same lock.
  await lockProducts(lost, session);
  const orders = await committedOrders(lost, session);
  if (!orders.length) return;
  const stock = await productAvailability(lost, session);
  const shortages = new Map(lost.map((id) => {
    const { available, stocktakeLocked } = stock.get(id);
    return [id, available.plus(stocktakeLocked).negated()];
  }).filter(([, quantity]) => quantity.gt(0)));
  if (!shortages.size) return;

  const issued = await postedOrderQuantities(orders, session);
  const affected = orders.map((order) => ({
    order,
    productIds: [...new Set(order.items
      .filter((item) => shortages.has(String(item.productId)) &&
        remainingSalesQuantity(order, item, issued.get(String(item._id))).gt(0))
      .map((item) => String(item.productId)))],
  })).filter((row) => row.productIds.length);
  if (!affected.length) return;

  const products = await Product.find({ _id: { $in: [...shortages.keys()] } }).select('name baseUnit').session(session).lean();
  const shortageText = new Map(products.map((row) =>
    [String(row._id), `${row.name} thiếu ${shortages.get(String(row._id)).toFixed()} ${row.baseUnit}`]));
  const users = (await User.find({ isActive: true }).select('_id isActive roleId warehouseIds').populate('roleId').session(session).lean())
    .filter((user) => hasPermission(user, 'notification:read') && hasPermission(user, 'customer_request:read'));

  for (const { order, productIds } of affected) {
    const warehouseId = order.header?.warehouseId;
    const eligible = users.filter((user) => !warehouseId || canAccessWarehouse(user, warehouseId));
    const creator = eligible.filter((user) => String(user._id) === String(order.createdBy));
    const recipients = creator.length || !warehouseId ? creator : eligible.filter((user) => currentRole(user)?.code === 'SALES');
    const related = affected.filter((row) => row.order !== order &&
      String(row.order.header?.warehouseId) === String(warehouseId) && row.productIds.some((id) => productIds.includes(id)))
      .map((row) => row.order.documentNo);
    const more = related.length - MAX_LISTED_ORDERS;
    const message = [
      `${cause} làm giảm tồn kho, không còn đủ hàng cho các yêu cầu đã xác nhận.`,
      `${productIds.map((id) => shortageText.get(id)).join('; ')}.`,
      related.length ? `Yêu cầu khác cùng bị ảnh hưởng: ${related.slice(0, MAX_LISTED_ORDERS).join(', ')}${more > 0 ? ` và ${more} yêu cầu nữa` : ''}.` : '',
    ].filter(Boolean).join(' ');
    for (const recipient of recipients) {
      const eventKey = `SALES_STOCK_LOSS:${order._id}`;
      await createInAppNotification({
        recipientId: recipient._id, type: 'SALES_SHORTAGE', eventKey,
        dedupKey: `${eventKey}:${posting._id}:${recipient._id}`,
        sourceType: 'customer_requests', sourceId: order._id, sourceVersion: order.version,
        warehouseIds: warehouseId ? [warehouseId] : [],
        title: `Yêu cầu khách hàng ${order.documentNo} bị thiếu hàng`,
        message, session,
      });
    }
  }
}
