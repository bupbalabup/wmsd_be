import {
  InventoryBalance,
  Product,
  ProductBatch,
  StockHoldingPoint,
  TransferOrder,
  Warehouse,
  WarehouseLocation,
} from "../../models/runtime.js";
import { exact } from "../../models/model-utils.js";
import {
  fitsDimensions,
  locationLoadCheck,
  productVolume,
} from "../../models/capacity.js";
import { ApiError, validationError } from "./ApiError.js";

/**
 * 09/12/2026 (Phase 5D/5E): one server-side source for what a location already holds, what other putaway
 * tasks have reserved in it and its load. Volume and dimension rules stay in models/capacity.js
 * (checkBinCapacity, fitsDimensions); weight uses locationLoadCheck. Reads (3D map, putaway suggestions)
 * and writes (stock increases, reservations) call the same functions.
 */

const ids = (values) => [...new Set(values.filter(Boolean).map(String))];

/** One base unit must fit the bin in some orientation, in addition to the total volume limit. */
export function assertStorageDimensions(product, location, warehouse) {
  if (location.locationType !== "STORAGE") return;
  if (location.rackSetupPending)
    throw validationError(
      "Hãy cấu hình kệ, tầng và kích thước ô trước khi cất hàng",
    );
  const fits = fitsDimensions(product, location, warehouse);
  if (fits === true) return;
  const message =
    fits === false
      ? `Kích thước một ${product.baseUnit ?? "đơn vị"} của ${product.name ?? "sản phẩm"} vượt kích thước ô ${location.code}. Hãy chọn ô khác.`
      : `Thiếu kích thước sản phẩm hoặc ô ${location.code}. Hãy kiểm tra lại trước khi chuyển hàng.`;
  throw new ApiError(400, message, {
    code: fits === false ? "DIMENSION_MISMATCH" : "DIMENSIONS_MISSING",
    details: {
      locationId: String(location._id),
      locationCode: location.code,
      productId: String(product?._id),
    },
  });
}

/** Unconsumed, active, unexpired reservations. A replacement plan can exclude its old holds. */
export async function activeDestinationReservations(
  locationIds,
  session,
  { excludeTaskId, now = new Date() } = {},
) {
  const wanted = ids(locationIds);
  if (!wanted.length) return [];
  const tasks = await TransferOrder.find({
    ...(excludeTaskId && { _id: { $ne: excludeTaskId } }),
    destinationReservations: {
      $elemMatch: {
        locationId: { $in: wanted },
        status: "ACTIVE",
        expiresAt: { $gt: now },
      },
    },
  })
    .select("_id header.taskKind destinationReservations")
    .session(session ?? null)
    .lean();
  return tasks.flatMap((task) =>
    (task.destinationReservations ?? [])
      .filter(
        (row) =>
          row.status === "ACTIVE" &&
          row.expiresAt > now &&
          wanted.includes(String(row.locationId)),
      )
      .map((row) => ({
        ...row,
        taskId: String(task._id),
        taskKind: task.header?.taskKind,
        openQty: exact(String(row.reservedQty)).minus(
          String(row.consumedQty ?? 0),
        ),
      }))
      .filter((row) => row.openQty.gt(0)),
  );
}

/** Products by id (string), loaded once for balances and reservations. */
async function productsFor(batchIds, productIds, session) {
  const batches = await ProductBatch.find({ _id: { $in: ids(batchIds) } })
    .select("productId")
    .session(session ?? null)
    .lean();
  const products = await Product.find({
    _id: { $in: ids([...productIds, ...batches.map((row) => row.productId)]) },
  })
    .select("_id sku name baseUnit lengthMm widthMm heightMm unitWeightKg")
    .session(session ?? null)
    .lean();
  const byId = new Map(products.map((row) => [String(row._id), row]));
  const byBatch = new Map(
    batches.map((row) => [String(row._id), byId.get(String(row.productId))]),
  );
  return { byId, byBatch };
}

/**
 * Per location: occupied rows (every positive balance) and reserved rows (other tasks), with products.
 * Returns Map(locationId -> {location, occupied:[{product, quantityBase}], reserved:[{product, quantityBase}]}).
 */
export async function locationContents(
  locationIds,
  session,
  { excludeTaskId, now, locations: knownLocations } = {},
) {
  const wanted = ids(locationIds);
  if (!wanted.length) return new Map();
  const locations =
    knownLocations ??
    (await WarehouseLocation.find({ _id: { $in: wanted } })
      .select("_id code maxLoadKg")
      .session(session ?? null)
      .lean());
  const points = await StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: wanted },
  })
    .select("_id locationId")
    .session(session ?? null)
    .lean();
  const reservations = await activeDestinationReservations(wanted, session, {
    excludeTaskId,
    now,
  });
  const balances = await InventoryBalance.find({
    holdingPointId: { $in: points.map((row) => row._id) },
    quantityBase: { $gt: 0 },
  })
    .select("holdingPointId batchId quantityBase")
    .session(session ?? null)
    .lean();
  const { byId, byBatch } = await productsFor(
    balances.map((row) => row.batchId),
    reservations.map((row) => row.productId),
    session,
  );
  const pointLocation = new Map(
    points.map((row) => [String(row._id), String(row.locationId)]),
  );
  const result = new Map(
    locations.map((location) => [
      String(location._id),
      { location, occupied: [], reserved: [] },
    ]),
  );
  for (const balance of balances) {
    result
      .get(pointLocation.get(String(balance.holdingPointId)))
      ?.occupied.push({
        product: byBatch.get(String(balance.batchId)),
        batchId: balance.batchId,
        quantityBase: String(balance.quantityBase),
      });
  }
  for (const row of reservations) {
    result
      .get(String(row.locationId))
      ?.reserved.push({
        product: byId.get(String(row.productId)),
        quantityBase: row.openQty.toFixed(),
        taskId: row.taskId,
        taskKind: row.taskKind,
        expiresAt: row.expiresAt,
      });
  }
  return result;
}

