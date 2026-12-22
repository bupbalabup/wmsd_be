import { databaseId } from "../../models/document-identity.js";
import mongoose from "mongoose";
import * as m from "../../models/runtime.js";
import { exact, ExactDecimal } from "../../models/model-utils.js";
import {
  isOwner,
  requirePermission,
  requireWarehouseAccess,
  hasPermission,
} from "../../shared/utils/access.js";
import { currentRole } from "../../shared/utils/userRole.js";
import {
  dto,
  serialize,
  page,
  transaction,
} from "../../shared/utils/persistence.js";
import {
  command,
  checkVersion,
  same,
  saveVersion,
} from "../../shared/utils/document-command.js";
import {
  binFill,
  mapCapacity,
  rackContents,
} from "../../shared/utils/rack-contents.js";
import {
  locationLoads,
  weightReadiness,
} from "../../shared/utils/location-space.js";
import { locationVolume, productVolume } from "../../models/capacity.js";
import {
  remainingReservation,
  verifyCapacity,
  guardWarehouses,
  stocktakeLocks,
} from "../../shared/utils/stock.js";
import { stockQuantities } from "../../shared/utils/stock-availability-read.js";
import { productAvailability } from "../../shared/utils/product-availability.js";
import { skuOrNamePattern } from "../../shared/utils/product-search.js";
import { productCartonFactors } from "../../shared/utils/conversions.js";
import {
  ApiError,
  ERROR_CODES,
  forbiddenError,
  notFoundError,
  validationError,
} from "../../shared/utils/ApiError.js";
import { appendAudit } from "../../shared/utils/audit.js";
import { stockMovementMatch } from "../../shared/utils/movement-list.js";
import { lotMovementDocuments } from "../lots/lot-movement-documents.js";
import { UNIT } from "../../shared/utils/units.js";
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const warehouseScope = (user) =>
  isOwner(user) ? {} : { _id: { $in: user.warehouseIds || [] } };
async function scopeContext(user, query = {}, session, scopedWarehouses) {
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  const warehouses =
    scopedWarehouses ??
    (await m.Warehouse.find({
      ...warehouseScope(user),
      ...(query.warehouseId && { _id: query.warehouseId }),
    })
      .select("_id code name isActive clearHeightMm")
      .session(session)
      .lean());
  const locations = await m.WarehouseLocation.find({
    warehouseId: { $in: warehouses.map((w) => w._id) },
    ...(query.locationId && { _id: query.locationId }),
  })
    .select("_id warehouseId code name isActive isPickable locationType")
    .session(session)
    .lean();
  const points = await m.StockHoldingPoint.find({
    locationId: { $in: locations.map((l) => l._id) },
  })
    .select("_id type locationId dispatchLineId")
    .session(session)
    .lean();
  return { warehouses, locations, points };
}
export async function options(user, permission, view) {
  requirePermission(user, permission);
  const warehouses = await m.Warehouse.find(warehouseScope(user))
    .select("_id code name isActive clearHeightMm")
    .lean();
  const base = {
    warehouses: warehouses.map(dto),
    capturedAt: new Date().toISOString(),
  };
  if (permission === "warehouse_location:read") return base;
  const ctx = await scopeContext(user, {}, undefined, warehouses);
  if (permission === "stock_movement:read" && view === "summary") {
    const ids = await m.InventoryBalance.find({
      holdingPointId: { $in: ctx.points.map((p) => p._id) },
    }).distinct("_id");
    const operations = await m.StockTransaction.distinct("operation", {
      $or: [
        { "movements.fromBalanceId": { $in: ids } },
        { "movements.toBalanceId": { $in: ids } },
      ],
    });
    return { ...base, operations: operations.sort() };
  }
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: ctx.points.map((p) => p._id) },
    ...(currentRole(user)?.code === "SALES" && {
      ownerType: "STORE",
      qualityStatus: "GOOD",
    }),
  })
    .select("_id batchId")
    .lean();
  const batches = await m.ProductBatch.find({
    _id: { $in: balances.map((b) => b.batchId) },
    ...(currentRole(user)?.code === "SALES" && {
      identificationStatus: "VERIFIED",
    }),
  })
    .select("_id productId manufacturerLot")
    .lean();
  const products = await m.Product.find({
    _id: { $in: batches.map((b) => b.productId) },
    ...(currentRole(user)?.code === "SALES" && { isActive: true }),
  })
    .select("_id sku name")
    .lean();
  const operations =
    permission === "stock_movement:read"
      ? await m.StockTransaction.distinct("operation", {
          $or: [
            { "movements.fromBalanceId": { $in: balances.map((b) => b._id) } },
            { "movements.toBalanceId": { $in: balances.map((b) => b._id) } },
          ],
        })
      : [];
  const productIds = new Set(products.map((product) => String(product._id)));
  return {
    ...base,
    locations: ctx.locations.map((l) => ({
      id: String(l._id),
      warehouseId: String(l.warehouseId),
      code: l.code,
      name: l.name,
    })),
    products: products.map(dto),
    batches: batches
      .filter((b) => productIds.has(String(b.productId)))
      .map(dto),
    operations: operations.sort(),
  };
}
export async function warehouseList(user) {
  requirePermission(user, "warehouse_location:read");
  const rows = await m.Warehouse.find(warehouseScope(user))
    .select("-layout3d -layout3dApplied -layout3dAppliedAt")
    .sort({ code: 1 })
    .lean();
  const locationCounts = await m.WarehouseLocation.aggregate([
    { $match: { warehouseId: { $in: rows.map((r) => r._id) } } },
    {
      $group: {
        _id: "$warehouseId",
        count: { $sum: 1 },
        activeCount: { $sum: { $cond: ["$isActive", 1, 0] } },
      },
    },
  ]);
  const counts = new Map(locationCounts.map((row) => [String(row._id), row]));
  return {
    items: rows.map((row) => ({
      ...dto(row),
      locationCount: counts.get(String(row._id))?.count ?? 0,
      activeLocationCount: counts.get(String(row._id))?.activeCount ?? 0,
    })),
    total: rows.length,
    capturedAt: new Date().toISOString(),
  };
}
async function warehouseReplay(id, user, session) {
  const row = await m.Warehouse.findById(id).session(session);
  if (!row) throw notFoundError();
  requireWarehouseAccess(user, row._id);
  return row;
}
export function saveWarehouse(user, id, input) {
  return command(
    user,
    id ? "UPDATE_WAREHOUSE" : "CREATE_WAREHOUSE",
    id ? "warehouse_location:update" : "warehouse_location:create",
    id,
    input,
    warehouseReplay,
    async (session, actor) => {
      requirePermission(
        actor,
        id ? "warehouse_location:update" : "warehouse_location:create",
      );
      const { idempotencyKey, expectedUpdatedAt, ...fields } = input;
      let row;
      // 12/12/2026 (user decision): several warehouses may exist (the layout can be redrawn or the shop can resize),
      // but only one is active at a time. A new warehouse starts active only when no other is.
      const otherActive = () =>
        m.Warehouse.exists({
          isActive: true,
          ...(id && { _id: { $ne: id } }),
        }).session(session);
      if (!id) {
        const active = fields.isActive ?? !(await otherActive());
        if (active && (await otherActive()))
          throw validationError(
            "Chỉ một kho được hoạt động tại một thời điểm. Hãy ngừng kho đang hoạt động trước.",
          );
        row = await new m.Warehouse({ ...fields, isActive: active }).save({
          session,
        });
      } else {
        row = await warehouseReplay(id, actor, session);
        const currentUpdatedAt = row.updatedAt?.toISOString();
        if (
          !expectedUpdatedAt ||
          currentUpdatedAt !== new Date(expectedUpdatedAt).toISOString()
        )
          throw validationError("Kho đã thay đổi, hãy tải lại");
        if (fields.code !== row.code)
          throw validationError("Mã kho không được đổi sau khi tạo");
        if (!row.isActive && fields.isActive === true && (await otherActive()))
          throw validationError(
            "Chỉ một kho được hoạt động tại một thời điểm. Hãy ngừng kho đang hoạt động trước.",
          );
        if (row.isActive && fields.isActive === false) {
          const locations = await m.WarehouseLocation.find({
            warehouseId: row._id,
          })
            .select("_id")
            .session(session);
          const locationIds = locations.map((l) => l._id);
          const lockedLocations = await m.StocktakeLocationLock.exists({
            locationId: { $in: locationIds },
            status: "LOCKED",
          }).session(session);
          if (lockedLocations)
            throw validationError("Không thể ngừng kho đang khóa kiểm kê");
          const points = await m.StockHoldingPoint.find({
            locationId: { $in: locationIds },
          })
            .select("_id")
            .session(session);
          const balances = await m.InventoryBalance.find({
            holdingPointId: { $in: points.map((p) => p._id) },
            quantityBase: { $gt: 0 },
          }).session(session);
          const reservations = await m.StockReservation.find({
            balanceId: { $in: balances.map((b) => b._id) },
          }).session(session);
          const openTasks = await m.TransferOrder.exists({
            workflowStatus: { $in: ["OPEN", "PARTIAL", "DRAFT"] },
            $or: [
              { "items.details.fromLocationId": { $in: locationIds } },
              { "items.details.toLocationId": { $in: locationIds } },
            ],
          }).session(session);
          if (
            balances.length ||
            reservations.some((r) => remainingReservation(r).gt(0)) ||
            openTasks
          )
            throw validationError(
              "Không thể ngừng kho còn tồn, giữ hàng hoặc nhiệm vụ mở",
            );
        }
        if (Number(fields.clearHeightMm) < Number(row.clearHeightMm)) {
          const slots = await m.WarehouseLocation.find({
            warehouseId: row._id,
            "rack.code": { $exists: true },
          })
            .select("rack")
            .session(session)
            .lean();
          const racks = new Map();
          for (const { rack } of slots) {
            if (!racks.has(rack.code)) racks.set(rack.code, new Map());
            racks.get(rack.code).set(rack.level, Number(rack.heightMm));
          }
          for (const tiers of racks.values())
            if (
              [...tiers.values()].reduce((a, h) => a + h, 0) >
              Number(fields.clearHeightMm)
            )
              throw validationError("Chiều cao kho thấp hơn kệ đang sử dụng");
        }
        const nextUpdatedAt = new Date(
          Math.max(Date.now(), row.updatedAt.getTime() + 1),
        );
        const updated = await m.Warehouse.findOneAndUpdate(
          { _id: row._id, updatedAt: row.updatedAt },
          { $set: { ...fields, updatedAt: nextUpdatedAt } },
          {
            session,
            timestamps: false,
            returnDocument: "after",
            runValidators: true,
          },
        );
        if (!updated) throw validationError("Kho đã thay đổi, hãy tải lại");
        row = updated;
        const locationIds = await m.WarehouseLocation.find({
          warehouseId: row._id,
        })
          .distinct("_id")
          .session(session);
        if (locationIds.length) await verifyCapacity(locationIds, session);
      }
      row.status = row.isActive ? "ACTIVE" : "INACTIVE";
      return { document: row, versionBefore: 0 };
    },
  );
}
export async function warehouseDetail(user, id) {
  // 22/12/2026 (user request): Sales choose pick locations on the 3D map of their own warehouse when issuing goods.
  requirePermission(user, ["warehouse_location:read", "customer_request:update"]);
  const row = await warehouseReplay(id, user);
  const locations = await m.WarehouseLocation.find({ warehouseId: row._id })
    .select(
      "_id warehouseId code name locationType isActive rack usableWidthMm usableLengthMm maxLoadKg",
    )
    .sort({ code: 1 })
    .lean();
  const contents = await rackContents(locations);
  const [loads, frozen] = await Promise.all([
    locationLoads(
      locations
        .filter((location) => location.locationType === "STORAGE")
        .map((location) => location._id),
      null,
      { includeReservations: true },
    ),
    // 20/12/2026 (user request): the 3D map draws a lock barrier on cells frozen by a stocktake and refuses them.
    stocktakeLocks(locations.map((location) => location._id)),
  ]);
  return {
    ...dto(row),
    locations: locations.map((location) => {
      const load = loads.get(String(location._id));
      const held = contents.get(String(location._id));
      return {
        ...dto(location),
        lockedByStocktake: frozen.has(String(location._id)),
        stocktakeLock: frozen.get(String(location._id)),
        ...mapCapacity(location, row, held, load),
        ...(location.locationType === "STORAGE" && {
          fill: binFill(location, row, held, load),
        }),
        ...(load && {
          reservedVolumeMm3: load.reservedVolumeMm3,
          load: {
            status: load.status,
            reason: load.reason,
            maxLoadKg: load.maxLoadKg,
            occupiedKg: load.occupiedKg,
            reservedKg: load.reservedKg,
            remainingKg: load.remainingKg,
            enforced: row.weightEnforcement === "ENFORCED",
          },
        }),
      };
    }),
    weightEnforcement: row.weightEnforcement ?? "MONITOR",
  };
}

