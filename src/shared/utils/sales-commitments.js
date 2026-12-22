import {
  CustomerRequest,
  SalesGoodsIssue,
  FailedDeliveryReceipt,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { effectiveQuantities } from "./stock-ledger-read.js";
import { same } from "./document-command.js";
import { isCartonLine } from "./conversions.js";

export const COMMITTED_CUSTOMER_REQUEST_STATUSES = ["CONFIRMED", "PARTIAL"];
// 19/12/2026: a sales issue holds stock until it is posted or cancelled. DRAFT is seen only by its creator;
// RELEASED ("Chờ xuất") and IN_PROGRESS ("Đang xuất", saved by the warehouse) are the warehouse's queue.
export const WAREHOUSE_SALES_ISSUE_STATUSES = ["RELEASED", "IN_PROGRESS"];
export const OPEN_SALES_ISSUE_STATUSES = [
  "DRAFT",
  ...WAREHOUSE_SALES_ISSUE_STATUSES,
];

export function committedOrders(productIds, session, excludeOrderId) {
  return CustomerRequest.find({
    workflowStatus: { $in: COMMITTED_CUSTOMER_REQUEST_STATUSES },
    "items.productId": { $in: productIds },
    ...(excludeOrderId && { _id: { $ne: excludeOrderId } }),
  })
    .select(
      "items._id items.productId items.qtyBase items.closedShortQtyBase items.productNameSnapshot createdBy documentNo version header.warehouseId",
    )
    .session(session)
    .lean();
}

export async function netIssuedByLine(issues, session) {
  const posted = issues.filter((issue) => issue.workflowStatus === "POSTED");
  const issueToOrderLine = new Map(
    posted.flatMap((issue) =>
      issue.items
        .filter((row) => row.customerRequestItemId)
        .map((row) => [String(row._id), String(row.customerRequestItemId)]),
    ),
  );
  const issued = await effectiveQuantities(posted, session, {
    direction: "fromBalanceId",
  });
  const receipts = issueToOrderLine.size
    ? await FailedDeliveryReceipt.find({
        workflowStatus: "POSTED",
        "items.details.salesIssueLineId": { $in: [...issueToOrderLine.keys()] },
      })
        .select("items._id items.details.salesIssueLineId")
        .session(session)
        .lean()
    : [];
  const returned = await effectiveQuantities(receipts, session, {
    direction: "toBalanceId",
  });

  const result = new Map();
  for (const issue of issues)
    for (const row of issue.items) {
      if (!row.customerRequestItemId) continue;
      const key = String(row.customerRequestItemId);
      const quantity =
        issue.workflowStatus === "POSTED"
          ? (issued.get(String(row._id)) ?? 0)
          : String(row.qtyBase);
      result.set(key, (result.get(key) ?? exact(0)).plus(quantity));
    }
  for (const receipt of receipts)
    for (const row of receipt.items) {
      const key = issueToOrderLine.get(String(row.details?.salesIssueLineId));
      if (key)
        result.set(
          key,
          result.get(key).minus(returned.get(String(row._id)) ?? 0),
        );
    }
  return result;
}

export async function postedOrderQuantities(orders, session) {
  if (!orders.length) return new Map();
  const issues = await SalesGoodsIssue.find({
    workflowStatus: "POSTED",
    "items.customerRequestItemId": {
      $in: orders.flatMap((order) => order.items.map((row) => row._id)),
    },
  })
    .select("workflowStatus items._id items.customerRequestItemId")
    .session(session)
    .lean();
  return netIssuedByLine(issues, session);
}

export function remainingSalesQuantity(_order, item, used = 0) {
  return exact(item.qtyBase)
    .minus(used)
    .minus(exact(item.closedShortQtyBase ?? 0));
}

export function salesGoodsIssues(order, session) {
  return SalesGoodsIssue.find({
    "header.customerRequestId": order._id,
  }).session(session);
}

export async function lineQuantities(
  order,
  session,
  { postingIssue, issues } = {},
) {
  issues ??= await salesGoodsIssues(order, session).lean();
  const otherIssues = issues.filter(
    (issue) => !same(issue._id, postingIssue?._id),
  );
  const issued = await netIssuedByLine(
    otherIssues.filter((issue) => issue.workflowStatus === "POSTED"),
    session,
  );
  const picking = new Map();
  const lots = new Map();
  for (const issue of otherIssues.filter((issue) =>
    OPEN_SALES_ISSUE_STATUSES.includes(issue.workflowStatus),
  )) {
    for (const row of issue.items) {
      if (!row.customerRequestItemId) continue;
      const id = String(row.customerRequestItemId);
      picking.set(id, (picking.get(id) ?? exact(0)).plus(String(row.qtyBase)));
      if (!lots.has(id)) lots.set(id, new Set());
      if (row.lotId) lots.get(id).add(String(row.lotId));
    }
  }
  for (const row of postingIssue?.items ?? []) {
    const id = String(row.customerRequestItemId);
    issued.set(id, (issued.get(id) ?? exact(0)).plus(String(row.qtyBase)));
  }

  return new Map(
    order.items.map((item) => {
      const id = String(item._id);
      const issuedQtyBase = issued.get(id) ?? exact(0);
      const pickingQtyBase = picking.get(id) ?? exact(0);
      const outstandingQtyBase = remainingSalesQuantity(
        order,
        item,
        issuedQtyBase,
      );
      return [
        id,
        {
          orderedQtyBase: exact(item.qtyBase),
          issuedQtyBase,
          pickingQtyBase,
          closedShortQtyBase: exact(item.closedShortQtyBase ?? 0),
          outstandingQtyBase,
          orderableQtyBase: outstandingQtyBase.minus(pickingQtyBase),
          draftLotCount: lots.get(id)?.size ?? 0,
        },
      ];
    }),
  );
}

export const cartonFactor = (item, cartonCodes) =>
  isCartonLine(item, cartonCodes) ? exact(item.baseUnitsPerUnit) : null;

// Làm tròn xuống lượng tồn rảnh thành bội số thùng nguyên theo hệ số thùng (không phải "miễn phí thùng").
export function cartonFree(free, factor) {
  return factor ? free.div(factor).floor().mul(factor) : free;
}

export async function committedByProduct(
  productIds,
  session,
  { excludeOrderId } = {},
) {
  const orders = await committedOrders(productIds, session, excludeOrderId);
  const issued = await postedOrderQuantities(orders, session);
  const requested = new Set(productIds.map(String));
  const result = new Map();
  for (const order of orders)
    for (const item of order.items) {
      const productId = String(item.productId);
      if (!requested.has(productId)) continue;
      const left = remainingSalesQuantity(
        order,
        item,
        issued.get(String(item._id)),
      );
      if (left.gt(0))
        result.set(productId, (result.get(productId) ?? exact(0)).plus(left));
    }
  return result;
}
