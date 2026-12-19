import * as m from "../../models/runtime.js";
import { requirePermission, canAccessWarehouse } from "../../shared/utils/access.js";
import { evaluateThresholds } from "../stock-alerts/stock-alert.service.js";
import { ACTION_LABELS, SUBJECT_LABELS } from "../system/audit-log.service.js";
import { currentSystemSettings } from "../settings/system-settings.service.js";
import { workQueue } from "./work-queue.service.js";

// Fixed since the editable sales policy was removed (25/11/2026, scope LI-10). Same value as its former default.
export const AGING_INVENTORY_THRESHOLD_DAYS = 180;

// Owner dashboard from live data (user decision 23/11/2026; replaces the browser mock). WMSD is a warehouse
// system: no revenue, profit, receivables or payables are shown. Quantities in different base units are never
// summed; monthly activity counts posted stock transactions instead.

// Approval queues come from the shared work-queue definitions (19/12/2026), so each count equals the filtered list
// the owner opens. They now also cover other receipts, customer returns and supplier returns waiting for review.

async function qualityHolds(user) {
  // Non-GOOD store-owned stock that still has quantity (quarantine, damaged, ...), counted per balance line.
  const rows = await m.InventoryBalance.aggregate([
    { $match: { qualityStatus: { $ne: "GOOD" }, ownerType: "STORE", quantityBase: { $gt: 0 } } },
    { $lookup: { from: "stock_holding_points", localField: "holdingPointId", foreignField: "_id", as: "point" } },
    { $unwind: "$point" },
    // Holding points reference a location; the location carries the warehouse (in-transit points have none).
    { $lookup: { from: "warehouse_locations", localField: "point.locationId", foreignField: "_id", as: "location" } },
    { $addFields: { warehouseId: { $first: "$location.warehouseId" } } },
    { $group: { _id: { quality: "$qualityStatus", warehouseId: "$warehouseId" }, lines: { $sum: 1 } } },
  ]);
  return rows.filter((row) => !row._id.warehouseId || canAccessWarehouse(user, row._id.warehouseId))
    .reduce((acc, row) => ({ ...acc, [row._id.quality]: (acc[row._id.quality] ?? 0) + row.lines }), {});
}

async function agingLots(user, days, limit) {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const rows = await m.InventoryBalance.aggregate([
    { $match: { qualityStatus: "GOOD", ownerType: "STORE", quantityBase: { $gt: 0 } } },
    { $lookup: { from: "stock_holding_points", localField: "holdingPointId", foreignField: "_id", as: "point" } },
    { $unwind: "$point" },
    // Holding points reference a location; the location carries the warehouse (in-transit points have none).
    { $lookup: { from: "warehouse_locations", localField: "point.locationId", foreignField: "_id", as: "location" } },
    { $addFields: { warehouseId: { $first: "$location.warehouseId" } } },
    { $group: { _id: "$batchId", warehouseIds: { $addToSet: "$warehouseId" } } },
    { $lookup: { from: "product_batches", localField: "_id", foreignField: "_id", as: "batch" } },
    { $unwind: "$batch" },
    // The lot's first appearance in the system is used as its age.
    { $match: { "batch.createdAt": { $lte: cutoff } } },
    { $lookup: { from: "products", localField: "batch.productId", foreignField: "_id", as: "product" } },
    { $unwind: "$product" },
    { $sort: { "batch.createdAt": 1 } },
    { $project: { lot: "$batch.manufacturerLot", since: "$batch.createdAt", sku: "$product.sku", productName: "$product.name", warehouseIds: 1 } },
  ]);
  const visible = rows.filter((row) => row.warehouseIds.some((id) => !id || canAccessWarehouse(user, id)));
  return { count: visible.length, items: visible.slice(0, limit).map((row) => ({ id: String(row._id), lot: row.lot, sku: row.sku, productName: row.productName, since: row.since, href: `/lots/${row._id}` })) };
}

async function monthlyActivity() {
  const start = new Date();
  start.setUTCDate(1);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCMonth(start.getUTCMonth() - 11);
  const rows = await m.StockTransaction.aggregate([
    { $match: { occurredAt: { $gte: start } } },
    { $project: {
      month: { $dateToString: { format: "%Y-%m", date: "$occurredAt", timezone: "Asia/Ho_Chi_Minh" } },
      hasIn: { $anyElementTrue: [{ $map: { input: { $ifNull: ["$movements", []] }, as: "mv", in: { $and: [{ $not: ["$$mv.fromBalanceId"] }, { $ne: ["$$mv.toBalanceId", null] }] } } }] },
      hasOut: { $anyElementTrue: [{ $map: { input: { $ifNull: ["$movements", []] }, as: "mv", in: { $and: [{ $ne: ["$$mv.fromBalanceId", null] }, { $not: ["$$mv.toBalanceId"] }] } } }] },
    } },
    { $group: { _id: "$month", inbound: { $sum: { $cond: ["$hasIn", 1, 0] } }, outbound: { $sum: { $cond: ["$hasOut", 1, 0] } }, total: { $sum: 1 } } },
  ]);
  const byMonth = new Map(rows.map((row) => [row._id, row]));
  return Array.from({ length: 12 }, (_, index) => {
    const date = new Date(start);
    date.setUTCMonth(start.getUTCMonth() + index);
    const key = date.toISOString().slice(0, 7);
    const row = byMonth.get(key);
    return { month: key, inbound: row?.inbound ?? 0, outbound: row?.outbound ?? 0, internal: row ? row.total - row.inbound - row.outbound : 0 };
  });
}

