import * as m from "../../models/runtime.js";
import { isDocumentId } from "../../models/document-identity.js";
import { exact } from "../../models/model-utils.js";
import {
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import {
  ApiError,
  validationError,
  forbiddenError,
  notFoundError,
} from "../../shared/utils/ApiError.js";
import { same } from "../../shared/utils/document-command.js";
import {
  findUom,
  resolveConversion,
  toBaseQuantity,
} from "../../shared/utils/conversions.js";
import { freeQuantity, freeQuantities } from "../../shared/utils/stock.js";
import {
  canReadRelated,
  canAccessWarehouse,
  idString,
} from "./replenishment.access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import { lineProgress } from "../sales-orders/sales-progress.service.js";

export const activeRequests = ["DRAFT", "SUBMITTED", "APPROVED"];
const number = (value) => exact(value == null ? "0" : String(value));
const positive = (value) => (number(value).gt(0) ? number(value) : exact("0"));
const sum = (rows) => rows.reduce((n, v) => n.plus(number(v)), exact("0"));
function pendingRequestQuantity(request, item, purchaseOrders = []) {
  const quantity = number(
    request.workflowStatus === "APPROVED" ? item.approvedQtyBase : item.qtyBase,
  );
  if (!purchaseOrders.length) return quantity;
  // Multiple POs may cover one RR. Subtract quantities already committed to
  // issued/completed/closed POs (DRAFT POs are not in incomingPurchaseOrders yet).
  const covered = sum(
    purchaseOrders
      .filter((po) =>
        ["OPEN", "PARTIAL", "COMPLETED", "CLOSED"].includes(po.workflowStatus),
      )
      .flatMap((po) => po.items || [])
      .filter((p) =>
        same(
          p.requestItemId ??
            p.sources?.find(
              (link) => link.subjectCollection === "replenishment_requests",
            )?.itemId,
          item._id,
        ),
      )
      .map((p) => p.qtyBase),
  );
  return positive(quantity.minus(covered));
}
export function reviewRequired(
  evaluations,
  message = "Cần xác nhận và giải trình các cảnh báo bổ sung hàng",
  invalidLines = [],
) {
  return new ApiError(409, message, {
    code: "ERR-RR-409-004",
    details: {
      requiresReview: true,
      latestEvaluations: evaluations,
      invalidLines,
    },
  });
}
export async function resolveSource(line, warehouseId, user, session) {
  let source = line.source ?? { triggerType: "MANUAL_OTHER" };
  if (source.triggerType === "MANUAL_OTHER") return source;
  if (source.triggerType === "SALES_SHORTAGE") {
    if (
      !["sales_orders", "warehouse_issue_requests"].includes(
        source.documentType,
      )
    )
      throw validationError("Loại chứng từ nguồn bán không hợp lệ");
    let id = source.documentId,
      itemId = source.itemId,
      authorizedViaWir = false;
    if (source.documentType === "warehouse_issue_requests") {
      const wir = await m.WarehouseIssueRequest.findById(id).session(session);
      if (!wir) throw notFoundError("Không tìm thấy nguồn WIR");
      if (!canReadRelated(wir, user)) throw forbiddenError();
      if (["CANCELLED", "REJECTED"].includes(wir.workflowStatus))
        throw reviewRequired([], "Nguồn WIR không còn hiệu lực", [
          { lineNo: line.lineNo, message: "Nguồn WIR không còn hiệu lực" },
        ]);
      source = { ...source, version: wir.version };
      const item = wir.items.id(itemId);
      if (!item || !same(item.productId, line.productId))
        throw validationError("Dòng WIR không khớp sản phẩm");
      const link = item.sources?.find(
        (s) => s.subjectCollection === "sales_orders",
      );
      itemId = item.details?.salesOrderLineId ?? link?.itemId;
      id = wir.header.salesOrderId ?? link?.documentId;
      authorizedViaWir = true;
    }
    const so = id && (await m.SalesOrder.findById(id).session(session));
    const item = so?.items.id(itemId);
    if (!so) throw notFoundError("Không tìm thấy nguồn SO");
    if (!authorizedViaWir && !canReadRelated(so, user)) throw forbiddenError();
    if (
      !item ||
      ["CANCELLED", "REJECTED", "COMPLETED"].includes(so.workflowStatus)
    )
      throw reviewRequired([], "Dòng nhu cầu SO không còn hiệu lực", [
        { lineNo: line.lineNo, message: "Dòng nhu cầu SO không còn hiệu lực" },
      ]);
    if (!same(item.productId, line.productId))
      throw validationError("Sản phẩm không khớp dòng SO");
    if (source.documentType === "sales_orders")
      source = { ...source, version: so.version };
    return {
      ...source,
      salesOrderId: String(so._id),
      salesOrderItemId: String(item._id),
      salesOrderVersion: so.version,
    };
  }
  if (!["STOCK_THRESHOLD", "STOCKTAKE_LOW_STOCK"].includes(source.triggerType))
    throw validationError("Loại nguồn chưa được hỗ trợ");
  if (source.triggerType === "STOCKTAKE_LOW_STOCK") {
    const count = await m.Stocktake.findById(source.documentId).session(
      session,
    );
    if (!count) throw notFoundError("Không tìm thấy nguồn kiểm kê");
    if (!canReadRelated(count, user)) throw forbiddenError();
    if (!same(count.header.warehouseId, warehouseId))
      throw validationError("Kiểm kê không thuộc kho nhận");
    if (
      !["COMPLETED", "CLOSED"].includes(count.workflowStatus) ||
      !count.header.completedAt
    )
      throw reviewRequired(
        [],
        "Chỉ dùng kiểm kê đã chốt và ghi thời điểm hoàn tất",
        [
          {
            lineNo: line.lineNo,
            message: "Kiểm kê chưa có kết quả chốt hợp lệ",
          },
        ],
      );
    source = { ...source, version: count.version };
    const batches = await m.ProductBatch.find({ productId: line.productId })
      .select("_id")
      .session(session);
    if (
      !count.items.some((i) => same(i.productId, line.productId)) &&
      !(await m.StocktakeSnapshot.exists({
        stocktakeId: count._id,
        batchId: { $in: batches.map((b) => b._id) },
      }).session(session))
    )
      throw validationError("Sản phẩm không thuộc ngữ cảnh kiểm kê");
  }
  return source;
}

async function openRequests(
  user,
  productId,
  warehouseId,
  excludeRequestId,
  session,
) {
  const requests = await m.ReplenishmentRequest.find({
    workflowStatus: { $in: activeRequests },
    "header.warehouseId": warehouseId,
    "items.productId": productId,
    ...(excludeRequestId && { _id: { $ne: excludeRequestId } }),
  }).session(session);
  const purchaseOrders = await m.PurchaseOrder.find({
    replenishmentRequestId: {
      $in: requests
        .filter((rr) => rr.workflowStatus === "APPROVED")
        .map((rr) => rr._id),
    },
  }).session(session);
  const ordersByRequest = new Map();
  for (const po of purchaseOrders) {
    const key = String(po.replenishmentRequestId);
    const list = ordersByRequest.get(key) ?? [];
    list.push(po);
    ordersByRequest.set(key, list);
  }
  const canReadOthers = ["OWNER", "ACCOUNTANT"].includes(
    currentRole(user)?.code,
  );
  let pending = exact("0");
  const relatedRequests = [];
  for (const rr of requests) {
    const orders = ordersByRequest.get(String(rr._id)) ?? [];
    const qty = sum(
      rr.items
        .filter((item) => same(item.productId, productId))
        .map((item) => pendingRequestQuantity(rr, item, orders)),
    );
    if (!qty.gt(0)) continue;
    pending = pending.plus(qty);
    if (canReadOthers || same(rr.createdBy, user._id))
      relatedRequests.push({
        id: String(rr._id),
        documentNo: rr.documentNo,
        workflowStatus: rr.workflowStatus,
        qtyBase: qty.toFixed(),
      });
  }
  return { pendingRequestQtyBase: pending.toFixed(), relatedRequests };
}

async function incomingPurchaseOrders(
  productId,
  warehouseId,
  excludeRequestId,
  session,
) {
  const orders = await m.PurchaseOrder.find({
    workflowStatus: { $in: ["OPEN", "PARTIAL"] },
    "header.warehouseId": warehouseId,
    "items.productId": productId,
    ...(excludeRequestId && {
      replenishmentRequestId: { $ne: excludeRequestId },
    }),
  }).session(session);
  const receipts = await m.PurchaseReceipt.find({
    "header.purchaseOrderId": { $in: orders.map((po) => po._id) },
    workflowStatus: "POSTED",
  }).session(session);
  const receivedByLine = new Map();
  for (const receipt of receipts) {
    for (const item of receipt.items) {
      const key =
        String(receipt.header.purchaseOrderId) + ":" + item.purchaseOrderItemId;
      receivedByLine.set(
        key,
        number(receivedByLine.get(key)).plus(number(item.qtyBase)),
      );
    }
  }
  const incoming = [];
  for (const po of orders) {
    const outstanding = sum(
      po.items
        .filter((item) => same(item.productId, productId))
        .map((item) =>
          positive(
            number(item.qtyBase)
              .minus(number(item.cancelledRemainderQtyBase))
              .minus(
                number(receivedByLine.get(String(po._id) + ":" + item._id)),
              ),
          ),
        ),
    );
    if (outstanding.gt(0))
      incoming.push({
        id: String(po._id),
        documentNo: po.documentNo,
        workflowStatus: po.workflowStatus,
        expectedOn: po.header.expectedOn?.toISOString() ?? null,
        outstandingQtyBase: outstanding.toFixed(),
      });
  }
  return incoming;
}

// Exported for low-stock alerts and the owner dashboard (23/11/2026).
export async function availableStock(productId, warehouseId, lotId, session) {
  const locations = await m.WarehouseLocation.find({
    warehouseId,
    isActive: true,
    locationType: "STORAGE",
    isPickable: true,
  })
    .select("_id")
    .session(session);
  const locationIds = locations.map((location) => location._id);
  const locks = await m.StocktakeLocationLock.find({
    locationId: { $in: locationIds },
    status: "LOCKED",
  })
    .select("locationId")
    .session(session);
  const locked = new Set(locks.map((lock) => String(lock.locationId)));
  const points = await m.StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: locationIds.filter((id) => !locked.has(String(id))) },
  })
    .select("_id")
    .session(session);
  const batches = await m.ProductBatch.find({
    productId,
    identificationStatus: "VERIFIED",
    ...(lotId && { _id: lotId }),
  })
    .select("_id")
    .session(session);
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: points.map((point) => point._id) },
    batchId: { $in: batches.map((batch) => batch._id) },
    qualityStatus: "GOOD",
    ownerType: "STORE",
  }).session(session);
  let available = exact("0");
  for (const balance of balances)
    available = available.plus(positive(await freeQuantity(balance, session)));
  return available;
}

