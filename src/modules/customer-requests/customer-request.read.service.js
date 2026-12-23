import {
  InventoryBalance,
  Product,
  ProductBatch,
  ReplenishmentRequest,
  CustomerRequest,
  StockHoldingPoint,
  StockReservation,
  Warehouse,
  WarehouseLocation,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { normalizeCustomerRequest } from "../../models/customer-request.model.js";
import { currentSalesReplenishmentFilter } from "../../models/replenishment-request.model.js";
import {
  canAccessWarehouse,
  requirePermission,
} from "../../shared/utils/access.js";
import { escapeRegex } from "../../shared/utils/domain.js";
import { dto, page, transaction } from "../../shared/utils/persistence.js";
import { productAvailability } from "../../shared/utils/product-availability.js";
import { redactPrices } from "../../shared/utils/redact-prices.js";
import {
  COMMITTED_CUSTOMER_REQUEST_STATUSES,
  lineQuantities,
  salesGoodsIssues,
} from "../../shared/utils/sales-commitments.js";
import { remainingReservation } from "../../shared/utils/stock.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  canCancel,
  canEditDraft,
  salesIssueAvailability,
} from "../goods-issues/direct-sales.service.js";
import { canReadReplenishment } from "../replenishments/replenishment.access.js";
import {
  authorizeCustomerRequestRead,
  canViewCustomerRequestIssue,
  hasCustomSalesScope,
  hideInternalReferences,
  customerRequestScopeFilter,
} from "./customer-request.access.js";

export async function listCustomerRequests(user, query) {
  requirePermission(user, "customer_request:read");
  const filter = await customerRequestScopeFilter(user);
  if (query.q) {
    const pattern = new RegExp(escapeRegex(query.q), "i");
    filter.$and = [{ $or: [
      { documentNo: pattern },
      { "header.customerName": pattern },
      { "header.customerPhone": pattern },
    ] }];
  }
  if (query.status) {
    const statuses = query.status.split(",");
    if (statuses.includes("DRAFT")) statuses.push("PENDING_APPROVAL");
    filter.workflowStatus = { $in: statuses };
  }
  if (query.neededFrom || query.neededTo) {
    filter["header.neededOn"] = {
      ...(query.neededFrom && {
        $gte: new Date(query.neededFrom + "T00:00:00+07:00"),
      }),
      ...(query.neededTo && {
        $lte: new Date(query.neededTo + "T23:59:59.999+07:00"),
      }),
    };
  }
  const result = await page(
    CustomerRequest,
    filter,
    query,
    "documentNo documentKind workflowStatus version createdAt header.customerName header.customerPhone header.neededOn requiresApproval reviewPurpose reviewStatus reviewReason",
  );
  for (const item of result.items) {
    normalizeCustomerRequest(item);
    if (item.header) delete item.header.flow;
  }
  return result;
}

