import mongoose from 'mongoose';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LOCAL_DEMO_URI, requireLoopbackMongoUri } from '../src/config/local-mongo.js';
import {
  DeliverySchedule,
  InventoryBalance,
  SalesGoodsIssue,
  SalesOrder,
  StockReservation,
  WarehouseIssueRequest,
} from '../src/models/runtime.js';
import { exact } from '../src/models/model-utils.js';
import { saveVersion, same } from '../src/shared/utils/document-command.js';
import { transaction } from '../src/shared/utils/persistence.js';
import { COMMITTED_SALES_ORDER_STATUSES } from '../src/shared/utils/sales-commitments.js';
import { freeQuantity, remainingReservation } from '../src/shared/utils/stock.js';
import { createIssueLineHold } from '../src/modules/goods-issues/direct-sales-holds.js';

const draftIssues = {
  'header.fulfillmentMode': 'DIRECT',
  workflowStatus: 'DRAFT',
};
const legacy = { 'demandRef.documentType': 'sales_orders', executionRef: null };

async function isEligibleDirectOrder(orderId, session) {
  const [hasSchedule, hasIssueRequest] = await Promise.all([
    DeliverySchedule.exists({ salesOrderId: orderId }).session(session),
    WarehouseIssueRequest.exists({ 'header.salesOrderId': orderId }).session(session),
  ]);
  return !hasSchedule && !hasIssueRequest;
}

async function migrateOrder(orderId, apply) {
  return transaction(async (session) => {
    const order = await SalesOrder.findOne({
      _id: orderId,
      workflowStatus: { $in: COMMITTED_SALES_ORDER_STATUSES },
    }).session(session);
    if (!order || !(await isEligibleDirectOrder(order._id, session))) return null;

    const holds = (await StockReservation.find({ ...legacy, 'demandRef.documentId': orderId }).session(session))
      .filter((row) => remainingReservation(row).gt(0));
    const drafts = await SalesGoodsIssue.find({ ...draftIssues, 'header.salesOrderId': orderId }).session(session);
    const current = await StockReservation.find({
      'executionRef.documentType': 'sales_goods_issues',
      'executionRef.documentId': { $in: drafts.map((issue) => issue._id) },
    }).session(session);

    const linesToBackfill = [];
    for (const issue of drafts) {
      for (const item of issue.items) {
        const matching = current.filter((row) =>
          same(row.executionRef.documentId, issue._id) &&
          same(row.executionRef.itemId, item._id) &&
          remainingReservation(row).gt(0),
        );
        if (
          !order.items.id(item.salesOrderItemId) ||
          !item.sourceBalanceId ||
          matching.some((row) =>
            !same(row.balanceId, item.sourceBalanceId) ||
            row.demandRef.documentType !== 'sales_orders' ||
            !same(row.demandRef.documentId, orderId) ||
            !same(row.demandRef.itemId, item.salesOrderItemId),
          )
        ) {
          throw new Error(`Dòng ${item._id} của phiếu ${issue._id} có nguồn giữ hàng không hợp lệ`);
        }
        const needed = matching.reduce((qty, row) => qty.minus(remainingReservation(row)), exact(item.qtyBase));
        if (needed.lt(0)) throw new Error(`Phiếu ${issue._id} giữ nhiều hơn số lượng dòng ${item._id}`);
        if (needed.gt(0)) linesToBackfill.push({ issue, item, needed });
      }
    }
    if (!holds.length && !linesToBackfill.length) return null;

    // In one transaction, the order's legacy stock can be reassigned to its draft issues.
    const freeByBalance = new Map();
    for (const { issue, item, needed } of linesToBackfill) {
      const key = String(item.sourceBalanceId);
      if (!freeByBalance.has(key)) {
        const balance = await InventoryBalance.findById(key).session(session);
        if (!balance) throw new Error(`Phiếu ${issue._id} thiếu ô tồn ${key}`);
        const free = await freeQuantity(balance, session);
        const own = holds.filter((row) => same(row.balanceId, key)).reduce((qty, row) => qty.plus(remainingReservation(row)), exact(0));
        freeByBalance.set(key, free.plus(own));
      }
      const left = freeByBalance.get(key).minus(needed);
      if (left.lt(0)) throw new Error(`Phiếu ${issue._id} thiếu tồn tự do tại ô tồn ${key}`);
      freeByBalance.set(key, left);
    }

    if (apply) {
      await saveVersion(order, order.version, session);
      for (const { issue, item, needed } of linesToBackfill) {
        await createIssueLineHold(issue, item, needed, issue.createdBy, 'legacy-backfill', session);
      }
      for (const hold of holds) {
        hold.releasedQty = exact(hold.releasedQty).plus(remainingReservation(hold)).toFixed();
        await saveVersion(hold, hold.version, session);
        await InventoryBalance.updateOne({ _id: hold.balanceId }, { $inc: { version: 1 } }, { session });
      }
    }
    return {
      releasedHolds: holds.length,
      backfilledIssues: new Set(linesToBackfill.map((row) => String(row.issue._id))).size,
      backfilledLines: linesToBackfill.length,
    };
  });
}

export async function releaseLegacySoHolds({ apply = true, orderIds } = {}) {
  const candidateIds = orderIds?.length
    ? orderIds
    : [
        ...(await StockReservation.distinct('demandRef.documentId', legacy)),
        ...(await SalesGoodsIssue.distinct('header.salesOrderId', draftIssues)),
      ];
  const ids = await SalesOrder.distinct('_id', {
    _id: { $in: candidateIds },
    workflowStatus: { $in: COMMITTED_SALES_ORDER_STATUSES },
  });
  const result = { apply, processedOrders: 0, releasedHolds: 0, backfilledIssues: 0, backfilledLines: 0, blockedOrders: [] };
  for (const id of ids) {
    let migrated;
    try {
      migrated = await migrateOrder(id, apply);
    } catch (error) {
      result.blockedOrders.push({ orderId: String(id), error: error.message });
      continue;
    }
    if (!migrated) continue;
    result.processedOrders++;
    result.releasedHolds += migrated.releasedHolds;
    result.backfilledIssues += migrated.backfilledIssues;
    result.backfilledLines += migrated.backfilledLines;
  }
  return result;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const uri = process.env.MONGODB_URI || LOCAL_DEMO_URI;
  requireLoopbackMongoUri(uri);
  try {
    await mongoose.connect(uri);
    const result = await releaseLegacySoHolds({ apply: process.argv.includes('--apply') });
    console.log(JSON.stringify({ database: mongoose.connection.name, ...result }, null, 2));
    if (result.blockedOrders.length) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
