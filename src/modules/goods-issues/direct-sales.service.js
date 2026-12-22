import * as s from "../return-workflows/native.shared.js";
import { effectiveQuantities } from "../../shared/utils/stock-ledger-read.js";
import { currentRole } from "../../shared/utils/userRole.js";
import { nextDocumentFields } from "../../shared/utils/document-number.js";
import { copyItem, sourceLink } from "../../shared/utils/document-copy.js";
import { addProductQuantity } from "../../shared/utils/product-availability.js";
import { ERROR_CODES, scopeError } from "../../shared/utils/ApiError.js";
import {
  canAccessWarehouse,
  hasPermission,
} from "../../shared/utils/access.js";
import { loadCartonCodes } from "../../shared/utils/conversions.js";
import { findUnit } from "../../shared/utils/units.js";
import { dto } from "../../shared/utils/persistence.js";
import {
  freeQuantity,
  guardLocations,
  remainingReservation,
} from "../../shared/utils/stock.js";
import {
  cartonFactor,
  cartonFree,
  COMMITTED_CUSTOMER_REQUEST_STATUSES,
  lineQuantities,
  OPEN_SALES_ISSUE_STATUSES,
  WAREHOUSE_SALES_ISSUE_STATUSES,
} from "../../shared/utils/sales-commitments.js";
import { saigonDateOnly } from "../../shared/utils/domain.js";
import {
  authorizeCustomerRequestRead,
  authorizeSalesFulfillment,
  canViewCustomerRequestIssue,
  salesIssueWarehouse,
} from "../customer-requests/customer-request.access.js";
import {
  customerRequestProgress,
  progressChanges,
} from "../customer-requests/customer-request.snapshot.js";
import {
  issueLineHolds,
  createIssueLineHold,
  releaseIssueLineHolds,
} from "./direct-sales-holds.js";
import {
  sellableBalances,
  sortByWarehouseLotAge,
} from "../../shared/utils/sellable-stock.js";
import { closeDrainedPutaways } from "../putaway/staging-supply.js";

const {
  m,
  exact,
  same,
  command,
  checkVersion,
  saveVersion,
  requireWarehouseAccess,
  requirePermission,
  validationError,
  notFoundError,
  sum,
} = s;
const role = (user) => currentRole(user)?.code;
const canIssue = (order) =>
  COMMITTED_CUSTOMER_REQUEST_STATUSES.includes(order.workflowStatus);

// Sales share drafts linked to customer requests. The warehouse handles released issues.
export const canEditDraft = (user, issue) =>
  role(user) === "SALES" &&
  issue.workflowStatus === "DRAFT" &&
  canViewCustomerRequestIssue(user, issue) &&
  hasPermission(user, "goods_issue:update");
export const canWorkIssue = (user, issue, permission) =>
  role(user) === "WAREHOUSE" &&
  WAREHOUSE_SALES_ISSUE_STATUSES.includes(issue.workflowStatus) &&
  canAccessWarehouse(user, issue.header.warehouseId) &&
  hasPermission(user, permission);

export function canCancel(user, issue) {
  return (
    OPEN_SALES_ISSUE_STATUSES.includes(issue.workflowStatus) &&
    canViewCustomerRequestIssue(user, issue) &&
    canAccessWarehouse(user, issue.header.warehouseId) &&
    hasPermission(user, "goods_issue:update")
  );
}

// Each issue has its own delivery date: by default the request's date, never a past day.
function deliveryDate(value, order) {
  if (!value) return order.header?.neededOn;
  if (value < saigonDateOnly())
    throw validationError("Ngày giao không được trước hôm nay");
  return new Date(`${value}T00:00:00+07:00`);
}

export async function access(user, id, session, write = false, loadedIssue) {
  const issue =
    loadedIssue ?? (await m.SalesGoodsIssue.findById(id).session(session));
  if (!issue || issue.header.fulfillmentMode !== "DIRECT")
    throw notFoundError();
  const order =
    role(user) === "SALES"
      ? await authorizeCustomerRequestRead(
          user,
          issue.header.customerRequestId,
          session,
        )
      : await m.CustomerRequest.findById(
          issue.header.customerRequestId,
        ).session(session);
  return directContext(user, issue, order, write);
}

