import 'dotenv/config';
import mongoose from 'mongoose';
import { isLoopbackMongoUri } from '../src/config/local-mongo.js';
import {
  GoodsArrival,
  GoodsInspection,
  PurchaseOrder,
  PurchaseReceipt,
} from '../src/models/runtime.js';
import { exact } from '../src/models/model-utils.js';
import { purchaseOrderQuantities } from '../src/modules/purchase-orders/purchase-order.service.js';
import { reconcilePurchasing } from '../src/modules/po-receiving/purchase-reconciliation.js';

const args = new Set(process.argv.slice(2));
const allowed = new Set(['--apply', '--allow-remote']);
for (const arg of args) {
  if (!allowed.has(arg)) throw new Error(`Unknown argument: ${arg}`);
}
const apply = args.has('--apply');
const allowRemote = args.has('--allow-remote');
const same = (a, b) => a != null && b != null && String(a) === String(b);

const INDEX_NAME = 'replenishmentRequestId_1';
const NON_UNIQUE_INDEX_SPEC = { replenishmentRequestId: 1 };
const NON_UNIQUE_INDEX_OPTIONS = {
  name: INDEX_NAME,
  partialFilterExpression: {
    replenishmentRequestId: { $type: ['objectId', 'string'] },
  },
};

async function planIndexMigration() {
  const indexes = await PurchaseOrder.collection.indexes();
  const current = indexes.find((idx) => idx.name === INDEX_NAME);
  if (!current) {
    return { action: 'CREATE', current: null };
  }
  if (current.unique) {
    return { action: 'REPLACE_UNIQUE', current: { name: current.name, unique: true } };
  }
  return { action: 'KEEP', current: { name: current.name, unique: false } };
}