/** 09/12/2026: weight data readiness report of one warehouse (see weightReadiness). */
export async function warehouseWeightReadiness(user, id) {
  requirePermission(user, "warehouse_location:read");
  await warehouseReplay(id, user);
  return weightReadiness(id, null);
}

/**
 * 09/12/2026 (user decision, staged weight rollout): switch one warehouse between MONITOR (report only) and ENFORCED
 * (hard weight checks). ENFORCED is refused with WEIGHT_NOT_CONFIGURED while any active STORAGE location is not ready;
 * MONITOR can always be restored (rollback). Idempotent through command(); the reason and the change go to the audit.
 */
export function setWeightEnforcement(user, id, input) {
  return command(
    user,
    "SET_WEIGHT_ENFORCEMENT",
    "warehouse_location:update",
    id,
    input,
    warehouseReplay,
    async (session, actor) => {
      const row = await warehouseReplay(id, actor, session);
      if (
        row.updatedAt?.toISOString() !==
        new Date(input.expectedUpdatedAt).toISOString()
      )
        throw validationError("Kho đã thay đổi, hãy tải lại");
      // Serializes with stock commands and location edits of this warehouse.
      await guardWarehouses([row._id], session);
      const before = row.weightEnforcement ?? "MONITOR";
      if (before === input.mode)
        throw validationError(
          input.mode === "ENFORCED"
            ? "Kho đã bật kiểm tải trọng"
            : "Kho đang ở chế độ theo dõi tải trọng",
        );
      if (input.mode === "ENFORCED") {
        const report = await weightReadiness(row._id, session);
        if (!report.canEnforce)
          throw new ApiError(
            400,
            `Chưa bật được kiểm tải trọng cho kho ${row.code}: ${report.notReadyLocations}/${report.eligibleStorageLocations.total} vị trí lưu trữ chưa đủ dữ liệu (${report.missingMaxLoad} vị trí thiếu tải trọng tối đa, ${report.stockedProducts.missing.length} mã hàng thiếu khối lượng).`,
            {
              code: "WEIGHT_NOT_CONFIGURED",
              details: {
                notReadyLocations: report.notReadyLocations,
                missingMaxLoad: report.missingMaxLoad,
                missingWeightProductIds: report.stockedProducts.missing.map(
                  (product) => product.id,
                ),
                locations: report.locations
                  .filter((location) => !location.ready)
                  .slice(0, 50)
                  .map(({ locationId, locationCode, reasons }) => ({
                    locationId,
                    locationCode,
                    reasons,
                  })),
              },
            },
          );
      }
      row.weightEnforcement = input.mode;
      row.weightEnforcementChangedAt = new Date();
      row.weightEnforcementChangedBy = actor._id;
      await row.save({ session });
      row.status = row.isActive ? "ACTIVE" : "INACTIVE";
      return {
        document: row,
        reason: input.reason,
        auditChanges: [
          { field: "weightEnforcement", before, after: input.mode },
        ],
      };
    },
  );
}
export async function locations(user, query) {
  requirePermission(user, "warehouse_location:read");
  const context = await scopeContext(user, query);
  const filter = {
    _id: { $in: context.locations.map((l) => l._id) },
    ...(query.active && { isActive: query.active === "true" }),
    ...(query.type && { locationType: query.type }),
  };
  if (query.q)
    filter.$or = ["code", "name", "areaCode", "description"].map((key) => ({
      [key]: new RegExp(escape(query.q), "i"),
    }));
  const result = await page(m.WarehouseLocation, filter, query);
  return {
    ...result,
    warehouses: context.warehouses.map(dto),
    items: result.items.map((item) => ({
      ...item,
      warehouse:
        context.warehouses.find((w) => same(w._id, item.warehouseId))?.name ??
        null,
    })),
  };
}
async function getLocation(user, id, session) {
  const row = await m.WarehouseLocation.findById(id).session(session);
  if (!row) throw notFoundError();
  requireWarehouseAccess(user, row.warehouseId);
  return row;
}
export async function locationDetail(user, id) {
  requirePermission(user, "warehouse_location:read");
  return transaction(async (session) => {
    const row = await getLocation(user, id, session),
      warehouse = await m.Warehouse.findById(row.warehouseId)
        .session(session)
        .lean();
    const points = await m.StockHoldingPoint.find({ locationId: id })
      .session(session)
      .lean();
    const balances = await m.InventoryBalance.find({
      holdingPointId: { $in: points.map((p) => p._id) },
    })
      .session(session)
      .lean();
    const locks = await m.StocktakeLocationLock.find({
      locationId: id,
      status: "LOCKED",
    })
      .select("locationId stocktakeId")
      .session(session)
      .lean();
    const tasks = await m.TransferOrder.countDocuments({
      workflowStatus: { $in: ["OPEN", "PARTIAL", "DRAFT"] },
      $or: [
        { "items.details.fromLocationId": id },
        { "items.details.toLocationId": id },
      ],
    }).session(session);
    const batches = await m.ProductBatch.find({
      _id: { $in: balances.map((b) => b.batchId) },
    })
      .session(session)
      .lean();
    const products = await m.Product.find({
      _id: { $in: batches.map((b) => b.productId) },
    })
      .session(session)
      .lean();
    const volume = verifyLocationVolume(
      row,
      warehouse,
      balances,
      batches,
      products,
    );
    // 09/12/2026: the other tiers of the same rack bay; the bay has one plan cell, linked to one of them (tier 1).
    const bayLocationIds = row.rack
      ? (
          await m.WarehouseLocation.find({
            warehouseId: row.warehouseId,
            "rack.code": row.rack.code,
            "rack.bay": row.rack.bay,
            _id: { $ne: row._id },
          })
            .select("_id")
            .session(session)
            .lean()
        ).map((r) => String(r._id))
      : [];
    return {
      ...dto(row),
      bayLocationIds,
      warehouse: warehouse ? dto(warehouse) : null,
      locked: locks.length > 0,
      openTaskCount: tasks,
      capacity: volume,
      stock: balances
        .filter((b) => exact(b.quantityBase).gt(0))
        .map((b) => {
          const batch = batches.find((l) => same(l._id, b.batchId)),
            product = products.find((p) => same(p._id, batch?.productId));
          return {
            id: String(b._id),
            cartons: (b.packagingPortions ?? []).reduce(
              (sum, part) => sum + (part.sealedPackCount ?? 0),
              0,
            ),
            batch: batch?.manufacturerLot ?? null,
            product: product?.name ?? null,
            sku: product?.sku ?? null,
            unit: product?.baseUnit ?? null,
            quality: b.qualityStatus,
            ownerType: b.ownerType,
            quantityBase: String(b.quantityBase),
          };
        }),
    };
  });
}
function verifyLocationVolume(
  location,
  warehouse,
  balances,
  batches,
  products,
) {
  // 09/12/2026 (user decision): a staging (tập kết) area has no volume limit; only the occupied volume is reported.
  const unlimited = location.locationType === "STAGING";
  let capacity;
  try {
    capacity = unlimited ? null : locationVolume(location, warehouse);
  } catch {
    return null;
  }
  let used = exact(0);
  try {
    for (const balance of balances) {
      if (!exact(balance.quantityBase).gt(0)) continue;
      const batch = batches.find((row) => same(row._id, balance.batchId));
      const product = products.find((row) => same(row._id, batch?.productId));
      used = used.plus(
        productVolume(product).mul(String(balance.quantityBase)),
      );
    }
  } catch {
    return {
      capacityMm3: capacity?.toFixed() ?? null,
      unlimited,
      occupiedMm3: null,
    };
  }
  return {
    capacityMm3: capacity?.toFixed() ?? null,
    unlimited,
    occupiedMm3: used.toFixed(),
  };
}
async function bindLocationSlots(actor, location, binding, session) {
  requirePermission(actor, "warehouse_location:update");
  const warehouse = await m.Warehouse.findOne({
    _id: location.warehouseId,
    updatedAt: new Date(binding.expectedUpdatedAt),
  })
    .select("layout3d updatedAt")
    .session(session);
  if (!warehouse)
    throw validationError(
      "Bản vẽ kho đã thay đổi. Hãy tải lại trước khi chọn ô.",
    );
  const requested = new Set(binding.slotIds);
  const locationId = String(location._id);
  if (location.rack && requested.size > 1)
    throw validationError("Chọn một hình chiếu mặt bằng cho cột ô kệ");
  for (const zone of warehouse.layout3d?.zones ?? []) {
    for (const slot of zone.slots) {
      if (requested.delete(slot.id)) {
        if (slot.locationId === locationId) continue;
        if (slot.locationId)
          throw validationError(`Ô ${slot.name} đã gán cho vị trí khác.`);
        if (!location.isActive)
          throw validationError(
            "Chỉ được gán ô mới cho vị trí đang hoạt động.",
          );
        slot.locationId = locationId;
      } else if (slot.locationId === locationId) {
        delete slot.locationId;
      }
    }
  }
  if (requested.size)
    throw validationError("Ô đã chọn không tồn tại trên bản vẽ của kho này.");
  const updatedAt = new Date(
    Math.max(Date.now(), warehouse.updatedAt.getTime() + 1),
  );
  await m.Warehouse.updateOne(
    { _id: warehouse._id },
    { $set: { layout3d: warehouse.layout3d, updatedAt } },
    { session, timestamps: false },
  );
}