export function directContext(user, issue, order, write = false) {
  if (
    !order ||
    (issue.workflowStatus === "DRAFT" &&
      !canViewCustomerRequestIssue(user, issue))
  )
    throw notFoundError();
  if (write || !["OWNER", "ACCOUNTANT"].includes(role(user))) {
    requireWarehouseAccess(user, issue.header.warehouseId);
  }
  return { issue, order };
}

export async function returnedQuantities(itemIds, session) {
  const totals = new Map();
  if (!itemIds.length) return totals;
  const receipts = await m.FailedDeliveryReceipt.find({
    workflowStatus: "POSTED",
    "items.details.salesIssueLineId": { $in: itemIds },
  })
    .select("items._id items.details.salesIssueLineId")
    .session(session)
    .lean();
  const quantities = await effectiveQuantities(receipts, session, {
    direction: "toBalanceId",
  });
  for (const receipt of receipts)
    for (const row of receipt.items) {
      const id = String(row.details?.salesIssueLineId);
      const qty = quantities.get(String(row._id));
      if (qty) totals.set(id, (totals.get(id) ?? exact("0")).plus(qty));
    }
  return totals;
}

export const confirmedQuantity = (issue, itemId) =>
  sum(
    (issue.customerReceipts || []).filter((r) => same(r.issueLineId, itemId)),
    "quantityBase",
  );

async function stockSource(user, balanceId, warehouseId, productId, session) {
  const ctx = await s.sourceContext(balanceId, session);
  requireWarehouseAccess(user, warehouseId);
  if (
    !same(ctx.location?.warehouseId, warehouseId) ||
    !ctx.location.isActive ||
    // 19/12/2026 (user decision): received stock in staging is sellable at once, so it is a source too.
    !(
      ctx.location.locationType === "STAGING" ||
      (ctx.location.locationType === "STORAGE" && ctx.location.isPickable)
    ) ||
    !same(ctx.product._id, productId) ||
    !ctx.product.isActive ||
    ctx.batch.identificationStatus !== "VERIFIED" ||
    ctx.balance.ownerType !== "STORE" ||
    ctx.balance.qualityStatus !== "GOOD"
  ) {
    throw validationError("Nguồn tồn không đủ điều kiện xuất");
  }
  return ctx;
}

async function draftIssue(
  order,
  warehouseId,
  actor,
  note,
  plannedDeliveryOn,
  session,
) {
  const customerName =
    order.header?.customerName || order.header?.recipientName;
  const customerPhone =
    order.header?.customerPhone || order.header?.recipientPhone;
  return new m.SalesGoodsIssue({
    ...(await nextDocumentFields(
      m.SalesGoodsIssue,
      "GI",
      warehouseId,
      session,
    )),
    workflowStatus: "DRAFT",
    version: 1,
    createdBy: actor._id,
    note,
    header: {
      warehouseId,
      fulfillmentMode: "DIRECT",
      customerRequestId: order._id,
      ...(customerName && { customerName }),
      ...(customerPhone && { customerPhone }),
      ...(plannedDeliveryOn && { plannedDeliveryOn }),
    },
    sources: [sourceLink(order)],
    items: [],
  });
}

async function appendIssueLine(issue, order, item, row, actor, key, session) {
  const { balance, batch } = await stockSource(
    actor,
    row.sourceBalanceId,
    issue.header.warehouseId,
    item.productId,
    session,
  );
  await s.assertWholeQuantity(item.productId, row.qtyBase, session);
  const quantity = exact(row.qtyBase);
  const free = await freeQuantity(balance, session);
  if (quantity.gt(free)) throw validationError("Không đủ tồn tự do");
  issue.items.push(
    copyItem(item, row.qtyBase, {
      lineNo: issue.items.length + 1,
      lineKind: "SALES_GOODS_ISSUE",
      details: {},
      lotId: batch._id,
      sourceBalanceId: balance._id,
      enteredUnit: item.baseUnitSnapshot,
      baseUnitsPerUnit: "1",
      enteredQty: row.qtyBase,
      packagingSnapshot: balance.packagingPortions[0]?.packagingSnapshot,
      customerRequestItemId: item._id,
      sources: [sourceLink(order, item, row.qtyBase)],
    }),
  );
  await createIssueLineHold(
    issue,
    issue.items.at(-1),
    quantity,
    actor._id,
    key,
    session,
  );
}