async function planPurchaseReceiptBackfill() {
  const receipts = await PurchaseReceipt.find({
    documentKind: 'PURCHASE',
    items: {
      $elemMatch: {
        $or: [
          { purchaseOrderItemId: { $exists: false } },
          { purchaseOrderItemId: null },
        ],
      },
    },
  }).lean();

  const poIds = [...new Set(receipts.map((r) => r.header?.purchaseOrderId).filter(Boolean))];
  const arrivalIds = [...new Set(receipts.map((r) => r.header?.arrivalId).filter(Boolean))];
  const inspectionIds = [
    ...new Set(
      receipts
        .flatMap((r) => [
          ...(r.sources ?? [])
            .filter((s) => s.subjectCollection === 'goods_inspections')
            .map((s) => s.documentId),
          ...(r.items ?? []).flatMap((it) => [
            it.inspectionId,
            ...(it.sources ?? [])
              .filter((s) => s.subjectCollection === 'goods_inspections')
              .map((s) => s.documentId),
          ]),
        ])
        .filter(Boolean),
    ),
  ];

  const [pos, arrivals, inspections] = await Promise.all([
    poIds.length ? PurchaseOrder.find({ _id: { $in: poIds } }).lean() : [],
    arrivalIds.length ? GoodsArrival.find({ _id: { $in: arrivalIds } }).lean() : [],
    inspectionIds.length ? GoodsInspection.find({ _id: { $in: inspectionIds } }).lean() : [],
  ]);

  const poMap = new Map(pos.map((d) => [String(d._id), d]));
  const arrivalMap = new Map(arrivals.map((d) => [String(d._id), d]));
  const inspectionMap = new Map(inspections.map((d) => [String(d._id), d]));

  const updates = [];
  const skipped = [];

  for (const receipt of receipts) {
    const po = poMap.get(String(receipt.header?.purchaseOrderId ?? ''));
    const arrival = arrivalMap.get(String(receipt.header?.arrivalId ?? ''));
    const headerInspectionId = (receipt.sources ?? []).find(
      (s) => s.subjectCollection === 'goods_inspections',
    )?.documentId;
    const inspection = inspectionMap.get(String(headerInspectionId ?? ''));

    for (const item of receipt.items ?? []) {
      if (item.purchaseOrderItemId) continue;
      if (!po) {
        skipped.push({
          receiptNo: receipt.documentNo,
          receiptItemId: String(item._id),
          reason: 'MISSING_PO',
        });
        continue;
      }

      const inspItemId = (item.sources ?? []).find(
        (s) => s.subjectCollection === 'goods_inspections',
      )?.itemId;
      const inspItem =
        inspection?.items?.find((row) => same(row._id, inspItemId)) ??
        inspection?.items?.find((row) => same(row.productId, item.productId));
      const arrItemId = (inspItem?.sources ?? []).find(
        (s) => s.subjectCollection === 'goods_arrivals',
      )?.itemId;
      const arrItem =
        arrival?.items?.find((row) => same(row._id, arrItemId)) ??
        arrival?.items?.find((row) => same(row.productId, item.productId));
      const directPoItemId = (arrItem?.sources ?? []).find(
        (s) => s.subjectCollection === 'purchase_orders',
      )?.itemId;

      let matched = [];
      if (directPoItemId) {
        matched = (po.items ?? []).filter((row) => same(row._id, directPoItemId));
      } else {
        matched = (po.items ?? []).filter((row) => same(row.productId, item.productId));
      }

      if (matched.length !== 1) {
        skipped.push({
          receiptNo: receipt.documentNo,
          receiptItemId: String(item._id),
          poNo: po.documentNo,
          reason: matched.length === 0 ? 'NO_MATCHING_PO_ITEM' : 'AMBIGUOUS_PO_ITEM',
        });
        continue;
      }

      const setFields = {
        'items.$[item].purchaseOrderItemId': matched[0]._id,
      };
      if (!item.arrivalItemId && arrItem?._id) {
        setFields['items.$[item].arrivalItemId'] = arrItem._id;
      }
      if (!item.inspectionId && inspection?._id) {
        setFields['items.$[item].inspectionId'] = inspection._id;
      }
      if (!item.inspectionResultId && inspItem?._id) {
        setFields['items.$[item].inspectionResultId'] = inspItem._id;
      }

      updates.push({
        receiptId: receipt._id,
        receiptNo: receipt.documentNo,
        receiptItemId: item._id,
        poNo: po.documentNo,
        poItemId: matched[0]._id,
        setFields,
      });
    }
  }

  return { scannedReceipts: receipts.length, updates, skipped };
}

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');
  const loopback = isLoopbackMongoUri(uri);
  if (apply && !loopback && !allowRemote) {
    throw new Error('Refusing remote write without --allow-remote');
  }

  await mongoose.connect(uri, {
    autoIndex: false,
    autoCreate: false,
    serverSelectionTimeoutMS: 10000,
  });

  try {
    const dbName = mongoose.connection.db.databaseName;
    const indexPlan = await planIndexMigration();
    const backfillPlan = await planPurchaseReceiptBackfill();

    let appliedIndex = false;
    let appliedUpdates = 0;

    if (apply) {
      if (indexPlan.action === 'REPLACE_UNIQUE') {
        await PurchaseOrder.collection.dropIndex(INDEX_NAME);
        await PurchaseOrder.collection.createIndex(
          NON_UNIQUE_INDEX_SPEC,
          NON_UNIQUE_INDEX_OPTIONS,
        );
        appliedIndex = true;
      } else if (indexPlan.action === 'CREATE') {
        await PurchaseOrder.collection.createIndex(
          NON_UNIQUE_INDEX_SPEC,
          NON_UNIQUE_INDEX_OPTIONS,
        );
        appliedIndex = true;
      }

      for (const entry of backfillPlan.updates) {
        const res = await PurchaseReceipt.collection.updateOne(
          { _id: entry.receiptId },
          { $set: entry.setFields },
          { arrayFilters: [{ 'item._id': entry.receiptItemId }] },
        );
        appliedUpdates += res.modifiedCount;
      }
    }

    const poSample = await PurchaseOrder.findOne({ documentNo: 'PO-202610-001' }).lean();
    const poSampleProgress = poSample
      ? (await purchaseOrderQuantities(poSample)).map((q) => ({
          orderedQtyBase: q.orderedQtyBase,
          receivedQtyBase: q.receivedQtyBase,
          outstandingQtyBase: q.outstandingQtyBase,
        }))
      : null;

    const indexesAfter = (await PurchaseOrder.collection.indexes())
      .filter((idx) => idx.name === INDEX_NAME)
      .map((idx) => ({ name: idx.name, unique: Boolean(idx.unique), partial: idx.partialFilterExpression }));

    const reconcile = await reconcilePurchasing();

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'APPLY' : 'DRY_RUN',
          targetDatabase: dbName,
          loopback,
          indexPlan,
          appliedIndex,
          indexesAfter,
          backfill: {
            scannedReceipts: backfillPlan.scannedReceipts,
            plannedUpdates: backfillPlan.updates.map((u) => ({
              receiptNo: u.receiptNo,
              poNo: u.poNo,
              receiptItemId: String(u.receiptItemId),
              poItemId: String(u.poItemId),
            })),
            appliedUpdates,
            skipped: backfillPlan.skipped,
          },
          poSample: poSample
            ? {
                documentNo: poSample.documentNo,
                workflowStatus: poSample.workflowStatus,
                quantities: poSampleProgress,
              }
            : null,
          reconcile: {
            ok: reconcile.ok,
            checked: reconcile.checked,
            issueCount: reconcile.issues.length,
            issues: reconcile.issues.slice(0, 20),
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error('Migration failed:', error.name, error.message);
  process.exitCode = 1;
});
