import {
  GoodsArrival,
  InternalTransferRequirement,
  TransferOrder,
  GoodsInspection,
  GoodsReceipt,
  PurchaseReceipt,
  CustodyReceipt,
  SupplierReturn,
  AuditLog,
  StockTransaction,
  Supplier,
  User,
  Warehouse,
  PurchaseOrder,
  InventoryBalance,
  StockHoldingPoint,
  WarehouseLocation,
  OperationRecord,
} from "../../models/runtime.js";
import { custodyResolutionTotals } from "../custody/custody-stock.js";
import { stockQuantities } from "../../shared/utils/stock-availability-read.js";
import {
  requirePermission,
  hasPermission,
  canAccessWarehouse,
} from "../../shared/utils/access.js";
import { canSeePrices } from "../../shared/utils/purchase-permissions.js";
import { dto, serialize } from "../../shared/utils/persistence.js";
import { escapeRegex } from "../../shared/utils/domain.js";
import { exact } from "../../models/model-utils.js";
import { purchaseReceiptAmount } from "../../shared/utils/purchase-pricing.js";
import { same } from "../../shared/utils/document-command.js";
import {
  addFallbackPiecesPerCarton,
  enrichLineItems,
} from "../../shared/utils/document-items.js";
import {
  allReceiptsReversed,
  findPurchase,
  purchaseModels,
  purchaseOrderRef,
  purchaseWarehouseFilter as warehouseFilter,
} from "../../shared/utils/purchase-core.js";
import { getPurchaseOrder } from "../purchase-orders/purchase-order.service.js";
import { redactPrices } from "../../shared/utils/redact-prices.js";
const fromInspections = (ids) => ({
  sources: {
    $elemMatch: {
      subjectCollection: "goods_inspections",
      documentId: { $in: ids },
    },
  },
});

async function custodyContext(documents, inspections) {
  const ownerIds = uniqueIds(
    documents
      .filter((d) => d.header.ownerType === "SUPPLIER")
      .map((d) => d.header.ownerId),
  );
  const warehouseIds = uniqueIds(
    documents.map((doc) => doc.header.warehouseId),
  );
  const arrivalIds = uniqueIds(inspections.map((doc) => doc.header?.arrivalId));
  const txIds = uniqueIds(documents.map((d) => d.stockTransactionId));
  const [suppliers, warehouses, postings, arrivals, resolved] =
    await Promise.all([
      Supplier.find({ _id: { $in: ownerIds } })
        .select("name")
        .lean(),
      Warehouse.find({ _id: { $in: warehouseIds } })
        .select("name")
        .lean(),
      StockTransaction.find({ _id: { $in: txIds } })
        .select("movements occurredAt")
        .lean(),
      GoodsArrival.find({ _id: { $in: arrivalIds } })
        .select("header.warehouseId header.purchaseOrderId")
        .lean(),
      custodyResolutionTotals(documents, null, {
        includeCurrentDecision: true,
      }),
    ]);
  const balanceIds = uniqueIds(
    postings.flatMap((tx) => tx.movements.map((row) => row.toBalanceId)),
  );
  const poIds = uniqueIds(arrivals.map((a) => a.header.purchaseOrderId));
  const [orders, balances, returns, stocktakes] = await Promise.all([
    PurchaseOrder.find({ _id: { $in: poIds } })
      .select("documentNo")
      .lean(),
    InventoryBalance.find({ _id: { $in: balanceIds } }).lean(),
    SupplierReturn.find({
      "items.details.originLineId": {
        $in: documents.flatMap((doc) => doc.items.map((i) => i._id)),
      },
      workflowStatus: { $nin: ["CANCELLED", "REJECTED", "REFUSED", "DRAFT"] },
    }).lean(),
    postings.length
      ? StockTransaction.find({
          operation: "STOCKTAKE_CLOSE",
          occurredAt: {
            $gte: new Date(
              Math.min(...postings.map((tx) => tx.occurredAt.getTime())),
            ),
          },
          $or: [
            { "movements.fromBalanceId": { $in: balanceIds } },
            { "movements.toBalanceId": { $in: balanceIds } },
          ],
        })
          .select(
            "occurredAt movements.fromBalanceId movements.toBalanceId movements.quantityBase",
          )
          .lean()
      : [],
  ]);
  const [points, quantities] = await Promise.all([
    StockHoldingPoint.find({
      _id: { $in: balances.map((row) => row.holdingPointId) },
    })
      .select("locationId")
      .lean(),
    stockQuantities(balances, null),
  ]);
  const locations = await WarehouseLocation.find({
    _id: { $in: points.map((point) => point.locationId).filter(Boolean) },
    warehouseId: { $in: warehouseIds },
  })
    .select("code name warehouseId")
    .lean();
  return {
    suppliers: indexById(suppliers),
    warehouses: indexById(warehouses),
    postings: indexById(postings),
    arrivals: indexById(arrivals),
    orders: indexById(orders),
    balances: indexById(balances),
    points: indexById(points),
    locations: indexById(locations),
    quantities,
    stocktakes,
    returns,
    resolved,
  };
}