function assertCartonQuantity(item, quantity, factor) {
  if (factor && !quantity.mod(factor).isZero()) {
    const unit = findUnit(item.enteredUnit);
    throw validationError(
      `Số ${unit?.name ?? item.enteredUnit} phải là số nguyên`,
    );
  }
}

async function salesShelfSources(
  productIds,
  warehouseId,
  session,
  { includeHeld } = {},
) {
  const activeProducts = await m.Product.distinct("_id", {
    _id: { $in: productIds },
    isActive: true,
  }).session(session);
  return sellableBalances(
    {
      productIds: activeProducts,
      warehouseIds: [warehouseId],
      includeStaging: true,
      includeHeld,
    },
    session,
  );
}

function pickableQuantity(sources, factor) {
  return sources.reduce(
    (total, row) => total.plus(cartonFree(row.free, factor)),
    exact(0),
  );
}

/** Carton size a goods issue line records for this stock: the balance's snapshot, else the lot's. */
function sourceCartonSize({ balance, batch }) {
  return (
    Number(
      balance.packagingPortions?.[0]?.packagingSnapshot?.baseUnitsPerPackage ??
        batch.piecesPerCarton,
    ) || null
  );
}

/** Shelf stock per lot in picking order, so the client can count cartons with each lot's own carton size. */
function shelfLots(sources, factor) {
  const lots = new Map();
  for (const source of sources) {
    const { batch, free } = source;
    const quantity = cartonFree(free, factor);
    if (!quantity.gt(0)) continue;
    const lotId = String(batch._id);
    const lot = lots.get(lotId) ?? {
      lotId,
      lotCode: batch.manufacturerLot,
      piecesPerCarton: sourceCartonSize(source),
      quantity: exact(0),
    };
    lot.quantity = lot.quantity.plus(quantity);
    lots.set(lotId, lot);
  }
  return [...lots.values()].map(({ quantity, ...lot }) => ({
    ...lot,
    qtyBase: quantity.toFixed(),
  }));
}

/** Every balance a line can be picked from, in the order the server would suggest it. */
function pickSources(sources, factor) {
  return sources.flatMap((source) => {
    const available = cartonFree(source.free, factor);
    return available.gt(0) ? [sourceOption(source, available)] : [];
  });
}

function sourceOption(source, available) {
  return {
    id: String(source.balance._id),
    locationId: String(source.locationId),
    locationCode: source.locationCode,
    locationName: source.locationName,
    lotId: String(source.batch._id),
    lotCode: source.batch.manufacturerLot,
    piecesPerCarton: sourceCartonSize(source),
    availableQtyBase: available.toFixed(),
  };
}

/** Allocations for the places the user chose: each must hold this product, be sellable and have enough free stock. */
function chosenAllocations(row, candidates) {
  const total = row.sources.reduce(
    (sumBase, source) => sumBase.plus(source.qtyBase),
    exact(0),
  );
  if (!total.eq(row.quantity))
    throw validationError(
      "Tổng số lượng ở các vị trí đã chọn phải bằng số lượng giao lần này",
    );
  return row.sources.map(({ sourceBalanceId, qtyBase }) => {
    const quantity = exact(qtyBase);
    const source = candidates.find((candidate) =>
      same(candidate.balance._id, sourceBalanceId),
    );
    if (!source)
      throw new s.ApiError(
        409,
        "Vị trí đã chọn không còn hàng của sản phẩm này để xuất. Tải lại để chọn vị trí khác",
      );
    assertCartonQuantity(row.item, quantity, row.factor);
    if (quantity.gt(source.free)) {
      throw new s.ApiError(
        409,
        `Vị trí ${source.locationName} không còn đủ hàng cho số lượng đã chọn. Tải lại để chọn lại`,
      );
    }
    return { source, qty: quantity };
  });
}

async function warehouseForIssue(user, order, session) {
  const assignment = await salesIssueWarehouse(user, session);
  if (
    assignment.warehouseId &&
    order.header?.warehouseId &&
    !same(assignment.warehouseId, order.header.warehouseId)
  ) {
    return {
      error: scopeError("Kho xuất không khớp với kho của yêu cầu khách hàng"),
    };
  }
  return assignment;
}