// 3D slot ↔ location size sync (user decision 25/11/2026). Slot metres map to location mm as
// slot.length → usableLengthMm and slot.width → usableWidthMm, the same mapping the location form prefills.
// Only a location linked to exactly one slot is synchronised; several slots cannot express one L × W.
const toMm = (metres) => String(Math.round(metres * 1000));
const sameSize = (row, size) =>
  row.usableLengthMm != null &&
  row.usableWidthMm != null &&
  exact(size.usableLengthMm).eq(exact(row.usableLengthMm)) &&
  exact(size.usableWidthMm).eq(exact(row.usableWidthMm));
function slotsByLocation(layout) {
  const linked = new Map();
  for (const zone of layout?.zones ?? [])
    for (const slot of zone.slots ?? []) {
      if (slot.locationId)
        linked.set(slot.locationId, [
          ...(linked.get(slot.locationId) ?? []),
          { zone, slot },
        ]);
    }
  return linked;
}

/** Layout save → catalogue: a newly linked or resized slot becomes its location's usable size. */
export async function syncLocationSizesFromLayout(
  actor,
  warehouseId,
  layout,
  previousLayout,
  session,
) {
  const previous = new Map(
    (previousLayout?.zones ?? [])
      .flatMap((zone) => zone.slots ?? [])
      .map((slot) => [slot.id, slot]),
  );
  const synced = [],
    skipped = [];
  for (const [locationId, linked] of slotsByLocation(layout)) {
    const touched = linked.some(({ slot }) => {
      const before = previous.get(slot.id);
      return (
        !before ||
        before.locationId !== slot.locationId ||
        before.width !== slot.width ||
        before.length !== slot.length
      );
    });
    if (!touched) continue;
    const row = await m.WarehouseLocation.findOne({
      _id: locationId,
      warehouseId,
    }).session(session);
    if (!row) continue;
    if (linked.length > 1) {
      skipped.push(row.code);
      continue;
    }
    const { slot } = linked[0];
    const size = {
      usableLengthMm: toMm(slot.length),
      usableWidthMm: toMm(slot.width),
    };
    if (sameSize(row, size)) continue;
    const label = `Ô ${slot.name} (vị trí ${row.code})`;
    if (
      await m.StocktakeLocationLock.exists({
        locationId,
        status: "LOCKED",
      }).session(session)
    )
      throw validationError(
        `${label}: vị trí đang khóa kiểm kê, chưa đổi được kích thước.`,
      );
    if (
      await m.TransferOrder.exists({
        workflowStatus: { $in: ["OPEN", "PARTIAL", "DRAFT"] },
        $or: [
          { "items.details.fromLocationId": locationId },
          { "items.details.toLocationId": locationId },
        ],
      }).session(session)
    )
      throw validationError(
        `${label}: vị trí còn nhiệm vụ mở, chưa đổi được kích thước.`,
      );
    const before = {
      usableLengthMm:
        row.usableLengthMm == null ? null : String(row.usableLengthMm),
      usableWidthMm:
        row.usableWidthMm == null ? null : String(row.usableWidthMm),
    };
    const versionBefore = row.version;
    row.set(size);
    row.operationVersion = (row.operationVersion ?? 0) + 1;
    const saved = await saveVersion(row, versionBefore, session);
    try {
      await verifyCapacity([locationId], session);
    } catch (error) {
      throw validationError(
        `${label}: kích thước ${slot.width} × ${slot.length} m không đủ chỗ cho hàng đang chứa. ${error.message}`,
      );
    }
    await appendAudit({
      actorId: actor._id,
      action: "SYNC_LOCATION_SIZE_FROM_LAYOUT",
      entityType: "warehouse_locations",
      entityId: locationId,
      warehouseIds: [warehouseId],
      versionBefore,
      versionAfter: saved.version,
      session,
      changes: Object.keys(size).map((field) => ({
        field,
        before: before[field],
        after: size[field],
      })),
    });
    synced.push(row.code);
  }
  return { synced, skipped };
}

// New drawn slot → catalogue location (user decision 25/11/2026). A slot that did not exist in the previously
// saved layout and is still unlinked becomes a storage location when the layout is saved: code = slot name,
// usable size from the slot, type from the zone's function name. Older unlinked slots keep the manual flow.
const plain = (text) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase();
export function locationTypeForFunction(name = "") {
  const value = plain(name);
  if (value.includes("tap ket")) return "STAGING";
  if (value.includes("cach ly")) return "QUARANTINE";
  if (value.includes("ky gui") || value.includes("giu ho")) return "CUSTODY";
  if (value.includes("nhan") || value.includes("receiving")) return "RECEIVING";
  return "STORAGE";
}
// `requested` = slot ids the user explicitly asked to turn into locations (“Tạo vị trí mới và gán”), even if they
// were already on the saved drawing; asking without the create permission is refused instead of only warned.
export async function createLocationsForNewSlots(
  actor,
  warehouseId,
  layout,
  previousLayout,
  session,
  requested = [],
) {
  const previous = new Set(
    (previousLayout?.zones ?? [])
      .flatMap((zone) => zone.slots ?? [])
      .map((slot) => slot.id),
  );
  const asked = new Set(requested);
  const all = (layout.zones ?? []).flatMap((zone) =>
    zone.slots.map((slot) => ({ zone, slot })),
  );
  if ([...asked].some((id) => !all.some(({ slot }) => slot.id === id)))
    throw validationError("Ô cần tạo vị trí không có trên bản vẽ.");
  const fresh = all.filter(
    ({ slot }) =>
      !slot.locationId && (!previous.has(slot.id) || asked.has(slot.id)),
  );
  if (!fresh.length) return { created: [], warnings: [] };
  if (asked.size) requirePermission(actor, "warehouse_location:create");
  if (!hasPermission(actor, "warehouse_location:create"))
    return {
      created: [],
      warnings: [
        `Bạn không có quyền tạo vị trí nên ${fresh.length} ô mới chưa có trong danh sách vị trí.`,
      ],
    };
  await guardWarehouses([warehouseId], session);
  const taken = new Set(
    (
      await m.WarehouseLocation.find({ warehouseId })
        .select("code")
        .session(session)
        .lean()
    ).map((row) => row.code.toLocaleLowerCase("vi")),
  );
  const created = [];
  for (const { zone, slot } of fresh) {
    const code = slot.name.trim();
    if (code.length > 50)
      throw validationError(
        `Ô ${slot.name}: tên ô dùng làm mã vị trí nên tối đa 50 ký tự.`,
      );
    if (taken.has(code.toLocaleLowerCase("vi")))
      throw validationError(
        `Ô ${slot.name}: mã vị trí ${code} đã có trong kho. Hãy đổi tên ô hoặc gán ô vào vị trí có sẵn.`,
      );
    taken.add(code.toLocaleLowerCase("vi"));
    const functionName =
      layout.functions?.find((item) => item.id === zone.functionId)?.name ?? "";
    const locationType = locationTypeForFunction(functionName);
    const row = await new m.WarehouseLocation({
      // 20/12/2026 (user decision): screens show names only, so the name no longer repeats the slot code. A zone with one
      // slot names its location after the zone; otherwise the slot name is the location name.
      warehouseId,
      code,
      name: ((zone.slots?.length ?? 0) <= 1 ? zone.name : slot.name)
        .trim()
        .slice(0, 160),
      areaCode: zone.name.trim().slice(0, 50),
      locationType,
      isPickable: locationType === "STORAGE",
      rackSetupPending: locationType === "STORAGE",
      isActive: true,
      version: 1,
      usableLengthMm: toMm(slot.length),
      usableWidthMm: toMm(slot.width),
    }).save({ session });
    slot.locationId = String(row._id);
    await appendAudit({
      actorId: actor._id,
      action: "CREATE_LOCATION_FROM_LAYOUT_SLOT",
      entityType: "warehouse_locations",
      entityId: row._id,
      warehouseIds: [warehouseId],
      versionAfter: 1,
      session,
      details: { slotId: slot.id, zoneId: zone.id },
    });
    created.push(code);
  }
  return { created, warnings: [] };
}

/** Location save → drawing: the single linked slot takes the new usable size when it still fits its zone. */
async function syncSlotSizeFromLocation(location, session) {
  if (!location.usableLengthMm || !location.usableWidthMm) return;
  const warehouse = await m.Warehouse.findById(location.warehouseId)
    .select("layout3d updatedAt")
    .session(session);
  const linked = slotsByLocation(warehouse?.layout3d).get(String(location._id));
  if (!linked || linked.length !== 1) return;
  const { zone, slot } = linked[0];
  const width = Number(location.usableWidthMm) / 1000,
    length = Number(location.usableLengthMm) / 1000;
  if (slot.width === width && slot.length === length) return;
  const fits =
    slot.x + width <= zone.width + 1e-7 &&
    slot.y + length <= zone.length + 1e-7 &&
    (slot.pallets ?? []).every(
      (pallet) =>
        pallet.x + pallet.width <= width + 1e-7 &&
        pallet.y + pallet.length <= length + 1e-7,
    );
  if (!fits) return; // The catalogue keeps its size; the drawing shows the mismatch until someone redraws the slot.
  slot.width = width;
  slot.length = length;
  const updatedAt = new Date(
    Math.max(Date.now(), warehouse.updatedAt.getTime() + 1),
  );
  await m.Warehouse.updateOne(
    { _id: warehouse._id },
    { $set: { layout3d: warehouse.layout3d, updatedAt } },
    { session, timestamps: false },
  );
}

