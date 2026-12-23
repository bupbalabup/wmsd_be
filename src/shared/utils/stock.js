import {
  InventoryBalance,
  StockHoldingPoint,
  StockReservation,
  SalesGoodsIssue,
  StockTransaction,
  Stocktake,
  StocktakeLocationLock,
  WarehouseLocation,
  Warehouse,
  ProductBatch,
  Product,
  TransferOrder,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import { checkBinCapacity } from "../../models/capacity.js";
import {
  ApiError,
  ERROR_CODES,
  validationError,
  versionConflict,
} from "./ApiError.js";
import { newId, same, hash } from "./document-command.js";
import { cartonUnitCode } from "./conversions.js";
import {
  activeDestinationReservations,
  assertLocationLoad,
  increasedLocations,
  noteIncrease,
  rowsVolume,
} from "./location-space.js";

export const remainingReservation = (row) =>
  exact(row.reservedQty)
    .minus(String(row.consumedQty))
    .minus(String(row.releasedQty))
    .minus(String(row.movedQty));

// Tăng stockOperationVersion theo thứ tự ID để khóa tuần tự mọi lệnh tồn kho trên cùng kho, kể cả ô mới tạo.
export async function guardWarehouses(ids, session) {
  for (const warehouseId of [
    ...new Set(ids.filter(Boolean).map(String)),
  ].sort()) {
    const warehouse = await Warehouse.findOneAndUpdate(
      { _id: warehouseId, isActive: true },
      { $inc: { stockOperationVersion: 1 } },
      { session, returnDocument: "after", timestamps: false },
    );
    if (!warehouse) throw validationError("Kho đã ngừng hoạt động");
  }
}

/** Locked locations -> the slip that locks them. Usable wherever only `has(locationId)` is needed. */
export async function stocktakeLocks(locationIds, session) {
  const ids = [...new Set((locationIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const locks = await StocktakeLocationLock.find({
    locationId: { $in: ids },
    status: "LOCKED",
  })
    .select("locationId stocktakeId")
    .session(session)
    .lean();
  if (!locks.length) return new Map();
  const slips = await Stocktake.find({
    _id: { $in: locks.map((lock) => lock.stocktakeId) },
  })
    .select("documentNo")
    .session(session)
    .lean();
  const numbers = new Map(
    slips.map((slip) => [String(slip._id), slip.documentNo]),
  );
  return new Map(
    locks.map((lock) => [
      String(lock.locationId),
      {
        stocktakeId: String(lock.stocktakeId),
        stocktakeNo: numbers.get(String(lock.stocktakeId)) ?? null,
      },
    ]),
  );
}

/** Names every locked location and its slip, so the warehouse knows which stocktake to finish first. */
async function stocktakeLockedError(locationIds, session) {
  const locks = await stocktakeLocks(locationIds, session);
  const rows = await WarehouseLocation.find({ _id: { $in: [...locks.keys()] } })
    .select("code name")
    .sort({ code: 1 })
    .session(session)
    .lean();
  const locations = rows.map((row) => ({
    locationId: String(row._id),
    locationName: row.name?.trim() || row.code,
    ...locks.get(String(row._id)),
  }));
  const bySlip = Map.groupBy(locations, (row) => row.stocktakeNo);
  const text = [...bySlip]
    .map(
      ([slip, group]) =>
        `Ô ${group.map((row) => row.locationName).join(", ")} đang khóa kiểm kê${slip ? ` theo phiếu ${slip}` : ""}`,
    )
    .join(". ");
  return new ApiError(
    400,
    `${text}. Hãy hoàn thành phiếu kiểm kê rồi thực hiện lại.`,
    {
      code: ERROR_CODES.STOCKTAKE_LOCKED,
      details: { locations },
    },
  );
}

// Khóa tuần tự kho và các vị trí bằng cách tăng operationVersion, đồng thời chặn vị trí ngừng hoạt động hoặc đang khóa kiểm kê.
export async function guardLocations(ids, session) {
  const scoped = await WarehouseLocation.find({
    _id: { $in: ids.filter(Boolean) },
  })
    .select("warehouseId")
    .session(session);
  await guardWarehouses(
    scoped.map((location) => location.warehouseId),
    session,
  );
  const locked = [];
  for (const locationId of [
    ...new Set(ids.filter(Boolean).map(String)),
  ].sort()) {
    const location = await WarehouseLocation.findOneAndUpdate(
      { _id: locationId, isActive: true },
      { $inc: { operationVersion: 1 } },
      { session, returnDocument: "after" },
    );
    if (
      !location ||
      !(await Warehouse.exists({
        _id: location.warehouseId,
        isActive: true,
      }).session(session))
    )
      throw validationError("Kho hoặc vị trí đã ngừng hoạt động");
    if (
      await StocktakeLocationLock.exists({
        locationId,
        status: "LOCKED",
      }).session(session)
    )
      locked.push(locationId);
  }
  if (locked.length) throw await stocktakeLockedError(locked, session);
}
// Read-side helper for every option/lookup that offers stock (decision 22 Nov 2026, same for every role):
// stock in a location held by an active stocktake lock (status LOCKED) has zero selectable quantity.
// Returns the Set of those location ids (as strings). Writers keep their own guardLocations refusal.
export async function stocktakeLockedLocations(locationIds, session) {
  const ids = [...new Set((locationIds || []).filter(Boolean).map(String))];
  if (!ids.length) return new Set();
  const locks = await StocktakeLocationLock.find({
    locationId: { $in: ids },
    status: "LOCKED",
  })
    .select("locationId")
    .session(session)
    .lean();
  return new Set(locks.map((lock) => String(lock.locationId)));
}
// 09/12/2026 (user decision, replaces "RECEIVING or STAGING" of the same day): good inbound stock lands only in a
// staging (tập kết) area, and putaway takes stock only from there. RECEIVING locations no longer receive good stock.
export const INBOUND_LOCATION_TYPES = ["STAGING"];
export async function defaultStagingLocation(warehouseId, session) {
  const staging = await WarehouseLocation.findOne({
    warehouseId,
    locationType: "STAGING",
    isActive: true,
  })
    .sort({ code: 1, _id: 1 })
    .select("_id")
    .session(session);
  if (!staging) throw validationError("Kho chưa có khu tập kết đang hoạt động");
  return staging;
}

export async function locationAt(id, warehouseId, kinds, session) {
  const location = await WarehouseLocation.findOne({
    _id: id,
    warehouseId,
    isActive: true,
  }).session(session);
  if (!location || (kinds?.length && !kinds.includes(location.locationType)))
    throw validationError("Vị trí không thuộc kho hoặc sai loại");
  return location;
}

export async function sourceContext(id, session) {
  const balance = await InventoryBalance.findById(id).session(session);
  if (!balance) throw validationError("Không tìm thấy tồn nguồn");
  const point = await StockHoldingPoint.findById(
    balance.holdingPointId,
  ).session(session);
  const batch = await ProductBatch.findById(balance.batchId).session(session);
  const product =
    batch && (await Product.findById(batch.productId).session(session));
  if (!point || !batch || !product)
    throw validationError("Tồn thiếu điểm giữ hàng, lô hoặc sản phẩm");
  const location = point.locationId
    ? await WarehouseLocation.findById(point.locationId).session(session)
    : null;
  return { balance, point, batch, product, location };
}

// Tìm hoặc tự tạo mới StockHoldingPoint và InventoryBalance (tồn = 0) tương ứng cho ô/lô/chất lượng/chủ sở hữu (có ghi DB).
export async function balanceAt(pointFields, source, qualityStatus, session) {
  let point = await StockHoldingPoint.findOne(pointFields).session(session);
  if (!point)
    point = await new StockHoldingPoint(pointFields).save({ session });
  const fields = {
    holdingPointId: point._id,
    batchId: source.batchId,
    qualityStatus,
    ownerType: source.ownerType,
    ownerId: source.ownerId ?? null,
  };
  return (
    (await InventoryBalance.findOne(fields).session(session)) ??
    (await new InventoryBalance({
      ...fields,
      quantityBase: "0",
      version: 0,
      packagingPortions: [],
    }).save({ session }))
  );
}
// Keep the source line and order so stocktake warnings can identify each unfinished task.
export async function pendingTaskLines(balanceIds, session, excludeTaskId) {
  const tasks = await TransferOrder.find({
    ...(excludeTaskId && { _id: { $ne: excludeTaskId } }),
    workflowStatus: { $in: ["OPEN", "DRAFT", "PARTIAL"] },
    "items.details.sourceBalanceId": { $in: balanceIds },
  }).select("documentNo workflowStatus header.taskKind items._id items.details.sourceBalanceId items.details.toLocationId items.qtyBase")
    .session(session).lean();
  if (!tasks.length) return [];
  const transactions = await StockTransaction.find({
    sourceType: "transfer_orders",
    sourceId: { $in: tasks.map((t) => t._id) },
  }).select("sourceId movements").session(session).lean();
  const moved = new Map();
  const key = (task, line, balance) => JSON.stringify([task, line, balance].map(String));
  for (const tx of transactions) {
    for (const move of tx.movements) {
      const id = key(tx.sourceId, move.sourceLineId, move.fromBalanceId);
      moved.set(id, (moved.get(id) ?? exact("0")).plus(String(move.quantityBase)));
    }
  }
  const wanted = new Set(balanceIds.map(String));
  const lines = [];
  for (const task of tasks) {
    for (const item of task.items) {
      const balanceId = item.details?.sourceBalanceId;
      if (!wanted.has(String(balanceId))) continue;
      const actual = moved.get(key(task._id, item._id, balanceId)) ?? exact("0");
      lines.push({ task, item, balanceId, remaining: exact(item.qtyBase).minus(actual) });
    }
  }
  return lines;
}

export async function pendingTaskQuantity(balanceId, session, excludeTaskId) {
  const lines = await pendingTaskLines([balanceId], session, excludeTaskId);
  return lines.reduce((total, line) => total.plus(line.remaining), exact("0"));
}
export async function freeQuantity(balance, session, excludeTaskId) {
  const reservations = await StockReservation.find({
    balanceId: balance._id,
  }).session(session);
  const reserved = reservations.reduce(
    (sum, row) => sum.plus(remainingReservation(row)),
    exact("0"),
  );
  const pending = await unreservedPendingTaskQuantity(
    balance._id,
    session,
    excludeTaskId,
  );
  return exact(balance.quantityBase)
    .minus(reserved)
    .minus(pending);
}
// Tính lượng tồn rảnh (Map balanceId -> Decimal) theo lô cho nhiều balance bằng số query cố định, nhận session để dùng được trong transaction
// (khác với freeQuantities ở stock-availability-read.js chỉ phục vụ luồng đọc không nhận session).
export async function freeQuantities(balances, session) {
  const result = new Map();
  if (!balances.length) return result;
  const ids = balances.map((balance) => balance._id);
  const [reservations, tasks] = await Promise.all([
    StockReservation.find({ balanceId: { $in: ids } }).session(session),
    TransferOrder.find({
      workflowStatus: { $in: ["OPEN", "DRAFT", "PARTIAL"] },
      "items.details.sourceBalanceId": { $in: ids },
    })
      .session(session)
      .lean(),
  ]);
  const transactions = tasks.length
    ? await StockTransaction.find({
        sourceType: "transfer_orders",
        sourceId: { $in: tasks.map((task) => task._id) },
      })
        .session(session)
        .lean()
    : [];
  const movementsByTask = new Map();
  for (const transaction of transactions) {
    const key = String(transaction.sourceId);
    movementsByTask.set(key, [
      ...(movementsByTask.get(key) ?? []),
      ...transaction.movements,
    ]);
  }
  for (const balance of balances) {
    const reserved = reservations
      .filter((row) => same(row.balanceId, balance._id))
      .reduce(
        (total, row) => total.plus(remainingReservation(row)),
        exact("0"),
      );
    const own = tasks.filter((task) =>
      task.items.some((item) =>
        same(item.details?.sourceBalanceId, balance._id),
      ),
    );
    const pending = own.reduce(
      (total, task) =>
        total.plus(
          task.items
            .filter((item) => same(item.details?.sourceBalanceId, balance._id))
            .reduce((n, item) => {
              const actual = (movementsByTask.get(String(task._id)) ?? [])
                .filter(
                  (move) =>
                    same(move.sourceLineId, item._id) &&
                    same(move.fromBalanceId, balance._id),
                )
                .reduce(
                  (v, move) => v.plus(String(move.quantityBase)),
                  exact("0"),
                );
              return n.plus(exact(item.qtyBase).minus(actual));
            }, exact("0")),
        ),
      exact("0"),
    );
    const taskIds = own.map((task) => task._id);
    const covered = reservations
      .filter(
        (row) =>
          same(row.balanceId, balance._id) &&
          row.executionRef?.documentType === "transfer_orders" &&
          taskIds.some((id) => same(id, row.executionRef.documentId)),
      )
      .reduce(
        (total, row) => total.plus(remainingReservation(row)),
        exact("0"),
      );
    const unreservedPending = pending.gt(covered)
      ? pending.minus(covered)
      : exact("0");
    result.set(
      String(balance._id),
      exact(balance.quantityBase)
        .minus(reserved)
        .minus(unreservedPending),
    );
  }
  return result;
}
// Sales picking tasks are backed by execution reservations. Count that stock
// once; relocation/putaway tasks without reservations still consume headroom.
export async function unreservedPendingTaskQuantity(
  balanceId,
  session,
  excludeTaskId,
) {
  const pending = await pendingTaskQuantity(balanceId, session, excludeTaskId);
  const tasks = await TransferOrder.find({
    ...(excludeTaskId && { _id: { $ne: excludeTaskId } }),
    workflowStatus: { $in: ["OPEN", "DRAFT", "PARTIAL"] },
    "items.details.sourceBalanceId": balanceId,
  }).session(session);
  const reservations = await StockReservation.find({
    balanceId,
    "executionRef.documentType": "transfer_orders",
    "executionRef.documentId": { $in: tasks.map((t) => t._id) },
  }).session(session);
  const covered = reservations.reduce(
    (n, r) => n.plus(remainingReservation(r)),
    exact("0"),
  );
  return pending.gt(covered) ? pending.minus(covered) : exact("0");
}
// Khởi tạo document StockTransaction mới trong bộ nhớ (chưa lưu DB) kèm hash khóa chống trùng để gom các dòng movements.
export function beginStock(document, user, operation, input) {
  const requestHash = hash({
    document: String(document._id),
    operation,
    input,
  });
  return new StockTransaction({
    sourceType: document.constructor.collection.name,
    sourceId: document._id,
    operation,
    eventKey: String(document.version),
    requestKey: hash({
      user: String(user._id),
      document: String(document._id),
      operation,
      key: input.operationKey ?? input.idempotencyKey,
    }),
    requestHash,
    performedBy: user._id,
    occurredAt: new Date(),
    recordedAt: new Date(),
    movements: [],
  });
}

// Outbound may open cartons; explicit LOOSE relocation may split existing loose
// stock with conservative volume bounds. Other movements keep whole portions.
export function splitPortions(
  portions,
  quantity,
  actorId,
  {
    allowOpening = false,
    allowLooseSplit = false,
    preferExactPortion = false,
    cartonQtyBase,
  } = {},
) {
  if (cartonQtyBase != null) {
    const boxed = exact(String(cartonQtyBase));
    const loose = exact(quantity).minus(boxed);
    if (boxed.lt(0) || loose.lt(0))
      throw validationError("Số lượng hộp nguyên không hợp lệ");
    const sealed = splitPortions(
      portions.filter((portion) => portion.packagingState === "SEALED"),
      boxed.toFixed(),
      actorId,
    );
    const pieces = splitPortions(
      portions.filter((portion) => portion.packagingState !== "SEALED"),
      loose.toFixed(),
      actorId,
      { allowLooseSplit: true, preferExactPortion: true },
    );
    return {
      kept: [...sealed.kept, ...pieces.kept],
      taken: [...sealed.taken, ...pieces.taken],
    };
  }
  let remaining = exact(quantity);
  const kept = [],
    taken = [];
  let ordered = allowOpening
    ? [...portions].sort(
        (a, b) =>
          Number(a.packagingState === "SEALED") -
          Number(b.packagingState === "SEALED"),
      )
    : portions;
  if (preferExactPortion) {
    const index = ordered.findIndex((p) => exact(p.quantityBase).eq(remaining));
    if (index > 0)
      ordered = [
        ordered[index],
        ...ordered.slice(0, index),
        ...ordered.slice(index + 1),
      ];
  }
  for (const original of ordered) {
    const portion = original.toObject ? original.toObject() : { ...original };
    const available = exact(portion.quantityBase);
    if (remaining.isZero()) {
      kept.push(portion);
      continue;
    }
    if (remaining.gte(available)) {
      taken.push(portion);
      remaining = remaining.minus(available);
      continue;
    }
    if (
      (allowOpening ||
        (allowLooseSplit && portion.packagingState === "LOOSE")) &&
      (portion.packagingState !== "SEALED" ||
        portion.measuredVolumeMm3 != null ||
        exact(portion.extraOccupiedVolumeMm3 || "0").gt(0) ||
        !remaining
          .div(String(portion.packagingSnapshot?.baseUnitsPerPackage || "1"))
          .isInteger())
    ) {
      const snapshot = portion.packagingSnapshot;
      const cartonVolume =
        snapshot?.outerLengthMm &&
        snapshot.outerWidthMm &&
        snapshot.outerHeightMm
          ? exact(String(snapshot.outerLengthMm))
              .mul(String(snapshot.outerWidthMm))
              .mul(String(snapshot.outerHeightMm))
          : null;
      const perPack = exact(String(snapshot?.baseUnitsPerPackage || "1"));
      const cartonBound = cartonVolume?.mul(available.div(perPack).ceil());
      let bound =
        portion.measuredVolumeMm3 ??
        portion.volumeUpperBoundMm3 ??
        cartonBound?.toFixed();
      if (
        portion.packagingState === "SEALED" &&
        cartonBound &&
        (bound == null || cartonBound.gt(String(bound)))
      )
        bound = cartonBound.toFixed();
      if (bound == null || !exact(bound).gt(0))
        throw validationError(
          "Thiếu kích thước hoặc giới hạn thể tích đã biết để mở/tách hộp",
        );
      const open = (qty, id, upperBound) => ({
        ...portion,
        _id: id,
        packagingState: portion.packagingState === "LOOSE" ? "LOOSE" : "OPEN",
        quantityBase: qty.toFixed(),
        sealedPackCount: undefined,
        measuredVolumeMm3: undefined,
        extraOccupiedVolumeMm3: undefined,
        volumeUpperBoundMm3: exact(upperBound)
          .plus(String(portion.extraOccupiedVolumeMm3 || "0"))
          .mul(1000000)
          .ceil()
          .div(1000000)
          .toFixed(),
        updatedBy: actorId,
      });
      if (
        portion.packagingState === "SEALED" &&
        cartonVolume &&
        portion.measuredVolumeMm3 == null &&
        !exact(portion.extraOccupiedVolumeMm3 || "0").gt(0)
      ) {
        const wholeTaken = remaining.dividedToIntegerBy(perPack),
          looseTaken = remaining.mod(perPack),
          wholeKept = exact(portion.sealedPackCount).minus(wholeTaken).minus(1);
        if (wholeTaken.gt(0))
          taken.push({
            ...portion,
            _id: newId(),
            sealedPackCount: wholeTaken.toNumber(),
            quantityBase: wholeTaken.mul(perPack).toFixed(),
            updatedBy: actorId,
          });
        taken.push(open(looseTaken, newId(), cartonVolume));
        if (wholeKept.gt(0))
          kept.push({
            ...portion,
            sealedPackCount: wholeKept.toNumber(),
            quantityBase: wholeKept.mul(perPack).toFixed(),
            updatedBy: actorId,
          });
        kept.push(
          open(
            perPack.minus(looseTaken),
            wholeKept.gt(0) ? newId() : portion._id,
            cartonVolume,
          ),
        );
      } else {
        taken.push(open(remaining, newId(), bound));
        kept.push(open(available.minus(remaining), portion._id, bound));
      }
      remaining = exact("0");
      continue;
    }
    if (
      portion.packagingState !== "SEALED" ||
      portion.measuredVolumeMm3 != null ||
      exact(portion.extraOccupiedVolumeMm3 ?? "0").gt(0)
    ) {
      throw validationError(
        "Phần hàng mở/lẻ cần được đo và tách quy cách trước khi chuyển một phần",
      );
    }
    const packs = remaining.div(
      String(portion.packagingSnapshot.baseUnitsPerPackage),
    );
    if (!packs.isInteger())
      throw validationError(
        "Không tự mở hộp; chọn lượng nguyên hộp hoặc phần hàng lẻ đã đo",
      );
    taken.push({
      ...portion,
      _id: newId(),
      sealedPackCount: packs.toNumber(),
      quantityBase: remaining.toFixed(),
      updatedBy: actorId,
    });
    kept.push({
      ...portion,
      sealedPackCount: portion.sealedPackCount - packs.toNumber(),
      quantityBase: available.minus(remaining).toFixed(),
      updatedBy: actorId,
    });
    remaining = exact("0");
  }
  if (!remaining.isZero())
    throw validationError("Quy cách tồn không đủ số lượng");
  return { kept, taken };
}
export function retainPortions(balance, kept) {
  const keptIds = new Set(kept.map((row) => String(row._id)));
  balance.packagingPortions.pull(
    ...balance.packagingPortions
      .filter((row) => !keptIds.has(String(row._id)))
      .map((row) => row._id),
  );
  for (const portion of kept) {
    const retained = balance.packagingPortions.id(portion._id);
    if (!retained) {
      balance.packagingPortions.push(portion);
      continue;
    }
    for (const field of [
      "quantityBase",
      "packagingState",
      "sealedPackCount",
      "measuredVolumeMm3",
      "volumeUpperBoundMm3",
      "extraOccupiedVolumeMm3",
      "updatedBy",
    ])
      retained[field] = portion[field];
  }
}
async function saveBalance(balance, beforeVersion, session) {
  await balance.validate();
  const result = await InventoryBalance.updateOne(
    { _id: balance._id, version: beforeVersion },
    {
      $set: {
        measuredLoad: exact(balance.quantityBase).gt(0)
          ? (balance.measuredLoad ?? null)
          : null,
        quantityBase: balance.quantityBase,
        packagingPortions: balance.packagingPortions,
      },
      $inc: { version: 1 },
    },
    { session },
  );
  if (result.matchedCount !== 1) throw versionConflict("Tồn đã thay đổi");
}
export async function restorableDispatchBalances(dispatch, session) {
  const lastMoveByBalance = new Map(
    (dispatch?.movements ?? []).map((move) => [
      String(move.fromBalanceId),
      move,
    ]),
  );
  const balances = new Set();
  for (const move of lastMoveByBalance.values()) {
    if (!move.fromBalanceId || !exact(move.fromAfter ?? 0).gt(0)) continue;
    // A later movement to zero means this balance may now identify a different pallet of the same lot.
    const emptied = await StockTransaction.exists({
      _id: { $ne: dispatch._id },
      recordedAt: { $gte: dispatch.recordedAt },
      movements: {
        $elemMatch: { fromBalanceId: move.fromBalanceId, fromAfter: 0 },
      },
    }).session(session);
    if (!emptied) balances.add(String(move.fromBalanceId));
  }
  return balances;
}

// A STORAGE destination must have its rack/size set up. 09/12/2026 (user decision): a STORAGE location may hold
// several products and lots, so stock already there no longer blocks the write; verifyCapacity adds every
// balance at the location. Lots, quality and owners stay separate balances (unique balance key).
// 09/12/2026 (Phase 5D): with `quantity` (every caller that adds stock) the location load is checked before the
// write and the location is noted as increased, so verifyCapacity counts any unconsumed holds there.
export async function assertStorageDestinationReady(
  balance,
  session,
  posting,
  sourceId,
  { quantity, excludeTaskId } = {},
) {
  const point = await StockHoldingPoint.findById(
    balance.holdingPointId,
  ).session(session);
  if (point?.type !== "LOCATION") return;
  if (quantity != null) {
    const ownTask =
      excludeTaskId ??
      (posting?.sourceType === "transfer_orders"
        ? posting.sourceId
        : undefined);
    noteIncrease(session, point.locationId);
    const batch = await ProductBatch.findById(balance.batchId)
      .select("productId")
      .session(session);
    const product =
      batch &&
      (await Product.findById(batch.productId)
        .select("_id unitWeightKg")
        .session(session)
        .lean());
    await assertLocationLoad(
      point.locationId,
      [{ product, quantityBase: String(quantity) }],
      session,
      { excludeTaskId: ownTask },
    );
  }
  // A document may split one physical load from the same source into sealed and loose lines.
  if (
    posting?.movements?.some(
      (row) =>
        same(row.toBalanceId, balance._id) &&
        String(row.fromBalanceId ?? "") === String(sourceId ?? ""),
    )
  )
    return;
  const rack = await WarehouseLocation.findOne({
    _id: point.locationId,
    locationType: "STORAGE",
  })
    .select("rackSetupPending")
    .session(session);
  if (rack?.rackSetupPending)
    throw validationError(
      "Hãy cấu hình kệ, tầng và kích thước ô trước khi cất hàng",
    );
}
/** @deprecated name kept for existing callers; the location no longer has to be empty or single-lot. */
export const assertEmptyRackDestination = assertStorageDestinationReady;

export async function pinnedDirectIssueHolds(reservations, session) {
  const candidates = reservations.filter(
    (row) =>
      remainingReservation(row).gt(0) &&
      row.demandRef.documentType === "customer_requests" &&
      row.executionRef?.documentType === "sales_goods_issues",
  );
  if (!candidates.length) return [];
  const directIssues = await SalesGoodsIssue.distinct("_id", {
    _id: { $in: candidates.map((row) => row.executionRef.documentId) },
    "header.fulfillmentMode": "DIRECT",
  }).session(session);
  const directIds = new Set(directIssues.map(String));
  return candidates.filter((row) =>
    directIds.has(String(row.executionRef.documentId)),
  );
}

export async function moveStock(
  sourceId,
  destinationId,
  quantity,
  itemId,
  stockTransaction,
  user,
  session,
  {
    measuredLoad,
    preserveReservations = false,
    excludeTaskId,
    portionIds,
    cartonQtyBase,
    allowOpening = false,
    packagingState,
  } = {},
) {
  if (same(sourceId, destinationId))
    throw validationError("Nguồn và đích phải khác nhau");
  const source = await InventoryBalance.findById(sourceId).session(session);
  const destination =
    await InventoryBalance.findById(destinationId).session(session);
  if (
    !source ||
    !destination ||
    !same(source.batchId, destination.batchId) ||
    source.ownerType !== destination.ownerType ||
    String(source.ownerId) !== String(destination.ownerId)
  )
    throw validationError("Không đổi lô hoặc chủ hàng khi chuyển tồn");
  if (!same(source.holdingPointId, destination.holdingPointId))
    await assertStorageDestinationReady(
      destination,
      session,
      stockTransaction,
      sourceId,
      { quantity, excludeTaskId },
    );
  const amount = exact(quantity),
    from = exact(source.quantityBase),
    to = exact(destination.quantityBase);
  const batch = await ProductBatch.findById(source.batchId).session(session);
  const product =
    batch && (await Product.findById(batch.productId).session(session));
  if (!product || (product.wholeBaseUnits && !amount.isInteger()))
    throw validationError("Lượng chuyển không đúng đơn vị gốc");
  if (!amount.gt(0) || amount.gt(from))
    throw validationError("Không đủ tồn nguồn");
  const reservations = await StockReservation.find({
    balanceId: sourceId,
  }).session(session);
  const reserved = reservations.reduce(
    (sum, row) => sum.plus(remainingReservation(row)),
    exact("0"),
  );
  // Relocation holds belong to their source bin. Only the confirming line can consume them.
  const pinned = preserveReservations
    ? [
        ...(await pinnedDirectIssueHolds(reservations, session)),
        ...reservations.filter(
          (row) => row.demandRef.documentType === "transfer_orders",
        ),
      ]
    : [];
  const pinnedIds = new Set(pinned.map((row) => String(row._id)));
  const reservedAtSource = preserveReservations
    ? pinned.reduce((sum, row) => sum.plus(remainingReservation(row)), exact(0))
    : reserved;
  const pending = await unreservedPendingTaskQuantity(
    sourceId,
    session,
    excludeTaskId,
  );
  if (
    amount
      .plus(pending)
      .plus(reservedAtSource)
      .gt(from)
  )
    throw validationError("Tồn đã được giữ hoặc lập lệnh khác");
  // portionIds limits the split to the portions of one source line (e.g. one receipt line in a shared receiving balance).
  const inPool = (row) =>
    (portionIds === undefined || portionIds.some((id) => same(id, row._id))) &&
    (!packagingState || row.packagingState === packagingState);
  const split = splitPortions(
    source.packagingPortions.filter(inPool),
    amount,
    user._id,
    {
      allowOpening,
      allowLooseSplit: packagingState === "LOOSE",
      cartonQtyBase,
    },
  );
  const kept = [
      ...source.packagingPortions
        .filter((row) => !inPool(row))
        .map((row) => (row.toObject ? row.toObject() : { ...row })),
      ...split.kept,
    ],
    taken = split.taken;
  // Retain existing subdocuments rather than recasting their immutable creation
  // timestamps when an earlier portion is removed from the array.
  if (to.isZero())
    destination.measuredLoad =
      measuredLoad ?? (from.eq(amount) ? source.measuredLoad : null);
  retainPortions(source, kept);
  destination.packagingPortions.push(...taken);
  source.quantityBase = from.minus(amount).toFixed();
  destination.quantityBase = to.plus(amount).toFixed();
  const movementId = newId();
  if (preserveReservations) {
    let toMove = amount.minus(from.minus(reserved));
    for (const reservation of reservations) {
      if (toMove.lte(0)) break;
      if (pinnedIds.has(String(reservation._id))) continue;
      const available = remainingReservation(reservation),
        portion = available.lt(toMove) ? available : toMove;
      if (!portion.gt(0)) continue;
      const result = await StockReservation.updateOne(
        { _id: reservation._id, version: reservation.version },
        {
          $set: {
            movedQty: exact(reservation.movedQty).plus(portion).toFixed(),
            updatedBy: user._id,
          },
          $inc: { version: 1 },
        },
        { session },
      );
      if (result.matchedCount !== 1)
        throw versionConflict("Giữ hàng đã thay đổi");
      await new StockReservation({
        demandRef: reservation.demandRef,
        executionRef: reservation.executionRef,
        balanceId: destinationId,
        reservedQty: portion.toFixed(),
        previousReservationId: reservation._id,
        sourceAllocationId: reservation.sourceAllocationId,
        originMovementId: movementId,
        creationKey: hash({
          movement: String(movementId),
          source: String(reservation._id),
        }),
        createdBy: user._id,
      }).save({ session });
      toMove = toMove.minus(portion);
    }
  }
  await saveBalance(source, source.version, session);
  await saveBalance(destination, destination.version, session);
  stockTransaction.movements.push({
    _id: movementId,
    transactionId: stockTransaction._id,
    lineNo: stockTransaction.movements.length + 1,
    sourceLineId: itemId,
    fromBalanceId: sourceId,
    toBalanceId: destinationId,
    quantityBase: amount.toFixed(),
    fromBefore: from.toFixed(),
    fromAfter: source.quantityBase,
    toBefore: to.toFixed(),
    toAfter: destination.quantityBase,
  });
  return destination;
}
// Capacity overrides acknowledge the exact post-operation quantity and dimensions, inside the transaction.
export async function verifyCapacity(locationIds, session, destinations = []) {
  const points = await StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: locationIds },
  })
    .session(session)
    .lean();
  const balances = await InventoryBalance.find({
    holdingPointId: { $in: points.map((point) => point._id) },
  })
    .session(session)
    .lean();
  const locations = await WarehouseLocation.find({ _id: { $in: locationIds } })
    .session(session)
    .lean();
  const warehouses = await Warehouse.find({
    _id: { $in: locations.map((location) => location.warehouseId) },
  })
    .session(session)
    .lean();
  const batches = await ProductBatch.find({
    _id: { $in: balances.map((balance) => balance.batchId) },
  })
    .session(session)
    .lean();
  const products = await Product.find({
    _id: { $in: batches.map((row) => row.productId) },
  })
    .session(session)
    .lean();
  // Put-away has already consumed its matching holds in this transaction.
  // Other lines on the same task still reserve space, as do other tasks.
  const noted = new Set([
    ...increasedLocations(session),
    ...destinations.map(String),
  ]);
  const reserved_volumes = new Map();
  for (const id of new Set(locationIds.filter(Boolean).map(String))) {
    if (!noted.has(id)) continue;
    const held = await activeDestinationReservations([id], session);
    if (!held.length) continue;
    const owned = await Product.find({
      _id: { $in: held.map((row) => row.productId) },
    })
      .select("lengthMm widthMm heightMm")
      .session(session)
      .lean();
    const volume = rowsVolume(
      held.map((row) => ({
        product: owned.find((item) => same(item._id, row.productId)),
        quantityBase: row.openQty.toFixed(),
      })),
    );
    if (volume == null)
      throw validationError(
        "Thiếu kích thước sản phẩm đang giữ chỗ trong ô đích",
      );
    if (volume.gt(0)) reserved_volumes.set(id, volume);
  }
  try {
    checkBinCapacity({
      stock_holding_points: points,
      inventory_balances: balances,
      warehouse_locations: locations,
      warehouses,
      product_batches: batches,
      products,
      reserved_volumes,
    });
  } catch (error) {
    if (error.code === "DESTINATION_SPACE_INSUFFICIENT") {
      throw new ApiError(400, error.message, {
        code: error.code,
        details: error.details,
      });
    }
    throw validationError(error.message);
  }
}

const missingVolumeDimensions =
  "Thiếu kích thước lô/sản phẩm, cần nhập thể tích thực đo";
function isPositiveDecimal(value) {
  const decimal = exact(value ?? 0);
  return decimal.isFinite() && decimal.gt(0);
}

function estimateVolume(state, quantity, batch, product) {
  const dims =
    state === "OPEN"
      ? [batch?.cartonLengthMm, batch?.cartonWidthMm, batch?.cartonHeightMm]
      : [product?.lengthMm, product?.widthMm, product?.heightMm];
  if (
    !dims.every(isPositiveDecimal) ||
    (state === "OPEN" && !isPositiveDecimal(batch?.piecesPerCarton))
  ) {
    throw validationError(missingVolumeDimensions);
  }
  const units =
    state === "OPEN"
      ? exact(quantity).div(batch.piecesPerCarton).ceil()
      : exact(quantity);
  return dims
    .reduce((volume, dim) => volume.mul(String(dim)), units)
    .toDecimalPlaces(3)
    .toFixed();
}

// allowInactiveProduct: goods of an already issued PO are still received after the product is switched off.
export async function receiveStock(
  balance,
  item,
  portions,
  posting,
  user,
  session,
  condition,
  { allowInactiveProduct = false, restorePartialDispatch = false } = {},
) {
  await assertStorageDestinationReady(balance, session, posting, undefined, {
    quantity: item.qtyBase,
  });
  if (restorePartialDispatch || exact(balance.quantityBase).isZero()) {
    // Preserve legacy measurements without using them for capacity.
    balance.measuredLoad = restorePartialDispatch
      ? null
      : (item.measuredLoad ?? null);
  }
  const batch = await ProductBatch.findById(balance.batchId).session(session);
  const product =
    batch && (await Product.findById(batch.productId).session(session));
  const amount = exact(item.qtyBase);
  const lacksVolume = (row) =>
    row.packagingState !== "SEALED" &&
    (row.measuredVolumeMm3 ?? row.volumeUpperBoundMm3) == null;
  if (
    (!batch || !product) &&
    (!portions?.length || portions.some(lacksVolume))
  ) {
    throw validationError(missingVolumeDimensions);
  }
  if (
    !batch ||
    batch.identificationStatus !== "VERIFIED" ||
    !product ||
    (!allowInactiveProduct && !product.isActive) ||
    !same(batch.productId, item.productId) ||
    (product.wholeBaseUnits && !amount.isInteger())
  )
    throw validationError("Lô hoặc lượng nhập không hợp lệ");
  let packaging = portions;
  if (!packaging?.length) {
    const cartonDims = [
      batch.cartonLengthMm,
      batch.cartonWidthMm,
      batch.cartonHeightMm,
    ];
    const hasCartonSize =
      isPositiveDecimal(batch.piecesPerCarton) &&
      cartonDims.every(isPositiveDecimal);
    const packagingSnapshot = hasCartonSize
      ? {
          packageUnit:
            item.packagingSnapshot?.packageUnit ??
            (await cartonUnitCode(product, batch, null, session)),
          baseUnitsPerPackage: String(batch.piecesPerCarton),
          outerLengthMm: batch.cartonLengthMm,
          outerWidthMm: batch.cartonWidthMm,
          outerHeightMm: batch.cartonHeightMm,
        }
      : undefined;
    if (
      condition === "LOOSE" ||
      ["OPENED", "TORN", "UNKNOWN"].includes(condition)
    ) {
      packaging = [
        {
          packagingState: condition === "LOOSE" ? "LOOSE" : "OPEN",
          quantityBase: amount.toFixed(),
          packagingSnapshot,
        },
      ];
    } else {
      if (!isPositiveDecimal(batch.piecesPerCarton))
        throw validationError(missingVolumeDimensions);
      const perCarton = exact(batch.piecesPerCarton);
      const fullCartons = amount.dividedToIntegerBy(perCarton);
      const looseQty = amount.mod(perCarton);
      packaging = [];
      if (fullCartons.gt(0)) {
        if (!hasCartonSize) throw validationError(missingVolumeDimensions);
        packaging.push({
          packagingState: "SEALED",
          sealedPackCount: fullCartons.toNumber(),
          quantityBase: fullCartons.mul(perCarton).toFixed(),
          packagingSnapshot,
        });
      }
      if (looseQty.gt(0)) {
        packaging.push({
          packagingState: "LOOSE",
          quantityBase: looseQty.toFixed(),
          packagingSnapshot,
        });
      }
    }
  }
  if (
    !packaging
      .reduce((sum, row) => sum.plus(String(row.quantityBase)), exact("0"))
      .eq(amount)
  )
    throw validationError("Tổng quy cách khác lượng thực nhập");
  const received = packaging.map((row) => ({
    ...row,
    ...(lacksVolume(row)
      ? {
          measuredVolumeMm3: estimateVolume(
            row.packagingState,
            row.quantityBase,
            batch,
            product,
          ),
        }
      : {}),
    _id: newId(),
    createdBy: user._id,
  }));
  const before = exact(balance.quantityBase);
  balance.quantityBase = before.plus(amount).toFixed();
  balance.packagingPortions.push(...received);
  await saveBalance(balance, balance.version, session);
  posting.movements.push({
    transactionId: posting._id,
    lineNo: posting.movements.length + 1,
    packagingPortionIds: received.map((row) => row._id),
    sourceLineId: item._id,
    toBalanceId: balance._id,
    quantityBase: amount.toFixed(),
    toBefore: before.toFixed(),
    toAfter: balance.quantityBase,
  });
}
// Eligible pick locations of one lot in one warehouse, oldest receipt first. `free` is
// the quantity still available there (other reservations already deducted).
export async function fifoCandidates(warehouseId, lotId, session) {
  const frozen = await StocktakeLocationLock.find({ status: "LOCKED" })
    .session(session)
    .distinct("locationId");
  const locations = await WarehouseLocation.find({
    warehouseId,
    _id: { $nin: frozen },
    isActive: true,
    locationType: "STORAGE",
    isPickable: true,
  })
    .session(session)
    .lean();
  const points = await StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: locations.map((l) => l._id) },
  })
    .session(session)
    .lean();
  const balances = await InventoryBalance.find({
    holdingPointId: { $in: points.map((p) => p._id) },
    batchId: lotId,
    ownerType: "STORE",
    qualityStatus: "GOOD",
    quantityBase: { $gt: 0 },
  })
    .session(session)
    .lean();
  const receipts = await StockTransaction.aggregate([
    { $unwind: "$movements" },
    {
      $match: { "movements.toBalanceId": { $in: balances.map((b) => b._id) } },
    },
    {
      $group: {
        _id: "$movements.toBalanceId",
        firstReceivedAt: { $min: "$occurredAt" },
      },
    },
  ]).session(session);
  const candidates = [];
  for (const balance of balances) {
    const free = await freeQuantity(balance, session);
    if (!free.gt(0)) continue;
    const point = points.find((p) => same(p._id, balance.holdingPointId));
    const firstReceivedAt =
      receipts.find((r) => same(r._id, balance._id))?.firstReceivedAt ?? null;
    candidates.push({
      balance,
      locationId: point.locationId,
      free,
      firstReceivedAt,
    });
  }
  return candidates.sort(
    (a, b) =>
      (a.firstReceivedAt ? +new Date(a.firstReceivedAt) : Infinity) -
        (b.firstReceivedAt ? +new Date(b.firstReceivedAt) : Infinity) ||
      String(a.balance._id).localeCompare(String(b.balance._id)),
  );
}