export async function salesIssueAvailability(user, order, session) {
  const useOwnWarehouse =
    role(user) === "SALES" || same(user._id, order.createdBy);
  const issuer = useOwnWarehouse
    ? user
    : await m.User.findById(order.createdBy)
        .select("warehouseIds")
        .session(session);
  const { warehouseId, error } = await warehouseForIssue(
    issuer,
    order,
    session,
  );
  if (error && useOwnWarehouse) return { warehouseError: error.message };
  const sources =
    warehouseId && canAccessWarehouse(user, warehouseId)
      ? await sortByWarehouseLotAge(
          await salesShelfSources(
            order.items.map((item) => item.productId),
            warehouseId,
            session,
          ),
          session,
        )
      : [];
  const groups = Map.groupBy(sources, (row) => row.productId);
  const cartonCodes = await loadCartonCodes(session);
  const byLine = (read) =>
    new Map(
      order.items.map((item) => [
        String(item._id),
        read(
          groups.get(String(item.productId)) ?? [],
          cartonFactor(item, cartonCodes),
        ),
      ]),
    );
  return {
    warehouseId,
    pickable: byLine(pickableQuantity),
    lots: byLine(shelfLots),
    sources: byLine(pickSources),
  };
}

export function createFromCustomerRequest(user, id, input) {
  return command(
    user,
    "CREATE_CUSTOMER_REQUEST_GOODS_ISSUE",
    "customer_request:update",
    id,
    input,
    async (issueId, actor, session) => {
      await authorizeSalesFulfillment(id, actor, session);
      await access(actor, issueId, session, true);
    },
    async (session, actor) => {
      const order = await authorizeSalesFulfillment(id, actor, session);
      checkVersion(order, input.expectedVersion);
      if (!canIssue(order))
        throw validationError(
          "Chỉ lập lệnh xuất cho yêu cầu đã xác nhận hoặc giao một phần",
        );
      const plannedDeliveryOn = deliveryDate(input.plannedDeliveryOn, order);
      const { warehouseId, error } = await warehouseForIssue(
        actor,
        order,
        session,
      );
      if (error) throw error;

      const quantities = await lineQuantities(order, session);
      const cartonCodes = await loadCartonCodes(session);
      const requested = [];
      for (const row of input.lines) {
        const item = order.items.id(row.customerRequestLineId);
        if (!item) throw validationError("Dòng không thuộc yêu cầu khách hàng");
        const quantity = exact(row.qtyBase);
        const factor = cartonFactor(item, cartonCodes);
        await s.lockSource(order, item, session);
        if (quantity.gt(quantities.get(String(item._id)).orderableQtyBase))
          throw validationError(
            "Vượt số lượng yêu cầu khách hàng còn được lập lệnh xuất",
          );
        assertCartonQuantity(item, quantity, factor);
        requested.push({ item, quantity, factor, sources: row.sources });
      }
      const sources = await sortByWarehouseLotAge(
        await salesShelfSources(
          requested.map((row) => row.item.productId),
          warehouseId,
          session,
        ),
        session,
      );
      const groups = Map.groupBy(sources, (row) => row.productId);
      const allocations = [];
      const shortages = [];
      for (const row of requested) {
        const { item, quantity, factor } = row;
        const candidates = groups.get(String(item.productId)) ?? [];
        const pickable = pickableQuantity(candidates, factor);
        if (quantity.gt(pickable)) {
          shortages.push({
            lineId: String(item._id),
            productId: String(item.productId),
            requestedQtyBase: quantity.toFixed(),
            pickableQtyBase: pickable.toFixed(),
          });
          continue;
        }
        const picks = row.sources
          ? chosenAllocations(row, candidates)
          : suggestLots(candidates, quantity, factor);
        for (const { source, qty } of picks) {
          source.free = source.free.minus(qty);
          allocations.push({
            item,
            locationId: source.locationId,
            sourceBalanceId: source.balance._id,
            qtyBase: qty.toFixed(),
          });
        }
      }
      if (shortages.length) {
        throw new s.ApiError(
          409,
          "Không đủ tồn tự do trong kho để lập lệnh xuất",
          {
            code: ERROR_CODES.SALES_PICKABLE_SHORTAGE,
            details: { lines: shortages },
          },
        );
      }
      if (allocations.length > 100)
        throw validationError(
          "Một phiếu xuất được tối đa 100 dòng sau khi chia theo ô",
        );
      await guardLocations(
        allocations.map((row) => row.locationId),
        session,
      );
      const issue = await draftIssue(
        order,
        warehouseId,
        actor,
        input.note,
        plannedDeliveryOn,
        session,
      );
      for (const row of allocations)
        await appendIssueLine(
          issue,
          order,
          row.item,
          row,
          actor,
          input.idempotencyKey,
          session,
        );
      await issue.save({ session });
      const before = customerRequestProgress(order);
      await saveVersion(order, input.expectedVersion, session);
      return { document: issue, auditChanges: progressChanges(before, order) };
    },
  );
}