async function validateRack(location, warehouse, session) {
  if (!location.rack) return;
  const { code, level, heightMm } = location.rack;
  if (location.locationType !== "STORAGE")
    throw validationError("Chỉ ô lưu trữ được gắn với tầng kệ");
  const others = await m.WarehouseLocation.find({
    warehouseId: warehouse._id,
    "rack.code": code,
    _id: { $ne: location._id },
  })
    .select("rack")
    .session(session)
    .lean();
  const heights = new Map(
    others.map((row) => [row.rack.level, String(row.rack.heightMm)]),
  );
  if (heights.has(level) && !exact(heights.get(level)).eq(String(heightMm)))
    throw validationError("Các ô cùng tầng phải dùng chung chiều cao");
  heights.set(level, String(heightMm));
  let total = exact(0);
  for (const height of heights.values()) total = total.plus(height);
  if (total.gt(String(warehouse.clearHeightMm)))
    throw validationError("Tổng chiều cao các tầng vượt chiều cao kho");
}
const locationReplay = (id, user, session) => getLocation(user, id, session);
export function createRackTier(user, input) {
  return command(
    user,
    "CREATE_RACK_TIER",
    "warehouse_location:create",
    input.warehouseId,
    input,
    locationReplay,
    async (session, actor) => {
      const { warehouseId, rackCode, level, bayCount, heightMm, liftMm } =
        input;
      requireWarehouseAccess(actor, warehouseId);
      await guardWarehouses([warehouseId], session);
      const warehouse = await m.Warehouse.findOne({
        _id: warehouseId,
        isActive: true,
      }).session(session);
      if (!warehouse) throw validationError("Kho không hoạt động");
      const bins = await m.WarehouseLocation.find({
        warehouseId,
        "rack.code": rackCode,
      })
        .sort({ "rack.bay": 1, "rack.level": 1 })
        .session(session);
      if (
        !bins.length ||
        level !== 1 + Math.max(...bins.map((bin) => bin.rack.level))
      )
        throw validationError(
          "Kệ đã thay đổi. Hãy tải lại để chọn tầng kế tiếp.",
        );
      const bays = new Map();
      for (const bin of bins)
        if (bin.isActive && !bays.has(bin.rack.bay))
          bays.set(bin.rack.bay, bin);
      if (bayCount > bays.size)
        throw validationError("Số ô vượt số khoang hiện có của kệ.");
      const rows = [...bays.values()].slice(0, bayCount).map((base) => {
        const code =
          rackCode +
          "-T" +
          String(level).padStart(2, "0") +
          "-O" +
          String(base.rack.bay).padStart(2, "0");
        return new m.WarehouseLocation({
          warehouseId,
          code,
          name: code,
          areaCode: base.areaCode,
          locationType: "STORAGE",
          isActive: true,
          isPickable: base.isPickable,
          usableLengthMm: base.usableLengthMm,
          usableWidthMm: base.usableWidthMm,
          rack: { code: rackCode, level, bay: base.rack.bay, heightMm, liftMm },
          version: 1,
        });
      });
      await validateRack(rows[0], warehouse, session);
      await m.WarehouseLocation.insertMany(rows, { session });
      rows[0].status = "ACTIVE";
      return {
        document: rows[0],
        reason:
          "Thêm tầng " +
          level +
          " cho kệ " +
          rackCode +
          " (" +
          bayCount +
          " ô)",
      };
    },
  );
}
// 07/12/2026 (user decision): "Tạo kệ" on the design screen. The chosen storage locations, in the given order, become
// bays 1..n of tier 1 of a rack (or the next bays of an existing rack, whose tier 1 height must match). Each location is
// renamed {rack}-T01-O{bay} and so are the 3D slots linked to it. Only empty locations without rack, open task or
// stocktake lock qualify; one failing location refuses them all. Tiers are added afterwards with createRackTier.
export function createRack(user, input) {
  return command(
    user,
    "CREATE_RACK",
    "warehouse_location:update",
    input.warehouseId,
    input,
    locationReplay,
    async (session, actor) => {
      const { warehouseId, locationIds, heightMm, liftMm } = input;
      const rackCode = input.rackCode.trim().toUpperCase();
      requireWarehouseAccess(actor, warehouseId);
      await guardWarehouses([warehouseId], session);
      const warehouse = await m.Warehouse.findOne({
        _id: warehouseId,
        isActive: true,
      }).session(session);
      if (!warehouse) throw validationError("Kho không hoạt động");
      if (!(Number(warehouse.clearHeightMm) > 0))
        throw validationError(
          "Kho chưa có chiều cao thông thủy. Hãy nhập chiều cao kho trước khi tạo kệ.",
        );
      const rows = await m.WarehouseLocation.find({
        _id: { $in: locationIds },
        warehouseId,
      }).session(session);
      if (rows.length !== locationIds.length)
        throw validationError(
          "Có ô không thuộc kho này. Hãy tải lại bản thiết kế.",
        );
      const ordered = locationIds.map((id) =>
        rows.find((row) => same(row._id, id)),
      );
      const refuse = (code, reason) =>
        validationError(`Không tạo được kệ: ô ${code} ${reason}.`);
      for (const row of ordered) {
        if (row.rack) throw refuse(row.code, `đã thuộc kệ ${row.rack.code}`);
        if (row.locationType !== "STORAGE" || !row.isActive)
          throw refuse(row.code, "không phải vị trí lưu trữ đang hoạt động");
      }
      await m.WarehouseLocation.updateMany(
        { _id: { $in: locationIds } },
        { $inc: { operationVersion: 1 } },
        { session },
      );
      for (const row of ordered) {
        const points = await m.StockHoldingPoint.find({ locationId: row._id })
          .select("_id")
          .session(session)
          .lean();
        if (
          await m.InventoryBalance.exists({
            holdingPointId: { $in: points.map((p) => p._id) },
            quantityBase: { $gt: 0 },
          }).session(session)
        )
          throw refuse(
            row.code,
            "đang có hàng; hãy cấu hình kệ cho ô này ở trang sửa vị trí để xác định kích thước ô",
          );
        if (
          await m.TransferOrder.exists({
            workflowStatus: { $in: ["OPEN", "PARTIAL", "DRAFT"] },
            $or: [
              { "items.details.fromLocationId": row._id },
              { "items.details.toLocationId": row._id },
            ],
          }).session(session)
        )
          throw refuse(row.code, "còn nhiệm vụ mở");
        if (
          await m.StocktakeLocationLock.exists({
            locationId: row._id,
            status: "LOCKED",
          }).session(session)
        )
          throw refuse(row.code, "đang khóa kiểm kê");
      }
      const existing = await m.WarehouseLocation.find({
        warehouseId,
        "rack.code": rackCode,
      })
        .select("rack")
        .session(session)
        .lean();
      const firstBay = 1 + Math.max(0, ...existing.map((row) => row.rack.bay));
      const codes = ordered.map(
        (_row, index) =>
          `${rackCode}-T01-O${String(firstBay + index).padStart(2, "0")}`,
      );
      const clash = await m.WarehouseLocation.findOne({
        warehouseId,
        code: { $in: codes },
        _id: { $nin: locationIds },
      })
        .select("code")
        .session(session)
        .lean();
      if (clash)
        throw validationError(
          `Không tạo được kệ: mã ${clash.code} đã có trong kho.`,
        );
      const renamed = new Map();
      for (const [index, row] of ordered.entries()) {
        const before = row.version;
        row.set({
          code: codes[index],
          name: codes[index],
          rack: {
            code: rackCode,
            level: 1,
            bay: firstBay + index,
            heightMm,
            liftMm,
          },
          rackSetupPending: false,
        });
        if (index === 0) await validateRack(row, warehouse, session);
        row.operationVersion += 1;
        await saveVersion(row, before, session);
        renamed.set(String(row._id), codes[index]);
      }
      const set = {};
      for (const field of ["layout3d", "layout3dApplied"]) {
        let changed = false;
        for (const zone of warehouse[field]?.zones ?? [])
          for (const slot of zone.slots ?? [])
            if (slot.locationId && renamed.has(String(slot.locationId))) {
              slot.name = renamed.get(String(slot.locationId));
              changed = true;
            }
        if (changed) set[field] = warehouse[field];
      }
      if (Object.keys(set).length) {
        set.updatedAt = new Date(
          Math.max(Date.now(), warehouse.updatedAt.getTime() + 1),
        );
        await m.Warehouse.updateOne(
          { _id: warehouse._id },
          { $set: set },
          { session, timestamps: false },
        );
      }
      const document = ordered[0];
      document.status = "ACTIVE";
      return {
        document,
        auditChanges: ordered.map((row) => ({
          field: "rack",
          before: null,
          after: row.code,
        })),
        reason: `Tạo kệ ${rackCode} tầng 1 với ${ordered.length} khoang: ${codes.join(", ")}`,
      };
    },
  );
}
/** 09/12/2026 (staged weight rollout): a warehouse that enforces weight keeps every active STORAGE location configured. */
function requireLoadWhenEnforced(row, warehouse) {
  if (
    warehouse.weightEnforcement === "ENFORCED" &&
    row.locationType === "STORAGE" &&
    row.isActive !== false &&
    row.maxLoadKg == null
  )
    throw validationError(
      `Kho ${warehouse.code} đang bắt buộc kiểm tải trọng: vị trí lưu trữ phải khai báo tải trọng tối đa (kg)`,
    );
}
export function saveLocation(user, id, input) {
  return command(
    user,
    id ? "UPDATE_STORAGE_LOCATION" : "CREATE_STORAGE_LOCATION",
    id ? "warehouse_location:update" : "warehouse_location:create",
    id,
    input,
    locationReplay,
    async (session, actor) => {
      const {
        idempotencyKey,
        expectedVersion,
        layoutBinding,
        adoptLoad,
        ...fields
      } = input;
      let row;
      if (id) {
        row = await getLocation(actor, id, session);
        const warehouseId = input.warehouseId ?? String(row.warehouseId);
        requireWarehouseAccess(actor, warehouseId);
        await guardWarehouses([warehouseId], session);
        const warehouse = await m.Warehouse.findOne({
          _id: warehouseId,
          isActive: true,
        }).session(session);
        if (!warehouse) throw validationError("Kho không hoạt động");
        checkVersion(row, expectedVersion);
        if (!same(row.warehouseId, warehouseId))
          throw validationError("Không đổi kho của vị trí");
        // Contend with every stock command and stocktake activation on the same location.
        await m.WarehouseLocation.updateOne(
          { _id: id, version: expectedVersion },
          { $inc: { operationVersion: 1 } },
          { session },
        );
        if (
          await m.StocktakeLocationLock.exists({
            locationId: id,
            status: "LOCKED",
          }).session(session)
        )
          throw validationError("Vị trí đang khóa kiểm kê");
        const openTask = await m.TransferOrder.exists({
          workflowStatus: { $in: ["OPEN", "PARTIAL", "DRAFT"] },
          $or: [
            { "items.details.fromLocationId": id },
            { "items.details.toLocationId": id },
          ],
        }).session(session);
        const points = await m.StockHoldingPoint.find({ locationId: id })
          .session(session)
          .lean();
        const balances = await m.InventoryBalance.find({
          holdingPointId: { $in: points.map((p) => p._id) },
        }).session(session);
        const reservations = await m.StockReservation.find({
          balanceId: { $in: balances.map((b) => b._id) },
        }).session(session);
        const busy =
          balances.some((b) => exact(b.quantityBase).gt(0)) ||
          openTask ||
          reservations.some((r) => remainingReservation(r).gt(0));
        const next = {
          isActive: fields.isActive ?? row.isActive,
          locationType: fields.locationType ?? row.locationType,
          isPickable: fields.isPickable ?? row.isPickable,
        };
        if (
          (!next.isActive ||
            next.locationType !== row.locationType ||
            next.isPickable !== row.isPickable) &&
          busy
        )
          throw validationError(
            "Còn hàng, giữ hàng hoặc nhiệm vụ mở; không đổi loại/trạng thái/khả năng lấy hàng",
          );
        if (openTask) {
          const changesCode =
            fields.code !== undefined && fields.code !== row.code;
          const changesSize = ["usableLengthMm", "usableWidthMm"].some(
            (k) =>
              fields[k] !== undefined &&
              (row[k] == null || !exact(fields[k]).eq(exact(row[k]))),
          );
          if (changesCode || changesSize)
            throw validationError("Vị trí còn nhiệm vụ mở");
        }
        const positive = balances.filter((balance) =>
          exact(balance.quantityBase).gt(0),
        );
        const canAdopt =
          !row.rack &&
          fields.rack &&
          adoptLoad &&
          positive.length === 1 &&
          !openTask &&
          !reservations.some((r) => remainingReservation(r).gt(0));
        if (adoptLoad && !canAdopt)
          throw validationError(
            "Chỉ ánh xạ một lô đã kiểm đếm, một số dư, không có nhiệm vụ hoặc giữ hàng",
          );
        if (canAdopt && adoptLoad.measuredLoad) {
          const balance = positive[0];
          balance.measuredLoad = adoptLoad.measuredLoad;
          balance.version++;
          await balance.save({ session });
        }
        const changedRack =
          fields.rack &&
          (!row.rack ||
            Object.entries(fields.rack).some(
              ([key, v]) => String(row.rack[key]) !== String(v),
            ));
        if (
          row.locationType !== "STORAGE" &&
          fields.locationType === "STORAGE" &&
          !fields.rack
        )
          row.rackSetupPending = true;
        row.set(fields);
        if (row.rack || row.locationType !== "STORAGE")
          row.rackSetupPending = false;
        if (changedRack && busy && !canAdopt)
          throw validationError(
            "Chỉ đổi cấu hình kệ khi ô trống và hết nhiệm vụ",
          );
        requireLoadWhenEnforced(row, warehouse);
        await validateRack(row, warehouse, session);
        row.operationVersion += 1;
        row = await saveVersion(row, expectedVersion, session);
        await verifyCapacity([id], session);
      } else {
        requireWarehouseAccess(actor, input.warehouseId);
        await guardWarehouses([input.warehouseId], session);
        const warehouse = await m.Warehouse.findOne({
          _id: input.warehouseId,
          isActive: true,
        }).session(session);
        if (!warehouse) throw validationError("Kho không hoạt động");
        row = new m.WarehouseLocation({
          ...fields,
          rackSetupPending: fields.locationType === "STORAGE" && !fields.rack,
          version: 1,
        });
        requireLoadWhenEnforced(row, warehouse);
        await validateRack(row, warehouse, session);
        await row.save({ session });
      }
      if (layoutBinding)
        await bindLocationSlots(actor, row, layoutBinding, session);
      if (
        fields.usableLengthMm !== undefined ||
        fields.usableWidthMm !== undefined
      )
        await syncSlotSizeFromLocation(row, session);
      row.status = row.isActive ? "ACTIVE" : "INACTIVE";
      return { document: row, versionBefore: expectedVersion ?? 0 };
    },
  );
}
// Delete an empty storage location (user decision 29/11/2026). Only a location that never held stock and is not named by
// any document is removed, so stock history, stocktakes and transfer documents never point at a missing location.
// A location with history stays and can only be switched off. Linked 3D slots lose their link and stay on the drawing.
// Each refusal carries a one-line Vietnamese note (details.note) saying why, shown under the message on screen.
const deleteRefusal = (
  code,
  reason,
  note,
  status = 400,
  errorCode = ERROR_CODES.VALIDATION,
) =>
  new ApiError(status, `Không xóa được vị trí ${code}: ${reason}.`, {
    code: errorCode,
    details: { note },
  });
