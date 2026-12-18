import { registerWarehouseWork } from '../../shared/utils/warehouse-work.js';
import { rackContents } from '../../shared/utils/rack-contents.js';
import { assertLocationLoad, assertStorageDimensions } from '../../shared/utils/location-space.js';
import {
  addDestinationHold, consumeDestinationReservations, releaseDestinationHolds, replaceDestinationPlan, reservationDto,
} from '../putaway/destination-reservations.js';
import { databaseId } from "../../models/document-identity.js";
import { escapeRegex } from "../../shared/utils/domain.js";
import mongoose from "mongoose";
import { movementList } from "../../shared/utils/movement-list.js";
import {
  optionFields,
  movementDetailFields,
  relocationLedgerFields,
} from "../../shared/utils/movement-read-fields.js";
import { nextDocumentFields } from "../../shared/utils/document-number.js";
import {
  TransferOrder,
  Warehouse,
  WarehouseLocation,
  InventoryBalance,
  StockHoldingPoint,
  StockTransaction,
  StockReservation,
  ProductBatch,
  Product,
  Conversion,
  User,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  canAccessWarehouse,
  hasPermission,
  requirePermission,
  requireWarehouseAccess,
  isOwner,
} from "../../shared/utils/access.js";
import {
  notFoundError,
  validationError,
  forbiddenError,
  versionConflict,
} from "../../shared/utils/ApiError.js";
import { dto } from "../../shared/utils/persistence.js";
import {
  command,
  scopedDocument,
  checkVersion,
  saveVersion,
  newId,
  same,
} from "../../shared/utils/document-command.js";
import { makeItem } from "../../shared/utils/document-items.js";
import { relocationSnapshot, snapshotChange } from "./location-movement-snapshot.js";
import { committedQuantities } from "./location-movement-committed.js";
import {
  sourceContext,
  locationAt,
  guardLocations,
  freeQuantity,
  heldQuantity,
  pendingTaskQuantity,
  pinnedDirectIssueHolds,
  remainingReservation,
  beginStock,
  balanceAt,
  moveStock,
  verifyCapacity,
  splitPortions,
  stocktakeLockedLocations,
} from "../../shared/utils/stock.js";
import { UNITS } from '../../shared/utils/units.js';
export { pendingTaskQuantity } from "../../shared/utils/stock.js";

async function task(id, user, session) {
  const row = await scopedDocument(TransferOrder, id, user, session);
  if (row.header.taskKind !== "RELOCATE") throw notFoundError();
  return row;
}
const replay = (id, user, session) => task(id, user, session);
// Resolve display names only after document/warehouse scope has been checked.
async function movementDisplay(documents, includeLines = false) {
  if (!documents.length) return [];
  const warehouseIds = documents.map((d) => d.header.warehouseId);
  const items = includeLines ? documents.flatMap((d) => d.items) : [];
  const [warehouses, locations, batches] = await Promise.all([
    Warehouse.find({ _id: { $in: warehouseIds } })
      .select("_id code name")
      .lean(),
    includeLines
      ? WarehouseLocation.find({
          _id: {
            $in: items.flatMap((i) => [
              i.details.fromLocationId,
              i.details.toLocationId,
            ]),
          },
          warehouseId: { $in: warehouseIds },
        })
          .select("_id warehouseId code name")
          .lean()
      : [],
    includeLines
      ? ProductBatch.find({ _id: { $in: items.map((i) => i.lotId) } })
          .select("_id manufacturerLot piecesPerCarton")
          .lean()
      : [],
  ]);
  const reference = (row) =>
    row
      ? { id: String(row._id), code: row.code, name: row.name || null }
      : null;
  return documents.map((document) => ({
    ...document,
    warehouse: reference(
      warehouses.find((w) => same(w._id, document.header.warehouseId)),
    ),
    ...(includeLines && {
      items: document.items.map((item) => ({
        ...item,
        fromLocation: reference(
          locations.find(
            (l) =>
              same(l._id, item.details.fromLocationId) &&
              same(l.warehouseId, document.header.warehouseId),
          ),
        ),
        toLocation: reference(
          locations.find(
            (l) =>
              same(l._id, item.details.toLocationId) &&
              same(l.warehouseId, document.header.warehouseId),
          ),
        ),
        lot: batches.find((b) => same(b._id, item.lotId))
          ? {
              id: String(item.lotId),
              piecesPerCarton: batches.find((b) => same(b._id, item.lotId))?.piecesPerCarton,
              manufacturerLot: batches.find((b) => same(b._id, item.lotId))
                .manufacturerLot,
            }
          : null,
      })),
    }),
  }));
}
// The same destination rules apply to a new plan and to every trip, including a rerouted remainder.
async function relocationTarget(ctx, id, warehouse, session) {
  const target = await locationAt(id, warehouse._id,
    ["RECEIVING", "STORAGE", "STAGING", "QUARANTINE", "CUSTODY"], session);
  if (same(ctx.location._id, id))
    throw validationError("Vị trí nguồn và đích trùng nhau");
  assertStorageDimensions(ctx.product, target, warehouse);
  return target;
}