/** Volume (mm³) the rows take; null when any product has no dimensions. */
export function rowsVolume(rows) {
  try {
    return rows.reduce(
      (sum, row) =>
        sum.plus(productVolume(row.product).mul(String(row.quantityBase))),
      exact(0),
    );
  } catch {
    return null;
  }
}

/** Load status per location (see locationLoadCheck), other tasks' reservations included. */
export async function locationLoads(locationIds, session, options = {}) {
  const contents = await locationContents(locationIds, session, options);
  return new Map(
    [...contents].map(([id, { location, occupied, reserved }]) => [
      id,
      {
        ...locationLoadCheck({
          maxLoadKg: location.maxLoadKg,
          occupied,
          reserved,
        }),
        reservedVolumeMm3: rowsVolume(reserved)?.toFixed() ?? null,
        // The 3D map also needs the products held there (unit volume and weight) for its fill state.
        ...(options.includeReservations && { reserved, occupied }),
      },
    ]),
  );
}

/**
 * Hard load check before `requested` ([{product, quantityBase}]) is added to the location. Only increases call it, so a
 * move or issue that lowers the load is never blocked.
 * Staged rollout (user decision 09/12/2026, replaces the same-day "mandatory everywhere" rule): the check only blocks
 * in a warehouse whose weightEnforcement is ENFORCED. In MONITOR mode (default) nothing is blocked here; reads still
 * report WEIGHT_NOT_CONFIGURED / EXCEEDED, never a pass.
 * When enforced, throws 400 BIN_LOAD_EXCEEDED, or 400 WEIGHT_NOT_CONFIGURED when a STORAGE location (rack or floor)
 * has no maxLoadKg (reason LOCATION_MAX_LOAD_MISSING) or a product in it, reserved for it or being added has no
 * unitWeightKg (reason PRODUCT_WEIGHT_MISSING). Other location types without maxLoadKg stay unlimited.
 */
export async function assertLocationLoad(
  locationId,
  requested,
  session,
  { excludeTaskId } = {},
) {
  const location = await WarehouseLocation.findById(locationId)
    .select("_id code warehouseId locationType maxLoadKg")
    .session(session ?? null)
    .lean();
  if (!location || !(await weightEnforced(location.warehouseId, session)))
    return;
  if (location.maxLoadKg == null) {
    if (location.locationType !== "STORAGE") return;
    throw new ApiError(
      400,
      `Ô ${location.code} chưa khai báo tải trọng tối đa; nhập tải trọng tối đa (kg) ở trang sửa vị trí trước khi cất hàng vào ô.`,
      {
        code: "WEIGHT_NOT_CONFIGURED",
        details: {
          locationId: String(location._id),
          locationCode: location.code,
          reason: "LOCATION_MAX_LOAD_MISSING",
        },
      },
    );
  }
  const { occupied, reserved } = (
    await locationContents([locationId], session, { excludeTaskId })
  ).get(String(locationId));
  const check = locationLoadCheck({
    maxLoadKg: location.maxLoadKg,
    occupied,
    reserved,
    requested,
  });
  const details = {
    locationId: String(location._id),
    locationCode: location.code,
    maxLoadKg: check.maxLoadKg,
    occupiedKg: check.occupiedKg,
    reservedKg: check.reservedKg,
    requestedKg: check.requestedKg,
    projectedKg: check.projectedKg,
  };
  if (check.status === "WEIGHT_NOT_CONFIGURED")
    throw new ApiError(
      400,
      `Ô ${location.code} có giới hạn tải ${check.maxLoadKg} kg nhưng có mã hàng chưa khai báo khối lượng đơn vị; nhập khối lượng trước khi cất thêm.`,
      {
        code: "WEIGHT_NOT_CONFIGURED",
        details: {
          ...details,
          reason: "PRODUCT_WEIGHT_MISSING",
          missingWeightProductIds: check.missingWeightProductIds,
        },
      },
    );
  if (check.status === "EXCEEDED")
    throw new ApiError(
      400,
      `Ô ${location.code}: vượt tải trọng tối đa ${check.maxLoadKg} kg (đang có ${check.occupiedKg} kg, đã giữ chỗ ${check.reservedKg} kg, thêm ${check.requestedKg} kg, dự kiến ${check.projectedKg} kg).`,
      { code: "BIN_LOAD_EXCEEDED", details },
    );
}

