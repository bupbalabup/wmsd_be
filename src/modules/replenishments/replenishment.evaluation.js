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
  loadCartonCodes,
  resolveConversion,
  toBaseQuantity,
} from "../../shared/utils/conversions.js";
import { sellableBalances } from "../../shared/utils/sellable-stock.js";
import {
  COMMITTED_CUSTOMER_REQUEST_STATUSES,
  committedByProduct,
} from "../../shared/utils/sales-commitments.js";
import {
  orderSideBase,
  orderSideCount,
  receivedCount,
} from "../../shared/utils/po-line-count.js";
import {
  canReadRelated,
  canAccessWarehouse,
  idString,
} from "./replenishment.access.js";
import { currentRole } from "../../shared/utils/userRole.js";

export const activeRequests = ["DRAFT", "SUBMITTED", "APPROVED"];
// Helper tính toán chính xác bằng Decimal: number đổi null về 0, positive kẹp số âm về 0 (không trả boolean), sum cộng dồn mảng.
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
// Tạo ApiError 409 (ERR-RR-409-004) kèm dữ liệu đánh giá mới nhất để buộc người dùng xác nhận và giải trình cảnh báo.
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

// Tính tổng lượng hàng còn nằm trên các RR đang mở (chưa được phủ bởi PO) cho cùng sản phẩm và kho để cảnh báo trùng đề nghị.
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
      receivedByLine.set(key, [...(receivedByLine.get(key) ?? []), item]);
    }
  }
  // A carton line is counted in cartons (user decision 10/12/2026); the cartons still due are
  // estimated in base units at the PO factor, since their lot is not known yet.
  const cartonCodes = orders.length
    ? await loadCartonCodes(session)
    : new Set();
  const incoming = [];
  for (const po of orders) {
    const outstanding = sum(
      po.items
        .filter((item) => same(item.productId, productId))
        .map((item) =>
          orderSideBase(
            item,
            positive(
              orderSideCount(item, item.qtyBase, cartonCodes)
                .minus(
                  orderSideCount(
                    item,
                    item.cancelledRemainderQtyBase,
                    cartonCodes,
                  ),
                )
                .minus(
                  receivedCount(
                    item,
                    receivedByLine.get(String(po._id) + ":" + item._id) ?? [],
                    cartonCodes,
                  ),
                ),
            ),
            cartonCodes,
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

async function committedOrderIdSet(balances, session) {
  const heldOrderIds = [
    ...new Set(
      balances.flatMap((row) => [...(row.salesHolds?.keys() ?? [])]),
    ),
  ];
  if (!heldOrderIds.length) return new Set();
  const ids = await m.CustomerRequest.distinct("_id", {
    _id: { $in: heldOrderIds },
    workflowStatus: { $in: COMMITTED_CUSTOMER_REQUEST_STATUSES },
  }).session(session);
  return new Set(ids.map(String));
}

function committedHeldOnBalance(salesHolds, committedOrdersSet) {
  let total = exact("0");
  for (const [orderId, qty] of salesHolds ?? []) {
    if (committedOrdersSet.has(orderId)) total = total.plus(qty);
  }
  return total;
}

async function rawAvailableStock(productId, warehouseId, lotId, session) {
  const balances = await sellableBalances(
    {
      productIds: [productId],
      warehouseIds: [warehouseId],
      lotId,
      includeInbound: true,
    },
    session,
  );
  return balances.reduce(
    (total, { blocked, free }) =>
      !blocked && free.gt(0) ? total.plus(free) : total,
    exact("0"),
  );
}

export async function availableStock(productId, warehouseId, lotId, session) {
  const productNet =
    (await availableStocks([{ productId, warehouseId }], session)).get(
      `${idString(productId)}:${idString(warehouseId)}`,
    ) ?? exact("0");
  if (!lotId) return productNet;
  const lotFree = await rawAvailableStock(
    productId,
    warehouseId,
    lotId,
    session,
  );
  return lotFree.lt(productNet) ? lotFree : productNet;
}

/** Returns a Decimal (may be negative when committed exceeds stock) for every requested product×warehouse pair. */
export async function availableStocks(pairs, session) {
  const key = (productId, warehouseId) =>
    `${idString(productId)}:${idString(warehouseId)}`;
  const uniquePairs = new Map(
    pairs.map(({ productId, warehouseId }) => [
      key(productId, warehouseId),
      idString(productId),
    ]),
  );
  const result = new Map(
    [...uniquePairs.keys()].map((pairKey) => [pairKey, exact("0")]),
  );
  if (!pairs.length) return result;
  const productIds = [
    ...new Set(pairs.map(({ productId }) => idString(productId))),
  ];
  const warehouseIds = [
    ...new Set(pairs.map(({ warehouseId }) => idString(warehouseId))),
  ];
  // Execute sequentially because MongoDB transactions forbid parallel ops on one session.
  const balances = await sellableBalances(
    { productIds, warehouseIds, includeInbound: true },
    session,
  );
  const committedOrdersSet = await committedOrderIdSet(balances, session);
  const committed = await committedByProduct(productIds, session);
  for (const { productId, warehouseId, blocked, free, salesHolds } of balances) {
    const pairKey = key(productId, warehouseId);
    if (blocked || !result.has(pairKey)) continue;
    const usable = positive(
      free.plus(committedHeldOnBalance(salesHolds, committedOrdersSet)),
    );
    result.set(pairKey, result.get(pairKey).plus(usable));
  }
  for (const [pairKey, productId] of uniquePairs) {
    const owed = committed.get(productId) ?? exact("0");
    if (owed.gt(0)) result.set(pairKey, result.get(pairKey).minus(owed));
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
    const qty = await rawAvailableStock(productId, warehouse._id, lotId, session);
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
    : await resolveConversion(product, batch, enteredUnit, session, {
        lotFirstCarton: true,
      });
  const uom = await findUom(enteredUnit, session, {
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
    //đánh giá qua số lượng hàng tồn kho khả dụng, số lượng tồn tối thiểu, các yêu cầu đang mở và các đơn đặt hàng đang đến.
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

  const minStockPairs = [];
  const minStockSeen = new Set();
  for (const line of input.lines) {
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

  const result = [];
  for (const [index, line] of input.lines.entries()) {
    const lineNo = index + 1;
    const productId = idString(line.productId) ?? String(line.productId);
    const basis = "MIN_STOCK";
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
