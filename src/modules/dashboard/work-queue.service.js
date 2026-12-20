import * as m from "../../models/runtime.js";
import { forbiddenError } from "../../shared/utils/ApiError.js";
import { hasPermission } from "../../shared/utils/access.js";
import { saigonDateOnly } from "../../shared/utils/domain.js";
import { COMMITTED_CUSTOMER_REQUEST_STATUSES } from "../../shared/utils/sales-commitments.js";
import { listIssues } from "../goods-issues/goods-issue.service.js";
import { listQuery as issueListQuery } from "../goods-issues/goods-issue.validation.js";
import { listReplenishments } from "../replenishments/replenishment.service.js";
import { listQuerySchema as replenishmentListQuery } from "../replenishments/replenishment.validation.js";
import { listPurchaseOrders } from "../purchase-orders/purchase-order.service.js";
import { listPurchaseOrdersSchema } from "../purchase-orders/purchase-order.validation.js";
import { listGoodsReceipts } from "../goods-receipts/goods-receipt.service.js";
import { listUnifiedReceiptsSchema } from "../goods-receipts/goods-receipt.validation.js";
import { list as listReturnWorkflows } from "../return-workflows/native.read.js";
import { listSchema as returnListSchema } from "../return-workflows/native.validation.js";
import { resources as returnResources } from "../return-workflows/native.shared.js";
import { listStocktakes } from "../stocktake-closure/stocktake-closure.service.js";
import { stocktakeListQuery } from "../stocktake-closure/stocktake-list.query.js";
import { listPutaways } from "../putaway/putaway.service.js";
import { putawayListQuery } from "../putaway/putaway.validation.js";
import { listLocationMovements } from "../location-movements/location-movement.service.js";
import { listSchema as relocationListSchema } from "../location-movements/location-movement.validation.js";
import { listCustomerRequests } from "../customer-requests/customer-request.read.service.js";
import { customerRequestListQuery } from "../customer-requests/customer-request.validation.js";

// Role work queues for the overview screens (19/12/2026). Each count is the `total` of the same list query the
// linked screen sends, so the number on the overview always equals what the filtered list shows. Owner approval
// queues need the approval permission; the other overviews use the list read permission so the Store Owner sees
// the same picture as the staff. Each list keeps its own checks and warehouse scope.

const STAFF_PREVIEW_LIMIT = 3;

function previewCaption(...names) {
  const name = names.find((value) => typeof value === "string" && value.trim());
  return name ? { caption: name.trim() } : {};
}

function deliveryPreview(row, fallbackName) {
  const status = row.workflowStatus;
  return {
    ...previewCaption(row.header?.customerName, fallbackName),
    ...(typeof status === "string" && status && { status }),
  };
}

function replenishmentPreview(row) {
  const neededOn = row.header?.neededOn && new Date(row.header.neededOn);
  return {
    ...previewCaption(row.createdByUser?.fullName, row.warehouse?.name),
    ...(neededOn && Number.isFinite(neededOn.getTime()) && { neededOn: saigonDateOnly(neededOn) }),
  };
}

function previewItems(rows, queue, limit) {
  return rows.slice(0, limit).map((row) => {
    const id = String(row.id ?? row._id);
    return {
      id, documentNo: row.documentNo ?? id, href: queue.detail(encodeURIComponent(id)),
      ...queue.preview?.(row),
    };
  });
}

// Query strings arrive as text; the list schemas parse them the same way here.
const paging = (limit) => ({ page: "1", limit: String(limit) });

// Each source keeps the read permission its list checks (receipt queues are all kind OTHER), so a queue is offered only when that list would answer.
const needs = (permission, read) => Object.assign(read, { permission });
const sources = {
  issues: (query) => needs("goods_issue:read", (user, limit) => listIssues(user, issueListQuery.parse({ ...query, ...paging(limit) }))),
  replenishments: (query) => needs("replenishment_request:read", (user, limit) => listReplenishments(user, replenishmentListQuery.parse({ ...query, ...paging(limit) }))),
  purchaseOrders: (query) => needs("purchase_order:read", (user, limit) => listPurchaseOrders(user, listPurchaseOrdersSchema.parse({ params: {}, body: {}, query: { ...query, ...paging(limit) } }).query)),
  receipts: (query) => needs("goods_receipt_other:read", (user, limit) => listGoodsReceipts(user, listUnifiedReceiptsSchema.parse({ params: {}, body: {}, query: { ...query, ...paging(limit) } }).query)),
  returns: (resource, query) => needs(returnResources[resource][1], (user, limit) => listReturnWorkflows(user, resource, returnListSchema.parse({ query: { ...query, ...paging(limit) } }).query)),
  stocktakes: (query) => needs("stocktake:read", (user, limit) => listStocktakes(user, stocktakeListQuery.parse({ ...query, ...paging(limit) }))),
  putaways: (query) => needs("stock_transfer:receive", (user, limit) => listPutaways(user, putawayListQuery.parse({ ...query, ...paging(limit) }))),
  relocations: (query) => needs("stock_relocation:read", (user, limit) => listLocationMovements(user, relocationListSchema.parse({ query: { ...query, ...paging(limit) } }).query)),
  customerRequests: (query) => needs("customer_request:read", (user, limit) => listCustomerRequests(user, customerRequestListQuery.parse({ ...query, ...paging(limit) }))),
};

