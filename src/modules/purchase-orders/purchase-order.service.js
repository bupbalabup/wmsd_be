import {
  PurchaseOrder,
  PurchaseReceipt,
  GoodsArrival,
  GoodsInspection,
  AuditLog,
  ApprovalHistory,
  Warehouse,
  ReplenishmentRequest,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  canAccessWarehouse,
  hasPermission,
  isOwner,
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import { dto, serialize } from "../../shared/utils/persistence.js";
import { escapeRegex, calendarDateRange } from "../../shared/utils/domain.js";
import { findProductIdsBySkuOrName, skuOrNamePattern } from "../../shared/utils/product-search.js";
import { same } from "../../shared/utils/document-command.js";
import {
  addFallbackPiecesPerCarton,
  enrichLineItems,
} from "../../shared/utils/document-items.js";
import {
  isCartonLine,
  loadCartonCodes,
} from "../../shared/utils/conversions.js";
import {
  countUnitOf,
  countsInCartons,
  orderSideBase,
  orderSideCount,
  receivedCount,
  receivedParts,
} from "../../shared/utils/po-line-count.js";
import { findPurchase } from "../../shared/utils/purchase-core.js";
import {
  canSeePrices,
  PO_DIRECT_PERMISSION,
} from "../../shared/utils/purchase-permissions.js";
import { getProductOptionsByIds } from "../../shared/utils/product-options.js";
import { redactPrices } from "../../shared/utils/redact-prices.js";
import { AREA_UNITS } from "../../shared/utils/units.js";

const linksToRr = (link) => link.subjectCollection === "replenishment_requests";

export function rrItemIdOf(item) {
  const source = item.sources?.find((link) => linksToRr(link) && link.itemId);
  return item.requestItemId ?? source?.itemId;
}

export function isRrPo(po) {
  return Boolean(
    po.replenishmentRequestId ||
    po.sources?.some(linksToRr) ||
    po.items?.some(
      (item) => item.requestItemId || item.sources?.some(linksToRr),
    ),
  );
}

// Trả về mã quyền cần kiểm tra khi quản lý đơn: PO từ RR dùng purchase_order:update, PO trực tiếp dùng quyền riêng.
export const poPermission = (po) =>
  isRrPo(po) ? "purchase_order:update" : PO_DIRECT_PERMISSION;

const sourceModeOf = (po) => (isRrPo(po) ? "RR" : "DIRECT");
const canManagePo = (user, po) =>
  hasPermission(user, poPermission(po)) &&
  canAccessWarehouse(user, po.header?.warehouseId);

function findQuantityReceipts(purchaseOrderId, session) {
  return PurchaseReceipt.find({
    "header.purchaseOrderId": purchaseOrderId,
    workflowStatus: { $in: ["POSTED", "DRAFT"] },
  })
    .select(
      "header.purchaseOrderId workflowStatus items.purchaseOrderItemId items.qtyBase items.packagingSnapshot",
    )
    .session(session)
    .lean();
}

export async function purchaseOrderQuantities(po, session) {
  // Sequential: one transaction session runs one operation at a time.
  const receipts = await findQuantityReceipts(po._id, session);
  return quantitiesFromReceipts(po, receipts, await loadCartonCodes(session));
}

// The *QtyBase amounts are in the line's counting unit (quantityUnit): cartons for a line ordered in
// cartons, else base units (user decision 10/12/2026, see shared/utils/po-line-count.js).
function quantitiesFromReceipts(po, receipts, cartonCodes) {
  return po.items.map((item) => {
    const posted = [],
      drafts = [];
    for (const receipt of receipts)
      for (const row of receipt.items)
        if (same(row.purchaseOrderItemId, item._id))
          (receipt.workflowStatus === "POSTED" ? posted : drafts).push(row);
    const received = receivedCount(item, posted, cartonCodes),
      draft = receivedCount(item, drafts, cartonCodes),
      ordered = orderSideCount(item, item.qtyBase, cartonCodes),
      cancelled = orderSideCount(
        item,
        item.cancelledRemainderQtyBase,
        cartonCodes,
      ),
      outstanding = ordered.minus(received).minus(cancelled);
    const receivedDisplay = receivedParts(item, posted, cartonCodes);
    const draftDisplay = receivedParts(item, drafts, cartonCodes);
    return {
      lineId: String(item._id),
      quantityUnit: countUnitOf(item, cartonCodes) ?? null,
      countsCartons: countsInCartons(item, cartonCodes),
      orderedQtyBase: ordered.toFixed(),
      receivedQtyBase: received.toFixed(),
      cancelledQtyBase: cancelled.toFixed(),
      outstandingQtyBase: outstanding.toFixed(),
      openDraftCommitmentQtyBase: draft.toFixed(),
      ...(receivedDisplay && { receivedDisplay }),
      ...(draftDisplay && { draftDisplay }),
      acceptanceHeadroomQtyBase: outstanding.minus(draft).toFixed(),
      quantityState: "KNOWN",
    };
  });
}
export async function incomingByProduct(productIds, warehouseIds, session) {
  if (!productIds.length || !warehouseIds.length) return new Map();
  const orders = await PurchaseOrder.find({
    workflowStatus: { $in: ["OPEN", "PARTIAL"] },
    "header.warehouseId": { $in: warehouseIds },
    "items.productId": { $in: productIds },
  })
    .select(
      "documentNo header.expectedOn items._id items.productId items.qtyBase items.cancelledRemainderQtyBase " +
        "items.enteredUnit items.baseUnitSnapshot items.baseUnitsPerUnit items.packagingSnapshot",
    )
    .session(session)
    .lean();
  if (!orders.length) return new Map();
  const receipts = await PurchaseReceipt.find({
    "header.purchaseOrderId": { $in: orders.map((po) => po._id) },
    workflowStatus: "POSTED",
  })
    .select(
      "header.purchaseOrderId workflowStatus items.purchaseOrderItemId items.qtyBase items.packagingSnapshot",
    )
    .session(session)
    .lean();

  const cartonCodes = await loadCartonCodes(session);
  const receiptsByOrder = Map.groupBy(receipts, (receipt) =>
    String(receipt.header.purchaseOrderId),
  );
  const requested = new Set(productIds.map(String));
  const result = new Map();
  for (const po of orders) {
    const quantities = quantitiesFromReceipts(
      po,
      receiptsByOrder.get(String(po._id)) ?? [],
      cartonCodes,
    );
    for (const [index, item] of po.items.entries()) {
      const productId = String(item.productId);
      const quantity = orderSideBase(
        item,
        quantities[index].outstandingQtyBase,
        cartonCodes,
      );
      if (!requested.has(productId) || !quantity.gt(0)) continue;
      const byOrder = result.get(productId) ?? new Map();
      const id = String(po._id);
      const prior = byOrder.get(id);
      byOrder.set(id, {
        id,
        documentNo: po.documentNo,
        expectedOn: po.header.expectedOn ?? null,
        quantityBase: quantity.plus(prior?.quantityBase ?? 0).toFixed(),
      });
      result.set(productId, byOrder);
    }
  }
  return result;
}

// Suy ra trạng thái nhận cho PO vẫn còn hàng chờ nhận: PARTIAL khi đã có lượng ghi sổ, ngược lại là OPEN.
export const receivingStatus = (quantities) =>
  quantities.some((row) => exact(row.receivedQtyBase).gt(0))
    ? "PARTIAL"
    : "OPEN";
// A CLOSED PO has nothing outstanding until one of its receipts is reversed (user decision 23/11/2026).
export const reopenable = (po, quantities) =>
  po.workflowStatus === "CLOSED" &&
  quantities.some((row) => exact(row.outstandingQtyBase).gt(0));
// A PO is cancellable while nothing physical or financial refers to it yet.
// Every receiving document starts from a GoodsArrival or a PurchaseReceipt.
export async function cancelBlocker(po, session) {
  if (!["DRAFT", "OPEN"].includes(po.workflowStatus))
    return "Chỉ hủy PO nháp hoặc PO đã phát hành chưa nhận hàng";
  if (
    po.items.some((item) => exact(item.cancelledRemainderQtyBase ?? "0").gt(0))
  )
    return "PO đã chốt thiếu một phần";
  const linked = {
    $or: [
      { "header.purchaseOrderId": po._id },
      { "sources.documentId": po._id },
    ],
  };
  if (
    (await GoodsArrival.exists(linked).session(session)) ||
    (await PurchaseReceipt.exists({ "header.purchaseOrderId": po._id }).session(
      session,
    ))
  )
    return "PO đã có chứng từ nhận hàng liên kết";
  return null;
}
// QD-07: an issued PO goes back to draft only while no live receiving document refers to it.
export async function returnToDraftBlocker(po, session) {
  if (po.workflowStatus !== "OPEN")
    return "Chỉ đưa PO đã phát hành, chưa nhận hàng về nháp";
  if (
    po.items.some((item) => exact(item.cancelledRemainderQtyBase ?? "0").gt(0))
  )
    return "PO đã chốt thiếu một phần";
  const live = { $ne: "CANCELLED" };
  if (
    (await GoodsArrival.exists({
      $or: [
        { "header.purchaseOrderId": po._id },
        { "sources.documentId": po._id },
      ],
      workflowStatus: live,
    }).session(session)) ||
    (await PurchaseReceipt.exists({
      "header.purchaseOrderId": po._id,
      workflowStatus: live,
    }).session(session))
  )
    return "PO còn chứng từ nhận hàng chưa hủy";
  // A draft PO of a closed request could be neither edited nor issued again.
  if (isRrPo(po)) {
    const activeRequest =
      po.replenishmentRequestId &&
      (await ReplenishmentRequest.exists({
        _id: po.replenishmentRequestId,
        workflowStatus: "APPROVED",
      }).session(session));
    if (!activeRequest)
      return "Đề nghị nhập hàng nguồn không còn ở trạng thái Đã duyệt";
  }
  return null;
}
// Trả về Set các purchaseOrderId đang có phiếu kiểm nhận nháp hoặc phiếu nhập mua nháp (trạng thái PO chỉ theo tồn đã ghi sổ).
export async function openReceivingWorkIds(orders) {
  const poIds = orders
    .filter((o) => ["OPEN", "PARTIAL"].includes(o.workflowStatus))
    .map((o) => String(o._id ?? o.id));
  if (!poIds.length) return new Set();
  const [receipts, arrivals] = await Promise.all([
    PurchaseReceipt.find({
      "header.purchaseOrderId": { $in: poIds },
      workflowStatus: "DRAFT",
    })
      .select("header.purchaseOrderId")
      .lean(),
    GoodsArrival.find({ "header.purchaseOrderId": { $in: poIds } })
      .select("header.purchaseOrderId")
      .lean(),
  ]);
  const owner = new Map(
    arrivals.map((a) => [String(a._id), String(a.header.purchaseOrderId)]),
  );
  const drafts = owner.size
    ? await GoodsInspection.find({
        "header.arrivalId": { $in: [...owner.keys()] },
        workflowStatus: "DRAFT",
      })
        .select("header.arrivalId")
        .lean()
    : [];
  return new Set([
    ...receipts.map((r) => String(r.header.purchaseOrderId)),
    ...drafts.map((d) => owner.get(String(d.header.arrivalId))),
  ]);
}
// A draft inspection holds counted goods but no PO quantity until it is confirmed.
export async function hasDraftInspection(po, session) {
  const arrivalIds = await GoodsArrival.find({
    "header.purchaseOrderId": po._id,
  })
    .session(session)
    .distinct("_id");
  return (
    arrivalIds.length > 0 &&
    !!(await GoodsInspection.exists({
      "header.arrivalId": { $in: arrivalIds },
      workflowStatus: "DRAFT",
    }).session(session))
  );
}
export async function getPurchaseOrder(user, id) {
  requirePermission(user, "purchase_order:read");
  const po = await findPurchase(id, user, null, { kind: "PO", readOnly: true });
  const quantities = await purchaseOrderQuantities(po);
  const arrivals = await GoodsArrival.find({
    "header.purchaseOrderId": po._id,
  }).lean();
  const receipts = await PurchaseReceipt.find({
    "header.purchaseOrderId": po._id,
  }).lean();
  const showPrices = canSeePrices(user);
  const [history, approvals] = showPrices
    ? await Promise.all([
        AuditLog.find({ subjectType: "purchase_orders", subjectId: po._id })
          .sort({ occurredAt: -1 })
          .lean(),
        ApprovalHistory.find({
          subjectType: "purchase_orders",
          subjectId: po._id,
        }).lean(),
      ])
    : [];

  const warehouse = po.header?.warehouseId
    ? await Warehouse.findById(po.header.warehouseId).lean()
    : null;
  const mappedWarehouse = warehouse
    ? { id: String(warehouse._id), code: warehouse.code, name: warehouse.name }
    : null;

  const sourceMode = sourceModeOf(po);
  let draftEdit = null;
  if (po.workflowStatus === "DRAFT") {
    let approvalId = null;
    if (po.replenishmentRequestId) {
      const rr = await ReplenishmentRequest.findById(
        po.replenishmentRequestId,
      ).lean();
      if (rr?.header?.latestDecisionId) {
        approvalId = String(rr.header.latestDecisionId);
      } else {
        const appr = await ApprovalHistory.findOne({
          subjectType: "replenishment_requests",
          subjectId: po.replenishmentRequestId,
          decision: "APPROVE",
        }).lean();
        if (appr) approvalId = String(appr._id);
      }
    }
    const [cartonCodes, products] = await Promise.all([
      loadCartonCodes(),
      sourceMode === "DIRECT"
        ? getProductOptionsByIds(
            po.items.map((item) => item.productId),
            {
              includePriceUnits: true,
              includeInactiveProducts: true,
            },
          )
        : null,
    ]);
    const areaByCode = new Map(
      AREA_UNITS.map((unit) => [unit.code, unit.areaMm2]),
    );
    draftEdit = {
      sourceMode,
      ...(products && { products }),
      lines: (po.items || []).map((item) => ({
        id: String(item._id),
        ...(sourceMode === "RR"
          ? { rrLineId: String(rrItemIdOf(item) ?? item._id), approvalId }
          : { productId: String(item.productId) }),
        enteredQty: String(item.enteredQty ?? item.qtyBase ?? "0"),
        enteredUomCode: item.enteredUnit || item.baseUnitSnapshot || null,
        baseUnitsPerUnit: item.baseUnitsPerUnit?.toString(),
        baseUnitSnapshot: item.baseUnitSnapshot,
        enteredUomIsCarton: isCartonLine(item, cartonCodes),
        enteredUomAreaMm2: areaByCode.get(item.enteredUnit) ?? null,
        priceUnit: item.priceUnit,
        // Stripped by redactPrices for roles without financial scope.
        unitPurchasePrice:
          item.unitPurchasePrice != null
            ? String(item.unitPurchasePrice)
            : null,
        note: item.note ?? null,
      })),
    };
  }

  const cancellable =
    ["DRAFT", "OPEN"].includes(po.workflowStatus) && !(await cancelBlocker(po));
  const returnableToDraft = !(await returnToDraftBlocker(po));
  const result = {
    ...dto(po),
    sourceMode,
    canManage: canManagePo(user, po),
    warehouse: mappedWarehouse,
    draftEdit,
    cancellable,
    returnableToDraft,
    reopenable: reopenable(po, quantities),
    hasOpenReceivingWork: (await openReceivingWorkIds([po])).has(
      String(po._id),
    ),
    hasDraftInspection: await hasDraftInspection(po, null),
    quantities,
    arrivals: arrivals.map(dto),
    receipts: receipts.map(dto),
    ...(showPrices && {
      history: history.map(dto),
      approvals: approvals.map(dto),
    }),
  };
  await enrichLineItems(result.items);
  await addFallbackPiecesPerCarton(result.items, po.header?.warehouseId);
  return showPrices ? result : redactPrices(result);
}
function purchaseOrderScope(user, warehouseId) {
  const allWarehouses =
    isOwner(user) || currentRole(user)?.code === "ACCOUNTANT";
  if (warehouseId) {
    if (!allWarehouses) requireWarehouseAccess(user, warehouseId);
    return { "header.warehouseId": warehouseId };
  }
  return allWarehouses
    ? {}
    : { "header.warehouseId": { $in: user.warehouseIds || [] } };
}

export async function listDirectPurchaseOrderWarehouses(user) {
  requirePermission(user, PO_DIRECT_PERMISSION);
  const scope = isOwner(user) ? {} : { _id: { $in: user.warehouseIds || [] } };
  const warehouses = await Warehouse.find({ ...scope, isActive: true })
    .select("_id code name")
    .sort({ code: 1 })
    .lean();
  return { warehouses: warehouses.map(dto) };
}

export async function listPurchaseOrderSupplierOptions(user, { warehouseId }) {
  requirePermission(user, "purchase_order:read");
  const orders = await PurchaseOrder.find(purchaseOrderScope(user, warehouseId))
    .select(
      "header.supplierId header.supplierSnapshot.code header.supplierSnapshot.name",
    )
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  const suppliers = new Map();
  for (const { header } of orders) {
    const { supplierId, supplierSnapshot } = header ?? {};
    if (!supplierId || !supplierSnapshot?.code || !supplierSnapshot?.name)
      continue;
    const id = String(supplierId);
    if (!suppliers.has(id))
      suppliers.set(id, {
        id,
        code: supplierSnapshot.code,
        name: supplierSnapshot.name,
      });
  }
  return [...suppliers.values()].sort(
    (a, b) => a.name.localeCompare(b.name, "vi") || a.id.localeCompare(b.id),
  );
}

async function purchaseOrderSearch(text) {
  const number = new RegExp(escapeRegex(text), "i");
  const [productIds, requestIds] = await Promise.all([
    findProductIdsBySkuOrName(text),
    ReplenishmentRequest.find({ documentNo: number }).distinct("_id"),
  ]);
  const matches = [
    { documentNo: number },
    { "items.productId": { $in: productIds } },
    { "items.productNameSnapshot": skuOrNamePattern(text) },
  ];
  if (requestIds.length) {
    // Cancellation clears the active link, but the order and its lines retain their sources.
    const requestSource = { $elemMatch: {
      subjectCollection: "replenishment_requests",
      documentId: { $in: requestIds },
    } };
    matches.push(
      { replenishmentRequestId: { $in: requestIds } },
      { sources: requestSource },
      { "items.sources": requestSource },
    );
  }
  return matches;
}

export async function listPurchaseOrders(user, query) {
  requirePermission(user, "purchase_order:read");
  const filter = purchaseOrderScope(user, query.warehouseId);
  if (query.supplierId) filter["header.supplierId"] = query.supplierId;
  // "COMPLETED,CLOSED" is the list tab "Hoàn thành" (PLAN_chuan_hoa_trang_thai_2026-12-08.md S2).
  if (query.status)
    filter.workflowStatus = {
      $in: query.status
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
  const date = calendarDateRange(query.createdFrom, query.createdTo);
  if (date) filter.createdAt = date;
  const expected = calendarDateRange(query.expectedFrom, query.expectedTo);
  if (expected) filter["header.expectedOn"] = expected;
  const { page, limit, outstanding } = query;
  if (outstanding === "UNKNOWN") return { items: [], total: 0, page, limit };
  if (query.search) filter.$and = [...(filter.$and ?? []), { $or: await purchaseOrderSearch(query.search) }];
  if (query.skuOrName) {
    const productIds = await findProductIdsBySkuOrName(query.skuOrName);
    if (!productIds.length) return { items: [], total: 0, page, limit };
    filter["items.productId"] = { $in: productIds };
  }

  const offset = (page - 1) * limit;
  const filterByOutstanding = outstanding === "YES" || outstanding === "NO";
  const orderQuery = PurchaseOrder.find(filter).sort({
    createdAt: -1,
    _id: -1,
  });
  const [orders, matchingCount] = filterByOutstanding
    ? [await orderQuery, null]
    : await Promise.all([
        orderQuery.skip(offset).limit(limit),
        PurchaseOrder.countDocuments(filter),
      ]);

  const receiptsByOrder = new Map();
  const cartonCodes = orders.length ? await loadCartonCodes() : new Set();
  if (orders.length) {
    const receipts = await findQuantityReceipts({
      $in: orders.map((order) => order._id),
    });
    for (const receipt of receipts) {
      const orderId = String(receipt.header.purchaseOrderId);
      if (!receiptsByOrder.has(orderId)) receiptsByOrder.set(orderId, []);
      receiptsByOrder.get(orderId).push(receipt);
    }
  }

  let rows = orders.map((order) => ({
    order,
    quantities: quantitiesFromReceipts(
      order,
      receiptsByOrder.get(String(order._id)) ?? [],
      cartonCodes,
    ),
  }));
  if (filterByOutstanding) {
    rows = rows.filter(
      ({ quantities }) =>
        quantities.some((row) => exact(row.outstandingQtyBase).gt(0)) ===
        (outstanding === "YES"),
    );
  }
  const total = matchingCount ?? rows.length;
  const pageRows = filterByOutstanding
    ? rows.slice(offset, offset + limit)
    : rows;
  const warehouseIds = [
    ...new Set(
      pageRows
        .map(({ order }) => order.header?.warehouseId)
        .filter(Boolean)
        .map(String),
    ),
  ];
  const warehouses = await Warehouse.find({
    _id: { $in: warehouseIds },
  }).lean();
  const warehouseMap = new Map(
    warehouses.map((w) => [
      String(w._id),
      { id: String(w._id), code: w.code, name: w.name },
    ]),
  );
  const showPrices = canSeePrices(user);
  const pageItems = pageRows.map(({ order, quantities }) => {
    const value = {
      ...dto(order),
      sourceMode: sourceModeOf(order),
      canManage: canManagePo(user, order),
      warehouse: warehouseMap.get(String(order.header?.warehouseId)) || null,
      quantities,
    };
    return showPrices ? value : redactPrices(value);
  });
  await enrichLineItems(pageItems.flatMap((row) => row.items || []));
  for (const warehouseId of warehouseIds) {
    await addFallbackPiecesPerCarton(
      pageItems
        .filter((row) => String(row.warehouse?.id) === warehouseId)
        .flatMap((row) => row.items || []),
      warehouseId,
    );
  }
  const working = await openReceivingWorkIds(pageItems);
  return {
    items: pageItems.map((row) => ({
      ...row,
      hasOpenReceivingWork: working.has(String(row.id)),
    })),
    total,
    page,
    limit,
  };
}