/**
 * availableStock() for many product×warehouse pairs with a constant number of queries (read-only listings).
 * Returns Map `${productId}:${warehouseId}` -> Decimal, identical to availableStock for each pair.
 */
export async function availableStocks(pairs, session) {
  const result = new Map();
  if (!pairs.length) return result;
  const key = (productId, warehouseId) =>
    `${idString(productId)}:${idString(warehouseId)}`;
  const warehouseIds = [
    ...new Set(pairs.map((pair) => String(pair.warehouseId))),
  ];
  const productIds = [...new Set(pairs.map((pair) => String(pair.productId)))];
  const [locations, batches] = await Promise.all([
    m.WarehouseLocation.find({
      warehouseId: { $in: warehouseIds },
      isActive: true,
      locationType: "STORAGE",
      isPickable: true,
    })
      .select("_id warehouseId")
      .session(session),
    m.ProductBatch.find({
      productId: { $in: productIds },
      identificationStatus: "VERIFIED",
    })
      .select("_id productId")
      .session(session),
  ]);
  const locationIds = locations.map((location) => location._id);
  const [locks, points] = await Promise.all([
    m.StocktakeLocationLock.find({
      locationId: { $in: locationIds },
      status: "LOCKED",
    })
      .select("locationId")
      .session(session),
    m.StockHoldingPoint.find({
      type: "LOCATION",
      locationId: { $in: locationIds },
    })
      .select("_id locationId")
      .session(session),
  ]);
  const locked = new Set(locks.map((lock) => idString(lock.locationId)));
  const warehouseOfLocation = new Map(
    locations.map((location) => [
      idString(location._id),
      idString(location.warehouseId),
    ]),
  );
  const warehouseOfPoint = new Map(
    points
      .filter((point) => !locked.has(idString(point.locationId)))
      .map((point) => [
        idString(point._id),
        warehouseOfLocation.get(idString(point.locationId)),
      ]),
  );
  const productOfBatch = new Map(
    batches.map((batch) => [idString(batch._id), idString(batch.productId)]),
  );
  const balances =
    warehouseOfPoint.size && productOfBatch.size
      ? await m.InventoryBalance.find({
          holdingPointId: { $in: [...warehouseOfPoint.keys()] },
          batchId: { $in: [...productOfBatch.keys()] },
          qualityStatus: "GOOD",
          ownerType: "STORE",
        }).session(session)
      : [];
  const free = await freeQuantities(balances, session);
  for (const pair of pairs)
    result.set(key(pair.productId, pair.warehouseId), exact("0"));
  for (const balance of balances) {
    const pairKey = key(
      productOfBatch.get(idString(balance.batchId)),
      warehouseOfPoint.get(idString(balance.holdingPointId)),
    );
    if (result.has(pairKey))
      result.set(
        pairKey,
        result.get(pairKey).plus(positive(free.get(String(balance._id)))),
      );
  }
  return result;
}