/** True when the warehouse enforces weight (weightEnforcement ENFORCED); missing means MONITOR. */
export async function weightEnforced(warehouseId, session) {
  if (!warehouseId) return false;
  const warehouse = await Warehouse.findById(warehouseId)
    .select("weightEnforcement")
    .session(session ?? null)
    .lean();
  return warehouse?.weightEnforcement === "ENFORCED";
}

/**
 * Weight data readiness of one warehouse (09/12/2026). Eligible = active STORAGE locations, rack (location.rack set)
 * or floor (no rack; maxLoadKg is then its approved floor load limit). A location is ready when it has maxLoadKg and
 * every product in it or reserved for it has unitWeightKg. Weight enforcement may be switched on only when every
 * eligible location is ready (canEnforce). Nothing is filled in automatically.
 */
export async function weightReadiness(warehouseId, session) {
  const warehouse = await Warehouse.findById(warehouseId)
    .select("_id code name weightEnforcement weightEnforcementChangedAt")
    .session(session ?? null)
    .lean();
  if (!warehouse) return null;
  const slots = await WarehouseLocation.find({
    warehouseId,
    locationType: "STORAGE",
    isActive: true,
  })
    .select("_id code rack maxLoadKg rackSetupPending")
    .sort({ code: 1 })
    .session(session ?? null)
    .lean();
  const contents = await locationContents(
    slots.map((slot) => slot._id),
    session,
  );
  const stocked = new Map();
  const locations = slots.map((slot) => {
    const { occupied = [], reserved = [] } =
      contents.get(String(slot._id)) ?? {};
    for (const row of occupied)
      if (row.product) stocked.set(String(row.product._id), row.product);
    const missingWeightProductIds = ids(
      [...occupied, ...reserved]
        .filter((row) => row.product && row.product.unitWeightKg == null)
        .map((row) => row.product._id),
    );
    const check = locationLoadCheck({
      maxLoadKg: slot.maxLoadKg,
      occupied,
      reserved,
    });
    const reasons = [
      ...(slot.maxLoadKg == null ? ["LOCATION_MAX_LOAD_MISSING"] : []),
      ...(missingWeightProductIds.length ? ["PRODUCT_WEIGHT_MISSING"] : []),
    ];
    return {
      locationId: String(slot._id),
      locationCode: slot.code,
      kind: slot.rack ? "RACK" : "FLOOR",
      maxLoadKg: check.maxLoadKg,
      status: check.status,
      occupiedKg: check.occupiedKg,
      remainingKg: check.remainingKg,
      ready: !reasons.length,
      reasons,
      missingWeightProductIds,
    };
  });
  const count = (rows, kind) =>
    rows.filter((row) => !kind || row.kind === kind).length;
  const configured = locations.filter((row) => row.maxLoadKg != null);
  const stockedProducts = [...stocked.values()];
  const missingProducts = stockedProducts.filter(
    (row) => row.unitWeightKg == null,
  );
  const [catalogueTotal, catalogueWeighted] = await Promise.all([
    Product.countDocuments({}).session(session ?? null),
    Product.countDocuments({ unitWeightKg: { $ne: null } }).session(
      session ?? null,
    ),
  ]);
  const notReady = locations.filter((row) => !row.ready);
  return {
    warehouse: {
      id: String(warehouse._id),
      code: warehouse.code,
      name: warehouse.name,
    },
    weightEnforcement: warehouse.weightEnforcement ?? "MONITOR",
    weightEnforcementChangedAt: warehouse.weightEnforcementChangedAt ?? null,
    eligibleStorageLocations: {
      total: count(locations),
      rack: count(locations, "RACK"),
      floor: count(locations, "FLOOR"),
    },
    configuredMaxLoad: {
      total: count(configured),
      rack: count(configured, "RACK"),
      floor: count(configured, "FLOOR"),
    },
    missingMaxLoad: locations.length - configured.length,
    stockedProducts: {
      total: stockedProducts.length,
      withUnitWeight: stockedProducts.length - missingProducts.length,
      missing: missingProducts.map((row) => ({
        id: String(row._id),
        sku: row.sku,
        name: row.name,
      })),
    },
    catalogueProducts: {
      total: catalogueTotal,
      withUnitWeight: catalogueWeighted,
    },
    readyLocations: locations.length - notReady.length,
    notReadyLocations: notReady.length,
    overloadedLocations: locations.filter((row) => row.status === "EXCEEDED")
      .length,
    canEnforce: notReady.length === 0,
    locations,
  };
}

// Đánh dấu trong WeakMap theo session rằng ô đích có nhận thêm hàng, để bước verifyCapacity tính cả lượng giữ chỗ đích còn lại.
const increases = new WeakMap();
export function noteIncrease(session, locationId) {
  if (!session) return;
  const locations = increases.get(session) ?? new Set();
  locations.add(String(locationId));
  increases.set(session, locations);
}
// Lấy tập ID các ô đã được noteIncrease đánh dấu nhận thêm hàng trong transaction hiện tại.
export function increasedLocations(session) {
  return increases.get(session) ?? new Set();
}
