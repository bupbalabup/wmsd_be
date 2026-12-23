import {
  ReplenishmentRequest,
  PurchaseOrder,
  PurchaseReceipt,
  ApprovalHistory,
  AuditLog,
  Warehouse,
  User,
  Product,
  ProductBatch,
  CustomerRequest,
  Stocktake,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { hasPermission, requirePermission } from "../../shared/utils/access.js";
import { dto, serialize } from "../../shared/utils/persistence.js";
import { notFoundError } from "../../shared/utils/ApiError.js";
import { escapeRegex } from "../../shared/utils/domain.js";
import { findProductIdsBySkuOrName } from "../../shared/utils/product-search.js";
import {
  isCartonLine,
  loadCartonCodes,
} from "../../shared/utils/conversions.js";
import {
  countsInCartons,
  orderSideBase,
  receivedCount,
} from "../../shared/utils/po-line-count.js";
import {
  EDITABLE_STATUSES,
  UPDATE_PERMISSION,
  replenishmentScope,
  sameId,
} from "./replenishment.access.js";
import { readRequest } from "./replenishment.commands.js";
import { creationDateRange } from "./replenishment.validation.js";
import {
  addFallbackPiecesPerCarton,
  enrichLineItems,
} from "../../shared/utils/document-items.js";
import { customerRequestScopeFilter } from "../customer-requests/customer-request.access.js";
import { AREA_UNITS } from "../../shared/utils/units.js";

function rrLineIdOf(item) {
  return (
    item.requestItemId ??
    item.sources?.find(
      (link) => link.subjectCollection === "replenishment_requests",
    )?.itemId ??
    null
  );
}

function remainingApprovedLines(rr) {
  if (rr.workflowStatus !== "APPROVED") return [];
  const orderedByLine = new Map();
  for (const po of rr.purchaseOrders || []) {
    for (const row of po.items || []) {
      const lineId = rrLineIdOf(row);
      if (!lineId) continue;
      const key = String(lineId);
      orderedByLine.set(
        key,
        (orderedByLine.get(key) ?? exact("0")).plus(String(row.qtyBase ?? "0")),
      );
    }
  }
  return (rr.items || []).filter((item) => {
    const approved = exact(String(item.approvedQtyBase ?? "0"));
    if (approved.lte(0)) return false;
    const ordered = orderedByLine.get(String(item._id)) ?? exact("0");
    return approved.gt(ordered);
  });
}

// Chuyển dòng RR sang DTO, rút gọn danh sách PO liên kết (bỏ mảng items cho nhẹ payload danh sách) và đính kèm remainingLines.
function stripPoItems(row, remainingLines = remainingApprovedLines(row)) {
  const purchaseOrders = (row.purchaseOrders || []).map((po) => ({
    _id: po._id,
    documentNo: po.documentNo,
    workflowStatus: po.workflowStatus,
  }));
  return { ...dto({ ...row, purchaseOrders }), remainingLines };
}

// Live POs are joined through the replenishmentRequestId index (cancelled POs no
// longer hold it). Without a PO filter the join runs only for the rows of the page.
// Submission snapshots are detail-only and never leave the database for the list.
async function pageWithPurchaseOrders(
  filter,
  { page = 1, limit = 10 },
  hasPo,
  hasRemainingForPo,
) {
  const lookup = {
    $lookup: {
      from: PurchaseOrder.collection.name,
      localField: "_id",
      foreignField: "replenishmentRequestId",
      pipeline: [
        // Match the partial index predicate for both current IDs and historical ObjectIds.
        {
          $match: {
            replenishmentRequestId: { $type: ["objectId", "string"] },
            workflowStatus: { $ne: "CANCELLED" },
          },
        },
        {
          $project: {
            documentNo: 1,
            workflowStatus: 1,
            "items.requestItemId": 1,
            "items.sources": 1,
            "items.qtyBase": 1,
          },
        },
      ],
      as: "purchaseOrders",
    },
  };
  const baseMatch = {
    $match: ReplenishmentRequest.find().cast(ReplenishmentRequest, filter),
  };
  if (hasRemainingForPo !== undefined) {
    const rows = await ReplenishmentRequest.aggregate([
      baseMatch,
      { $sort: { createdAt: -1, _id: -1 } },
      lookup,
      ...(hasPo === undefined
        ? []
        : [{ $match: { "purchaseOrders.0": { $exists: hasPo } } }]),
      { $project: { submissions: 0, "header.customerRequestId": 0 } },
    ]);
    const matched = rows
      .map((row) => ({ row, remainingLines: remainingApprovedLines(row) }))
      .filter(
        ({ remainingLines }) => remainingLines.length > 0 === hasRemainingForPo,
      );
    const pagedRows = matched.slice((page - 1) * limit, page * limit);
    return {
      items: pagedRows.map(({ row, remainingLines }) =>
        stripPoItems(row, remainingLines),
      ),
      total: matched.length,
      page,
      limit,
    };
  }
  const filtered = hasPo === undefined;
  const [result] = await ReplenishmentRequest.aggregate([
    // aggregate() does not cast like find(); reuse the model's query casting.
    baseMatch,
    { $sort: { createdAt: -1, _id: -1 } },
    ...(filtered
      ? []
      : [lookup, { $match: { "purchaseOrders.0": { $exists: hasPo } } }]),
    {
      $facet: {
        items: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          ...(filtered ? [lookup] : []),
          { $project: { submissions: 0, "header.customerRequestId": 0 } },
        ],
        total: [{ $count: "count" }],
      },
    },
  ]);
  return {
    items: result.items.map((row) => stripPoItems(row)),
    total: result.total[0]?.count ?? 0,
    page,
    limit,
  };
}

