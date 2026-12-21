import * as m from "../../models/runtime.js";
import { notifyApprovers, notifySubmitter } from "../notifications/request-approval.js";
import { requiresCustomerRequestApproval } from "../../models/customer-request.model.js";
import { exact } from "../../models/model-utils.js";
import {
  ERROR_CODES,
  forbiddenError,
  validationError,
} from "../../shared/utils/ApiError.js";
import {
  requirePermission,
  requireWarehouseAccess,
} from "../../shared/utils/access.js";
import { appendAudit } from "../../shared/utils/audit.js";
import {
  findUom,
  isCartonLine,
  loadCartonCodes,
} from "../../shared/utils/conversions.js";
import {
  checkVersion,
  command,
  newId,
  same,
  saveVersion,
} from "../../shared/utils/document-command.js";
import {
  keepsItemConversion,
  makeItem,
} from "../../shared/utils/document-items.js";
import { saigonDateOnly } from "../../shared/utils/domain.js";
import { nextDocumentFields } from "../../shared/utils/document-number.js";
import { transaction } from "../../shared/utils/persistence.js";
import {
  addProductQuantity,
  assertNetDecrease,
  productAvailability,
} from "../../shared/utils/product-availability.js";
import {
  lineQuantities,
  OPEN_SALES_ISSUE_STATUSES,
  salesGoodsIssues,
} from "../../shared/utils/sales-commitments.js";
import { remainingReservation } from "../../shared/utils/stock.js";
import { releaseReservationTree } from "../../shared/utils/stock-reservation-tree.js";
import {
  authorizeCustomerRequestRead,
  authorizeCustomerRequestWrite,
  authorizeSalesFulfillment,
  salesIssueWarehouse,
} from "./customer-request.access.js";
import {
  customerRequestSnapshot,
  snapshotChanges,
} from "./customer-request.snapshot.js";

function draftHeader(input, saved) {
  const unchanged =
    saved?.neededOn && saigonDateOnly(saved.neededOn) === input.neededOn;
  if (!unchanged && input.neededOn < saigonDateOnly()) {
    throw validationError("Ngày giao dự kiến không được trước hôm nay");
  }
  return {
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    deliveryAddressSnapshot: input.deliveryAddress,
    neededOn: new Date(`${input.neededOn}T00:00:00+07:00`),
  };
}

async function resolveDraftItem(line, lineNo, session, previous, cartonCodes) {
  // Match RR carton validation even when a saved UOM has left the catalogue.
  const kept = keepsItemConversion(line, previous);
  const enteredUom = await findUom(
    line.enteredUnit,
    session,
    kept ? { required: false } : {},
  );
  const carton = kept
    ? isCartonLine(previous, cartonCodes)
    : enteredUom.isCarton;
  if (carton && !exact(line.enteredQty).isInteger()) {
    const label = enteredUom?.name?.toLocaleLowerCase("vi-VN");
    throw validationError(
      label
        ? `Số ${label} phải là số nguyên`
        : "Số lượng đóng gói phải là số nguyên",
    );
  }

  const item = await makeItem(line, lineNo, session, {
    previous,
    enteredUom,
    lineKind: "CUSTOMER_REQUEST",
    purchasing: true,
  });
  return { item, carton };
}

async function buildDraftItems(lines, session, previous = []) {
  const oldById = new Map(previous.map((item) => [String(item._id), item]));
  const lineIds = new Set();
  const productIds = new Set();
  const cartonCodes = previous.length
    ? await loadCartonCodes(session)
    : undefined;
  const items = [];

  for (const [index, line] of lines.entries()) {
    const old = oldById.get(line.id);
    if (line.id && (!old || lineIds.has(line.id))) {
      throw validationError("Dòng hàng không thuộc yêu cầu hoặc bị trùng");
    }
    if (line.id) lineIds.add(line.id);
    if (productIds.has(line.productId)) {
      throw validationError("Mỗi sản phẩm chỉ nhập một dòng");
    }
    productIds.add(line.productId);

    const { item } = await resolveDraftItem(
      line,
      index + 1,
      session,
      old,
      cartonCodes,
    );
    items.push({
      ...item,
      unitSellingPrice: "0",
      lineAmount: "0",
      details: {},
    });
  }
  return items;
}