async function relocationWarehouse(id, session) {
  const warehouse = await Warehouse.findById(id).select("clearHeightMm").session(session).lean();
  if (!warehouse) throw validationError("Không tìm thấy kho");
  return warehouse;
}

export async function relocationItems(
  user,
  warehouseId,
  input,
  session,
  excludeTaskId,
  previous = [],
) {
  const warehouse = await relocationWarehouse(warehouseId, session);
  const result = [], planned = [],
    totals = new Map(),
    packaging = new Map();
  for (const [index, line] of input.lines.entries()) {
    const ctx = await sourceContext(line.sourceBalanceId, session);
    if (
      !ctx.location ||
      !ctx.product.isActive ||
      ctx.batch.identificationStatus !== "VERIFIED" ||
      !same(ctx.location.warehouseId, warehouseId)
    )
      throw validationError("Tồn nguồn không hợp lệ");
    if (ctx.balance.version !== line.sourceBalanceVersion)
      throw versionConflict("Tồn nguồn đã thay đổi", ctx.balance.version);
    const target = await relocationTarget(ctx, line.toLocationId, warehouse, session);
    if (typeof line.enteredQty !== "string" || !/^\d+$/.test(line.enteredQty))
      throw validationError("Số hộp hoặc viên phải là số nguyên");
    const old = previous.find(
      (item) =>
        same(item.details.sourceBalanceId, line.sourceBalanceId) &&
        same(item.details.toLocationId, line.toLocationId) &&
        item.details.packagingState === line.packagingState,
    );
    const item = await makeItem(
      { ...line, productId: ctx.product._id, lotId: ctx.batch._id },
      index + 1,
      session,
      { lineKind: "WAREHOUSE_TASK", previous: old },
    );
    if (!exact(item.qtyBase).isInteger())
      throw validationError("Số hộp hoặc viên phải là số nguyên");
    const portions =
      packaging.get(String(ctx.balance._id)) ?? ctx.balance.packagingPortions;
    const inPool = (portion) =>
      !line.packagingState || portion.packagingState === line.packagingState;
    const split = splitPortions(
      portions.filter(inPool),
      item.qtyBase,
      user._id,
      { allowLooseSplit: line.packagingState === "LOOSE" },
    );
    const kept = new Map(
      split.kept.map((portion) => [String(portion._id), portion]),
    );
    packaging.set(
      String(ctx.balance._id),
      portions.flatMap((portion) =>
        inPool(portion)
          ? kept.has(String(portion._id))
            ? [kept.get(String(portion._id))]
            : []
          : [portion],
      ),
    );
    const total = (totals.get(String(ctx.balance._id)) ?? exact("0")).plus(
      item.qtyBase,
    );
    totals.set(String(ctx.balance._id), total);
    const pending = await pendingTaskQuantity(
      ctx.balance._id,
      session,
      excludeTaskId,
    );
    const holds = await StockReservation.find({
      balanceId: ctx.balance._id,
      "executionRef.documentType": "sales_goods_issues",
    }).session(session);
    const pinned = await pinnedDirectIssueHolds(holds, session);
    const fixed = pinned.reduce((sum, row) => sum.plus(remainingReservation(row)), exact(0));
    const blocked = await heldQuantity(ctx.balance._id, session);
    if (total.plus(pending).plus(fixed).gt(String(ctx.balance.quantityBase)))
      throw validationError("Tồn nguồn đã được lập lệnh khác");
    if (total.plus(pending).plus(fixed).plus(blocked).gt(String(ctx.balance.quantityBase)))
      throw validationError("Lượng chuyển thuộc phần hàng đang bị chặn");
    if (target.locationType === "STORAGE") {
      planned.push({ row: item, product: ctx.product, qty: exact(item.qtyBase), locationId: String(target._id) });
    }
    result.push({
      ...item,
      details: {
        sourceBalanceId: ctx.balance._id,
        sourceBalanceVersion: ctx.balance.version,
        fromLocationId: ctx.location._id,
        toLocationId: line.toLocationId,
        qualityCode: ctx.balance.qualityStatus,
        ownerType: ctx.balance.ownerType,
        ownerId: ctx.balance.ownerId,
        ...(line.packagingState && { packagingState: line.packagingState }),
      },
    });
  }
  await guardLocations(
    result.flatMap((item) => [
      item.details.fromLocationId,
      item.details.toLocationId,
    ]),
    session,
  );
  return { items: result, planned };
}
// An execution reference lets availability count the task and its hold only once.
// Existing movable holds (e.g. a customer request) keep their own demand and follow the stock.
async function reserveSources(document, actor, session, moved = () => exact(0)) {
  const freeByBalance = new Map();
  for (const item of document.items) {
    const balanceId = item.details.sourceBalanceId;
    const key = String(balanceId);
    const left = exact(item.qtyBase).minus(moved(item));
    if (!left.gt(0)) continue;
    if (!freeByBalance.has(key)) {
      const balance = await InventoryBalance.findById(balanceId).session(session);
      freeByBalance.set(key, await freeQuantity(balance, session, document._id));
    }
    const free = freeByBalance.get(key);
    const qty = free.lt(left) ? free : left;
    if (!qty.gt(0)) continue;
    const ref = { documentType: "transfer_orders", documentId: document._id, itemId: item._id };
    await new StockReservation({
      demandRef: ref, executionRef: ref, balanceId, reservedQty: qty.toFixed(),
      creationKey: `RELOCATE:${document._id}:${document.version}:${item._id}`,
      createdBy: actor._id,
    }).save({ session });
    freeByBalance.set(key, free.minus(qty));
  }
}