export async function listReplenishments(user, query) {
  requirePermission(user, "replenishment_request:read");
  const filter = replenishmentScope(user);
  const and = [];
  if (query.warehouseId) and.push({ "header.warehouseId": query.warehouseId });
  if (query.createdBy) and.push({ createdBy: query.createdBy });
  if (query.status) filter.workflowStatus = query.status;
  if (query.search) {
    const productIds = await findProductIdsBySkuOrName(query.search);
    const searchClauses = [
      { documentNo: new RegExp(escapeRegex(query.search), "i") },
    ];
    if (productIds.length) {
      searchClauses.push({ "items.productId": { $in: productIds } });
    }
    and.push({ $or: searchClauses });
  }
  const dateRange = creationDateRange(query);
  if (dateRange) filter.createdAt = dateRange;
  const hasPo = query.hasPurchaseOrder ?? query.poCreated;
  const hasRemainingForPo = query.hasRemainingForPo;
  if (query.approvalDecision) {
    // A closed request was approved first, so it keeps matching APPROVE.
    const status = {
      APPROVE: { $in: ["APPROVED", "CLOSED"] },
      REJECT: "REJECTED",
      REVISE: "DRAFT",
    }[query.approvalDecision];
    and.push({
      ...(status && { workflowStatus: status }),
      // A draft carries a decision only after "request changes".
      ...((query.approvalDecision === "REVISE" || !status) && {
        "header.latestDecisionId": { $exists: !!status },
      }),
    });
  }
  if (and.length) filter.$and = and;
  if (query.skuOrName) {
    const productIds = await findProductIdsBySkuOrName(query.skuOrName);
    if (!productIds.length)
      return {
        items: [],
        total: 0,
        page: query.page ?? 1,
        limit: query.limit ?? 10,
      };
    filter["items.productId"] = { $in: productIds };
  }
  const paged = await pageWithPurchaseOrders(
    filter,
    query,
    hasPo,
    hasRemainingForPo,
  );
  const warehouseIds = [
    ...new Set(
      paged.items.map((row) => row.header?.warehouseId).filter(Boolean),
    ),
  ];
  const userIds = [
    ...new Set(
      paged.items
        .flatMap((row) => [row.createdBy, row.cancelledBy, row.closedBy])
        .filter(Boolean),
    ),
  ];
  const productIds = [
    ...new Set(
      paged.items
        .flatMap((row) => (row.items || []).map((it) => it.productId))
        .filter(Boolean),
    ),
  ];
  const [warehouses, users, products] = await Promise.all([
    warehouseIds.length
      ? Warehouse.find({ _id: { $in: warehouseIds } })
          .select("_id code name")
          .lean()
      : [],
    userIds.length
      ? User.find({ _id: { $in: userIds } })
          .select("_id fullName")
          .lean()
      : [],
    productIds.length
      ? Product.find({ _id: { $in: productIds } })
          .select("_id sku name isActive imageUrls")
          .lean()
      : [],
  ]);
  const warehouseMap = new Map(warehouses.map((w) => [String(w._id), w]));
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  paged.items = paged.items.map(({ remainingLines, ...item }) => {
    const w = warehouseMap.get(String(item.header?.warehouseId));
    const u = userMap.get(String(item.createdBy));
    const cancelledByUser = item.cancelledBy
      ? userMap.get(String(item.cancelledBy))
      : undefined;
    const closedByUser = item.closedBy
      ? userMap.get(String(item.closedBy))
      : undefined;
    const blockedRemainingLines = [];
    for (const line of remainingLines) {
      const product = productMap.get(String(line.productId));
      if (product?.isActive === true) continue;
      blockedRemainingLines.push({
        lineId: String(line._id),
        productSku: product?.sku || line.productSkuSnapshot || null,
        productName: product?.name || line.productNameSnapshot || null,
        reason: product ? "INACTIVE_PRODUCT" : "MISSING_PRODUCT",
      });
    }
    const items = (item.items || []).map((line) => {
      const prod = productMap.get(String(line.productId));
      return {
        ...line,
        productSkuSnapshot: prod?.sku || line.productSkuSnapshot,
        productNameSnapshot: line.productNameSnapshot || prod?.name,
        productIsActive: prod?.isActive,
        productImageUrl: prod?.imageUrls?.[0] || null,
      };
    });
    return {
      ...item,
      items,
      hasRemainingForPo: remainingLines.length > 0,
      hasOrderableRemainingForPo:
        remainingLines.length > blockedRemainingLines.length,
      blockedRemainingLines,
      ...(w && {
        warehouse: { id: String(w._id), code: w.code, name: w.name },
      }),
      ...(u && { createdByUser: { id: String(u._id), fullName: u.fullName } }),
      ...(cancelledByUser && {
        cancelledByUser: {
          id: String(item.cancelledBy),
          fullName: cancelledByUser.fullName,
        },
      }),
      ...(closedByUser && {
        closedByUser: {
          id: String(item.closedBy),
          fullName: closedByUser.fullName,
        },
      }),
    };
  });
  for (const warehouseId of warehouseIds.map(String)) {
    await addFallbackPiecesPerCarton(
      paged.items
        .filter((row) => String(row.header?.warehouseId) === warehouseId)
        .flatMap((row) => row.items),
      warehouseId,
    );
  }
  return paged;
}
export async function getReplenishment(user, id) {
  requirePermission(user, "replenishment_request:read");
  const document = await readRequest(id, user);
  const [approvals, approvalEditLogs] = await Promise.all([
    ApprovalHistory.find({
      subjectType: "replenishment_requests",
      subjectId: document._id,
    })
      .sort({ recordedAt: -1 })
      .lean(),
    AuditLog.find({
      subjectId: document._id,
      action: "UPDATE_REPLENISHMENT",
      changes: { $elemMatch: { field: "workflowStatus", before: "APPROVED" } },
    })
      .select(
        "occurredAt actorId actorSnapshot.username versionBefore versionAfter",
      )
      .sort({ occurredAt: -1 })
      .lean(),
  ]);
  // Cancelled POs no longer hold replenishmentRequestId; keep them visible as history.
  const rrSource = {
    subjectCollection: "replenishment_requests",
    documentId: document._id,
  };
  const purchaseOrders = await PurchaseOrder.find({
    $or: [
      { replenishmentRequestId: document._id },
      {
        replenishmentRequestId: null,
        $or: [
          { sources: { $elemMatch: rrSource } },
          { "items.sources": { $elemMatch: rrSource } },
          {
            "items.requestItemId": {
              $in: document.items.map((item) => item._id),
            },
          },
        ],
      },
    ],
  })
    .select(
      "_id documentNo workflowStatus replenishmentRequestId items._id items.requestItemId items.sources items.qtyBase items.enteredQty items.enteredUnit items.baseUnitSnapshot items.baseUnitsPerUnit items.packagingSnapshot",
    )
    .lean();

  const hasBlockingPurchaseOrder = purchaseOrders.some((po) =>
    sameId(po.replenishmentRequestId, document._id),
  );
  const canEdit =
    hasPermission(user, UPDATE_PERMISSION) &&
    EDITABLE_STATUSES.includes(document.workflowStatus) &&
    !hasBlockingPurchaseOrder;

  const activePurchaseOrders = purchaseOrders.filter(
    (po) => po.workflowStatus !== "CANCELLED",
  );
  const activePoIds = activePurchaseOrders.map((po) => po._id);
  const postedReceipts = activePoIds.length
    ? await PurchaseReceipt.find({
        "header.purchaseOrderId": { $in: activePoIds },
        workflowStatus: "POSTED",
      })
        .select(
          "header.purchaseOrderId items.purchaseOrderItemId items.qtyBase items.packagingSnapshot",
        )
        .lean()
    : [];
  const receivedByPoLine = new Map();
  for (const receipt of postedReceipts) {
    const poKey = String(receipt.header?.purchaseOrderId ?? "");
    for (const row of receipt.items || []) {
      if (!row.purchaseOrderItemId) continue;
      const key = `${poKey}:${String(row.purchaseOrderItemId)}`;
      receivedByPoLine.set(key, [...(receivedByPoLine.get(key) ?? []), row]);
    }
  }
  const cartonCodes = await loadCartonCodes();
  const poAccess = hasPermission(user, "purchase_order:read")
    ? "READABLE"
    : "UNAVAILABLE";
  const purchaseLineLinks = [];
  for (const po of activePurchaseOrders) {
    const poId = String(po._id);
    for (const row of po.items || []) {
      const rrLineId = rrLineIdOf(row);
      if (!rrLineId) continue;
      const poLineId = String(row._id);
      // A carton PO line is counted in cartons (user decision 10/12/2026): received cartons (each lot by its own
      // carton size) are expressed at the PO factor, the same scale as linkedQtyBase and the approved quantity.
      const counted = receivedCount(
        row,
        receivedByPoLine.get(`${poId}:${poLineId}`) ?? [],
        cartonCodes,
      );
      const received = orderSideBase(row, counted, cartonCodes);
      purchaseLineLinks.push({
        id: `${poId}:${poLineId}`,
        replenishmentLineId: String(rrLineId),
        purchaseLineId: poLineId,
        linkedQtyBase: exact(String(row.qtyBase ?? "0")).toFixed(),
        receivedQtyBase: received.toFixed(),
        countsCartons: countsInCartons(row, cartonCodes),
        receivedCount: counted.toFixed(),
        // BR-08: a whole-carton line lets the RR line total pass its approval by strictly less than one carton.
        roundingAllowanceQtyBase:
          isCartonLine(row, cartonCodes) &&
          exact(String(row.enteredQty ?? "0")).isInteger()
            ? exact(String(row.baseUnitsPerUnit ?? "0")).toFixed()
            : "0",
        purchaseOrder: {
          id: poId,
          documentKind: "PO",
          access: poAccess,
          documentNo: po.documentNo,
          workflowStatus: po.workflowStatus,
        },
      });
    }
  }
  const purchaseOrderSummaries = purchaseOrders.map((po) =>
    dto({
      _id: po._id,
      documentNo: po.documentNo,
      workflowStatus: po.workflowStatus,
      access: poAccess,
    }),
  );

  const warehouseId = document.header?.warehouseId;
  const warehouse = warehouseId
    ? await Warehouse.findById(warehouseId).select("_id code name").lean()
    : null;

  const productIds = [
    ...new Set(
      (document.items || []).map((it) => it.productId).filter(Boolean),
    ),
  ];
  const sourceDocIds = [
    ...new Set(
      (document.items || [])
        .map((it) => it.details?.source?.documentId)
        .filter(Boolean),
    ),
  ];
  const customerRequestId = document.header?.customerRequestId;
  const customerRequestSourceIds = hasPermission(user, "customer_request:read")
    ? [...sourceDocIds, customerRequestId].filter(Boolean)
    : [];
  const requestScope = customerRequestSourceIds.length
    ? await customerRequestScopeFilter(user)
    : {};

  const userIds = [
    document.createdBy,
    document.header?.submittedBy,
    document.cancelledBy,
    document.closedBy,
    ...approvals.map((a) => a.requestedBy),
    ...approvals.map((a) => a.decidedBy),
    ...approvalEditLogs.map((log) => log.actorId),
  ].filter(Boolean);
  const [users, products, customerRequests, stocktakes, lots] =
    await Promise.all([
      User.find({ _id: { $in: userIds } })
        .select("_id fullName")
        .lean(),
      productIds.length
        ? Product.find({ _id: { $in: productIds } })
            .select("_id sku name isActive imageUrls wholeBaseUnits")
            .lean()
        : [],
      customerRequestSourceIds.length
        ? CustomerRequest.find({
            ...requestScope,
            _id: { $in: customerRequestSourceIds },
          })
            .select("_id documentNo workflowStatus version createdBy")
            .lean()
        : [],
      sourceDocIds.length
        ? Stocktake.find({ _id: { $in: sourceDocIds } })
            .select("_id documentNo workflowStatus version")
            .lean()
        : [],
      ProductBatch.find({
        _id: { $in: document.items.map((item) => item.lotId).filter(Boolean) },
      })
        .select(
          "productId manufacturerLot piecesPerCarton identificationStatus",
        )
        .lean(),
    ]);
  const lotById = new Map(lots.map((lot) => [String(lot._id), lot]));
  const userMap = new Map(users.map((u) => [String(u._id), u]));
  const productMap = new Map(products.map((p) => [String(p._id), p]));
  const sourceDocMap = new Map(
    [...customerRequests, ...stocktakes].map((d) => [String(d._id), d]),
  );

  const mappedWarehouse = warehouse
    ? { id: String(warehouse._id), code: warehouse.code, name: warehouse.name }
    : undefined;
  const createdByUser = userMap.get(String(document.createdBy));
  const submittedByUser = document.header?.submittedBy
    ? userMap.get(String(document.header.submittedBy))
    : undefined;
  const cancelledByUser = document.cancelledBy
    ? userMap.get(String(document.cancelledBy))
    : undefined;
  const closedByUser = document.closedBy
    ? userMap.get(String(document.closedBy))
    : undefined;

  const mappedApprovals = approvals.map((approval) => {
    const appDto = dto(approval);
    const req = userMap.get(String(approval.requestedBy));
    const dec = userMap.get(String(approval.decidedBy));
    const lines = (appDto.itemDecisions || []).map((d) => ({
      lineId: String(d.itemId || d.lineId || ""),
      approvedQtyBase:
        d.approvedQtyBase != null ? String(d.approvedQtyBase) : null,
      outcome: d.outcome,
      reason: d.reason,
    }));
    return {
      ...appDto,
      lines,
      ...(req && {
        requestedByUser: {
          id: String(approval.requestedBy),
          fullName: req.fullName,
        },
      }),
      ...(dec && {
        decidedByUser: {
          id: String(approval.decidedBy),
          fullName: dec.fullName,
        },
      }),
    };
  });

  const baseDoc = dto(document);
  delete baseDoc.header.customerRequestId;
  const customerRequest = customerRequests.find(
    (order) => String(order._id) === String(customerRequestId),
  );
  const areaByCode = new Map(AREA_UNITS.map((u) => [u.code, u.areaMm2]));
  if (baseDoc.items) {
    baseDoc.items = baseDoc.items.map((item) => {
      const prod = productMap.get(String(item.productId));
      const sourceDoc = item.details?.source?.documentId
        ? sourceDocMap.get(String(item.details.source.documentId))
        : null;

      const details = item.details
        ? {
            ...item.details,
            ...(sourceDoc && {
              source: {
                ...item.details.source,
                documentNo: sourceDoc.documentNo,
                workflowStatus: sourceDoc.workflowStatus,
                version: sourceDoc.version,
              },
            }),
          }
        : item.details;
      if (details?.source?.documentType === "customer_requests" && !sourceDoc)
        delete details.source;

      return {
        ...item,
        productSkuSnapshot: prod?.sku || item.productSkuSnapshot,
        productNameSnapshot: item.productNameSnapshot || prod?.name,
        productIsActive: prod?.isActive,
        productImageUrl: prod?.imageUrls?.[0] || null,
        productWholeBaseUnits: prod?.wholeBaseUnits,
        lot: lotById.get(String(item.lotId)),
        enteredUomAreaMm2: areaByCode.get(item.enteredUnit) ?? null,
        enteredUomIsCarton: isCartonLine(item, cartonCodes),
        details,
      };
    });
    // lotSpec gives the chosen lot's label and carton size (the RR is the only document that keeps the lot).
    await enrichLineItems(baseDoc.items);
    await addFallbackPiecesPerCarton(baseDoc.items, warehouseId);
  }

  return {
    ...baseDoc,
    canEdit,
    ...(customerRequest && {
      customerRequest: {
        id: String(customerRequest._id),
        documentNo: customerRequest.documentNo,
        workflowStatus: customerRequest.workflowStatus,
      },
    }),
    ...(mappedWarehouse && { warehouse: mappedWarehouse }),
    ...(createdByUser && {
      createdByUser: {
        id: String(document.createdBy),
        fullName: createdByUser.fullName,
      },
    }),
    ...(submittedByUser && {
      submittedByUser: {
        id: String(document.header.submittedBy),
        fullName: submittedByUser.fullName,
      },
    }),
    ...(cancelledByUser && {
      cancelledByUser: {
        id: String(document.cancelledBy),
        fullName: cancelledByUser.fullName,
      },
    }),
    ...(closedByUser && {
      closedByUser: {
        id: String(document.closedBy),
        fullName: closedByUser.fullName,
      },
    }),
    approvals: mappedApprovals,
    approvalEdits: approvalEditLogs.map((log) => ({
      id: String(log._id),
      editedAt: log.occurredAt,
      editedBy: {
        id: log.actorId ? String(log.actorId) : null,
        fullName:
          userMap.get(String(log.actorId))?.fullName ||
          log.actorSnapshot?.username ||
          "Chưa rõ",
      },
      versionBefore: log.versionBefore,
      versionAfter: log.versionAfter,
    })),
    purchaseOrders: purchaseOrderSummaries,
    purchaseLineLinks,
  };
}
export async function listReplenishmentSubmissions(user, id, query) {
  requirePermission(user, "replenishment_request:read");
  const document = await readRequest(id, user);
  const submissions = [...(document.submissions || [])].sort(
    (a, b) => b.documentVersion - a.documentVersion,
  );
  return {
    items: serialize(
      submissions.slice(
        (query.page - 1) * query.limit,
        query.page * query.limit,
      ),
    ),
    total: submissions.length,
    page: query.page,
    limit: query.limit,
  };
}
export async function getReplenishmentSubmission(user, id, version) {
  requirePermission(user, "replenishment_request:read");
  const document = await readRequest(id, user);
  const submission = document.submissions?.find(
    (row) => row.documentVersion === Number(version),
  );
  if (!submission) throw notFoundError("Không tìm thấy lần gửi");
  return serialize(submission);
}