function custodyMetadata(document, value, context) {
  const { warehouseId, ownerType, ownerId } = document.header;
  const ref = document.sources?.find(
    (link) => link.subjectCollection === "goods_inspections",
  );
  const source = context.inspections.get(String(ref?.documentId));
  const inspection = same(source?.header?.warehouseId, warehouseId)
    ? source
    : null;
  const arrival = context.arrivals.get(String(inspection?.header?.arrivalId));
  const purchaseOrderId = same(arrival?.header?.warehouseId, warehouseId)
    ? arrival?.header?.purchaseOrderId
    : null;
  const po = context.orders.get(String(purchaseOrderId));
  const supplier =
    ownerType === "SUPPLIER" && context.suppliers.get(String(ownerId));
  const warehouse = context.warehouses.get(String(warehouseId));
  const posting = context.postings.get(String(document.stockTransactionId));
  Object.assign(
    value.header,
    serialize({
      purchaseOrderId,
      purchaseOrderNo: po?.documentNo,
      supplierId: ownerType === "SUPPLIER" ? ownerId : undefined,
      supplierName: supplier?.name,
      warehouseName: warehouse?.name,
    }),
  );
  if (inspection)
    value.sourceInspection = {
      id: String(inspection._id),
      documentNo: inspection.documentNo,
    };
  if (!posting) return;
  const balances = posting.movements
    .map((m) => context.balances.get(String(m.toBalanceId)))
    .filter(Boolean);
  const stocktakes = context.stocktakes.filter(
    (tx) => tx.occurredAt >= posting.occurredAt,
  );
  const returns = context.returns;
  const stocktakeDeltas = new Map(
    balances.map((balance) => [String(balance._id), exact("0")]),
  );
  for (const { movements } of stocktakes) {
    for (const move of movements) {
      const from = String(move.fromBalanceId),
        to = String(move.toBalanceId);
      if (stocktakeDeltas.has(from))
        stocktakeDeltas.set(
          from,
          stocktakeDeltas.get(from).minus(String(move.quantityBase)),
        );
      if (stocktakeDeltas.has(to))
        stocktakeDeltas.set(
          to,
          stocktakeDeltas.get(to).plus(String(move.quantityBase)),
        );
    }
  }
  const locationByLine = new Map(
    posting.movements.map((row) => {
      const balance = context.balances.get(String(row.toBalanceId));
      const point = context.points.get(String(balance?.holdingPointId));
      return [String(row.sourceLineId), point?.locationId];
    }),
  );
  for (const item of value.items) {
    const movement = posting.movements.find((row) =>
      same(row.sourceLineId, item._id),
    );
    const balance = balances.find((row) =>
      same(row._id, movement?.toBalanceId),
    );
    if (balance) {
      item.custodyBalanceId = String(balance._id);
      item.custodyBalanceQty = String(balance.quantityBase);
      item.custodyStocktakeDeltaQty = stocktakeDeltas
        .get(item.custodyBalanceId)
        .toFixed();
      const committed = returns.reduce(
        (total, request) =>
          request.items
            .filter((row) => same(row.details.originLineId, item._id))
            .reduce(
              (n, row) =>
                n.plus(
                  String(
                    request.workflowStatus === "COMPLETED"
                      ? exact(row.details.agreedQty ?? "0")
                          .minus(String(row.details.shortClosedQty ?? "0"))
                          .toFixed()
                      : row.qtyBase,
                  ),
                ),
              total,
            ),
        exact("0"),
      );
      const resolved = context.resolved.get(String(item._id)) ?? exact(0);
      const remaining = exact(item.qtyBase).minus(committed).minus(resolved);
      const free =
        document.workflowStatus === "REVERSED"
          ? exact("0")
          : context.quantities.get(String(balance._id)).free;
      item.returnAvailableQty =
        remaining.gt(0) && free.gt(0)
          ? (remaining.lt(free) ? remaining : free).toFixed()
          : "0";
    }
    const location = locationByLine.get(item._id);
    if (!location) continue;
    item.holdingLocationId = String(location);
    const bin = context.locations.get(String(location));
    const holding = same(bin?.warehouseId, warehouseId) ? bin : null;
    item.holdingLocationCode = holding?.code;
    item.holdingLocationName = holding?.name || holding?.code;
  }
}
function receiptDisplayStatus(inspection, receipts) {
  const { workflowStatus } = inspection;
  if (workflowStatus !== "CONFIRMED") return workflowStatus;
  if (receipts.some((receipt) => receipt.workflowStatus === "POSTED"))
    return "RECEIVED";
  if (allReceiptsReversed(receipts)) return "REVERSED";
  console.warn(
    "Confirmed purchase intake has no posted or fully reversed receipt",
    inspection.documentNo,
  );
  return "CONFIRMED";
}

const arrivalIdOf = (doc) =>
  doc.header?.arrivalId ??
  doc.sources?.find((s) => s.subjectCollection === "goods_arrivals")
    ?.documentId;
const inspectionIdOf = (item) =>
  item.inspectionId ??
  item.sources?.find((s) => s.subjectCollection === "goods_inspections")
    ?.documentId;
const indexById = (rows) => new Map(rows.map((row) => [String(row._id), row]));
const uniqueIds = (ids) => [...new Set(ids.filter(Boolean).map(String))];