export async function post(issue, order, actor, input, session) {
  if (
    !WAREHOUSE_SALES_ISSUE_STATUSES.includes(issue.workflowStatus) ||
    !canIssue(order)
  ) {
    throw validationError(
      "Phiếu chưa phát hành hoặc yêu cầu khách hàng không còn cho phép xuất",
    );
  }
  const quantities = await lineQuantities(order, session, {
    postingIssue: issue,
  });
  const posting = s.beginStock(issue, actor, "PGI", input);
  const stagingSources = [];
  for (const item of issue.items) {
    const crqItem = order.items.id(item.customerRequestItemId);
    if (!crqItem)
      throw validationError("Dòng yêu cầu khách hàng không tồn tại");
    await s.lockSource(order, crqItem, session);
    const remaining = quantities.get(String(crqItem._id)).orderableQtyBase;
    if (remaining.lt(0))
      throw validationError("Số lượng yêu cầu khách hàng đã thay đổi");
    const source = await stockSource(
      actor,
      item.sourceBalanceId,
      issue.header.warehouseId,
      item.productId,
      session,
    );
    if (source.location.locationType === "STAGING")
      stagingSources.push(item.sourceBalanceId);
    const holds = await issueLineHolds(issue, item, session);
    for (const hold of holds) {
      hold.consumedQty = exact(hold.consumedQty)
        .plus(remainingReservation(hold))
        .toFixed();
      hold.updatedBy = actor._id;
      await saveVersion(hold, hold.version, session);
    }
    await s.takeStock(
      item.sourceBalanceId,
      String(item.qtyBase),
      item._id,
      posting,
      actor,
      session,
      {
        allowOpening: true,
      },
    );
  }
  await posting.save({ session });
  // Putaway tasks whose staging stock this issue used up have nothing left to move.
  await closeDrainedPutaways(stagingSources, actor, session);
  issue.workflowStatus = "POSTED";
  issue.postedAt = new Date();
  issue.occurredAt = issue.postedAt;
  issue.postedBy = actor._id;
  issue.stockTransactionId = posting._id;
  issue.header.issuedToName = order.header.customerName;
  issue.header.issuedAt = issue.postedAt;
  issue.header.issuedBy = actor._id;
  issue.header.completedAt = issue.postedAt;
  issue.header.completedBy = actor._id;
  issue.customerReceipts = issue.items.map((item) => ({
    issueLineId: item._id,
    quantityBase: item.qtyBase,
    recipientName: order.header.customerName,
    receivedAt: issue.postedAt,
    recordedAt: issue.postedAt,
    recordedBy: actor._id,
    evidenceIds: [],
  }));
  order.workflowStatus = [...quantities.values()].every((line) =>
    line.outstandingQtyBase.isZero(),
  )
    ? "COMPLETED"
    : "PARTIAL";
  await saveVersion(order, order.version, session);
  return posting;
}

function setIssueLineQuantity(item, order, crqItem, quantity) {
  item.qtyBase = quantity;
  item.enteredQty = quantity;
  item.sources = [sourceLink(order, crqItem, quantity)];
}