export async function getCustomerRequest(user, id) {
  requirePermission(user, "customer_request:read");
  return transaction(async (session) => {
    const order = await authorizeCustomerRequestRead(user, id, session);
    const { currencyCode: _currency, ...result } = redactPrices(dto(order));
    normalizeCustomerRequest(result);
    if (result.header) delete result.header.flow;

    const holds = new Map(result.items.map((item) => [item._id, []]));
    const reservations = await StockReservation.find({
      "demandRef.documentType": "customer_requests",
      "demandRef.documentId": order._id,
    })
      .session(session)
      .lean();

    // Relocations copy demandRef, so every live fragment appears once in this query.
    const active = reservations.flatMap((row) => {
      const qty = remainingReservation(row);
      return qty.gt(0) && holds.has(String(row.demandRef.itemId))
        ? [{ row, qty }]
        : [];
    });

    if (active.length) {
      const lookup = async (Model, ids, fields) => {
        const rows = await Model.find({ _id: { $in: ids } })
          .select(fields)
          .session(session)
          .lean();
        return new Map(rows.map((row) => [String(row._id), row]));
      };
      const balances = await lookup(
        InventoryBalance,
        active.map(({ row }) => row.balanceId),
        "holdingPointId batchId",
      );
      const points = await lookup(
        StockHoldingPoint,
        [...balances.values()].map((row) => row.holdingPointId),
        "locationId",
      );
      const locations = await lookup(
        WarehouseLocation,
        [...points.values()].flatMap((row) => row.locationId ?? []),
        "code name warehouseId",
      );
      const warehouses = await lookup(
        Warehouse,
        [...locations.values()].map((row) => row.warehouseId),
        "code name",
      );
      const batches = await lookup(
        ProductBatch,
        [...balances.values()].map((row) => row.batchId),
        "manufacturerLot",
      );
      const sales = currentRole(user)?.code === "SALES";
      for (const { row, qty } of active) {
        const balance = balances.get(String(row.balanceId));
        const point = points.get(String(balance?.holdingPointId));
        const location = locations.get(String(point?.locationId));
        if (sales && !canAccessWarehouse(user, location?.warehouseId)) continue;
        holds.get(String(row.demandRef.itemId)).push({
          warehouseCode:
            warehouses.get(String(location?.warehouseId))?.code ?? null,
          locationCode: location?.code ?? null,
          // 20/12/2026: screens show names only; the codes stay for keys.
          warehouseName:
            (warehouses.get(String(location?.warehouseId))?.name ||
              warehouses.get(String(location?.warehouseId))?.code) ??
            null,
          locationName: (location?.name || location?.code) ?? null,
          lotCode:
            batches.get(String(balance?.batchId))?.manufacturerLot ?? null,
          qtyBase: qty.toFixed(),
        });
      }
    }

    const products = await Product.find({
      _id: { $in: result.items.map((item) => item.productId) },
    })
      .select("sku")
      .session(session)
      .lean();
    const productSkus = new Map(
      products.map((product) => [String(product._id), product.sku]),
    );
    result.items = result.items.map((item) => ({
      ...item,
      productSkuSnapshot: productSkus.get(item.productId),
      holds: holds.get(item._id),
    }));

    const issues = await salesGoodsIssues(order, session)
      .select(
        "documentNo workflowStatus postedAt version createdBy header.warehouseId header.customerRequestId header.fulfillmentMode header.plannedDeliveryOn items",
      )
      .sort({ createdAt: -1, _id: -1 })
      .lean();
    result.goodsIssues = issues
      .filter((issue) => canViewCustomerRequestIssue(user, issue))
      .map((issue) => ({
        id: String(issue._id),
        documentNo: issue.documentNo,
        workflowStatus: issue.workflowStatus,
        postedAt: issue.postedAt ?? null,
        plannedDeliveryOn: issue.header.plannedDeliveryOn ?? null,
        version: issue.version,
        canCancel: canCancel(user, issue),
        canRelease: canEditDraft(user, issue),
      }));

    const committed = COMMITTED_CUSTOMER_REQUEST_STATUSES.includes(
      order.workflowStatus,
    );
    if (committed || order.workflowStatus === "COMPLETED") {
      const quantities = await lineQuantities(order, session, { issues });
      const stock = committed
        ? await productAvailability(
            order.items.map((item) => item.productId),
            session,
            { excludeOrderId: order._id },
          )
        : null;
      const { warehouseId, pickable, lots, sources, warehouseError } = committed
        ? await salesIssueAvailability(user, order, session)
        : {};
      if (warehouseError) result.goodsIssueWarehouseError = warehouseError;
      // The 3D map for choosing pick locations opens this warehouse.
      if (warehouseId) result.goodsIssueWarehouseId = String(warehouseId);
      result.lineProgress = order.items.map((item) => {
        const lineId = String(item._id);
        const productId = String(item.productId);
        const line = quantities.get(lineId);
        const remaining = line.outstandingQtyBase.gt(0)
          ? line.outstandingQtyBase
          : exact(0);
        const progress = {
          lineId,
          productId,
          remainingQtyBase: remaining.toFixed(),
          orderedQtyBase: line.orderedQtyBase.toFixed(),
          issuedQtyBase: line.issuedQtyBase.toFixed(),
          pickingQtyBase: line.pickingQtyBase.toFixed(),
          closedShortQtyBase: line.closedShortQtyBase.toFixed(),
          outstandingQtyBase: line.outstandingQtyBase.toFixed(),
          orderableQtyBase: line.orderableQtyBase.toFixed(),
          draftLotCount: line.draftLotCount,
        };
        if (!committed) return progress;
        const { available } = stock.get(productId);
        const shortage = remaining.minus(available);
        return {
          ...progress,
          availableQtyBase: available.toFixed(),
          shortageQtyBase:
            remaining.gt(0) && shortage.gt(0) ? shortage.toFixed() : "0",
          ...(pickable && {
            pickableQtyBase: pickable.get(lineId).toFixed(),
            pickLots: lots.get(lineId),
            pickSources: sources.get(lineId),
          }),
        };
      });
    }

    const replenishment = await ReplenishmentRequest.findOne(
      currentSalesReplenishmentFilter(order._id),
    )
      .select("documentNo workflowStatus header.warehouseId header.submittedAt createdBy")
      .session(session)
      .lean();
    result.hasReplenishment = Boolean(replenishment);
    if (replenishment && canReadReplenishment(user, replenishment)) {
      result.replenishment = {
        id: String(replenishment._id),
        documentNo: replenishment.documentNo,
        workflowStatus: replenishment.workflowStatus,
      };
    }

    return hasCustomSalesScope(user) ? hideInternalReferences(result) : result;
  });
}