function salesAvailabilityLine({ productId, qtyBase, enteredQty }, carton) {
  const base = exact(qtyBase);
  return {
    productId: String(productId),
    orderedBase: base,
    displayQtyBase: base,
    displayEnteredQty: exact(enteredQty),
    carton,
  };
}

function formatAvailability(lines, stockByProduct) {
  return lines.map(
    ({ productId, orderedBase, displayQtyBase, displayEnteredQty, carton }) => {
      const {
        onHand,
        staging,
        storage,
        projected,
        otherUse,
        committed,
        incoming,
        available: availableBase,
        incomingDocs,
        lotsByWarehouse,
      } = stockByProduct.get(productId);
      const maxSingleLot = [...lotsByWarehouse.values()]
        .flatMap((lots) => [...lots.values()])
        .reduce((max, qty) => (qty.gt(max) ? qty : max), exact(0));
      const physicalSupply = projected.minus(incoming);
      const incomingNeeded = orderedBase.minus(
        physicalSupply.gt(0) ? physicalSupply : 0,
      );
      const shortageBase = orderedBase.gt(availableBase)
        ? orderedBase.minus(availableBase)
        : exact("0");
      const shortageInUnit = shortageBase
        .times(displayEnteredQty)
        .div(displayQtyBase);
      return {
        productId,
        orderedBase: orderedBase.toFixed(),
        stagingBase: staging.toFixed(),
        storageBase: storage.toFixed(),
        projectedBase: projected.toFixed(),
        replenishmentShortageBase: orderedBase.gt(projected)
          ? orderedBase.minus(projected).toFixed()
          : "0",
        onHandBase: onHand.toFixed(),
        otherUseBase: otherUse.toFixed(),
        committedBase: committed.toFixed(),
        incomingBase: incoming.toFixed(),
        availableBase: availableBase.toFixed(),
        incomingDocs,
        maxSingleLotBase: maxSingleLot.toFixed(),
        incomingNeededBase: incomingNeeded.gt(0)
          ? incomingNeeded.toFixed()
          : "0",
        shortageBase: shortageBase.toFixed(),
        shortageInEnteredUnit: (carton
          ? shortageInUnit.ceil()
          : shortageInUnit.toDecimalPlaces(6)
        ).toFixed(),
      };
    },
  );
}

export async function checkSalesAvailability(user, input) {
  requirePermission(user, "customer_request:create");
  return transaction(async (session) => {
    if (input.excludeOrderId) {
      await authorizeCustomerRequestWrite(input.excludeOrderId, user, session);
    }
    const grouped = new Map();
    for (const [index, line] of input.lines.entries()) {
      const { item, carton } = await resolveDraftItem(line, index + 1, session);
      const current = salesAvailabilityLine(item, carton);
      const previous = grouped.get(current.productId);
      if (!previous) grouped.set(current.productId, current);
      else
        previous.orderedBase = previous.orderedBase.plus(current.orderedBase);
    }
    return formatAvailability(
      [...grouped.values()],
      await productAvailability([...grouped.keys()], session, input),
    );
  });
}

export function createCustomerRequest(user, input) {
  return command(
    user,
    "CREATE_CUSTOMER_REQUEST",
    "customer_request:create",
    null,
    input,
    authorizeCustomerRequestWrite,
    async (session, actor) => {
      const header = draftHeader(input);
      const { warehouseId, error } = await salesIssueWarehouse(actor, session);
      if (error) throw error;
      const numbers = await nextDocumentFields(
        m.CustomerRequest,
        "CRQ",
        null,
        session,
      );
      const reference = new m.ExternalReference({
        sourceSystem: "PAPER",
        referenceNo: numbers.documentNo,
        referenceKind: "CUSTOMER_REQUEST",
        correlationId: `crq:${newId()}`,
        items: [],
      });
      const order = new m.CustomerRequest({
        ...numbers,
        workflowStatus: "DRAFT",
        requiresApproval: false,
        version: 1,
        createdBy: actor._id,
        externalReferenceIds: [reference._id],
        header: { ...header, warehouseId, externalReferenceId: reference._id },
        note: input.note,
        items: await buildDraftItems(input.lines, session),
        orderAmount: "0",
        currencyCode: "VND",
      });
      await reference.save({ session });
      await order.save({ session });
      return {
        document: order,
        auditChanges: await snapshotChanges(null, order, session),
      };
    },
  );
}