async function inspectionContext(documents) {
  const ids = documents.map((doc) => doc._id);
  const arrivalIds = uniqueIds(documents.map(arrivalIdOf));
  const [arrivals, purchases, custody] = await Promise.all([
    arrivalIds.length ? GoodsArrival.find({ _id: { $in: arrivalIds } }) : [],
    PurchaseReceipt.find({ "items.inspectionId": { $in: ids } }).sort({
      createdAt: -1,
      _id: -1,
    }),
    CustodyReceipt.find({
      sources: {
        $elemMatch: {
          subjectCollection: "goods_inspections",
          documentId: { $in: ids },
        },
      },
    }),
  ]);
  const group = (rows, keys) => {
    const grouped = new Map();
    for (const row of rows)
      for (const key of uniqueIds(keys(row))) {
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
      }
    return grouped;
  };
  return {
    arrivals: indexById(arrivals),
    purchases: group(purchases, (doc) => doc.items.map((i) => i.inspectionId)),
    custody: group(custody, (doc) =>
      doc.sources
        .filter((s) => s.subjectCollection === "goods_inspections")
        .map((s) => s.documentId),
    ),
  };
}

async function purchaseContext(documents) {
  const ids = documents.map((d) => d._id);
  const txIds = uniqueIds(documents.map((d) => d.stockTransactionId));
  const locations = uniqueIds(
    documents.flatMap((doc) =>
      doc.items.map((item) => item.destinationLocationId),
    ),
  );
  const [reversals, bins, requirements, postings] = await Promise.all([
    txIds.length
      ? StockTransaction.distinct("reversedTransactionId", {
          reversedTransactionId: { $in: txIds },
        })
      : [],
    locations.length
      ? WarehouseLocation.find({ _id: { $in: locations } })
          .select("code name locationType")
          .lean()
      : [],
    InternalTransferRequirement.find({
      "header.sourceDocumentId": { $in: ids },
      "header.taskKind": "PUTAWAY",
    })
      .select("header.sourceDocumentId")
      .lean(),
    txIds.length
      ? StockTransaction.find({ _id: { $in: txIds } })
          .select("movements.sourceLineId movements.toBalanceId")
          .lean()
      : [],
  ]);
  const tasks = requirements.length
    ? await TransferOrder.find({
        "header.requirementId": { $in: requirements.map((r) => r._id) },
        "header.taskKind": "PUTAWAY",
      })
        .select("header.requirementId header.warehouseId")
        .lean()
    : [];
  const requirementById = indexById(requirements);
  const taskByReceipt = new Map();
  for (const task of tasks) {
    const req = requirementById.get(String(task.header.requirementId));
    if (req) taskByReceipt.set(String(req.header.sourceDocumentId), task);
  }
  return {
    reversed: new Set(reversals.map(String)),
    bins: indexById(bins),
    taskByReceipt,
    postings: indexById(postings),
  };
}

async function enrichPage(user, documents) {
  if (!documents.length) return [];
  const kind = documents[0].documentKind;
  const values = documents.map((doc) => dto(doc));
  const lines = values.flatMap((value) => value.items ?? []);
  const ids = uniqueIds([
    ...lines.map(inspectionIdOf),
    ...documents.map(
      (doc) =>
        doc.sources?.find((s) => s.subjectCollection === "goods_inspections")
          ?.documentId,
    ),
  ]);
  const [context, inspections] = await Promise.all([
    kind === "INSPECTION"
      ? inspectionContext(documents)
      : kind === "PURCHASE"
        ? purchaseContext(documents)
        : {},
    ids.length && kind !== "INSPECTION"
      ? GoodsInspection.find({ _id: { $in: ids } })
      : [],
    enrichLineItems(lines),
  ]);
  if (kind === "CUSTODY_RECEIPT")
    Object.assign(context, await custodyContext(documents, inspections));
  context.inspections = indexById(inspections);
  const byWarehouse = new Map();
  for (const [index, doc] of documents.entries()) {
    const warehouseId =
      doc.header?.warehouseId ??
      context.arrivals?.get(String(arrivalIdOf(doc)))?.header?.warehouseId;
    const key = warehouseId && String(warehouseId);
    if (!byWarehouse.has(key)) byWarehouse.set(key, []);
    byWarehouse.get(key).push(...(values[index].items ?? []));
  }
  await Promise.all(
    [...byWarehouse].map(([id, items]) =>
      addFallbackPiecesPerCarton(items, id),
    ),
  );
  return Promise.all(
    documents.map((doc, i) => enriched(user, doc, values[i], context)),
  );
}