async function settleSources(document, actor, session, allocations) {
  const holds = await StockReservation.find({
    "demandRef.documentType": "transfer_orders",
    "demandRef.documentId": document._id,
  }).session(session);
  const field = allocations ? "consumedQty" : "releasedQty";
  for (const hold of holds) {
    const left = remainingReservation(hold);
    if (!left.gt(0)) continue;
    const requested = allocations
      ? allocations.filter(({ item }) => same(item._id, hold.demandRef.itemId))
          .reduce((sum, row) => sum.plus(row.quantity), exact(0))
      : left;
    const qty = requested.lt(left) ? requested : left;
    if (!qty.gt(0)) continue;
    const result = await StockReservation.updateOne(
      { _id: hold._id, version: hold.version },
      { $set: { [field]: exact(hold[field]).plus(qty).toFixed(), updatedBy: actor._id }, $inc: { version: 1 } },
      { session },
    );
    if (result.matchedCount !== 1) throw versionConflict("Giữ hàng đã thay đổi");
  }
  return holds.length;
}

export function createLocationMovement(user, input) {
  return command(
    user,
    "CREATE_RELOCATION",
    "stock_relocation:create",
    null,
    input,
    replay,
    async (session, actor) => {
      requireWarehouseAccess(actor, input.warehouseId);
      await registerWarehouseWork([actor._id], session);
      const { items, planned } = await relocationItems(actor, input.warehouseId, input, session);
      const document = new TransferOrder({
        ...(await nextDocumentFields(
          TransferOrder,
          "TO",
          input.warehouseId,
          session,
        )),
        workflowStatus: "OPEN",
        version: 1,
        createdBy: actor._id,
        header: {
          warehouseId: input.warehouseId,
          taskKind: "RELOCATE",
          assignedTo: actor._id,
          reason: input.reason,
        },
        items,
      });
      await replaceDestinationPlan(document, planned, actor, session);
      await document.save({ session });
      await reserveSources(document, actor, session);
      return { document, auditChanges: snapshotChange(null, await relocationSnapshot(document, session)) };
    },
  );
}
// A line keeps its id across trips. Read each actual destination from the posting, never from the latest plan.
async function postedDestinations(transactions, warehouseId) {
  const ids = transactions.flatMap(t => t.movements.map(m => m.toBalanceId)).filter(Boolean);
  if (!ids.length) return new Map();
  const balances = await InventoryBalance.find({ _id: { $in: ids } }).select("holdingPointId").lean();
  const points = await StockHoldingPoint.find({
    _id: { $in: balances.map(b => b.holdingPointId) }, type: "LOCATION",
  }).select("locationId").lean();
  const locations = await WarehouseLocation.find({
    _id: { $in: points.map(p => p.locationId) }, warehouseId,
  }).select("code name").lean();
  const byId = new Map(locations.map(l => [String(l._id), { id: String(l._id), code: l.code, name: l.name }]));
  const byPoint = new Map(points.map(p => [String(p._id), byId.get(String(p.locationId))]));
  return new Map(balances.map(b => [String(b._id), byPoint.get(String(b.holdingPointId))]));
}