export async function updateDraft(issue, order, actor, input, session) {
  const editingDraft = canEditDraft(actor, issue);
  if (!editingDraft && !canWorkIssue(actor, issue, "goods_issue:update")) {
    throw validationError(
      role(actor) === "SALES"
        ? "Sales chỉ được sửa phiếu nháp"
        : "Kho chỉ sửa phiếu đã phát hành và chưa xuất",
    );
  }
  if (input.plannedDeliveryOn !== undefined && !editingDraft)
    throw validationError("Chỉ Sales được đổi ngày giao khi phiếu còn nháp");
  requireWarehouseAccess(actor, issue.header.warehouseId);

  const quantities = await lineQuantities(order, session);
  const cartonCodes = await loadCartonCodes(session);
  const updates = new Map();
  const deltas = new Map();
  for (const row of input.lines) {
    const item = issue.items.id(row.lineId);
    if (!item) throw validationError("Dòng không thuộc phiếu");
    const crqItem = order.items.id(item.customerRequestItemId);
    if (!crqItem)
      throw validationError("Dòng yêu cầu khách hàng không tồn tại");
    const quantity = exact(row.qtyBase);
    await s.lockSource(order, crqItem, session);
    await s.assertWholeQuantity(item.productId, row.qtyBase, session);
    assertCartonQuantity(
      crqItem,
      quantity,
      cartonFactor(crqItem, cartonCodes),
    );
    addProductQuantity(
      deltas,
      crqItem._id,
      quantity.minus(String(item.qtyBase)),
    );
    updates.set(row.lineId, row);
  }
  for (const [lineId, delta] of deltas) {
    if (delta.gt(quantities.get(lineId).orderableQtyBase))
      throw validationError(
        "Vượt số lượng yêu cầu khách hàng còn được lập lệnh xuất",
      );
  }

  const groups = Map.groupBy(
    issue.items.map((item) => {
      const row = updates.get(String(item._id));
      const source = row?.sourceBalanceId ?? item.sourceBalanceId;
      return {
        item,
        row,
        source,
        sameSource: same(source, item.sourceBalanceId),
        quantity: exact(row?.qtyBase ?? item.qtyBase),
      };
    }),
    (entry) => `${entry.item.customerRequestItemId}:${entry.source}`,
  );
  const locations = [];
  const changes = [];
  for (const group of groups.values()) {
    if (!group.some((entry) => entry.row)) continue;
    group.sort(
      (a, b) =>
        Number(b.sameSource) - Number(a.sameSource) ||
        a.item.lineNo - b.item.lineNo,
    );
    const [kept] = group;
    const ctx = await stockSource(
      actor,
      kept.source,
      issue.header.warehouseId,
      kept.item.productId,
      session,
    );
    locations.push(ctx.location._id);
    const quantity = group.reduce(
      (total, entry) => total.plus(entry.quantity),
      exact(0),
    );
    const original = exact(kept.item.qtyBase);
    const retained = !kept.sameSource
      ? exact(0)
      : kept.quantity.lt(original)
        ? kept.quantity
        : original;
    for (const entry of group) {
      if (!entry.sameSource) {
        const old = await s.sourceContext(entry.item.sourceBalanceId, session);
        if (!old.location)
          throw validationError("Không xác định được ô nguồn cũ");
        locations.push(old.location._id);
      }
    }
    changes.push({ group, kept, ctx, retained, quantity });
  }

  await guardLocations(locations, session);
  for (const { group, kept, retained } of changes) {
    for (const entry of group) {
      const holds = await issueLineHolds(issue, entry.item, session);
      const released = exact(entry.item.qtyBase).minus(
        entry === kept ? retained : 0,
      );
      await releaseIssueLineHolds(
        holds,
        released,
        entry.item.sourceBalanceId,
        actor._id,
        session,
      );
    }
  }
  for (const { group, kept, ctx, retained, quantity } of changes) {
    const { item } = kept;
    const added = quantity.minus(retained);
    if (added.gt(0) && added.gt(await freeQuantity(ctx.balance, session)))
      throw validationError("Không đủ tồn tự do");
    if (!kept.sameSource) {
      item.sourceBalanceId = ctx.balance._id;
      item.lotId = ctx.batch._id;
      item.packagingSnapshot =
        ctx.balance.packagingPortions[0]?.packagingSnapshot;
    }
    setIssueLineQuantity(
      item,
      order,
      order.items.id(item.customerRequestItemId),
      quantity.toFixed(),
    );
    if (added.gt(0))
      await createIssueLineHold(
        issue,
        item,
        added,
        actor._id,
        input.idempotencyKey,
        session,
      );
    for (const removed of group.slice(1)) issue.items.pull(removed.item._id);
  }
  if (input.note !== undefined) issue.note = input.note;
  if (input.plannedDeliveryOn !== undefined)
    issue.header.plannedDeliveryOn = deliveryDate(
      input.plannedDeliveryOn,
      order,
    );
  if (!editingDraft) issue.workflowStatus = "IN_PROGRESS";
  issue.updatedBy = actor._id;
}