async function otherWarehouseOptions(
  user,
  productId,
  warehouseId,
  lotId,
  session,
) {
  const warehouses = await m.Warehouse.find({
    _id: { $ne: warehouseId },
    isActive: true,
  })
    .select("_id")
    .sort({ _id: 1 })
    .session(session);
  const options = [];
  let total = exact("0"),
    restricted = exact("0");
  for (const warehouse of warehouses) {
    const qty = await availableStock(productId, warehouse._id, lotId, session);
    if (!qty.gt(0)) continue;
    total = total.plus(qty);
    if (canAccessWarehouse(user, warehouse._id))
      options.push({
        warehouseId: String(warehouse._id),
        qtyBase: qty.toFixed(),
      });
    else restricted = restricted.plus(qty);
  }
  return {
    otherWarehouseAvailableQtyBase: total.toFixed(),
    restrictedOtherWarehouseQtyBase: restricted.toFixed(),
    otherWarehouseOptions: options,
  };
}

async function previewQuantity(line, product, previous, session) {
  if (line.enteredQty == null) return null;
  const enteredUnit = line.enteredUnit ?? product.baseUnit;
  const batch =
    line.lotId &&
    (await m.ProductBatch.findOne({
      _id: line.lotId,
      productId: product._id,
      identificationStatus: "VERIFIED",
    }).session(session));
  if (line.lotId && !batch)
    throw validationError("Lô chưa xác minh hoặc không thuộc sản phẩm");
  const reuseSnapshot =
    previous &&
    same(previous.productId, product._id) &&
    previous.enteredUnit === enteredUnit &&
    String(previous.lotId ?? "") === String(batch?._id ?? "");
  const factor = reuseSnapshot
    ? number(previous.baseUnitsPerUnit)
    : await resolveConversion(product, batch, enteredUnit, session, { lotFirstCarton: true });
  const uom = await findUom(enteredUnit, session, {
    allowInactive: true,
    required: !reuseSnapshot,
  });
  const quantity = toBaseQuantity(line.enteredQty, factor, product, uom);
  if (
    !quantity.gt(0) ||
    quantity.decimalPlaces() > 6 ||
    (product.wholeBaseUnits && !quantity.isInteger())
  )
    throw validationError("Số lượng phải quy đổi chính xác sang đơn vị gốc");
  return quantity;
}