// The detail view is advisory. Repeat the check inside the cancellation transaction.
async function canCancelMovement(actor, document, session = null) {
  const { warehouseId } = document.header;
  const eligible = user => hasPermission(user, "stock_relocation:create") && canAccessWarehouse(user, warehouseId);
  if (!["OPEN", "PARTIAL"].includes(document.workflowStatus) || !eligible(actor)) return false;
  if (same(document.createdBy, actor._id)) return true;
  if (actor.roleId?.code !== "WAREHOUSE") return false;
  const creator = await User.findById(document.createdBy).populate("roleId").session(session);
  if (eligible(creator)) return false;
  // Conflict with simultaneous access changes, including reinstating the creator.
  if (session) await registerWarehouseWork([actor._id, ...(creator ? [creator._id] : [])], session);
  return true;
}

export async function getLocationMovement(user, id) {
  requirePermission(user, "stock_relocation:read");
  const document = await TransferOrder.findById(id)
    .select(movementDetailFields + " destinationReservations")
    .lean();
  if (!document) throw notFoundError();
  requireWarehouseAccess(user, document.header.warehouseId);
  if (document.header.taskKind !== "RELOCATE") throw notFoundError();
  const [transactions, [display], canCancel] = await Promise.all([
    StockTransaction.find({ sourceType: "transfer_orders", sourceId: id })
      .select(relocationLedgerFields)
      .sort({ occurredAt: 1, _id: 1 })
      .lean(),
    movementDisplay([dto(document)], true),
    canCancelMovement(user, document),
  ]);
  const [performers, destinations] = await Promise.all([
    transactions.length
      ? User.find({ _id: { $in: transactions.map(t => t.performedBy) } }).select("_id fullName").lean()
      : [],
    postedDestinations(transactions, document.header.warehouseId),
  ]);
  return {
    ...display,
    canCancel,
    destinationReservations: reservationDto(document).map(({ receiptLineId, ...hold }) => ({ ...hold, lineId: receiptLineId })),
    transactions: transactions.map((t) => ({
      ...dto(t),
      movements: t.movements.map(m => ({
        sourceLineId: String(m.sourceLineId),
        quantityBase: String(m.quantityBase),
        toLocation: destinations.get(String(m.toBalanceId)) ?? null,
      })),
      performedByName:
        performers.find((u) => same(u._id, t.performedBy))?.fullName ||
        "Không còn trong danh mục",
    })),
  };
}
export async function listLocationMovements(user, query) {
  requirePermission(user, "stock_relocation:read");
  const filter = { "header.taskKind": "RELOCATE" };
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  if (!isOwner(user))
    filter["header.warehouseId"] = { $in: user.warehouseIds || [] };
  const castQuery = {
    ...query,
    ...(query.warehouseId && { warehouseId: databaseId(query.warehouseId) }),
  };
  if (query.q) {
    const regex = new RegExp(escapeRegex(query.q), "i");
    const [products, batches] = await Promise.all([
      Product.find({ $or: [{ sku: regex }, { name: regex }] })
        .select("_id")
        .lean(),
      ProductBatch.find({ manufacturerLot: regex }).select("_id").lean(),
    ]);
    castQuery.searchFilter = {
      $or: [
        { documentNo: regex },
        { "items.productNameSnapshot": regex },
        { "items.productId": { $in: products.map((p) => p._id) } },
        { "items.lotId": { $in: batches.map((b) => b._id) } },
      ],
    };
  }
  const result = await movementList(
    TransferOrder,
    filter,
    castQuery,
    ["header.warehouseId"],
    "CONFIRMED",
  );
  return { ...result, items: await movementDisplay(result.items) };
}
export async function locationMovementOptions(user, warehouseId) {
  requirePermission(user, "stock_relocation:create");
  const warehouses = await Warehouse.find({
    isActive: true,
    ...(isOwner(user) ? {} : { _id: { $in: user.warehouseIds || [] } }),
  })
    .select("_id code name isActive clearHeightMm")
    .lean();
  if (!warehouseId)
    return { warehouses: warehouses.map(dto), locations: [], balances: [] };
  requireWarehouseAccess(user, warehouseId);
  const locations = await WarehouseLocation.find({
    warehouseId,
    isActive: true,
  })
    .select(optionFields.location)
    .lean();
  const points = await StockHoldingPoint.find({
    locationId: { $in: locations.map((row) => row._id) },
  })
    .select(optionFields.point)
    .lean();
  // Stocktake-locked locations (any role): their balances are not offered as relocation sources; the location stays listed with lockedByStocktake.
  const occupiedRacks = await rackContents(locations);
  const frozen = await stocktakeLockedLocations(
    locations.map((row) => row._id),
  );
  const frozenPoints = new Set(
    points
      .filter((row) => frozen.has(String(row.locationId)))
      .map((row) => String(row._id)),
  );
  const balances = (
    await InventoryBalance.find({
      holdingPointId: { $in: points.map((row) => row._id) },
      quantityBase: { $gt: 0 },
    })
      .select(
        optionFields.balance +
          " measuredLoad packagingPortions.sealedPackCount packagingPortions.quantityBase",
      )
      .lean()
  ).filter((row) => !frozenPoints.has(String(row.holdingPointId)));
  const batches = await ProductBatch.find({
    _id: { $in: balances.map((row) => row.batchId) },
  })
    .select(optionFields.batch)
    .lean();
  const products = await Product.find({
    _id: { $in: batches.map((row) => row.productId) },
  })
    .select(optionFields.product)
    .lean();
  const [conversions, committed] = await Promise.all([
    Conversion.find({
      productId: { $in: products.map((p) => p._id) },
      validFrom: { $lte: new Date() },
    })
      .select(optionFields.conversion)
      .sort({ validFrom: -1 })
      .lean(),
    committedQuantities(balances.map((row) => row._id)),
  ]);
  return {
    units: UNITS.map(({ id, code, name, isCarton }) => ({ id, code, name, isCarton })),
    conversions: conversions.map(dto),
    warehouses: warehouses.map(dto),
    locations: locations.map((row) => ({
      ...dto(row),
      rackOccupied: occupiedRacks.has(String(row._id)),
      occupiedBatchId:occupiedRacks.get(String(row._id))?.batchId,occupiedBatchIds:occupiedRacks.get(String(row._id))?.batchIds,occupiedProductIds:occupiedRacks.get(String(row._id))?.productIds,occupiedVolumeMm3:occupiedRacks.get(String(row._id))?.occupiedVolumeMm3,
      clearHeightMm:String(warehouses.find(w=>String(w._id)===String(row.warehouseId))?.clearHeightMm??0),
      lockedByStocktake: frozen.has(String(row._id)),
    })),
    holdingPoints: points.map(dto),
    // 11/12/2026: committedQtyBase = already planned by open tasks or pinned by a direct sales issue (relocationItems counts the same).
    balances: balances.map((row) => ({ ...dto(row), committedQtyBase: committed.get(String(row._id)) ?? "0" })),
    batches: batches.map(dto),
    products: products.map(dto),
  };
}
export function editLocationMovement(user, id, input) {
  return command(
    user,
    "EDIT_RELOCATION",
    "stock_relocation:create",
    id,
    input,
    replay,
    async (session, actor) => {
      const document = await task(id, actor, session);
      checkVersion(document, input.expectedVersion);
      if (!same(document.createdBy, actor._id))
        throw forbiddenError("Chỉ người lập được sửa lệnh");
      if (document.workflowStatus !== "OPEN")
        throw validationError("Lệnh không còn mở");
      const snapshotBefore = await relocationSnapshot(document, session);
      const { items, planned } = await relocationItems(
        actor,
        document.header.warehouseId,
        input,
        session,
        id,
        document.items,
      );
      document.items = items;
      document.header.reason = input.reason;
      await replaceDestinationPlan(document, planned, actor, session);
      await settleSources(document, actor, session);
      const saved = await saveVersion(document, input.expectedVersion, session);
      await reserveSources(saved, actor, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        auditChanges: snapshotChange(snapshotBefore, await relocationSnapshot(saved, session)),
      };
    },
  );
}
export function cancelLocationMovement(user, id, input) {
  return command(
    user,
    "CANCEL_RELOCATION",
    "stock_relocation:create",
    id,
    input,
    replay,
    async (session, actor) => {
      const document = await task(id, actor, session);
      checkVersion(document, input.expectedVersion);
      if (!["OPEN", "PARTIAL"].includes(document.workflowStatus))
        throw validationError("Lệnh không còn mở");
      if (!await canCancelMovement(actor, document, session))
        throw forbiddenError("Chỉ người lập được hủy lệnh khi còn quyền xử lý tại kho.");
      const snapshotBefore = await relocationSnapshot(document, session);
      await guardLocations(
        document.items.map((item) => item.details.fromLocationId),
        session,
      );
      await settleSources(document, actor, session);
      releaseDestinationHolds(document, "CANCELLED");
      document.workflowStatus = "CANCELLED";
      document.cancelReason = input.reason;
      document.cancelledBy = actor._id;
      document.cancelledAt = new Date();
      const saved = await saveVersion(document, input.expectedVersion, session);
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        auditChanges: snapshotChange(snapshotBefore, await relocationSnapshot(saved, session)),
      };
    },
  );
}
// Resolve all defaults against the original order. Each split is a separate ledger
// movement, while the quantity limit belongs to the entire source line.
function tripAllocations(document, lines, moved) {
  if (!lines.length) throw validationError("Chọn ít nhất một dòng để chuyển");
  const groups = new Map();
  const selected = lines.map(actual => {
    const item = document.items.find(row => same(row._id, actual.lineId));
    if (!item || !/^\d{1,14}$/.test(actual.actualQtyBase) || !exact(actual.actualQtyBase).gt(0))
      throw validationError("Dòng hàng không hợp lệ hoặc lượng thực chuyển không dương");
    const id = String(item._id);
    const toLocationId = actual.toLocationId ?? item.details.toLocationId;
    const group = groups.get(id) ?? { item, destinations: new Set(), left: exact(item.qtyBase).minus(moved(item)) };
    if (group.destinations.has(String(toLocationId)))
      throw validationError("Một dòng hàng không được chọn hai lần cùng vị trí đích");
    group.destinations.add(String(toLocationId));
    group.left = group.left.minus(actual.actualQtyBase);
    if (group.left.lt(0)) throw validationError("Tổng lượng thực chuyển vượt phần còn lại của dòng hàng");
    groups.set(id, group);
    return { item, toLocationId, quantity: actual.actualQtyBase, measuredLoad: actual.measuredLoad };
  });
  for (const { item, destinations } of groups.values()) {
    if (document.workflowStatus === "OPEN" && !destinations.has(String(item.details.toLocationId)))
      throw validationError("Hãy cập nhật lệnh để đổi vị trí đích trước lần chuyển đầu tiên");
    // The first chosen destination is the next default when the operator reroutes a remainder.
    if (document.workflowStatus === "PARTIAL") item.details.toLocationId = destinations.values().next().value;
  }
  return selected;
}

