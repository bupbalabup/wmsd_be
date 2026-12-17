import { Product, SalesOrder, Warehouse } from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { incomingByProduct } from "../../modules/purchase-orders/purchase-order.service.js";
import {
  COMMITTED_SALES_ORDER_STATUSES,
  committedByProduct,
} from "./sales-commitments.js";
import { ApiError } from "./ApiError.js";
import { sellableBalances } from "./sellable-stock.js";

export function addProductQuantity(totals, productId, quantity) {
  const key = String(productId);
  totals.set(key, (totals.get(key) ?? exact(0)).plus(String(quantity)));
  return totals;
}

export async function productAvailability(
  productIds,
  session,
  { excludeOrderId, includePlaces = false } = {},
) {
  const ids = [...new Set(productIds.map(String))];
  if (!ids.length) return new Map();
  const warehouses = await Warehouse.find({ isActive: true })
    .select(includePlaces ? "_id code" : "_id")
    .session(session)
    .lean();
  if (includePlaces && !warehouses.length) return new Map();
  const warehouseIds = warehouses.map(({ _id }) => _id);
  const warehouseCodes =
    includePlaces &&
    new Map(warehouses.map(({ _id, code }) => [String(_id), code]));
  const activeIds = await Product.distinct("_id", {
    _id: { $in: ids },
    isActive: true,
  }).session(session);
  const balances = await sellableBalances(
    { productIds: activeIds, warehouseIds, includeInbound: true },
    session,
  );
  const incoming = await incomingByProduct(activeIds, warehouseIds, session);
  const committed = await committedByProduct(ids, session, { excludeOrderId });

  const heldOrderIds = [
    ...new Set(balances.flatMap((row) => [...(row.salesHolds?.keys() ?? [])])),
  ];
  const committedOrderIds = heldOrderIds.length
    ? await SalesOrder.distinct("_id", {
        _id: { $in: heldOrderIds },
        workflowStatus: { $in: COMMITTED_SALES_ORDER_STATUSES },
      }).session(session)
    : [];
  const committedOrdersSet = new Set(committedOrderIds.map(String));
  const result = new Map(
    ids.map((id) => [
      id,
      {
        onHand: exact(0),
        staging: exact(0),
        stagingFree: exact(0),
        storage: exact(0),
        otherUse: exact(0),
        committed: committed.get(id) ?? exact(0),
        incomingDocs: [...(incoming.get(id)?.values() ?? [])],
        lotsByWarehouse: new Map(),
        ...(includePlaces && { places: [] }),
      },
    ]),
  );

  for (const {
    productId,
    balance,
    free,
    salesHolds,
    warehouseId,
    batch,
    locationCode,
    locationType,
    staging,
    blocked,
  } of balances) {
    const row = result.get(productId);
    let committedHeld = exact(0);
    for (const [orderId, quantity] of salesHolds ?? []) {
      if (committedOrdersSet.has(orderId))
        committedHeld = committedHeld.plus(quantity);
    }
    const quantity = exact(balance.quantityBase);
    row.onHand = row.onHand.plus(quantity);

    if (includePlaces)
      row.places.push({
        warehouseCode: warehouseCodes.get(String(warehouseId)),
        batch: batch.manufacturerLot,
        locationCode,
        locationType,
        quantityBase: quantity.toFixed(),
      });

    if (staging) {
      row.staging = row.staging.plus(quantity);
      if (free.gt(0)) row.stagingFree = row.stagingFree.plus(free);
      continue;
    }
    row.storage = row.storage.plus(quantity);
    row.otherUse = row.otherUse.plus(
      quantity.minus(free).minus(blocked ? 0 : committedHeld),
    );
    if (!free.gt(0)) continue;
    const lots = row.lotsByWarehouse.get(String(warehouseId)) ?? new Map();
    addProductQuantity(lots, balance.batchId, free);
    row.lotsByWarehouse.set(String(warehouseId), lots);
  }

  for (const row of result.values()) {
    row.incoming = row.incomingDocs.reduce(
      (total, doc) => total.plus(doc.quantityBase),
      exact(0),
    );
    row.available = row.storage.minus(row.otherUse).minus(row.committed);
    row.projected = row.available.plus(row.stagingFree).plus(row.incoming);
  }
  return result;
}

export async function lockProducts(productIds, session) {
  for (const id of [...new Set(productIds.map(String))].sort()) {
    await Product.updateOne(
      { _id: id },
      { $inc: { stockLockSeq: 1 } },
      { session, timestamps: false },
    );
  }
}

export async function assertNetDecrease(
  decreaseByProduct,
  session,
  { excludeOrderId, code, formatLines } = {},
) {
  const decreased = [...decreaseByProduct].filter(([, quantity]) =>
    exact(quantity).gt(0),
  );
  if (!decreased.length) return;
  const productIds = decreased.map(([id]) => id);
  await lockProducts(productIds, session);
  const stock = await productAvailability(productIds, session, {
    excludeOrderId,
  });
  const remaining = decreased.map(([productId, quantity]) => {
    const { available } = stock.get(productId);
    return {
      productId,
      decreaseBase: String(quantity),
      availableBase: available.toFixed(),
      afterBase: available.minus(quantity).toFixed(),
    };
  });
  const shortages = remaining.filter((row) => exact(row.afterBase).lt(0));
  if (!shortages.length) return;
  const first = shortages[0];
  const message = formatLines
    ? "Không đủ hàng khả dụng"
    : `Lấy ${first.decreaseBase} sẽ làm thiếu hàng đã cam kết cho đơn bán (khả dụng còn ${first.afterBase})`;
  throw new ApiError(409, message, {
    code,
    details: { lines: formatLines ? formatLines(stock) : shortages },
  });
}