async function enriched(user, document, value, context) {
  const kind = document.documentKind;
  let warehouseId = document.header?.warehouseId;
  if (kind === "INSPECTION") {
    const candidate = context.arrivals.get(String(arrivalIdOf(document)));
    const arrival =
      !warehouseId || same(candidate?.header?.warehouseId, warehouseId)
        ? candidate
        : null;
    if (arrival) {
      const poId =
        arrival.header?.purchaseOrderId ??
        arrival.sources?.find((s) => s.subjectCollection === "purchase_orders")
          ?.documentId;
      if (poId && !arrival.header?.purchaseOrderId) {
        arrival.header.purchaseOrderId = poId;
      }
    }
    value.arrival = arrival ? dto(arrival) : null;
    value.header = value.header || {};
    if (value.arrival) {
      if (!value.header.arrivalId)
        value.header.arrivalId = String(value.arrival._id ?? value.arrival.id);
      if (!value.header.warehouseId && value.arrival.header?.warehouseId) {
        value.header.warehouseId = String(value.arrival.header.warehouseId);
      }
      if (
        !value.header.purchaseOrderId &&
        value.arrival.header?.purchaseOrderId
      ) {
        value.header.purchaseOrderId = String(
          value.arrival.header.purchaseOrderId,
        );
      }
    }
    warehouseId = warehouseId ?? value.arrival?.header?.warehouseId;
    value.receipts = (context.purchases.get(String(document._id)) ?? [])
      .map(dto)
      .filter(Boolean);
    value.displayStatus = receiptDisplayStatus(document, value.receipts);
    const primaryReceipt =
      value.receipts.find((receipt) => receipt.workflowStatus === "POSTED") ??
      value.receipts[0];
    value.receiptCode = primaryReceipt?.documentNo ?? null;
    value.receiptId = primaryReceipt?._id ?? null;
    value.custodyReceipts = (context.custody.get(String(document._id)) ?? [])
      .sort(
        (a, b) =>
          (a.workflowStatus === "CANCELLED") -
          (b.workflowStatus === "CANCELLED"),
      )
      .map(dto)
      .filter(Boolean);
  }
  const writeWarehouse = canAccessWarehouse(user, warehouseId);
  const draft = document.workflowStatus === "DRAFT";
  const posted = document.workflowStatus === "POSTED";
  const canUpdate =
    writeWarehouse && hasPermission(user, "goods_receipt_inspection:update");
  const canPost =
    writeWarehouse && hasPermission(user, "goods_receipt_inspection:post");
  const supplierCustody =
    kind === "CUSTODY_RECEIPT" && document.header?.ownerType === "SUPPLIER";
  if (kind === "PURCHASE") {
    value.header.postedAt = value.postedAt;
    value.reversed =
      document.workflowStatus === "REVERSED" ||
      context.reversed.has(String(document.stockTransactionId));
    let hasPutaway = false;
    // 19/12/2026 (user request): name the default staging location the posting increased, shown on the receipt.
    if (posted) {
      for (const item of value.items) {
        const bin = context.bins.get(String(item.destinationLocationId));
        if (bin)
          Object.assign(item, {
            destinationLocationCode: bin.code,
            destinationLocationName: bin.name,
            destinationLocationType: bin.locationType,
          });
      }
    }
    if (posted && !value.reversed) {
      const candidate = context.taskByReceipt.get(String(document._id));
      const task = same(candidate?.header.warehouseId, warehouseId)
        ? candidate
        : null;
      hasPutaway = Boolean(task);
      if (
        task &&
        writeWarehouse &&
        hasPermission(user, "stock_transfer:read") &&
        hasPermission(user, "stock_transfer:receive")
      ) {
        value.putawayTaskId = String(task._id);
      }
    }
    if (
      posted &&
      !hasPutaway &&
      !value.reversed &&
      document.stockTransactionId
    ) {
      const posting = context.postings.get(String(document.stockTransactionId));
      for (const item of value.items) {
        const movement = posting?.movements.find(
          (move) => move.toBalanceId && same(move.sourceLineId, item._id),
        );
        if (movement) item.receivingBalanceId = String(movement.toBalanceId);
      }
    }
  }
  value.capabilities = {
    createSupplierReturn:
      kind === "CUSTODY_RECEIPT" &&
      posted &&
      document.header?.ownerType === "SUPPLIER" &&
      writeWarehouse &&
      hasPermission(user, "supplier_return:create"),
    writeWarehouse,
    putaway:
      kind === "PURCHASE" &&
      posted &&
      !value.reversed &&
      writeWarehouse &&
      hasPermission(user, "stock_transfer:read") &&
      hasPermission(user, "stock_transfer:receive") &&
      Boolean(
        value.putawayTaskId ||
        value.items.some((item) => item.receivingBalanceId),
      ),
    edit: draft && canUpdate,
    receive: kind === "INSPECTION" && draft && canUpdate && canPost,
    post:
      draft &&
      canPost &&
      (kind === "PURCHASE"
        ? !document.custodyDecisionId ||
          hasPermission(user, "purchase_custody:execute")
        : supplierCustody),
    cancel:
      draft && canUpdate && (kind !== "CUSTODY_RECEIPT" || supplierCustody),
    reversePreflight:
      (kind === "PURCHASE" || supplierCustody) &&
      posted &&
      canPost &&
      hasPermission(user, "goods_receipt_inspection:reverse"),
    relocate:
      kind === "PURCHASE" &&
      posted &&
      writeWarehouse &&
      !value.reversed &&
      value.items.some((item) => item.receivingBalanceId) &&
      hasPermission(user, "stock_relocation:create"),
  };
  if (["PURCHASE", "CUSTODY_RECEIPT"].includes(kind)) {
    for (const item of value.items) {
      const ref = item.sources?.find(
        (r) => r.subjectCollection === "goods_inspections",
      );
      const inspection = context.inspections.get(String(inspectionIdOf(item)));
      if (
        !inspection ||
        !same(inspection.header?.warehouseId, document.header?.warehouseId)
      )
        continue;
      const source = inspection?.items.id(
        item.inspectionResultId ?? ref?.itemId,
      );
      if (source)
        item.inspectionResult = {
          ...serialize(source.details),
          handlingNote: source.note,
        };
    }
  }
  if (kind === "CUSTODY_RECEIPT") custodyMetadata(document, value, context);
  return canSeePrices(user) ? value : redactPrices(value);
}
export async function getDocument(user, id, kind) {
  requirePermission(user, "goods_receipt_inspection:read");
  const document = await findPurchase(id, user, null, { kind, readOnly: true });
  if (document.documentKind !== "PURCHASE")
    return (await enrichPage(user, [document]))[0];

  const { supplierId, warehouseId, arrivalId, purchaseOrderId } =
    document.header;
  const [value, supplier, warehouse, poster, arrival, po] = await Promise.all([
    enrichPage(user, [document]).then((rows) => rows[0]),
    supplierId && Supplier.findById(supplierId).select("name").lean(),
    warehouseId && Warehouse.findById(warehouseId).select("name").lean(),
    document.postedBy &&
      User.findById(document.postedBy).select("fullName").lean(),
    arrivalId &&
      GoodsArrival.findOne({
        _id: arrivalId,
        "header.warehouseId": warehouseId,
        ...(purchaseOrderId && { "header.purchaseOrderId": purchaseOrderId }),
      })
        .select(
          "header.arrivedAt header.deliveredBy header.deliveryReference items._id items.lotId items.lotLabelSnapshot",
        )
        .lean(),
    purchaseOrderId &&
      PurchaseOrder.findById(purchaseOrderId)
        .select(
          "documentNo items._id items.unitPurchasePrice items.lineAmount items.qtyBase items.priceUnit items.priceUnitsPerBase items.enteredUnit items.baseUnitsPerUnit items.note",
        )
        .lean(),
  ]);

  value.header.supplierName = supplier?.name;
  value.header.warehouseName = warehouse?.name;
  if (po?.documentNo) value.header.purchaseOrderNo = po.documentNo;
  value.header.postedAt = value.postedAt;
  value.header.postedBy = value.postedBy;
  value.header.postedByName = poster?.fullName;
  const poItems = new Map(
    (po?.items ?? []).map((row) => [String(row._id), row]),
  );
  for (const item of value.items) {
    const poItem = item.purchaseOrderItemId
      ? poItems.get(String(item.purchaseOrderItemId))
      : null;
    if (!poItem) continue;
    item.poLineNote = poItem.note ?? null;
    if (canSeePrices(user) && poItem.unitPurchasePrice != null) {
      item.unitPurchasePrice = exact(poItem.unitPurchasePrice).toFixed();
      item.poEnteredUnit = poItem.priceUnit ?? poItem.enteredUnit;
      item.receivedLineAmount = purchaseReceiptAmount(
        poItem,
        item.qtyBase,
      ).toFixed();
    }
  }
  if (arrival) {
    value.arrival = { header: serialize(arrival.header) };
    const arrivalItems = new Map(
      (arrival.items ?? []).map((item) => [String(item._id), item]),
    );
    for (const item of value.items) {
      const source = arrivalItems.get(item.arrivalItemId);
      if (
        !item.lotLabelSnapshot &&
        source?.lotLabelSnapshot &&
        same(source.lotId, item.lotId)
      ) {
        item.lotLabelSnapshot = source.lotLabelSnapshot;
      }
    }
  }
  return value;
}
async function searchInspections(filter, { q, page, limit }) {
  const pattern = escapeRegex(q);
  const receiptInspectionIds = await PurchaseReceipt.distinct(
    "items.inspectionId",
    {
      ...("header.warehouseId" in filter && {
        "header.warehouseId": filter["header.warehouseId"],
      }),
      documentNo: { $regex: pattern, $options: "i" },
    },
  );
  // Keep the current warehouse/PO filters and cast ObjectIds as a normal find would.
  const scopedFilter = GoodsInspection.find(filter).cast();
  const [result] = await GoodsInspection.aggregate([
    { $match: scopedFilter },
    {
      $lookup: {
        from: GoodsArrival.collection.name,
        let: {
          warehouseId: "$header.warehouseId",
          arrivalId: {
            $ifNull: [
              "$header.arrivalId",
              {
                $arrayElemAt: [
                  {
                    $map: {
                      input: {
                        $filter: {
                          input: { $ifNull: ["$sources", []] },
                          cond: {
                            $eq: ["$$this.subjectCollection", "goods_arrivals"],
                          },
                        },
                      },
                      in: "$$this.documentId",
                    },
                  },
                  0,
                ],
              },
            ],
          },
        },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [
                  { $eq: ["$_id", "$$arrivalId"] },
                  { $eq: ["$header.warehouseId", "$$warehouseId"] },
                ],
              },
            },
          },
          {
            $project: {
              "header.deliveryReference": 1,
              "header.deliveredBy": 1,
            },
          },
        ],
        as: "searchArrival",
      },
    },
    {
      $set: {
        searchReference: {
          $ifNull: [
            "$header.deliveryReference",
            { $first: "$searchArrival.header.deliveryReference" },
          ],
        },
        searchDeliverer: {
          $ifNull: [
            "$header.delivererName",
            {
              $let: {
                vars: {
                  deliveredBy: {
                    $trim: {
                      input: {
                        $ifNull: [
                          { $first: "$searchArrival.header.deliveredBy" },
                          "",
                        ],
                      },
                    },
                  },
                },
                in: {
                  $let: {
                    // Match the same optional phone suffix as the receiving UI.
                    vars: {
                      contact: {
                        $regexFind: {
                          input: "$$deliveredBy",
                          regex: /^(?:(.+?) - )?(\+?[\d(). -]+)$/,
                        },
                      },
                    },
                    in: {
                      $cond: [
                        "$$contact",
                        { $arrayElemAt: ["$$contact.captures", 0] },
                        "$$deliveredBy",
                      ],
                    },
                  },
                },
              },
            },
          ],
        },
      },
    },
    {
      $match: {
        $or: [
          ...["documentNo", "searchReference", "searchDeliverer"].map(
            (field) => ({
              [field]: { $regex: pattern, $options: "i" },
            }),
          ),
          { _id: { $in: receiptInspectionIds } },
        ],
      },
    },
    { $project: { _id: 1, createdAt: 1 } },
    {
      $facet: {
        page: [
          { $sort: { createdAt: -1, _id: -1 } },
          { $skip: (page - 1) * limit },
          { $limit: limit },
        ],
        count: [{ $count: "total" }],
      },
    },
  ]);
  const ids = result.page.map(({ _id }) => _id);
  const documents = await GoodsInspection.find({
    ...scopedFilter,
    _id: { $in: ids },
  }).sort({ createdAt: -1, _id: -1 });
  return [documents, result.count[0]?.total ?? 0];
}