export function deleteLocation(user, id, input) {
  const replay = async (_subject, actor) =>
    requirePermission(actor, "warehouse_location:update");
  return command(
    user,
    "DELETE_STORAGE_LOCATION",
    "warehouse_location:update",
    id,
    input,
    replay,
    async (session, actor) => {
      const row = await getLocation(actor, id, session);
      requireWarehouseAccess(actor, row.warehouseId);
      await guardWarehouses([row.warehouseId], session);
      if (row.version !== input.expectedVersion)
        throw deleteRefusal(
          row.code,
          "thông tin vị trí vừa được cập nhật",
          "Lưu ý: có người vừa sửa vị trí này sau khi bạn mở trang; tải lại trang để xem bản mới rồi xóa lại.",
          409,
          ERROR_CODES.VERSION_CONFLICT,
        );
      // Contend with every stock command and stocktake activation on the same location.
      await m.WarehouseLocation.updateOne(
        { _id: id, version: input.expectedVersion },
        { $inc: { operationVersion: 1 } },
        { session },
      );
      await refuseUnsafeDelete(row, session);
      const warehouse = await m.Warehouse.findById(row.warehouseId)
        .select("layout3d updatedAt")
        .session(session);
      const linked = slotsByLocation(warehouse?.layout3d).get(String(id)) ?? [];
      if (linked.length) {
        for (const { slot } of linked) delete slot.locationId;
        const updatedAt = new Date(
          Math.max(Date.now(), warehouse.updatedAt.getTime() + 1),
        );
        await m.Warehouse.updateOne(
          { _id: warehouse._id },
          { $set: { layout3d: warehouse.layout3d, updatedAt } },
          { session, timestamps: false },
        );
      }
      await m.WarehouseLocation.deleteOne({ _id: id }, { session });
      row.status = "DELETED";
      return {
        document: row,
        versionBefore: input.expectedVersion,
        auditChanges: [{ field: "code", before: row.code, after: null }],
      };
    },
  );
}
// Refuses deleting a location that holds or ever held stock or is named by a document; the rules of deleteLocation.
async function refuseUnsafeDelete(row, session) {
  const id = row._id;
  const points = await m.StockHoldingPoint.find({ locationId: id })
    .select("_id")
    .session(session)
    .lean();
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: points.map((p) => p._id) },
  })
    .select("quantityBase")
    .session(session)
    .lean();
  if (balances.some((b) => exact(b.quantityBase).gt(0)))
    throw deleteRefusal(
      row.code,
      "vị trí còn hàng",
      "Lưu ý: chỉ xóa được vị trí trống; hãy chuyển hết hàng sang vị trí khác trước khi xóa.",
    );
  if (points.length)
    throw deleteRefusal(
      row.code,
      "vị trí đã từng chứa hàng",
      "Lưu ý: lịch sử nhập, xuất tại vị trí này phải được giữ để tra cứu, nên chỉ có thể chọn Ngừng hoạt động thay vì xóa.",
    );
  const usedBy = [
    [
      m.TransferOrder,
      {
        $or: [
          { "items.details.fromLocationId": id },
          { "items.details.toLocationId": id },
        ],
      },
      "phiếu điều chuyển",
    ],
    [m.StocktakeLocationLock, { locationId: id }, "đợt kiểm kê"],
    [m.StocktakeSnapshot, { locationId: id }, "đợt kiểm kê"],
    [m.StocktakeCount, { locationId: id }, "đợt kiểm kê"],
    [m.Stocktake, { "header.scope.locationIds": id }, "đợt kiểm kê"],
    [m.StocktakePlan, { "header.scope.locationIds": id }, "kế hoạch kiểm kê"],
    [m.OpeningStock, { "items.locationId": id }, "phiếu tồn đầu kỳ"],
  ];
  for (const [Model, filter, label] of usedBy) {
    if (Model && (await Model.exists(filter).session(session)))
      throw deleteRefusal(
        row.code,
        `vị trí có trong ${label}`,
        `Lưu ý: ${label} vẫn ghi vị trí này, xóa sẽ làm chứng từ mất thông tin, nên chỉ có thể chọn Ngừng hoạt động thay vì xóa.`,
      );
  }
}
// 07/12/2026 (user decision): select rack cells in 3D and press Delete. Each selected cell takes every cell above it in
// the same bay with it, so a bay never has a gap. All or nothing: one cell with stock (or any other deleteLocation
// refusal) keeps every cell. Slots linked to a deleted cell lose their link in the draft and the applied layout.
export function deleteRackCells(user, input) {
  const replay = async (_subject, actor) =>
    requirePermission(actor, "warehouse_location:update");
  return command(
    user,
    "DELETE_RACK_CELLS",
    "warehouse_location:update",
    input.warehouseId,
    input,
    replay,
    async (session, actor) => {
      const { warehouseId, locationIds } = input;
      requireWarehouseAccess(actor, warehouseId);
      await guardWarehouses([warehouseId], session);
      const warehouse =
        await m.Warehouse.findById(warehouseId).session(session);
      if (!warehouse) throw notFoundError();
      const picked = await m.WarehouseLocation.find({
        _id: { $in: locationIds },
        warehouseId,
      }).session(session);
      if (
        picked.length !== locationIds.length ||
        picked.some((row) => !row.rack)
      )
        throw validationError(
          "Có ô không thuộc kệ của kho này. Hãy tải lại sơ đồ.",
        );
      const rows = await m.WarehouseLocation.find({
        warehouseId,
        $or: picked.map((row) => ({
          "rack.code": row.rack.code,
          "rack.bay": row.rack.bay,
          "rack.level": { $gte: row.rack.level },
        })),
      })
        .sort({ code: 1 })
        .session(session);
      const ids = rows.map((row) => row._id);
      // Contend with every stock command and stocktake activation on these locations.
      await m.WarehouseLocation.updateMany(
        { _id: { $in: ids } },
        { $inc: { operationVersion: 1 } },
        { session },
      );
      const full = [];
      for (const row of rows) {
        const points = await m.StockHoldingPoint.find({ locationId: row._id })
          .select("_id")
          .session(session)
          .lean();
        if (
          await m.InventoryBalance.exists({
            holdingPointId: { $in: points.map((p) => p._id) },
            quantityBase: { $gt: 0 },
          }).session(session)
        )
          full.push(row.code);
      }
      if (full.length)
        throw new ApiError(
          400,
          `Không xóa được: ô ${full.join(", ")} đang có hàng.`,
          {
            code: ERROR_CODES.VALIDATION,
            details: {
              note: "Lưu ý: xóa một ô sẽ xóa cả các ô phía trên cùng khoang; hãy chuyển hết hàng ra trước khi xóa.",
              cells: full,
            },
          },
        );
      for (const row of rows) await refuseUnsafeDelete(row, session);
      const gone = new Set(ids.map(String)),
        set = {};
      for (const field of ["layout3d", "layout3dApplied"]) {
        let changed = false;
        for (const zone of warehouse[field]?.zones ?? [])
          for (const slot of zone.slots ?? [])
            if (slot.locationId && gone.has(String(slot.locationId))) {
              delete slot.locationId;
              changed = true;
            }
        if (changed) set[field] = warehouse[field];
      }
      if (Object.keys(set).length) {
        set.updatedAt = new Date(
          Math.max(Date.now(), warehouse.updatedAt.getTime() + 1),
        );
        await m.Warehouse.updateOne(
          { _id: warehouse._id },
          { $set: set },
          { session, timestamps: false },
        );
      }
      await m.WarehouseLocation.deleteMany({ _id: { $in: ids } }, { session });
      const document = rows[0];
      document.status = "DELETED";
      return {
        document,
        auditChanges: rows.map((row) => ({
          field: "code",
          before: row.code,
          after: null,
        })),
        reason: `Xóa ${rows.length} ô kệ: ${rows.map((row) => row.code).join(", ")}`,
      };
    },
  );
}
// 09/12/2026 (user request): enter the maximum load (kg) of one cell or of every selected cell at once on the design
// screen. Same rules as the location form (saveLocation): warehouse scope, stocktake lock, ENFORCED warehouses keep
// STORAGE cells configured, and the current stock must still fit (verifyCapacity). All or nothing; null clears it.
export function setLocationsMaxLoad(user, input) {
  const replay = async (_subject, actor) =>
    requirePermission(actor, "warehouse_location:update");
  return command(
    user,
    "SET_LOCATION_MAX_LOAD",
    "warehouse_location:update",
    input.warehouseId,
    input,
    replay,
    async (session, actor) => {
      const { warehouseId, locationIds, maxLoadKg } = input;
      requireWarehouseAccess(actor, warehouseId);
      await guardWarehouses([warehouseId], session);
      const warehouse = await m.Warehouse.findOne({
        _id: warehouseId,
        isActive: true,
      }).session(session);
      if (!warehouse) throw validationError("Kho không hoạt động");
      const rows = await m.WarehouseLocation.find({
        _id: { $in: locationIds },
        warehouseId,
      })
        .sort({ code: 1 })
        .session(session);
      if (rows.length !== locationIds.length)
        throw validationError("Có ô không thuộc kho này. Hãy tải lại sơ đồ.");
      // Contend with every stock command and stocktake activation on these locations.
      await m.WarehouseLocation.updateMany(
        { _id: { $in: locationIds } },
        { $inc: { operationVersion: 1 } },
        { session },
      );
      const locked = await m.StocktakeLocationLock.findOne({
        locationId: { $in: locationIds },
        status: "LOCKED",
      })
        .select("locationId")
        .session(session)
        .lean();
      if (locked)
        throw validationError(
          `Ô ${rows.find((row) => same(row._id, locked.locationId))?.code} đang khóa kiểm kê`,
        );
      const changed = rows.filter(
        (row) =>
          (row.maxLoadKg == null ? null : String(row.maxLoadKg)) !==
          (maxLoadKg == null ? null : exact(maxLoadKg).toFixed()),
      );
      const previous = new Map(
        changed.map((row) => [
          String(row._id),
          row.maxLoadKg == null ? null : String(row.maxLoadKg),
        ]),
      );
      for (const row of changed) {
        const before = row.version;
        row.set({ maxLoadKg });
        requireLoadWhenEnforced(row, warehouse);
        row.operationVersion += 1;
        await saveVersion(row, before, session);
      }
      if (changed.length)
        await verifyCapacity(
          changed.map((row) => row._id),
          session,
        );
      const document = rows[0];
      document.status = document.isActive ? "ACTIVE" : "INACTIVE";
      const text = maxLoadKg == null ? "bỏ giới hạn" : `${maxLoadKg} kg`;
      return {
        document,
        auditChanges: changed.map((row) => ({
          field: `maxLoadKg ${row.code}`,
          before: previous.get(String(row._id)),
          after: maxLoadKg ?? null,
        })),
        reason:
          `Tải trọng tối đa ${text} cho ${changed.length}/${rows.length} ô: ${rows.map((row) => row.code).join(", ")}`.slice(
            0,
            1000,
          ),
      };
    },
  );
}