// 19/12/2026: releasing hands the draft to the warehouse as "Chờ xuất"; stock stays held as before.
export async function release(issue, order, actor, session) {
  if (!canEditDraft(actor, issue))
    throw validationError("Chỉ Sales được phát hành phiếu nháp");
  if (!canIssue(order))
    throw validationError("Yêu cầu khách hàng không còn cho phép xuất");
  if (!issue.items.length) throw validationError("Phiếu chưa có dòng hàng");
  if (!issue.header.plannedDeliveryOn)
    issue.header.plannedDeliveryOn = order.header?.neededOn;
  if (
    issue.header.plannedDeliveryOn &&
    saigonDateOnly(issue.header.plannedDeliveryOn) < saigonDateOnly()
  ) {
    throw validationError(
      "Ngày giao đã qua. Sửa ngày giao trước khi phát hành",
    );
  }
  requireWarehouseAccess(actor, issue.header.warehouseId);
  issue.workflowStatus = "RELEASED";
  issue.header.releasedAt = new Date();
  issue.header.releasedBy = actor._id;
  issue.updatedBy = actor._id;
}

function suggestLots(sources, required, factor) {
  const candidates = sources
    .map((source) => ({ source, free: cartonFree(source.free, factor) }))
    .filter((row) => row.free.gt(0));
  const lots = new Map();
  for (const { source, free } of candidates)
    addProductQuantity(lots, source.batch._id, free);
  const adequate = [...lots].find(([, quantity]) =>
    quantity.gte(required),
  )?.[0];
  const preferred = adequate
    ? candidates.filter((row) => same(row.source.batch._id, adequate))
    : candidates;
  const allocations = [];
  let left = required;
  for (const { source, free } of preferred) {
    if (!left.gt(0)) break;
    const qty = free.lt(left) ? free : left;
    allocations.push({ source, qty });
    left = left.minus(qty);
  }
  return allocations;
}

export async function draftSourceOptions(issue, order, reservations, session) {
  if (
    !(await m.Warehouse.exists({
      _id: issue.header.warehouseId,
      isActive: true,
    }).session(session))
  )
    return new Map();
  const sources = await sortByWarehouseLotAge(
    await salesShelfSources(
      issue.items.map((item) => item.productId),
      issue.header.warehouseId,
      session,
      { includeHeld: true },
    ),
    session,
  );
  const groups = Map.groupBy(sources, (source) => source.productId);
  const cartonCodes = await loadCartonCodes(session);
  return new Map(
    issue.items.map((item) => {
      const own = reservations
        .filter(
          (row) =>
            same(row.executionRef?.itemId, item._id) &&
            same(row.balanceId, item.sourceBalanceId),
        )
        .reduce(
          (total, row) => total.plus(remainingReservation(row)),
          exact(0),
        );
      const crqItem = order.items.id(item.customerRequestItemId);
      const factor = crqItem && cartonFactor(crqItem, cartonCodes);
      const options = (groups.get(String(item.productId)) ?? []).flatMap(
        (source) => {
          const free = same(item.sourceBalanceId, source.balance._id)
            ? source.free.plus(own)
            : source.free;
          const available = cartonFree(free, factor);
          if (!available.gt(0)) return [];
          return [
            {
              ...sourceOption(source, available),
              label: `${source.locationName} · ${source.batch.manufacturerLot} · ${available.toFixed()}`,
            },
          ];
        },
      );
      options.sort(
        (a, b) =>
          Number(same(b.lotId, item.lotId)) - Number(same(a.lotId, item.lotId)),
      );
      return [String(item._id), options];
    }),
  );
}