export async function listDocuments(
  user,
  kind,
  query,
  { inspectionSearch = false } = {},
) {
  requirePermission(user, "goods_receipt_inspection:read");
  const filter = {
    ...warehouseFilter(user, query.warehouseId),
    ...(query.status && { workflowStatus: query.status }),
  };
  const searchArrival = kind === "INSPECTION" && inspectionSearch && query.q;
  if (query.q && !searchArrival)
    filter.documentNo = { $regex: escapeRegex(query.q), $options: "i" };
  if (kind === "CUSTODY_RECEIPT") filter["header.ownerType"] = "SUPPLIER";
  if (query.purchaseOrderId) {
    query = {
      ...query,
      purchaseOrderId: await purchaseOrderRef(query.purchaseOrderId),
    };
    if (["INSPECTION", "CUSTODY_RECEIPT"].includes(kind)) {
      const scope = warehouseFilter(user, query.warehouseId);
      const arrivals = await GoodsArrival.find({
        ...scope,
        $or: [
          { "header.purchaseOrderId": query.purchaseOrderId },
          {
            sources: {
              $elemMatch: {
                subjectCollection: "purchase_orders",
                documentId: query.purchaseOrderId,
              },
            },
          },
        ],
      }).distinct("_id");
      const byArrival = {
        $or: [
          { "header.arrivalId": { $in: arrivals } },
          {
            sources: {
              $elemMatch: {
                subjectCollection: "goods_arrivals",
                documentId: { $in: arrivals },
              },
            },
          },
        ],
      };
      if (kind === "INSPECTION") Object.assign(filter, byArrival);
      else
        Object.assign(
          filter,
          fromInspections(
            await GoodsInspection.find({ ...scope, ...byArrival }).distinct(
              "_id",
            ),
          ),
        );
    } else filter["header.purchaseOrderId"] = query.purchaseOrderId;
  }
  const Model = purchaseModels[kind];
  const [documents, total] = searchArrival
    ? await searchInspections(filter, query)
    : await Promise.all([
        Model.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip((query.page - 1) * query.limit)
          .limit(query.limit),
        Model.countDocuments(filter),
      ]);
  return {
    items: await enrichPage(user, documents),
    total,
    page: query.page,
    limit: query.limit,
  };
}
function receivingDocument(kind, document, poLineId) {
  return serialize({
    kind,
    id: document._id,
    documentNo: document.documentNo,
    workflowStatus: document.workflowStatus,
    occurredAt: document.occurredAt,
    createdAt: document.createdAt,
    lines: document.items.map((item) => ({
      poLineId: poLineId(item) ?? null,
      qtyBase: item.qtyBase,
      baseUnitSnapshot: item.baseUnitSnapshot,
      packagingSnapshot: item.packagingSnapshot,
    })),
  });
}
const purchaseDraftStatuses = ["DRAFT", "CANCELLED"];

