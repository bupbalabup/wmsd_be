import {
  PurchaseOrder,
  PurchaseReceipt,
  GoodsArrival,
  GoodsInspection,
  AuditLog,
  ApprovalHistory,
  Warehouse,
  ReplenishmentRequest,
  Uom,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import { dto, serialize } from "../../shared/utils/persistence.js";
import { escapeRegex, calendarDateRange } from "../../shared/utils/domain.js";
import { same } from "../../shared/utils/document-command.js";
import { addFallbackPiecesPerCarton, enrichLineItems } from "../../shared/utils/document-items.js";
import { isCartonLine, loadCartonCodes } from "../../shared/utils/conversions.js";
import { findPurchase } from "../../shared/utils/purchase-core.js";
import { redactPrices } from "../sales-orders/sales-read.service.js";
function findQuantityReceipts(purchaseOrderId, session) {
  return PurchaseReceipt.find({
    "header.purchaseOrderId": purchaseOrderId,
    workflowStatus: { $in: ["POSTED", "DRAFT"] },
  })
    .select(
      "header.purchaseOrderId workflowStatus items.purchaseOrderItemId items.qtyBase",
    )
    .session(session)
    .lean();
}

export async function purchaseOrderQuantities(po, session) {
  return quantitiesFromReceipts(po, await findQuantityReceipts(po._id, session));
}

function quantitiesFromReceipts(po, receipts) {
  return po.items.map((item) => {
    let received = exact("0"),
      draft = exact("0");
    for (const receipt of receipts)
      for (const row of receipt.items)
        if (same(row.purchaseOrderItemId, item._id)) {
          if (receipt.workflowStatus === "POSTED")
            received = received.plus(String(row.qtyBase));
          else draft = draft.plus(String(row.qtyBase));
        }
    const cancelled = exact(item.cancelledRemainderQtyBase ?? "0"),
      outstanding = exact(item.qtyBase).minus(received).minus(cancelled);
    return {
      lineId: String(item._id),
      orderedQtyBase: String(item.qtyBase),
      receivedQtyBase: received.toFixed(),
      cancelledQtyBase: cancelled.toFixed(),
      outstandingQtyBase: outstanding.toFixed(),
      openDraftCommitmentQtyBase: draft.toFixed(),
      acceptanceHeadroomQtyBase: outstanding.minus(draft).toFixed(),
      quantityState: "KNOWN",
    };
  });
}
// Status of a PO that still has something to receive: PARTIAL once any stock was posted.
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
  if (
    !(await ReplenishmentRequest.exists({
      _id: po.replenishmentRequestId,
      workflowStatus: "APPROVED",
    }).session(session))
  )
    return "Đề nghị nhập hàng nguồn không còn ở trạng thái Đã duyệt";
  return null;
}
// PO status follows posted stock only; this flags drafts still being received.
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
const financial = (user) =>
  ["OWNER", "ACCOUNTANT"].includes(currentRole(user)?.code);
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
  const history = await AuditLog.find({
    subjectType: "purchase_orders",
    subjectId: po._id,
  })
    .sort({ occurredAt: -1 })
    .lean();
  const approvals = await ApprovalHistory.find({
    subjectType: "purchase_orders",
    subjectId: po._id,
  }).lean();

  const warehouse = po.header?.warehouseId
    ? await Warehouse.findById(po.header.warehouseId).lean()
    : null;
  const mappedWarehouse = warehouse
    ? { id: String(warehouse._id), code: warehouse.code, name: warehouse.name }
    : null;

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
    const [cartonCodes, areaUoms] = await Promise.all([
      loadCartonCodes(),
      Uom.find({ code: { $in: po.items.map((item) => item.enteredUnit).filter(Boolean) }, areaMm2: { $ne: null } })
        .select("code areaMm2").lean(),
    ]);
    const areaByCode = new Map(areaUoms.map((unit) => [unit.code, String(unit.areaMm2)]));
    draftEdit = {
      lines: (po.items || []).map((item) => ({
        id: String(item._id),
        rrLineId: item.requestItemId
          ? String(item.requestItemId)
          : item.sources?.[0]?.itemId
            ? String(item.sources[0].itemId)
            : String(item._id),
        approvalId,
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
    ...(financial(user) && {
      history: history.map(dto),
      approvals: approvals.map(dto),
    }),
  };
  await enrichLineItems(result.items);
  await addFallbackPiecesPerCarton(result.items, po.header?.warehouseId);
  return financial(user) ? result : redactPrices(result);
}
function purchaseOrderScope(user, warehouseId) {
  if (warehouseId) {
    if (!financial(user)) requireWarehouseAccess(user, warehouseId);
    return { "header.warehouseId": warehouseId };
  }
  return financial(user)
    ? {}
    : { "header.warehouseId": { $in: user.warehouseIds || [] } };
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

export async function listPurchaseOrders(user, query) {
  requirePermission(user, "purchase_order:read");
  const filter = purchaseOrderScope(user, query.warehouseId);
  if (query.supplierId) filter["header.supplierId"] = query.supplierId;
  if (query.status) filter.workflowStatus = query.status;
  if (query.search)
    filter.documentNo = new RegExp(escapeRegex(query.search), "i");
  const date = calendarDateRange(query.createdFrom, query.createdTo);
  if (date) filter.createdAt = date;
  const { page, limit, outstanding } = query;
  if (outstanding === "UNKNOWN") return { items: [], total: 0, page, limit };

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
  const pageRows = filterByOutstanding ? rows.slice(offset, offset + limit) : rows;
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
  const pageItems = pageRows.map(({ order, quantities }) => {
    const value = {
      ...dto(order),
      warehouse: warehouseMap.get(String(order.header?.warehouseId)) || null,
      quantities,
    };
    return financial(user) ? value : redactPrices(value);
  });
  await enrichLineItems(pageItems.flatMap((row) => row.items || []));
  for (const warehouseId of warehouseIds) {
    await addFallbackPiecesPerCarton(
      pageItems.filter((row) => String(row.warehouse?.id) === warehouseId).flatMap((row) => row.items || []),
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