/** Today in the store's timezone as YYYY-MM-DD; delivery dates are calendar days in Vietnam. */
export function storeToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}


/**
 * Queue definitions per overview. `access` lists the permissions, any of which opens the overview (the roles of its
 * FE route). `permission` is the action the queue leads to; the source adds the read permission of its list.
 * `href` opens the list with the same filter. Queues with `detail` can preview links from that same page of results.
 */
const VIEWS = {
  owner: {
    access: ["dashboard:read"],
    queues: (today) => [
      { key: "customer-requests", label: "Yêu cầu khách hàng chờ duyệt", hint: "Duyệt thay đổi hoặc trả lại cho Sales chỉnh sửa", permission: "customer_request:approve",
        href: "/customer-requests?status=pending_approval", detail: (id) => `/customer-requests/${id}`, read: sources.customerRequests({ status: "PENDING_APPROVAL" }) },
      { key: "replenishments", label: "Đề nghị nhập hàng chờ duyệt", hint: "Xem đề nghị của nhân viên bán hàng để duyệt, trả lại hoặc từ chối", permission: "replenishment_request:approve",
        href: "/replenishments?status=submitted", detail: (id) => `/replenishments/${id}`, read: sources.replenishments({ status: "SUBMITTED" }) },
      { key: "other-receipts", label: "Phiếu nhập khác chờ duyệt", hint: "Kho đã gửi, duyệt xong kho mới ghi sổ", permission: "goods_receipt_other:approve",
        href: "/receipts?status=pending_approval&kind=OTHER", detail: (id) => `/receipts/${id}`, read: sources.receipts({ kind: "OTHER", status: "PENDING_APPROVAL" }) },
      { key: "customer-returns", label: "Đề nghị khách trả chờ duyệt", hint: "Duyệt trước khi kho nhận hàng khách trả", permission: "customer_return:review",
        href: "/returns?status=PENDING_APPROVAL", detail: (id) => `/returns/${id}`, read: sources.returns("customer-returns", { status: "PENDING_APPROVAL", compact: "true" }) },
      { key: "supplier-returns", label: "Đề nghị trả nhà cung cấp chờ duyệt", hint: "Kế toán đã lập, duyệt xong kho mới xuất trả", permission: "supplier_return:review",
        href: "/supplier-returns?status=PENDING_APPROVAL", detail: (id) => `/supplier-returns/${id}`, read: sources.returns("supplier-returns", { status: "PENDING_APPROVAL" }) },
      { key: "stocktakes", label: "Phiếu kiểm kê chờ xử lý chênh lệch", hint: "Kho đã gửi kết quả đếm, cần đếm lại hoặc chốt", permission: "stock_adjustment:post",
        href: "/stocktakes?status=RECONCILING", detail: (id) => `/stocktakes/${id}`, read: sources.stocktakes({ status: "RECONCILING" }) },
    ],
  },
  warehouse: {
    access: ["stock_transfer:receive"],
    queues: (today) => [
      { key: "issues-today", label: "Phiếu cần giao hôm nay", hint: "Gồm phiếu chờ xuất và đang xuất dở", permission: "goods_issue:read",
        href: "/delivery-calendar", detail: (id) => `/goods-issues/${id}`, preview: (row) => deliveryPreview(row, row.customerRequest?.customerName),
        read: sources.issues({ status: "RELEASED,IN_PROGRESS", deliveryFrom: today, deliveryTo: today }) },
      { key: "issues-released", label: "Phiếu chờ xuất", hint: "Lấy hàng theo phiếu đã phát hành", permission: "goods_issue:read",
        href: "/goods-issues?status=RELEASED", read: sources.issues({ status: "RELEASED" }) },
      { key: "issues-in-progress", label: "Phiếu đang xuất dở", hint: "Đã lưu thay đổi khi lấy hàng, chưa bấm Xuất kho", permission: "goods_issue:read",
        href: "/goods-issues?status=IN_PROGRESS", read: sources.issues({ status: "IN_PROGRESS" }) },
      { key: "purchase-open", label: "Đơn mua chờ nhận hàng", hint: "Nhà cung cấp chưa giao, nhận hàng khi xe tới", permission: "purchase_order:read",
        href: "/purchase-orders?status=open", read: sources.purchaseOrders({ status: "OPEN" }) },
      { key: "purchase-partial", label: "Đơn mua đã nhận một phần", hint: "Còn hàng chưa nhận theo đơn", permission: "purchase_order:read",
        href: "/purchase-orders?status=partial", read: sources.purchaseOrders({ status: "PARTIAL" }) },
      { key: "putaway-open", label: "Lệnh cất hàng chờ cất", hint: "Hàng đã nhập vào khu tập kết, cần cất lên kệ", permission: "stock_transfer:receive",
        href: "/putaways?status=OPEN", read: sources.putaways({ status: "OPEN" }) },
      { key: "putaway-partial", label: "Lệnh cất hàng đã cất một phần", hint: "Còn hàng ở khu tập kết của lệnh", permission: "stock_transfer:receive",
        href: "/putaways?status=PARTIAL", read: sources.putaways({ status: "PARTIAL" }) },
      { key: "relocation-open", label: "Đơn chuyển vị trí chưa thực hiện", hint: "Chuyển hàng giữa các ô trong kho", permission: "stock_relocation:read",
        href: "/location-moves?status=OPEN", read: sources.relocations({ status: "OPEN" }) },
      { key: "relocation-partial", label: "Đơn chuyển vị trí đang làm dở", hint: "Đã chuyển một phần, còn lượng chưa chuyển", permission: "stock_relocation:read",
        href: "/location-moves?status=PARTIAL", read: sources.relocations({ status: "PARTIAL" }) },
      { key: "other-receipts-approved", label: "Phiếu nhập khác đã duyệt, chờ ghi sổ", hint: "Chủ cửa hàng đã duyệt, kho ghi sổ khi nhận hàng", permission: "goods_receipt_other:read",
        href: "/receipts?status=approved&kind=OTHER", read: sources.receipts({ kind: "OTHER", status: "APPROVED" }) },
      { key: "customer-returns-open", label: "Khách trả đã duyệt, chờ nhận hàng", hint: "Kiểm tra và nhận hàng khách mang tới", permission: "customer_return:read",
        href: "/returns?status=OPEN", read: sources.returns("customer-returns", { status: "OPEN", compact: "true" }) },
      { key: "supplier-returns-ready", label: "Trả nhà cung cấp chờ xuất hàng", hint: "Đã duyệt, kho lập phiếu xuất và lấy hàng", permission: "supplier_return:read",
        href: "/supplier-returns?status=READY", read: sources.returns("supplier-returns", { status: "READY" }) },
      { key: "stocktakes-planned", label: "Phiếu kiểm kê chờ kích hoạt", hint: "Kích hoạt để chụp số sổ và bắt đầu đếm", permission: "stocktake:read",
        href: "/stocktakes?status=PLANNED", read: sources.stocktakes({ status: "PLANNED" }) },
      { key: "stocktakes-counting", label: "Phiếu kiểm kê đang đếm", hint: "Đếm đủ các dòng rồi gửi kết quả", permission: "stocktake:read",
        href: "/stocktakes?status=COUNTING", read: sources.stocktakes({ status: "COUNTING" }) },
    ],
  },
  sales: {
    access: ["customer_request:create"],
    queues: (today) => [
      { key: "requests-today", label: "Yêu cầu cần giao hôm nay", hint: "Gồm yêu cầu đã xác nhận và giao một phần", permission: "customer_request:read",
        href: "/delivery-calendar", detail: (id) => `/customer-requests/${id}`, preview: deliveryPreview,
        read: sources.customerRequests({ status: COMMITTED_CUSTOMER_REQUEST_STATUSES.join(","), neededFrom: today, neededTo: today }) },
      { key: "requests-draft", label: "Yêu cầu khách hàng nháp", hint: "Kiểm tra khả dụng rồi xác nhận, hoặc lập đề nghị nhập hàng", permission: "customer_request:read",
        href: "/customer-requests?status=draft", read: sources.customerRequests({ status: "DRAFT" }) },
      { key: "requests-confirmed", label: "Yêu cầu đã xác nhận", hint: "Lập phiếu xuất cho lần giao tới", permission: "customer_request:read",
        href: "/customer-requests?status=confirmed", read: sources.customerRequests({ status: "CONFIRMED" }) },
      { key: "requests-partial", label: "Yêu cầu giao một phần", hint: "Còn hàng chưa giao, lập phiếu cho lần tiếp theo", permission: "customer_request:read",
        href: "/customer-requests?status=partial", read: sources.customerRequests({ status: "PARTIAL" }) },
      { key: "issues-draft", label: "Phiếu xuất nháp chưa phát hành", hint: "Kho chỉ thấy phiếu sau khi bạn phát hành", permission: "goods_issue:read",
        href: "/goods-issues?status=DRAFT", read: sources.issues({ status: "DRAFT" }) },
      { key: "replenishments-draft", label: "Đề nghị nhập hàng nháp hoặc bị trả lại", hint: "Sửa rồi gửi lại cho chủ cửa hàng duyệt", permission: "replenishment_request:read",
        href: "/replenishments?status=draft", read: sources.replenishments({ status: "DRAFT" }) },
      { key: "customer-returns-revision", label: "Đề nghị khách trả cần sửa", hint: "Chủ cửa hàng đã trả lại kèm lý do", permission: "customer_return:read",
        href: "/returns?status=REVISION_REQUIRED", read: sources.returns("customer-returns", { status: "REVISION_REQUIRED", compact: "true" }) },
    ],
  },
  accountant: {
    access: ["purchase_order:create", "dashboard:read"],
    queues: (today) => [
      { key: "replenishments-approved", label: "Đề nghị đã duyệt, chờ lập đơn mua", hint: "Lập đơn cho số lượng còn thiếu", permission: "purchase_order:read",
        href: "/replenishments?status=approved", detail: (id) => `/replenishments/${id}`, preview: replenishmentPreview,
        read: sources.replenishments({ status: "APPROVED", hasRemainingForPo: "true" }) },
      { key: "purchase-draft", label: "Đơn mua nháp", hint: "Hoàn thiện và phát hành đơn mua", permission: "purchase_order:read",
        href: "/purchase-orders?status=draft", read: sources.purchaseOrders({ status: "DRAFT" }) },
      { key: "purchase-open", label: "Đơn mua chờ nhận hàng", hint: "Theo dõi ngày giao với nhà cung cấp", permission: "purchase_order:read",
        href: "/purchase-orders?status=open", read: sources.purchaseOrders({ status: "OPEN" }) },
      { key: "purchase-partial", label: "Đơn mua đã nhận một phần", hint: "Theo dõi phần nhà cung cấp còn thiếu", permission: "purchase_order:read",
        href: "/purchase-orders?status=partial", read: sources.purchaseOrders({ status: "PARTIAL" }) },
      { key: "supplier-returns-revision", label: "Đề nghị trả nhà cung cấp cần sửa", hint: "Chủ cửa hàng đã trả lại kèm lý do", permission: "supplier_return:read",
        href: "/supplier-returns?status=REVISION_REQUIRED", read: sources.returns("supplier-returns", { status: "REVISION_REQUIRED" }) },
      { key: "supplier-returns-pending", label: "Đề nghị trả nhà cung cấp chờ duyệt", hint: "Đang chờ chủ cửa hàng duyệt", permission: "supplier_return:read",
        href: "/supplier-returns?status=PENDING_APPROVAL", read: sources.returns("supplier-returns", { status: "PENDING_APPROVAL" }) },
    ],
  },
};

export const WORK_QUEUE_VIEWS = Object.keys(VIEWS);

/** Owner approvals use the requested sample count. Staff previews have a fixed limit. */
export async function workQueue(user, view, { samples = 0, now = new Date() } = {}) {
  const definition = VIEWS[view];
  if (!definition) throw forbiddenError("Không có màn tổng quan này");
  if (!definition.access.some((permission) => hasPermission(user, permission))) throw forbiddenError("Bạn không có quyền xem màn tổng quan này");
  const today = storeToday(now);
  const queues = definition.queues(today).filter((queue) => [queue.permission, queue.read.permission].filter(Boolean).every((permission) => hasPermission(user, permission)));
  const items = await Promise.all(queues.map(async (queue) => {
    const limit = queue.detail ? (view === "owner" ? samples : STAFF_PREVIEW_LIMIT) : 0;
    const result = await queue.read(user, Math.max(1, limit));
    return {
      key: queue.key, label: queue.label, hint: queue.hint, href: queue.href, count: result.total ?? 0,
      ...(limit > 0 && { items: previewItems(result.items ?? [], queue, limit) }),
    };
  }));
  return { view, today, generatedAt: now, items };
}