const documentLink = (headerField, collection) => ({
  $ifNull: [
    headerField,
    {
      $arrayElemAt: [
        {
          $map: {
            input: {
              $filter: {
                input: { $ifNull: ["$sources", []] },
                cond: { $eq: ["$$this.subjectCollection", collection] },
              },
            },
            in: "$$this.documentId",
          },
        },
        0,
      ],
    },
  ],
});

const tripArrivalLookup = (arrivalId, extraProject = {}) => ({
  $lookup: {
    from: GoodsArrival.collection.name,
    let: { arrivalId, warehouseId: "$header.warehouseId" },
    pipeline: [
      {
        $match: {
          "header.warehouseId": { $ne: null },
          $expr: {
            $and: [
              { $eq: ["$_id", "$$arrivalId"] },
              { $eq: ["$header.warehouseId", "$$warehouseId"] },
            ],
          },
        },
      },
      {
        $project: {
          "header.arrivedAt": 1,
          "header.deliveredBy": 1,
          "header.deliveryReference": 1,
          ...extraProject,
        },
      },
    ],
    as: "listArrival",
  },
});

function parseDeliveredBy(raw) {
  const deliveredBy = raw?.trim();
  if (!deliveredBy) return {};
  const match = deliveredBy.match(/^(?:(.+?) - )?(\+?[\d(). -]+)$/);
  const phone = match?.[2];
  const delivererContact =
    phone && /^\+?\d{7,15}$/.test(phone.replace(/[(). -]/g, ""))
      ? phone
      : undefined;
  return {
    delivererName: delivererContact ? match?.[1] : deliveredBy,
    delivererContact,
  };
}

