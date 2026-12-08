import { InventoryBalance, Product, ProductBatch, StockHoldingPoint, TransferOrder, WarehouseLocation } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { locationLoadCheck, productVolume } from '../../models/capacity.js';
import { ApiError } from './ApiError.js';

/**
 * 09/12/2026 (Phase 5D/5E): one server-side source for what a location already holds, what other putaway
 * tasks have reserved in it and its load. Volume and dimension rules stay in models/capacity.js
 * (checkBinCapacity, fitsDimensions); weight uses locationLoadCheck. Reads (3D map, putaway suggestions)
 * and writes (stock increases, reservations) call the same functions.
 */

const ids = (values) => [...new Set(values.filter(Boolean).map(String))];

/** Still-open part of each ACTIVE, unexpired destination reservation at the locations, other tasks only. */
export async function activeDestinationReservations(locationIds, session, { excludeTaskId, now = new Date() } = {}) {
  const wanted = ids(locationIds);
  if (!wanted.length) return [];
  const tasks = await TransferOrder.find({
    ...(excludeTaskId && { _id: { $ne: excludeTaskId } }),
    destinationReservations: { $elemMatch: { locationId: { $in: wanted }, status: 'ACTIVE', expiresAt: { $gt: now } } },
  }).select('_id destinationReservations').session(session ?? null).lean();
  return tasks.flatMap((task) => (task.destinationReservations ?? [])
    .filter((row) => row.status === 'ACTIVE' && row.expiresAt > now && wanted.includes(String(row.locationId)))
    .map((row) => ({ ...row, taskId: String(task._id), openQty: exact(String(row.reservedQty)).minus(String(row.consumedQty ?? 0)) }))
    .filter((row) => row.openQty.gt(0)));
}

/** Products by id (string), loaded once for balances and reservations. */
async function productsFor(batchIds, productIds, session) {
  const batches = await ProductBatch.find({ _id: { $in: ids(batchIds) } }).select('productId').session(session ?? null).lean();
  const products = await Product.find({ _id: { $in: ids([...productIds, ...batches.map((row) => row.productId)]) } })
    .select('_id sku name baseUnit lengthMm widthMm heightMm unitWeightKg').session(session ?? null).lean();
  const byId = new Map(products.map((row) => [String(row._id), row]));
  const byBatch = new Map(batches.map((row) => [String(row._id), byId.get(String(row.productId))]));
  return { byId, byBatch };
}

/**
 * Per location: occupied rows (every positive balance) and reserved rows (other tasks), with products.
 * Returns Map(locationId -> {location, occupied:[{product, quantityBase}], reserved:[{product, quantityBase}]}).
 */
export async function locationContents(locationIds, session, { excludeTaskId, now } = {}) {
  const wanted = ids(locationIds);
  const [locations, points, reservations] = await Promise.all([
    WarehouseLocation.find({ _id: { $in: wanted } }).select('_id code maxLoadKg').session(session ?? null).lean(),
    StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: wanted } }).select('_id locationId').session(session ?? null).lean(),
    activeDestinationReservations(wanted, session, { excludeTaskId, now }),
  ]);
  const balances = await InventoryBalance.find({ holdingPointId: { $in: points.map((row) => row._id) }, quantityBase: { $gt: 0 } })
    .select('holdingPointId batchId quantityBase').session(session ?? null).lean();
  const { byId, byBatch } = await productsFor(balances.map((row) => row.batchId), reservations.map((row) => row.productId), session);
  const pointLocation = new Map(points.map((row) => [String(row._id), String(row.locationId)]));
  const result = new Map(locations.map((location) => [String(location._id), { location, occupied: [], reserved: [] }]));
  for (const balance of balances) {
    result.get(pointLocation.get(String(balance.holdingPointId)))?.occupied
      .push({ product: byBatch.get(String(balance.batchId)), quantityBase: String(balance.quantityBase) });
  }
  for (const row of reservations) {
    result.get(String(row.locationId))?.reserved
      .push({ product: byId.get(String(row.productId)), quantityBase: row.openQty.toFixed(), taskId: row.taskId });
  }
  return result;
}

/** Volume (mm³) the rows take; null when any product has no dimensions. */
export function rowsVolume(rows) {
  try { return rows.reduce((sum, row) => sum.plus(productVolume(row.product).mul(String(row.quantityBase))), exact(0)); }
  catch { return null; }
}

/** Load status per location (see locationLoadCheck), other tasks' reservations included. */
export async function locationLoads(locationIds, session, options = {}) {
  const contents = await locationContents(locationIds, session, options);
  return new Map([...contents].map(([id, { location, occupied, reserved }]) => [id, {
    ...locationLoadCheck({ maxLoadKg: location.maxLoadKg, occupied, reserved }),
    reservedVolumeMm3: rowsVolume(reserved)?.toFixed() ?? null,
  }]));
}

/**
 * Hard load check before `requested` ([{product, quantityBase}]) is added to the location. Only increases call it, so a
 * move or issue that lowers the load is never blocked. A location without maxLoadKg is not limited.
 * Throws 400 BIN_LOAD_EXCEEDED, or 400 WEIGHT_NOT_CONFIGURED when the location has a limit but a product
 * in it, reserved for it or being added has no unitWeightKg.
 */
export async function assertLocationLoad(locationId, requested, session, { excludeTaskId } = {}) {
  const location = await WarehouseLocation.findById(locationId).select('_id code maxLoadKg').session(session ?? null).lean();
  if (!location || location.maxLoadKg == null) return;
  const { occupied, reserved } = (await locationContents([locationId], session, { excludeTaskId })).get(String(locationId));
  const check = locationLoadCheck({ maxLoadKg: location.maxLoadKg, occupied, reserved, requested });
  const details = { locationId: String(location._id), locationCode: location.code, maxLoadKg: check.maxLoadKg, occupiedKg: check.occupiedKg,
    reservedKg: check.reservedKg, requestedKg: check.requestedKg, projectedKg: check.projectedKg };
  if (check.status === 'WEIGHT_NOT_CONFIGURED') throw new ApiError(400,
    `Ô ${location.code} có giới hạn tải ${check.maxLoadKg} kg nhưng có mã hàng chưa khai báo khối lượng đơn vị; nhập khối lượng trước khi cất thêm.`,
    { code: 'WEIGHT_NOT_CONFIGURED', details: { ...details, missingWeightProductIds: check.missingWeightProductIds } });
  if (check.status === 'EXCEEDED') throw new ApiError(400,
    `Ô ${location.code}: vượt tải trọng tối đa ${check.maxLoadKg} kg (đang có ${check.occupiedKg} kg, đã giữ chỗ ${check.reservedKg} kg, thêm ${check.requestedKg} kg, dự kiến ${check.projectedKg} kg).`,
    { code: 'BIN_LOAD_EXCEEDED', details });
}

/**
 * Locations whose stock grew in this transaction, with the TO whose own reservation is not "other".
 * verifyCapacity adds other tasks' reserved volume only to these, so reductions never fail on reservations.
 */
const increases = new WeakMap();
export function noteIncrease(session, locationId, excludeTaskId) {
  if (!session) return;
  const map = increases.get(session) ?? new Map();
  map.set(String(locationId), excludeTaskId ? String(excludeTaskId) : undefined);
  increases.set(session, map);
}
export function increasedLocations(session) {
  return session ? increases.get(session) ?? new Map() : new Map();
}