const inventoryFields = {
  _id: 1,
  holdingPointId: 1,
  batchId: 1,
  quantityBase: 1,
  qualityStatus: 1,
  ownerType: 1,
  version: 1,
};
const inventoryJoins = () => [
  {
    $lookup: {
      from: m.ProductBatch.collection.name,
      localField: "batchId",
      foreignField: "_id",
      pipeline: [
        {
          $project: {
            _id: 1,
            productId: 1,
            manufacturerLot: 1,
            identificationStatus: 1,
            piecesPerCarton: 1,
          },
        },
      ],
      as: "batch",
    },
  },
  { $unwind: "$batch" },
  {
    $lookup: {
      from: m.Product.collection.name,
      localField: "batch.productId",
      foreignField: "_id",
      pipeline: [
        { $project: { _id: 1, name: 1, sku: 1, baseUnit: 1, isActive: 1 } },
      ],
      as: "product",
    },
  },
  { $unwind: "$product" },
];
const salesInventoryFilter = (user) =>
  currentRole(user)?.code === "SALES"
    ? [
        {
          $match: {
            ownerType: "STORE",
            qualityStatus: "GOOD",
            "batch.identificationStatus": "VERIFIED",
            "product.isActive": true,
          },
        },
      ]
    : [];

async function inventoryRows(user, rows, view, session) {
  if (!rows.length) return [];
  const sales = currentRole(user)?.code === "SALES",
    summary = view === "summary";
  const locationIds = [
    ...new Set(
      rows.flatMap((row) => (row.location ? [String(row.location._id)] : [])),
    ),
  ];
  const locks = locationIds.length
    ? await m.StocktakeLocationLock.find({
        locationId: { $in: locationIds },
        status: "LOCKED",
      })
        .select("locationId stocktakeId")
        .session(session)
        .lean()
    : [];
  const frozenLocations = new Set(locks.map((row) => String(row.locationId)));
  const eligible = (row) =>
    row.warehouse?.isActive &&
    row.point?.type !== "IN_TRANSIT" &&
    !frozenLocations.has(String(row.location?._id)) &&
    row.ownerType === "STORE" &&
    row.qualityStatus === "GOOD" &&
    row.batch.identificationStatus === "VERIFIED" &&
    row.product.isActive &&
    row.location?.isActive;
  const pickable = (row) =>
    eligible(row) &&
    row.location.locationType === "STORAGE" &&
    row.location.isPickable;
  const quantities = await stockQuantities(
    summary || sales ? rows.filter(pickable) : rows,
    session,
  );
  return rows.map((row) => {
    const { point, location, warehouse, batch, product } = row,
      transit = point?.type === "IN_TRANSIT";
    const amounts = quantities.get(String(row._id));
    const available = pickable(row)
      ? ExactDecimal.max(0, amounts.free).toFixed()
      : "0";
    const base = {
      id: String(row._id),
      warehouse: warehouse?.name ?? null,
      location: location?.code ?? (transit ? "Đang chuyển" : null),
      locationId: location ? String(location._id) : null,
      locationName: location?.name?.trim() || (transit ? "Đang chuyển" : null),
      productId: String(product._id),
      product: product.name,
      sku: product.sku,
      batchId: String(batch._id),
      batch: batch.manufacturerLot,
      unit: product.baseUnit,
      availableQtyBase: available,
      // 10/12/2026: base units per carton of the lot, so the stock list can show quantities in cartons (null when unknown).
      piecesPerCarton:
        batch.piecesPerCarton == null ? null : String(batch.piecesPerCarton),
    };
    if (!summary) base.warehouseId = warehouse ? String(warehouse._id) : null;
    // The inventory list compares physical and available stock on the same visible balance.
    if (summary || !sales)
      base.physicalQtyBase = transit ? "0" : String(row.quantityBase);
    if (sales) return base;
    Object.assign(base, {
      quality: row.qualityStatus,
      ownerType: row.ownerType,
    });
    if (summary) return base;
    return {
      ...base,
      usableQtyBase: eligible(row)
        ? ExactDecimal.max(0, exact(row.quantityBase)).toFixed()
        : "0",
      transitQtyBase: transit ? String(row.quantityBase) : "0",
      custodyQtyBase:
        row.ownerType === "STORE" ? "0" : String(row.quantityBase),
      reservedQtyBase: amounts.reserved.toFixed(),
      pendingQtyBase: amounts.pending.toFixed(),
      frozen: frozenLocations.has(String(location?._id)),
      version: row.version,
    };
  });
}

export async function stockLookup(user, productIds) {
  requirePermission(user, "inventory:read");
  return transaction(async (session) => {
    const stock = await productAvailability(productIds, session, {
      includePlaces: true,
    });
    if (!stock.size) return [];

    const products = await m.Product.find({ _id: { $in: productIds } })
      .select("_id sku name baseUnit")
      .session(session)
      .lean();
    const byId = new Map(
      products.map((product) => [String(product._id), product]),
    );
    const display = await productCartonFactors([...byId.keys()], session);
    return productIds.flatMap((productId) => {
      const product = byId.get(productId);
      if (!product) return [];
      const {
        onHand,
        staging,
        storage,
        projected,
        otherUse,
        committed,
        incoming,
        available,
        places,
      } = stock.get(productId);
      const { sku, name, baseUnit: unit } = product;
      return [
        {
          productId,
          sku,
          name,
          unit,
          ...(display.get(productId) ?? {
            displayUnit: unit,
            displayFactor: "1",
          }),
          stagingBase: staging.toFixed(),
          storageBase: storage.toFixed(),
          projectedBase: projected.toFixed(),
          onHandBase: onHand.toFixed(),
          heldBase: otherUse.plus(committed).toFixed(),
          incomingBase: incoming.toFixed(),
          availableBase: available.toFixed(),
          places,
        },
      ];
    });
  });
}