export async function receivingSummary(user, id) {
  const po = await getPurchaseOrder(user, id);
  const arrivals = await GoodsArrival.find({
    "header.purchaseOrderId": po.id,
  }).select("workflowStatus items._id items.purchaseOrderItemId");
  const [inspections, receipts] = await Promise.all([
    GoodsInspection.find({
      "header.arrivalId": { $in: arrivals.map((a) => a._id) },
    }),
    PurchaseReceipt.find({ "header.purchaseOrderId": po.id }),
  ]);
  const arrivalsById = new Map(
    arrivals.map((arrival) => [String(arrival._id), arrival]),
  );
  const custody = await CustodyReceipt.find({
    ...fromInspections(inspections.map((d) => d._id)),
    "header.ownerType": "SUPPLIER",
  });
  const poLineByInspection = new Map(
    inspections.flatMap((inspection) =>
      inspection.items.map((item) => [
        String(item._id),
        arrivalsById
          .get(String(inspection.header.arrivalId))
          ?.items.id(item.details?.inspectedSourceLineId)?.purchaseOrderItemId,
      ]),
    ),
  );
  const documents = [
    ...inspections
      .filter((inspection) =>
        purchaseDraftStatuses.includes(inspection.workflowStatus),
      )
      .map((inspection) => {
        const arrival = arrivalsById.get(String(inspection.header.arrivalId));
        return {
          ...receivingDocument(
            "GR_PURCHASE",
            inspection,
            (item) =>
              arrival?.items.id(item.details?.inspectedSourceLineId)
                ?.purchaseOrderItemId,
          ),
          draftSource: "INSPECTION",
        };
      }),
    ...receipts.map((receipt) =>
      receivingDocument(
        "GR_PURCHASE",
        receipt,
        (item) => item.purchaseOrderItemId,
      ),
    ),
    ...custody.map((document) =>
      receivingDocument("CUSTODY_RECEIPT", document, (item) =>
        poLineByInspection.get(
          String(
            item.sources?.find(
              (ref) => ref.subjectCollection === "goods_inspections",
            )?.itemId,
          ),
        ),
      ),
    ),
  ].sort(
    (a, b) =>
      (b.occurredAt ?? b.createdAt ?? "").localeCompare(
        a.occurredAt ?? a.createdAt ?? "",
      ) || b.id.localeCompare(a.id),
  );
  const summary = {
    purchaseOrder: {
      id: po.id,
      documentNo: po.documentNo,
      workflowStatus: po.workflowStatus,
      version: po.version,
    },
    poVersion: po.version,
    computedAt: new Date().toISOString(),
    quantities: po.quantities.map((q) => ({
      ...q,
      snapshot: po.items.find((i) => same(i._id, q.lineId)),
    })),
    documents,
    tripCount: arrivals.filter(
      (arrival) => arrival.workflowStatus !== "CANCELLED",
    ).length,
    openWork: {
      draftInspections: inspections.filter((d) => d.workflowStatus === "DRAFT")
        .length,
      draftReceipts: receipts.filter((d) => d.workflowStatus === "DRAFT")
        .length,
    },
  };
  return canSeePrices(user) ? summary : redactPrices(summary);
}
export async function receivingTrips(user, id, query = {}) {
  requirePermission(user, "goods_receipt_inspection:read");
  const po = await findPurchase(id, user, null, { kind: "PO", readOnly: true });
  const { page = 1, limit = 10, status } = query ?? {};
  const pipeline = [
    {
      $match: {
        documentKind: "PURCHASE",
        "header.purchaseOrderId": po._id,
        "header.warehouseId": po.header.warehouseId,
        ...(status && { workflowStatus: status }),
      },
    },
    tripArrivalLookup("$header.arrivalId"),
    { $unwind: { path: "$listArrival", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        documentKind: 1,
        documentNo: 1,
        workflowStatus: 1,
        createdAt: 1,
        occurredAt: 1,
        updatedAt: 1,
        postedAt: 1,
        version: 1,
        header: 1,
        listArrival: 1,
      },
    },
  ];
  if (!status || purchaseDraftStatuses.includes(status)) {
    pipeline.push({
      $unionWith: {
        coll: GoodsInspection.collection.name,
        pipeline: [
          {
            $match: {
              "header.warehouseId": po.header.warehouseId,
              workflowStatus: status ?? { $in: purchaseDraftStatuses },
            },
          },
          tripArrivalLookup(
            documentLink("$header.arrivalId", GoodsArrival.collection.name),
            {
              purchaseOrderId: documentLink(
                "$header.purchaseOrderId",
                "purchase_orders",
              ),
            },
          ),
          { $unwind: "$listArrival" },
          { $match: { "listArrival.purchaseOrderId": po._id } },
          {
            $project: {
              documentNo: 1,
              workflowStatus: 1,
              createdAt: 1,
              occurredAt: 1,
              updatedAt: 1,
              version: 1,
              header: 1,
              documentKind: { $literal: "PURCHASE" },
              draftSource: { $literal: "INSPECTION" },
              listArrival: 1,
            },
          },
        ],
      },
    });
  }
  pipeline.push({
    $facet: {
      rows: [
        { $sort: { createdAt: -1, _id: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },
      ],
      count: [{ $count: "total" }],
    },
  });
  const [result] =
    await GoodsReceipt.aggregate(pipeline).readConcern("snapshot");
  const items = (result?.rows ?? []).map(({ listArrival, ...rest }) => {
    const value = dto(rest);
    const arrivalHeader = listArrival?.header
      ? serialize(listArrival.header)
      : null;
    const { delivererName, delivererContact } = parseDeliveredBy(
      arrivalHeader?.deliveredBy,
    );
    return {
      ...value,
      arrival: arrivalHeader ? { header: arrivalHeader } : null,
      header: {
        ...(value.header ?? {}),
        purchaseOrderId: String(po._id),
        warehouseId: value.header?.warehouseId ?? String(po.header.warehouseId),
        ...(arrivalHeader?.arrivedAt !== undefined && {
          arrivedAt: arrivalHeader.arrivedAt,
        }),
        ...(arrivalHeader?.deliveryReference !== undefined && {
          deliveryReference: arrivalHeader.deliveryReference,
        }),
        ...(delivererName !== undefined && { delivererName }),
        ...(delivererContact !== undefined && { delivererContact }),
        ...(value.postedAt !== undefined && { postedAt: value.postedAt }),
      },
    };
  });
  return {
    items,
    total: result?.count?.[0]?.total ?? 0,
    page,
    limit,
  };
}
export async function receivingQueue(user, query) {
  const kind = query.stage === "AWAITING_POST" ? "GR_PURCHASE" : "INSPECTION";
  return {
    ...(await listDocuments(user, kind, { ...query, status: "DRAFT" })),
    stage: query.stage,
  };
}
export async function receivingHistory(user, id, query) {
  requirePermission(user, "goods_receipt_inspection:read");
  const d = await findPurchase(id, user, null, { readOnly: true });
  const filter = {
    subjectId: d._id,
    subjectType: d.constructor.collection.name,
  };
  const [events, total] = await Promise.all([
    AuditLog.find(filter)
      .sort({ occurredAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .lean(),
    AuditLog.countDocuments(filter),
  ]);
  const actors = await User.find({ _id: { $in: events.map((e) => e.actorId) } })
    .select("_id fullName")
    .lean();
  const items = events.map((e) => ({
    ...dto(e),
    actorName: actors.find((u) => same(u._id, e.actorId))?.fullName ?? null,
  }));
  return {
    items: canSeePrices(user) ? items : redactPrices(items),
    total,
    page: query.page,
    limit: query.limit,
  };
}
export async function receivingOperation(user, id, key) {
  requirePermission(user, "goods_receipt_inspection:read");
  const po = await findPurchase(id, user, null, { kind: "PO", readOnly: true });
  // The same client key may also sit on a non-purchase operation or on a document outside the user's scope.
  const operations = await OperationRecord.find({
    actorId: user._id,
    requestKey: key,
    subjectType: {
      $in: Object.values(purchaseModels).map((Model) => Model.collection.name),
    },
  }).lean();
  for (const operation of operations) {
    let subject;
    try {
      subject = await findPurchase(operation.subjectId, user, null, {
        readOnly: true,
      });
    } catch (error) {
      if (![403, 404].includes(error.statusCode)) throw error;
      continue;
    }
    if (same(await purchaseOrderIdOf(subject), po._id)) {
      return serialize(operation);
    }
  }
  return null;
}

async function purchaseOrderIdOf(document) {
  if (document.constructor === PurchaseOrder) return document._id;
  const { purchaseOrderId, arrivalId } = document.header;
  if (purchaseOrderId) return purchaseOrderId;
  if (arrivalId) {
    const arrival = await GoodsArrival.findById(arrivalId);
    return arrival?.header.purchaseOrderId;
  }
  // Custody documents reach the PO through their source: release → custody receipt → inspection.
  const sourceModels = {
    goods_inspections: GoodsInspection,
    custody_receipts: CustodyReceipt,
  };
  const link = document.sources?.find(
    (ref) => sourceModels[ref.subjectCollection],
  );
  const parent =
    link &&
    (await sourceModels[link.subjectCollection].findById(link.documentId));
  return parent ? purchaseOrderIdOf(parent) : undefined;
}