// Approval-type decisions shown on the dashboard (19/12/2026). Routine postings by the warehouse (goods issues,
// receipts, picking) are not decisions and stay in the audit log. Each entry links to the decided document.
export const DECISION_ACTIONS = {
  REVIEW_REPLENISHMENT: { label: "Xét duyệt đề nghị nhập hàng", path: "/replenishments" },
  APPROVE_OTHER_RECEIPT: { label: "Xét duyệt phiếu nhập khác", path: "/receipts" },
  REVIEW_CR_REQUEST: { label: "Xét duyệt đề nghị khách trả", path: "/returns" },
  REVIEW_SR_REQUEST: { label: "Xét duyệt đề nghị trả nhà cung cấp", path: "/supplier-returns" },
  RECOUNT_STOCKTAKE_LINES: { label: "Yêu cầu đếm lại kiểm kê", path: "/stocktakes" },
  CLOSE_STOCKTAKE: { label: "Chốt chênh lệch kiểm kê", path: "/stocktakes" },
  DECIDE_DEFECT: { label: "Quyết định phương án hàng lỗi", path: "/defective-goods" },
  APPROVE_GOODS_ISSUE: { label: "Duyệt phiếu xuất kho", path: "/goods-issues" },
  OPENING_STOCK_POST: { label: "Ghi sổ tồn đầu kỳ", path: "/settings/opening-stocks" },
};

async function recentDecisions(limit) {
  const events = await m.AuditLog.find({ action: { $in: Object.keys(DECISION_ACTIONS) }, result: { $ne: "REJECTED" } })
    .sort({ occurredAt: -1 }).limit(limit).lean();
  const actors = await m.User.find({ _id: { $in: events.map((e) => e.actorId).filter(Boolean) } }).select("fullName").lean();
  return events.map((event) => {
    const decision = DECISION_ACTIONS[event.action];
    return {
      id: String(event._id), action: event.action, actionLabel: decision.label ?? ACTION_LABELS[event.action] ?? event.action,
      subjectType: event.subjectType, subjectLabel: SUBJECT_LABELS[event.subjectType] ?? event.subjectType, subjectId: String(event.subjectId),
      href: event.subjectId ? `${decision.path}/${encodeURIComponent(String(event.subjectId))}` : null,
      actor: actors.find((a) => String(a._id) === String(event.actorId))?.fullName ?? event.actorSnapshot?.username ?? "Hệ thống",
      occurredAt: event.occurredAt, reason: event.reason ?? null,
    };
  });
}

export async function ownerDashboard(user) {
  requirePermission(user, "dashboard:read");
  // Row counts come from the Administrator's system settings (25/11/2026); defaults are the former fixed numbers.
  const { settings } = await currentSystemSettings();
  const [queues, thresholds, holds, aging, activity, decisions, productCount, warehouseCount] = await Promise.all([
    workQueue(user, "owner", { samples: settings.dashboardApprovalItems }).then((result) => result.items),
    evaluateThresholds({ warehouseFilter: (id) => canAccessWarehouse(user, id), settings }),
    qualityHolds(user),
    agingLots(user, AGING_INVENTORY_THRESHOLD_DAYS, settings.dashboardAgingLotRows),
    monthlyActivity(),
    recentDecisions(settings.dashboardRecentDecisions),
    m.Product.countDocuments({ isActive: { $ne: false } }),
    m.Warehouse.countDocuments({ isActive: { $ne: false } }),
  ]);
  const lowStock = thresholds.filter((row) => row.status === "BELOW");
  return {
    generatedAt: new Date(),
    kpis: {
      pendingApprovals: queues.reduce((n, q) => n + q.count, 0),
      lowStockItems: lowStock.length,
      nearThresholdItems: thresholds.filter((row) => row.status === "NEAR").length,
      thresholdsConfigured: thresholds.length,
      qualityHoldLines: Object.values(holds).reduce((n, v) => n + v, 0),
      agingLots: aging.count,
      activeProducts: productCount,
      activeWarehouses: warehouseCount,
    },
    approvals: queues,
    warnings: {
      lowStock: lowStock.slice(0, settings.dashboardLowStockRows),
      qualityHolds: holds,
      agingLots: aging,
      agingThresholdDays: AGING_INVENTORY_THRESHOLD_DAYS,
    },
    monthlyActivity: activity,
    recentDecisions: decisions,
  };
}