async function applyDraft(order, input, session) {
  if (order.workflowStatus !== "DRAFT")
    throw validationError("Đơn không còn ở trạng thái Nháp");
  if (!input) return;
  const header = draftHeader(input, order.header);
  order.items = await buildDraftItems(input.lines, session, order.items);
  order.header.set(header);
  order.note = input.note ?? null;
  markEdited(order);
}

function markEdited(order) {
  order.requiresApproval = true;
  if (order.reviewStatus === "REVISION_REQUIRED") return;
  order.reviewStatus = null;
  order.reviewPurpose = null;
  order.reviewReason = null;
}

function submitChanges(order, purpose) {
  order.workflowStatus = "PENDING_APPROVAL";
  order.requiresApproval = true;
  order.reviewStatus = "PENDING";
  order.reviewPurpose = purpose;
  order.reviewReason = null;
}

export function updateDraftCustomerRequest(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "UPDATE_CUSTOMER_REQUEST",
    "customer_request:update",
    async (order, session) => {
      await applyDraft(order, input, session);
      if (input.submitForPurchase) submitChanges(order, "PURCHASE");
    },
  );
}

function orderCommand(
  user,
  id,
  input,
  code,
  permission,
  work,
  authorize = authorizeCustomerRequestWrite,
) {
  return command(
    user,
    code,
    permission,
    id,
    input,
    authorize,
    async (session, actor) => {
      const order = await authorize(id, actor, session);
      checkVersion(order, input.expectedVersion);
      const statusBefore = order.workflowStatus;
      const before = customerRequestSnapshot(order);
      const extra = await work(order, session, actor);
      order.updatedBy = actor._id;
      const document = await saveVersion(order, input.expectedVersion, session);
      return {
        document,
        ...(document.workflowStatus === "PENDING_APPROVAL" && { notify: notifyApprovers }),
        auditChanges: await snapshotChanges(before, document, session),
        versionBefore: input.expectedVersion,
        statusBefore,
        ...extra,
      };
    },
  );
}

async function checkConfirmationStock(order, session) {
  const cartonCodes = await loadCartonCodes(session);
  const lines = order.items.map((item) =>
    salesAvailabilityLine(item, isCartonLine(item, cartonCodes)),
  );
  const ordered = new Map();
  for (const line of lines)
    addProductQuantity(ordered, line.productId, line.orderedBase);
  await assertNetDecrease(ordered, session, {
    excludeOrderId: order._id,
    code: ERROR_CODES.SALES_SHORTAGE,
    formatLines: (stock) => formatAvailability(lines, stock),
  });
}

function confirmOrder(order, actor) {
  order.workflowStatus = "CONFIRMED";
  order.requiresApproval = false;
  order.confirmedAt = new Date();
  order.confirmedBy = actor._id;
}

export function confirmCustomerRequest(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CONFIRM_CUSTOMER_REQUEST",
    "customer_request:update",
    async (order, session, actor) => {
      // Validate availability against the submitted lines before committing either change.
      await applyDraft(order, input.draft, session);
      await checkConfirmationStock(order, session);
      if (requiresCustomerRequestApproval(order))
        submitChanges(order, "CONFIRM");
      else confirmOrder(order, actor);
    },
  );
}