function stockSearch(ctx, term) {
  const code = new RegExp(escape(term), "i");
  const name = skuOrNamePattern(term);
  const matchingLocations = new Set(
    ctx.locations
      .filter(
        (location) =>
          code.test(location.code) || name.test(location.name ?? ""),
      )
      .map((location) => String(location._id)),
  );
  const points = ctx.points
    .filter((p) => matchingLocations.has(String(p.locationId)))
    .map((p) => p._id);
  return { code, name, points };
}

export async function inventory(user, query) {
  requirePermission(user, "inventory:read");
  return transaction(async (session) => {
    const ctx = await scopeContext(user, query, session);
    // availableOnly: availability is computed per row below, so filter before paging to keep total and pages right.
    const availableOnly = query.availableOnly === "true";
    const fields = { ...inventoryFields };
    if (query.view === "summary") delete fields.version;
    const pipeline = [
      {
        $match: {
          holdingPointId: { $in: ctx.points.map((p) => p._id) },
          ...(query.balanceId && { _id: databaseId(query.balanceId) }),
          ...((query.inStockOnly === "true" || availableOnly) && {
            quantityBase: { $gt: 0 },
          }),
          ...(query.batchId && { batchId: databaseId(query.batchId) }),
          ...(query.quality && { qualityStatus: query.quality }),
          ...(query.ownerType && { ownerType: query.ownerType }),
        },
      },
      { $project: fields },
      ...inventoryJoins(),
    ];
    if (query.productId)
      pipeline.push({ $match: { "product._id": databaseId(query.productId) } });
    if (query.q) {
      const { code, name, points } = stockSearch(ctx, query.q);
      pipeline.push({
        $match: {
          $or: [
            { "product.sku": code },
            { "product.name": name },
            { "batch.manufacturerLot": code },
            { holdingPointId: { $in: points } },
          ],
        },
      });
    }
    pipeline.push(...salesInventoryFilter(user), {
      $sort: { "product.name": 1, _id: 1 },
    });
    if (!availableOnly)
      pipeline.push({
        $facet: {
          items: [
            { $skip: (query.page - 1) * query.limit },
            { $limit: query.limit },
          ],
          total: [{ $count: "value" }],
        },
      });
    const aggregated =
      await m.InventoryBalance.aggregate(pipeline).session(session);
    const result = availableOnly
      ? { items: aggregated, total: [] }
      : aggregated[0];
    const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
    const points = byId(ctx.points),
      locations = byId(ctx.locations),
      warehouses = byId(ctx.warehouses);
    const rows = result.items.map((row) => {
      const point = points.get(String(row.holdingPointId)),
        location = locations.get(String(point?.locationId));
      return {
        ...row,
        point,
        location,
        warehouse: warehouses.get(String(location?.warehouseId)),
      };
    });
    let items = await inventoryRows(user, rows, query.view, session),
      total = result.total[0]?.value ?? 0;
    if (availableOnly) {
      items = items.filter((row) => exact(row.availableQtyBase).gt(0));
      total = items.length;
      items = items.slice(
        (query.page - 1) * query.limit,
        query.page * query.limit,
      );
    }
    return {
      items,
      total,
      page: query.page,
      limit: query.limit,
      ...(query.view !== "summary" && { warehouses: ctx.warehouses.map(dto) }),
      capturedAt: new Date().toISOString(),
    };
  });
}

export async function inventoryDetail(user, id) {
  requirePermission(user, "inventory:read");
  return transaction(async (session) => {
    const lookup = (Model, localField, foreignField, fields, as) => ({
      $lookup: {
        from: Model.collection.name,
        localField,
        foreignField,
        pipeline: [{ $project: fields }],
        as,
      },
    });
    const [row] = await m.InventoryBalance.aggregate([
      { $match: { _id: databaseId(id) } },
      { $project: inventoryFields },
      ...inventoryJoins(),
      ...salesInventoryFilter(user),
      lookup(
        m.StockHoldingPoint,
        "holdingPointId",
        "_id",
        { _id: 1, type: 1, locationId: 1, dispatchLineId: 1 },
        "point",
      ),
      { $unwind: "$point" },
      lookup(
        m.WarehouseLocation,
        "point.locationId",
        "_id",
        {
          _id: 1,
          warehouseId: 1,
          code: 1,
          name: 1,
          isActive: 1,
          isPickable: 1,
          locationType: 1,
        },
        "locations",
      ),
      {
        $set: {
          location: { $arrayElemAt: ["$locations", 0] },
          warehouseId: { $arrayElemAt: ["$locations.warehouseId", 0] },
        },
      },
      lookup(
        m.Warehouse,
        "warehouseId",
        "_id",
        { _id: 1, name: 1, isActive: 1 },
        "warehouse",
      ),
      { $unwind: "$warehouse" },
      { $project: { locations: 0, warehouseId: 0 } },
    ]).session(session);
    if (
      !row ||
      (!isOwner(user) &&
        !(user.warehouseIds ?? []).some((wh) => same(wh, row.warehouse._id)))
    )
      throw notFoundError();
    return (await inventoryRows(user, [row], "full", session))[0];
  });
}

export async function movements(user, query, id) {
  requirePermission(user, "stock_movement:read");
  const ctx = await scopeContext(user, query);
  const filter = {
    holdingPointId: { $in: ctx.points.map((p) => p._id) },
    ...(query.balanceId && { _id: query.balanceId }),
    ...(query.batchId && { batchId: query.batchId }),
  };
  if (query.productId) {
    const batches = await m.ProductBatch.find({ productId: query.productId })
      .select("_id")
      .lean();
    filter.batchId = { $in: batches.map((b) => b._id) };
  }
  const balances = await m.InventoryBalance.find(filter).select("_id").lean(),
    balanceIds = balances.map((b) => b._id);
  const match = {
    ...((query.from || query.to) && {
      occurredAt: {
        ...(query.from && { $gte: new Date(query.from) }),
        ...(query.to && { $lte: new Date(query.to) }),
      },
    }),
    ...(query.operation && { operation: query.operation }),
  };
  const pipeline = stockMovementMatch(balanceIds, match);
  if (query.q) {
    const { code, name, points } = stockSearch(ctx, query.q);
    const products = await m.Product.find({ $or: [{ sku: code }, { name }] })
      .select("_id")
      .lean();
    const batches = await m.ProductBatch.find({
      $or: [
        { manufacturerLot: code },
        { productId: { $in: products.map((p) => p._id) } },
      ],
    })
      .select("_id")
      .lean();
    const matching = await m.InventoryBalance.find({
      _id: { $in: balanceIds },
      $or: [
        { batchId: { $in: batches.map((b) => b._id) } },
        { holdingPointId: { $in: points } },
      ],
    })
      .select("_id")
      .lean();
    const ids = matching.map((b) => b._id);
    pipeline.push({
      $match: {
        $or: [
          { operation: code },
          { "movements.fromBalanceId": { $in: ids } },
          { "movements.toBalanceId": { $in: ids } },
        ],
      },
    });
  }
  if (id) pipeline.push({ $match: { "movements._id": databaseId(id) } });
  pipeline.push(
    {
      $project: {
        operation: 1,
        occurredAt: 1,
        recordedAt: 1,
        performedBy: 1,
        sourceType: 1,
        sourceId: 1,
        "movements._id": 1,
        "movements.quantityBase": 1,
        "movements.sourceLineId": 1,
        "movements.fromBalanceId": 1,
        "movements.fromBefore": 1,
        "movements.fromAfter": 1,
        "movements.toBalanceId": 1,
        "movements.toBefore": 1,
        "movements.toAfter": 1,
      },
    },
    {
      $facet: {
        items: [
          { $sort: { occurredAt: -1, "movements._id": -1 } },
          { $skip: id ? 0 : (query.page - 1) * query.limit },
          { $limit: id ? 1 : query.limit },
        ],
        total: [{ $count: "value" }],
      },
    },
  );
  const [result] = await m.StockTransaction.aggregate(pipeline);
  const rows = await movementRows(user, ctx, balanceIds, result.items);
  if (id) {
    if (!rows[0]) throw notFoundError();
    return serialize(rows[0]);
  }
  return {
    items: serialize(rows),
    total: result.total[0]?.value ?? 0,
    page: query.page,
    limit: query.limit,
    warehouses: ctx.warehouses.map(dto),
  };
}

// A single source line may post several movements. Only convert the quantity of this movement.
function movementQuantities(transaction, line, batch, unit) {
  const qty = exact(transaction.movements.quantityBase);
  const base = line?.baseUnitSnapshot || unit;
  const original = [{ quantity: qty.toFixed(), unit: base }];
  if (
    !line ||
    base !== UNIT.PIECE ||
    (line.lotId && String(line.lotId) !== String(batch?._id))
  ) return original;

  const state = line.details?.packagingState ?? line.packagingState;
  const sealed = line.details?.cartonQtyBase ?? line.cartonQtyBase;
  if (state === "LOOSE" || state === "OPEN") return original;
  // Dispatch and putaway lines store base units even when their source screen shows cartons.
  const byLot = transaction.operation === "PGI" || transaction.operation.endsWith("_PUTAWAY");
  if (sealed == null && state !== "SEALED" && !byLot && line.enteredUnit !== UNIT.CARTON)
    return original;

  const snapshot = line.packagingSnapshot;
  const factor = exact(
    (line.enteredUnit === UNIT.CARTON ? line.baseUnitsPerUnit : null) ??
      snapshot?.baseUnitsPerPackage ??
      batch?.piecesPerCarton ??
      0,
  );
  if (!factor.gt(0)) return original;
  let packed = qty.minus(qty.mod(factor));
  if (sealed != null) {
    const recorded = exact(sealed);
    if (recorded.isZero()) return original;
    // A mixed line's split cannot be assigned to an individual partial posting.
    if (line.qtyBase != null && !qty.eq(String(line.qtyBase))) {
      if (!recorded.eq(String(line.qtyBase))) return original;
    } else {
      if (recorded.gt(qty) || !recorded.mod(factor).isZero()) return original;
      packed = recorded;
    }
  }
  if (!packed.gt(0)) return original;
  const result = [
    { quantity: packed.div(factor).toFixed(), unit: snapshot?.packageUnit || UNIT.CARTON },
  ];
  if (packed.lt(qty))
    result.push({ quantity: qty.minus(packed).toFixed(), unit: base });
  return result;
}