export async function evaluateLines(user, input, session, options = {}) {
  requirePermission(
    user,
    options.permission ??
      (input.requestId
        ? "replenishment_request:read"
        : "replenishment_request:create"),
  );
  requireWarehouseAccess(user, input.warehouseId);
  if (
    !(await m.Warehouse.exists({
      _id: input.warehouseId,
      isActive: true,
    }).session(session))
  )
    throw validationError("Kho không hoạt động");
  let own;
  if (input.requestId) {
    own = await m.ReplenishmentRequest.findById(input.requestId).session(
      session,
    );
    if (
      !own ||
      !canAccessWarehouse(user, own.header.warehouseId) ||
      !same(own.header.warehouseId, input.warehouseId) ||
      (!same(own.createdBy, user._id) &&
        !["OWNER", "ACCOUNTANT"].includes(currentRole(user)?.code))
    )
      throw validationError("Phiếu đang sửa không thuộc phạm vi");
  }
  const { warehouseId, requestId } = input;
  const evaluatedAt = new Date().toISOString();
  const result = [];
  for (const [index, line] of input.lines.entries()) {
    const product = await m.Product.findById(line.productId).session(session);
    if (!product?.isActive) throw validationError("Sản phẩm không hoạt động");
    const source = await resolveSource(
      { ...line, lineNo: index + 1 },
      warehouseId,
      user,
      session,
    );
    // 16/11/2026 decision 3.b: submission must use the source version the requester reviewed.
    const seen = line.source?.version;
    if (
      options.strictSourceVersion &&
      seen != null &&
      source.version != null &&
      Number(seen) !== Number(source.version)
    )
      throw reviewRequired(
        [],
        "Chứng từ nguồn đã thay đổi; mở yêu cầu, xem lại nhu cầu và lưu lại trước khi gửi duyệt",
        [
          {
            lineNo: index + 1,
            reason: "SOURCE_VERSION_CHANGED",
            message: `Nguồn đã đổi từ phiên bản ${seen} sang ${source.version}`,
          },
        ],
      );
    const available = await availableStock(
      product._id,
      warehouseId,
      line.lotId,
      session,
    );
    const threshold = product.stockThresholds.find((row) =>
      same(row.warehouseId, warehouseId),
    );
    const minimum = threshold ? number(threshold.minimumQty) : null;
    // A zero minimum sets no floor; comparing stock >= 0 would warn on an empty warehouse.
    // Always resolve the quantity so an invalid lot/unit fails here, not only when the RR is saved.
    const requested = options.items
      ? number(options.items[index].qtyBase)
      : await previewQuantity(
          line,
          product,
          line.id && own?.items.id(line.id),
          session,
        );
    const stockLimit = minimum?.gt(0) ? minimum : requested;
    const pending = await openRequests(
      user,
      product._id,
      warehouseId,
      requestId,
      session,
    );
    const incoming = await incomingPurchaseOrders(
      product._id,
      warehouseId,
      requestId,
      session,
    );
    const other = await otherWarehouseOptions(
      user,
      product._id,
      warehouseId,
      line.lotId,
      session,
    );
    const warnings = [];
    if (number(pending.pendingRequestQtyBase).gt(0))
      warnings.push("OPEN_REQUEST");
    if (incoming.length) warnings.push("INCOMING_PO");
    if (stockLimit != null && available.gte(stockLimit))
      warnings.push("STOCK_SUFFICIENT");
    result.push({
      lineNo: index + 1,
      productId: String(product._id),
      source,
      availableQtyBase: available.toFixed(),
      minimumQtyBase: minimum?.toFixed() ?? null,
      targetQtyBase: threshold ? number(threshold.targetQty).toFixed() : null,
      ...pending,
      incomingQtyBase: sum(
        incoming.map((po) => po.outstandingQtyBase),
      ).toFixed(),
      incomingPurchaseOrders: incoming,
      ...other,
      warnings,
      warningRequired: warnings.length > 0,
      evaluatedAt,
    });
  }
  return result;
}