// Keep the original expiry when a trip simply uses part of its planned bin.
// A split or reroute may leave a different quantity at the line's new default.
function settleDestinations(document, selected, storageIds, moved, actor, complete) {
  const now = new Date();
  consumeDestinationReservations(document, selected.map(({ item, toLocationId, quantity }) => ({
    receiptLineId: item._id, locationId: toLocationId, qtyBase: quantity,
  })), { complete, now });
  const changed = new Set();
  if (complete) return changed;
  for (const item of new Set(selected.map(part => part.item))) {
    const locationId = String(item.details.toLocationId);
    const left = exact(item.qtyBase).minus(moved(item));
    const hold = document.destinationReservations?.find(row => row.status === "ACTIVE" && same(row.receiptLineId, item._id));
    if (hold && hold.expiresAt > now && same(hold.locationId, locationId) &&
        exact(hold.reservedQty).minus(String(hold.consumedQty)).eq(left)) continue;
    releaseDestinationHolds(document, "REPLANNED", now, item._id);
    if (left.gt(0) && storageIds.has(locationId)) {
      addDestinationHold(document, item, locationId, left, actor, now);
      changed.add(locationId);
    }
  }
  return changed;
}

export function confirmLocationMovement(user, id, input) {
  return command(
    user,
    "CONFIRM_RELOCATION",
    "stock_relocation:confirm",
    id,
    input,
    replay,
    async (session, actor) => {
      const document = await task(id, actor, session);
      checkVersion(document, input.expectedVersion);
      // Warehouse staff share confirmations. Owners retain their own orders only.
      if (isOwner(actor) && !same(document.createdBy, actor._id))
        throw forbiddenError("Chủ cửa hàng chỉ được xác nhận lệnh do mình lập");
      if (!["OPEN", "PARTIAL"].includes(document.workflowStatus))
        throw validationError("Lệnh không còn mở");
      const snapshotBefore = await relocationSnapshot(document, session);
      const previous = await StockTransaction.find({
        sourceType: "transfer_orders",
        sourceId: id,
        operation: "RELOCATE",
      }).session(session);
      const moved = (item) =>
        previous
          .flatMap((t) => t.movements)
          .filter((m) => same(m.sourceLineId, item._id))
          .reduce((n, m) => n.plus(String(m.quantityBase)), exact("0"));
      const selected = tripAllocations(document, input.lines, moved);
      const warehouse = await relocationWarehouse(document.header.warehouseId, session);
      const before = await InventoryBalance.find({
        _id: { $in: document.items.map((i) => i.details.sourceBalanceId) },
      })
        .select("_id version")
        .session(session);
      const confirmedMoves = [];
      const storageIds = new Set();
      const sources = new Map();
      for (const { item, toLocationId, quantity } of selected) {
        const sourceId = String(item.details.sourceBalanceId);
        const ctx = sources.get(sourceId) ?? await sourceContext(sourceId, session);
        sources.set(sourceId, ctx);
        if (ctx.balance.version !== item.details.sourceBalanceVersion)
          throw versionConflict(
            "Tồn đã thay đổi; hủy phần còn lại và lập lại lệnh nếu đã chuyển một phần",
          );
        if (
          !ctx.location || !same(ctx.location._id, item.details.fromLocationId) ||
          !same(ctx.location.warehouseId, warehouse._id) ||
          !same(ctx.batch._id, item.lotId) ||
          ctx.balance.qualityStatus !== item.details.qualityCode ||
          ctx.balance.ownerType !== item.details.ownerType ||
          ((ctx.balance.ownerId != null || item.details.ownerId != null) &&
            !same(ctx.balance.ownerId, item.details.ownerId))
        )
          throw validationError("Tồn không khớp lệnh");
        const target = await relocationTarget(ctx, toLocationId, warehouse, session);
        if (target.locationType === "STORAGE") storageIds.add(String(toLocationId));
        confirmedMoves.push({ lineId: String(item._id), qtyBase: quantity, toLocationCode: target.code });
      }
      const locations = selected.flatMap(({ item, toLocationId }) => [item.details.fromLocationId, toLocationId]);
      await guardLocations(locations, session);
      const posting = beginStock(document, actor, "RELOCATE", input);
      const holdCount = await settleSources(document, actor, session, selected);
      for (const { item, toLocationId, quantity, measuredLoad } of selected) {
        // Only the lot/owner/quality identity is reused. moveStock reads the live quantities for each allocation.
        const ctx = sources.get(String(item.details.sourceBalanceId));
        const destination = await balanceAt(
          { type: "LOCATION", locationId: toLocationId },
          ctx.balance,
          ctx.balance.qualityStatus,
          session,
        );
        await moveStock(
          ctx.balance._id,
          destination._id,
          quantity,
          item._id,
          posting,
          actor,
          session,
          {
            measuredLoad,
            preserveReservations: true,
            excludeTaskId: id,
            packagingState: item.details.packagingState,
          },
        );
      }
      await posting.save({ session });
      const after = await InventoryBalance.find({
        _id: { $in: before.map((b) => b._id) },
      })
        .select("_id version")
        .session(session);
      for (const item of document.items) {
        const old = before.find((b) =>
          same(b._id, item.details.sourceBalanceId),
        );
        if (old && old.version === item.details.sourceBalanceVersion)
          item.details.sourceBalanceVersion = after.find((b) =>
            same(b._id, old._id),
          ).version;
      }
      const movedAfterTrip = item => posting.movements
        .filter(row => same(row.sourceLineId, item._id))
        .reduce((sum, row) => sum.plus(String(row.quantityBase)), moved(item));
      const complete = document.items.every(item => movedAfterTrip(item).eq(String(item.qtyBase)));
      const replanned = settleDestinations(document, selected, storageIds, movedAfterTrip, actor, complete);
      document.workflowStatus = complete ? "CONFIRMED" : "PARTIAL";
      if (complete) {
        document.header.confirmedBy = actor._id;
        document.header.confirmedAt = new Date();
      }
      document.stockTransactionId = posting._id;
      const saved = await saveVersion(document, input.expectedVersion, session);
      // Read the updated holds in this transaction. Stock already moved must count only once.
      const targets = selected.map(part => part.toLocationId);
      await verifyCapacity(targets, session, targets);
      for (const locationId of replanned) await assertLocationLoad(locationId, [], session);
      // Older orders only had a pending task. Protect the remainder on their first partial trip.
      if (!complete && !holdCount) {
        await reserveSources(saved, actor, session, movedAfterTrip);
      }
      return {
        document: saved,
        versionBefore: input.expectedVersion,
        stockTransactionId: posting._id,
        auditChanges: snapshotChange(snapshotBefore, { ...await relocationSnapshot(saved, session), confirmedMoves }),
      };
    },
  );
}