async function movementRows(user, ctx, balanceIds, items) {
  if (!items.length) return [];
  const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
  // A movement may have only one endpoint in the user's scope. Load only visible balances on this page.
  const visible = new Set(balanceIds.map(String));
  const ids = new Set();
  for (const { movements: move } of items) {
    for (const id of [move.fromBalanceId, move.toBalanceId]) {
      if (id && visible.has(String(id))) ids.add(String(id));
    }
  }
  const [balances, actors, documentFor] = await Promise.all([
    m.InventoryBalance.find({ _id: { $in: [...ids] } })
      .select("holdingPointId batchId qualityStatus ownerType")
      .lean(),
    m.User.find({
      _id: {
        $in: [
          ...new Set(
            items
              .map((row) => row.performedBy)
              .filter(Boolean)
              .map(String),
          ),
        ],
      },
    })
      .select("fullName username")
      .lean(),
    lotMovementDocuments(user, items, { includeReason: true, includeLine: true }),
  ]);
  const batches = await m.ProductBatch.find({
    _id: { $in: balances.map((b) => b.batchId) },
  })
    .select("productId manufacturerLot piecesPerCarton")
    .lean();
  const products = await m.Product.find({
    _id: { $in: batches.map((b) => b.productId) },
  })
    .select("name sku baseUnit")
    .lean();
  const points = byId(ctx.points),
    locations = byId(ctx.locations),
    warehouses = byId(ctx.warehouses);
  const batchById = byId(batches),
    productById = byId(products),
    actorById = byId(actors);
  const endpoints = new Map(
    balances.map((b) => {
      const point = points.get(String(b.holdingPointId));
      const location = locations.get(String(point?.locationId));
      const batch = batchById.get(String(b.batchId));
      const product = productById.get(String(batch?.productId));
      return [
        String(b._id),
        {
          balanceId: String(b._id),
          warehouse:
            warehouses.get(String(location?.warehouseId))?.name ?? null,
          location: location?.code ?? "Đang chuyển",
          locationId: location ? String(location._id) : null,
          locationName:
            location?.name?.trim() ||
            (point?.type === "IN_TRANSIT" ? "Đang chuyển" : null),
          productId: product ? String(product._id) : null,
          product: product?.name ?? null,
          sku: product?.sku ?? null,
          batchId: batch ? String(batch._id) : null,
          batch: batch?.manufacturerLot ?? null,
          quality: b?.qualityStatus,
          ownerType: b?.ownerType,
          unit: product?.baseUnit,
        },
      ];
    }),
  );
  return items.map((t) => {
    const move = t.movements;
    const from = endpoints.get(String(move.fromBalanceId)),
      to = endpoints.get(String(move.toBalanceId));
    const performer = actorById.get(String(t.performedBy));
    const { document: doc, line } = documentFor(t) ?? {};
    const endpoint = from ?? to;
    return {
      id: String(move._id),
      transactionId: String(t._id),
      operation: t.operation,
      occurredAt: t.occurredAt,
      recordedAt: t.recordedAt,
      performedBy: performer?.fullName ?? performer?.username ?? null,
      source: doc ? { ...doc, type: t.sourceType } : null,
      quantityBase: String(move.quantityBase),
      displayQuantities: movementQuantities(
        t,
        line,
        batchById.get(endpoint?.batchId),
        endpoint?.unit,
      ),
      from: from
        ? {
            ...from,
            before: String(move.fromBefore),
            after: String(move.fromAfter),
          }
        : null,
      to: to
        ? { ...to, before: String(move.toBefore), after: String(move.toAfter) }
        : null,
    };
  });
}

/**
 * Scope figures of the warehouse overview (19/12/2026). The to-do counts moved to GET /dashboard/work-queue?view=warehouse,
 * where each number is the total of the list it links to. Bins and products are counted from positive balances in
 * the warehouses the user may read; staging and quarantine are not storage locations.
 */
export async function overview(user) {
  requirePermission(user, "inventory:read");
  if (currentRole(user)?.code !== "WAREHOUSE") throw forbiddenError();
  const ctx = await scopeContext(user);
  const storage = ctx.locations.filter(
    (location) =>
      location.locationType === "STORAGE" && location.isActive !== false,
  );
  const storageIds = new Set(storage.map((location) => String(location._id)));
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: ctx.points.map((point) => point._id) },
    quantityBase: { $gt: 0 },
  })
    .select("holdingPointId batchId")
    .lean();
  const locationOfPoint = new Map(
    ctx.points.map((point) => [String(point._id), String(point.locationId)]),
  );
  const occupied = new Set(
    balances
      .map((balance) => locationOfPoint.get(String(balance.holdingPointId)))
      .filter((id) => storageIds.has(id)),
  );
  const productIds = await m.ProductBatch.distinct("productId", {
    _id: {
      $in: [...new Set(balances.map((balance) => String(balance.batchId)))],
    },
  });
  return {
    warehouses: ctx.warehouses.map((warehouse) => ({
      id: String(warehouse._id),
      code: warehouse.code,
      name: warehouse.name,
    })),
    warehouseCount: ctx.warehouses.length,
    locationCount: ctx.locations.length,
    storageLocationCount: storage.length,
    occupiedLocationCount: occupied.size,
    productCount: productIds.length,
    balanceCount: balances.length,
  };
}

/**
 * Products on hand in one warehouse (bins only, not stock in transit), one row per product with its lots.
 * Cartons are the sealed pack counts recorded on each balance; opened and loose stock stays in the base unit.
 * Sales Staff see only stock they could sell: store-owned, good quality, verified lots of active products (29/11/2026).
 */
export async function warehouseProducts(user, id, query) {
  requirePermission(user, "inventory:read");
  const sales = currentRole(user)?.code === "SALES";
  const warehouse = await warehouseReplay(id, user);
  const locations = await m.WarehouseLocation.find({
    warehouseId: warehouse._id,
  })
    .select("_id code")
    .lean();
  const points = await m.StockHoldingPoint.find({
    locationId: { $in: locations.map((row) => row._id) },
  })
    .select("_id locationId")
    .lean();
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: points.map((row) => row._id) },
    quantityBase: { $gt: 0 },
    ...(sales && { ownerType: "STORE", qualityStatus: "GOOD" }),
  })
    .select(
      "_id holdingPointId batchId quantityBase ownerType packagingPortions.packagingState packagingPortions.sealedPackCount packagingPortions.quantityBase packagingPortions.packagingSnapshot.packageUnit",
    )
    .lean();
  const batches = new Map(
    (
      await m.ProductBatch.find({
        _id: { $in: balances.map((row) => row.batchId) },
      })
        .select("_id productId manufacturerLot identificationStatus")
        .lean()
    )
      .filter((row) => !sales || row.identificationStatus === "VERIFIED")
      .map((row) => [String(row._id), row]),
  );
  const products = new Map(
    (
      await m.Product.find({
        _id: { $in: [...batches.values()].map((row) => row.productId) },
        ...(sales && { isActive: true }),
      })
        .select("_id sku name baseUnit")
        .lean()
    ).map((row) => [String(row._id), row]),
  );
  const locationOfPoint = new Map(
    points.map((row) => [String(row._id), String(row.locationId)]),
  );
  const locationCode = new Map(
    locations.map((row) => [String(row._id), row.code]),
  );
  const rows = new Map();
  for (const balance of balances) {
    const batch = batches.get(String(balance.batchId)),
      product = batch && products.get(String(batch.productId));
    if (!product) continue;
    const quantity = exact(String(balance.quantityBase));
    let cartons = 0,
      sealed = exact("0"),
      packageUnit = null;
    for (const portion of balance.packagingPortions ?? []) {
      if (
        portion.packagingState !== "SEALED" ||
        portion.sealedPackCount == null
      )
        continue;
      cartons += portion.sealedPackCount;
      sealed = sealed.plus(String(portion.quantityBase));
      packageUnit ??= portion.packagingSnapshot?.packageUnit ?? null;
    }
    const key = String(product._id);
    const row = rows.get(key) ?? {
      productId: key,
      sku: product.sku,
      product: product.name,
      unit: product.baseUnit,
      packageUnit: null,
      cartons: 0,
      looseQty: exact("0"),
      qty: exact("0"),
      custodyQty: exact("0"),
      lots: new Map(),
      locations: new Set(),
    };
    const location = locationCode.get(
      locationOfPoint.get(String(balance.holdingPointId)),
    );
    const lotKey = String(batch._id);
    const lot = row.lots.get(lotKey) ?? {
      batchId: lotKey,
      batch: batch.manufacturerLot,
      cartons: 0,
      looseQty: exact("0"),
      qty: exact("0"),
      locations: new Set(),
    };
    const loose = ExactDecimal.max(0, quantity.minus(sealed));
    row.packageUnit ??= packageUnit;
    row.cartons += cartons;
    lot.cartons += cartons;
    row.looseQty = row.looseQty.plus(loose);
    lot.looseQty = lot.looseQty.plus(loose);
    row.qty = row.qty.plus(quantity);
    lot.qty = lot.qty.plus(quantity);
    if (balance.ownerType !== "STORE")
      row.custodyQty = row.custodyQty.plus(quantity);
    if (location) {
      row.locations.add(location);
      lot.locations.add(location);
    }
    row.lots.set(lotKey, lot);
    rows.set(key, row);
  }
  const pattern = query.q ? new RegExp(escape(query.q), "i") : null;
  const all = [...rows.values()]
    .filter(
      (row) =>
        !pattern ||
        pattern.test(row.sku) ||
        pattern.test(row.product) ||
        [...row.lots.values()].some((lot) => pattern.test(lot.batch)),
    )
    .sort(
      (a, b) =>
        a.product.localeCompare(b.product, "vi") || a.sku.localeCompare(b.sku),
    );
  const items = all
    .slice((query.page - 1) * query.limit, query.page * query.limit)
    .map((row) => ({
      productId: row.productId,
      sku: row.sku,
      product: row.product,
      unit: row.unit,
      packageUnit: row.packageUnit,
      cartons: row.cartons,
      looseQtyBase: row.looseQty.toFixed(),
      quantityBase: row.qty.toFixed(),
      custodyQtyBase: row.custodyQty.toFixed(),
      locationCount: row.locations.size,
      lots: [...row.lots.values()]
        .sort((a, b) => a.batch.localeCompare(b.batch))
        .map((lot) => ({
          batchId: lot.batchId,
          batch: lot.batch,
          cartons: lot.cartons,
          looseQtyBase: lot.looseQty.toFixed(),
          quantityBase: lot.qty.toFixed(),
          locations: [...lot.locations].sort(),
        })),
    }));
  return {
    items,
    total: all.length,
    page: query.page,
    limit: query.limit,
    productCount: rows.size,
    totalCartons: [...rows.values()].reduce((sum, row) => sum + row.cartons, 0),
    capturedAt: new Date().toISOString(),
  };
}
