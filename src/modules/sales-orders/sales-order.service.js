import * as m from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { ERROR_CODES, validationError } from "../../shared/utils/ApiError.js";
import { requirePermission } from "../../shared/utils/access.js";
import {
  findUom,
  isCartonLine,
  loadCartonCodes,
} from "../../shared/utils/conversions.js";
import {
  checkVersion,
  command,
  newId,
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
  salesGoodsIssues,
} from "../../shared/utils/sales-commitments.js";
import { remainingReservation } from "../../shared/utils/stock.js";
import { releaseReservationTree } from "../../shared/utils/stock-reservation-tree.js";
import {
  authorizeOwnedSalesOrder,
  authorizeSalesFulfillment,
} from "./sales-order.access.js";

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
    lineKind: "SALES_ORDER",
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
      throw validationError("Dòng hàng không thuộc đơn hoặc bị trùng");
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
  requirePermission(user, "sales_order:create");
  return transaction(async (session) => {
    if (input.excludeOrderId) {
      await authorizeOwnedSalesOrder(input.excludeOrderId, user, session);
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

export function createSalesOrder(user, input) {
  return command(
    user,
    "CREATE_SALES_ORDER",
    "sales_order:create",
    null,
    input,
    authorizeOwnedSalesOrder,
    async (session, actor) => {
      const header = draftHeader(input);
      const numbers = await nextDocumentFields(
        m.SalesOrder,
        "SO",
        null,
        session,
      );
      const reference = new m.ExternalReference({
        sourceSystem: "PAPER",
        referenceNo: numbers.documentNo,
        referenceKind: "SALES_ORDER",
        correlationId: `so:${newId()}`,
        items: [],
      });
      const order = new m.SalesOrder({
        ...numbers,
        workflowStatus: "DRAFT",
        version: 1,
        createdBy: actor._id,
        externalReferenceIds: [reference._id],
        header: { ...header, externalReferenceId: reference._id },
        note: input.note,
        items: await buildDraftItems(input.lines, session),
        orderAmount: "0",
        currencyCode: "VND",
      });
      await reference.save({ session });
      await order.save({ session });
      return { document: order };
    },
  );
}

export function updateDraftSalesOrder(user, id, input) {
  return command(
    user,
    "UPDATE_SALES_ORDER",
    "sales_order:update",
    id,
    input,
    authorizeOwnedSalesOrder,
    async (session, actor) => {
      const order = await authorizeOwnedSalesOrder(id, actor, session);
      checkVersion(order, input.expectedVersion);
      const statusBefore = order.workflowStatus;
      if (statusBefore !== "DRAFT") {
        throw validationError("Đơn không còn ở trạng thái Nháp");
      }

      const header = draftHeader(input, order.header);
      order.items = await buildDraftItems(input.lines, session, order.items);
      order.header.set(header);
      order.note = input.note ?? null;
      order.updatedBy = actor._id;
      return {
        document: await saveVersion(order, input.expectedVersion, session),
        versionBefore: input.expectedVersion,
        statusBefore,
      };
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
  authorize = authorizeOwnedSalesOrder,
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
      const extra = await work(order, session, actor);
      order.updatedBy = actor._id;
      const document = await saveVersion(order, input.expectedVersion, session);
      return {
        document,
        versionBefore: input.expectedVersion,
        statusBefore,
        ...extra,
      };
    },
  );
}

export function confirmSalesOrder(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CONFIRM_SALES_ORDER",
    "sales_order:update",
    async (order, session, actor) => {
      if (order.workflowStatus !== "DRAFT")
        throw validationError("Đơn không còn ở trạng thái Nháp");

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
      order.workflowStatus = "CONFIRMED";
      order.confirmedAt = new Date();
      order.confirmedBy = actor._id;
    },
  );
}

async function releaseOrderReservations(order, actor, session) {
  const demand = {
    "demandRef.documentType": "sales_orders",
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
    throw validationError("Không thể nhả hết lượng hàng đã giữ của đơn");
  }
}

async function assertNoActiveIssue(order, session) {
  if (
    await m.SalesGoodsIssue.exists({
      "header.salesOrderId": order._id,
      workflowStatus: { $ne: "CANCELLED" },
    }).session(session)
  ) {
    throw validationError("Đơn bán đang có phiếu xuất kho");
  }
}

export function reopenSalesOrder(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "REOPEN_SALES_ORDER",
    "sales_order:update",
    async (order, session, actor) => {
      if (order.workflowStatus !== "CONFIRMED")
        throw validationError("Đơn không còn ở trạng thái Đã xác nhận");

      await assertNoActiveIssue(order, session);
      await releaseOrderReservations(order, actor, session);
      // saveVersion sets fields from the document, so clearing stored fields needs an explicit unset.
      await m.SalesOrder.updateOne(
        { _id: order._id },
        { $unset: { confirmedAt: "", confirmedBy: "" } },
        { session },
      );
      order.confirmedAt = undefined;
      order.confirmedBy = undefined;
      order.workflowStatus = "DRAFT";
    },
  );
}

export function cancelSalesOrder(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CANCEL_SALES_ORDER",
    "sales_order:cancel",
    async (order, session, actor) => {
      if (!["DRAFT", "CONFIRMED"].includes(order.workflowStatus)) {
        throw validationError("Chỉ có thể hủy đơn Nháp hoặc Đã xác nhận");
      }
      if (order.workflowStatus === "CONFIRMED") {
        await assertNoActiveIssue(order, session);
        await releaseOrderReservations(order, actor, session);
      }
      order.workflowStatus = "CANCELLED";
      order.cancelledAt = new Date();
      order.cancelledBy = actor._id;
      order.cancelReason = input.reason;
      return { reason: input.reason };
    },
  );
}

export function closeShortSalesOrder(user, id, input) {
  return orderCommand(
    user,
    id,
    input,
    "CLOSE_SHORT_SALES_ORDER",
    "sales_order:update",
    async (order, session, actor) => {
      if (order.workflowStatus !== "PARTIAL")
        throw validationError("Chỉ chốt thiếu đơn đã giao một phần");
      const issues = await salesGoodsIssues(order, session)
        .select("workflowStatus items")
        .lean();
      if (issues.some((issue) => issue.workflowStatus === "DRAFT"))
        throw validationError("Đơn bán vẫn có phiếu xuất kho Nháp");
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