function reviewChanges(user, id, input, action, decide) {
  return orderCommand(
    user,
    id,
    input,
    action,
    "customer_request:approve",
    async (order, session, actor) => {
      if (
        order.workflowStatus !== "PENDING_APPROVAL" ||
        order.reviewStatus !== "PENDING"
      )
        throw validationError("Yêu cầu khách hàng không ở trạng thái chờ duyệt");
      if (same(order.createdBy, actor._id) || same(order.updatedBy, actor._id))
        throw forbiddenError(
          "Người duyệt phải khác người lập và người gửi duyệt",
        );
      // The submitter may be another Sales user in the creator's warehouse.
      const submittedBy = order.updatedBy;
      const result = await decide(order, session, actor);
      return { ...result, notify: notifySubmitter(submittedBy, result?.reason) };
    },
    (orderId, actor, session) =>
      authorizeCustomerRequestRead(actor, orderId, session),
  );
}

export function approveCustomerRequest(user, id, input) {
  return reviewChanges(
    user,
    id,
    input,
    "APPROVE_CUSTOMER_REQUEST",
    async (order, session, actor) => {
      if (order.reviewPurpose === "CONFIRM") {
        // A pending request has not committed stock. Other orders may have consumed it.
        await checkConfirmationStock(order, session);
        confirmOrder(order, actor);
      } else if (order.reviewPurpose === "PURCHASE") {
        order.workflowStatus = "DRAFT";
        order.requiresApproval = false;
      } else {
        throw validationError("Không xác định được mục đích gửi duyệt");
      }
      order.reviewStatus = "APPROVED";
      order.reviewReason = null;
    },
  );
}

export function requestCustomerRequestRevision(user, id, input) {
  return reviewChanges(
    user,
    id,
    input,
    "REQUEST_CUSTOMER_REQUEST_REVISION",
    (order) => {
      order.workflowStatus = "DRAFT";
      order.requiresApproval = true;
      order.reviewStatus = "REVISION_REQUIRED";
      order.reviewReason = input.reason;
      return { reason: input.reason };
    },
  );
}

async function releaseOrderReservations(order, actor, session) {
  const demand = {
    "demandRef.documentType": "customer_requests",
    "demandRef.documentId": order._id,
  };
  const roots = await m.StockReservation.find({
    ...demand,
    previousReservationId: null,
  })
    .select("_id")
    .session(session)
    .lean();
  for (const root of roots)
    await releaseReservationTree(root._id, null, actor, session);

  const reservations = await m.StockReservation.find(demand)
    .session(session)
    .lean();
  if (reservations.some((row) => remainingReservation(row).gt(0))) {
    throw validationError("Không thể nhả hết lượng hàng đã giữ của yêu cầu");
  }
}

// 19/12/2026 (user decision): editing a confirmed request (back to draft) or cancelling it also cancels its goods
// issues still in Draft or Waiting (RELEASED), on which nothing has been done yet. Once the warehouse has saved one
// (IN_PROGRESS) or posted it, the request can no longer be edited or cancelled.
const UNTOUCHED_ISSUE_STATUSES = ["DRAFT", "RELEASED"];

async function cancelUntouchedIssues(order, actor, reason, session) {
  const issues = await m.SalesGoodsIssue.find({
    "header.customerRequestId": order._id,
    workflowStatus: { $ne: "CANCELLED" },
  }).session(session);
  for (const issue of issues)
    requireWarehouseAccess(actor, issue.header.warehouseId);
  const started = issues.find(
    (issue) => !UNTOUCHED_ISSUE_STATUSES.includes(issue.workflowStatus),
  );
  if (started) {
    throw validationError(
      `Kho đã xử lý phiếu xuất ${started.documentNo}, không thể sửa hoặc hủy yêu cầu khách hàng`,
    );
  }

  const cancelledAt = new Date();
  for (const issue of issues) {
    const holds = await m.StockReservation.find({
      "executionRef.documentType": "sales_goods_issues",
      "executionRef.documentId": issue._id,
    }).session(session);
    for (const hold of holds) {
      const open = remainingReservation(hold);
      if (!open.gt(0)) continue;
      hold.releasedQty = exact(hold.releasedQty).plus(open).toFixed();
      hold.updatedBy = actor._id;
      await saveVersion(hold, hold.version, session);
      await m.InventoryBalance.updateOne(
        { _id: hold.balanceId },
        { $inc: { version: 1 } },
        { session },
      );
    }

    const versionBefore = issue.version;
    const statusBefore = issue.workflowStatus;
    issue.workflowStatus = "CANCELLED";
    issue.cancelledBy = actor._id;
    issue.cancelledAt = cancelledAt;
    issue.cancelReason = reason;
    issue.updatedBy = actor._id;
    const saved = await saveVersion(issue, versionBefore, session);
    // The issue's own history shows who cancelled it and why, as when it is cancelled on its own.
    await appendAudit({
      actorId: actor._id,
      action: "CANCEL_GOODS_ISSUE",
      entityType: "sales_goods_issues",
      entityId: issue._id,
      versionBefore,
      versionAfter: saved.version,
      changes: [{ field: "workflowStatus", before: statusBefore, after: saved.workflowStatus }],
      details: { reason },
      warehouseIds: issue.header?.warehouseId ? [issue.header.warehouseId] : [],
      session,
    });
  }
  return issues.map((issue) => ({
    documentType: "sales_goods_issues",
    documentId: issue._id,
    revision: issue.version,
  }));
}