const isQueryableDocumentId = (value) =>
  typeof value === "string" &&
  (/^[a-f\d]{24}$/i.test(value) || isDocumentId(value));

export async function suggestLines(user, input, session, options = {}) {
  requirePermission(
    user,
    options.permission ??
      (input.requestId
        ? "replenishment_request:read"
        : "replenishment_request:create"),
  );
  requireWarehouseAccess(user, input.warehouseId);
  if (
    !(await m.Warehouse.exists({
      _id: input.warehouseId,
      isActive: true,
    }).session(session))
  )
    throw validationError("Kho không hoạt động");
  if (input.requestId) {
    const own = await m.ReplenishmentRequest.findById(input.requestId).session(
      session,
    );
    if (
      !own ||
      !canAccessWarehouse(user, own.header.warehouseId) ||
      (!same(own.createdBy, user._id) &&
        !["OWNER", "ACCOUNTANT"].includes(currentRole(user)?.code))
    )
      throw validationError("Phiếu đang sửa không thuộc phạm vi");
  }

  const warehouseKey = idString(input.warehouseId);
  const uniqueProductIds = [
    ...new Set(
      input.lines.map((line) => idString(line.productId)).filter(Boolean),
    ),
  ];
  const products = uniqueProductIds.length
    ? await m.Product.find({ _id: { $in: uniqueProductIds } })
        .select("_id isActive stockThresholds")
        .session(session)
    : [];
  const productById = new Map(
    products.map((product) => [idString(product._id), product]),
  );

  // shortcut: the public suggestion API accepts manual lines only. Keep the sales-source path until legacy sources are retired.
  const minStockPairs = [];
  const minStockSeen = new Set();
  for (const line of input.lines) {
    if (line.source?.triggerType === "SALES_SHORTAGE") continue;
    const product = productById.get(idString(line.productId));
    if (!product?.isActive) continue;
    const pairKey = `${idString(product._id)}:${warehouseKey}`;
    if (minStockSeen.has(pairKey)) continue;
    minStockSeen.add(pairKey);
    minStockPairs.push({
      productId: product._id,
      warehouseId: input.warehouseId,
    });
  }
  const stocks = await availableStocks(minStockPairs, session);

  const wirIds = [
    ...new Set(
      input.lines
        .filter(
          (line) =>
            line.source?.triggerType === "SALES_SHORTAGE" &&
            line.source.documentType === "warehouse_issue_requests" &&
            productById.get(idString(line.productId))?.isActive &&
            isQueryableDocumentId(String(line.source.documentId ?? "")),
        )
        .map((line) => idString(line.source.documentId)),
    ),
  ];
  const wirs = wirIds.length
    ? await m.WarehouseIssueRequest.find({ _id: { $in: wirIds } }).session(
        session,
      )
    : [];
  const wirById = new Map(wirs.map((wir) => [idString(wir._id), wir]));

  const resolvedSales = input.lines.map((line) => {
    if (line.source?.triggerType !== "SALES_SHORTAGE") return null;
    const product = productById.get(idString(line.productId));
    if (!product?.isActive) return null;
    const source = line.source;
    if (source.documentType === "warehouse_issue_requests") {
      const wir = wirById.get(idString(source.documentId));
      if (
        !wir ||
        !canReadRelated(wir, user) ||
        ["CANCELLED", "REJECTED"].includes(wir.workflowStatus)
      )
        return { unavailable: true };
      const wirItem = wir.items.id(source.itemId);
      if (!wirItem || !same(wirItem.productId, line.productId))
        return { unavailable: true };
      const link = wirItem.sources?.find(
        (s) => s.subjectCollection === "sales_orders",
      );
      const soId = wir.header?.salesOrderId ?? link?.documentId;
      const soItemId = wirItem.details?.salesOrderLineId ?? link?.itemId;
      if (!soId || !soItemId || !isQueryableDocumentId(String(soId)))
        return { unavailable: true };
      return {
        soId: idString(soId),
        soItemId: idString(soItemId),
        authorizedViaWir: true,
      };
    }
    if (
      source.documentType === "sales_orders" &&
      isQueryableDocumentId(String(source.documentId ?? ""))
    ) {
      return {
        soId: idString(source.documentId),
        soItemId: idString(source.itemId),
        authorizedViaWir: false,
      };
    }
    return { unavailable: true };
  });

  const soIds = [
    ...new Set(
      resolvedSales
        .filter((entry) => entry && !entry.unavailable)
        .map((entry) => entry.soId),
    ),
  ];
  const salesOrders = soIds.length
    ? await m.SalesOrder.find({ _id: { $in: soIds } }).session(session)
    : [];
  const soById = new Map(salesOrders.map((so) => [idString(so._id), so]));
  const progressBySoId = new Map();

  const result = [];
  for (const [index, line] of input.lines.entries()) {
    const lineNo = index + 1;
    const productId = idString(line.productId) ?? String(line.productId);
    const basis =
      line.source?.triggerType === "SALES_SHORTAGE"
        ? "SALES_SHORTAGE"
        : "MIN_STOCK";
    const product = productById.get(productId);
    if (!product?.isActive) {
      result.push({
        lineNo,
        productId,
        basis,
        suggestedQtyBase: null,
        availableQtyBase: null,
        minimumQtyBase: null,
        status: "PRODUCT_INACTIVE",
      });
      continue;
    }

    if (basis === "SALES_SHORTAGE") {
      const ref = resolvedSales[index];
      const so = ref && !ref.unavailable ? soById.get(ref.soId) : null;
      const soItem = so?.items.id(ref.soItemId);
      if (
        !so ||
        (!ref.authorizedViaWir && !canReadRelated(so, user)) ||
        ["CANCELLED", "REJECTED", "COMPLETED"].includes(so.workflowStatus) ||
        !soItem ||
        !same(soItem.productId, product._id)
      ) {
        result.push({
          lineNo,
          productId,
          basis,
          suggestedQtyBase: null,
          availableQtyBase: null,
          minimumQtyBase: null,
          status: "SOURCE_UNAVAILABLE",
        });
        continue;
      }
      const soKey = idString(so._id);
      if (!progressBySoId.has(soKey)) {
        progressBySoId.set(soKey, await lineProgress(so, null, session));
      }
      const progressRow = progressBySoId
        .get(soKey)
        .find((row) => same(row.lineId, soItem._id));
      if (!progressRow) {
        result.push({
          lineNo,
          productId,
          basis,
          suggestedQtyBase: null,
          availableQtyBase: null,
          minimumQtyBase: null,
          status: "SOURCE_UNAVAILABLE",
        });
        continue;
      }
      result.push({
        lineNo,
        productId,
        basis,
        suggestedQtyBase: progressRow.shortageQtyBase,
        availableQtyBase: progressRow.availableQtyBase,
        minimumQtyBase: null,
        status: "OK",
      });
      continue;
    }

    const available =
      stocks.get(`${idString(product._id)}:${warehouseKey}`) ?? exact("0");
    const threshold = product.stockThresholds.find((row) =>
      same(row.warehouseId, input.warehouseId),
    );
    const minimum = threshold ? number(threshold.minimumQty) : null;
    if (!minimum || !minimum.gt(0)) {
      result.push({
        lineNo,
        productId,
        basis,
        suggestedQtyBase: null,
        availableQtyBase: available.toFixed(),
        minimumQtyBase: minimum?.toFixed() ?? null,
        status: "NO_THRESHOLD",
      });
      continue;
    }
    result.push({
      lineNo,
      productId,
      basis,
      suggestedQtyBase: positive(minimum.minus(available)).toFixed(),
      availableQtyBase: available.toFixed(),
      minimumQtyBase: minimum.toFixed(),
      status: "OK",
    });
  }
  return result;
}