export function reopenCustomerRequest(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "REOPEN_CUSTOMER_REQUEST",
    "customer_request:update",
    async (order, session, actor) => {
      if (order.workflowStatus !== "CONFIRMED")
        throw validationError("Đơn không còn ở trạng thái Đã xác nhận");

      const resultRefs = await cancelUntouchedIssues(
        order,
        actor,
        `Sửa yêu cầu khách hàng ${order.documentNo}`,
        session,
      );
      await releaseOrderReservations(order, actor, session);
      // saveVersion sets fields from the document, so clearing stored fields needs an explicit unset.
      await m.CustomerRequest.updateOne(
        { _id: order._id },
        { $unset: { confirmedAt: "", confirmedBy: "" } },
        { session },
      );
      order.confirmedAt = undefined;
      order.confirmedBy = undefined;
      order.workflowStatus = "DRAFT";
      markEdited(order);
      return { resultRefs };
    },
  );
}

export function cancelCustomerRequest(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CANCEL_CUSTOMER_REQUEST",
    "customer_request:cancel",
    async (order, session, actor) => {
      if (!["DRAFT", "CONFIRMED"].includes(order.workflowStatus)) {
        throw validationError("Chỉ có thể hủy yêu cầu Nháp hoặc Đã xác nhận");
      }
      let resultRefs = [];
      if (order.workflowStatus === "CONFIRMED") {
        resultRefs = await cancelUntouchedIssues(
          order,
          actor,
          `Hủy yêu cầu khách hàng ${order.documentNo}: ${input.reason}`.slice(
            0,
            2000,
          ),
          session,
        );
        await releaseOrderReservations(order, actor, session);
      }
      order.workflowStatus = "CANCELLED";
      order.cancelledAt = new Date();
      order.cancelledBy = actor._id;
      order.cancelReason = input.reason;
      return { reason: input.reason, resultRefs };
    },
  );
}

export function closeShortCustomerRequest(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CLOSE_SHORT_CUSTOMER_REQUEST",
    "customer_request:update",
    async (order, session, actor) => {
      if (order.workflowStatus !== "PARTIAL")
        throw validationError("Chỉ chốt thiếu yêu cầu đã giao một phần");
      const issues = await salesGoodsIssues(order, session)
        .select("workflowStatus items")
        .lean();
      if (
        issues.some((issue) =>
          OPEN_SALES_ISSUE_STATUSES.includes(issue.workflowStatus),
        )
      )
        throw validationError(
          "Yêu cầu khách hàng vẫn có phiếu xuất kho chưa xuất",
        );
      const quantities = await lineQuantities(order, session, { issues });
      for (const item of order.items) {
        const left = quantities.get(String(item._id)).outstandingQtyBase;
        item.closedShortQtyBase = left.gt(0) ? left.toFixed() : "0";
      }
      order.workflowStatus = "COMPLETED";
      order.shortClosedAt = new Date();
      order.shortClosedBy = actor._id;
      order.shortCloseReason = input.reason;
      return { reason: input.reason };
    },
    authorizeSalesFulfillment,
  );
}
