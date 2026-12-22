import {
  InventoryBalance,
  ProductBatch,
  StockTransaction,
  StockHoldingPoint,
  WarehouseLocation,
} from "../../models/runtime.js";
import { stocktakeLockedLocations } from "./stock.js";
import { stockQuantities } from "./stock-availability-read.js";

/**
 * Good store stock a sale can use. includeInbound: planning read (staging counted, locked stock flagged, not filtered).
 * includeStaging (19/12/2026, user decision): a sales goods issue may also take free stock from the staging (tập kết) area,
 * where a posted receipt puts it, before it is put away.
 */
export async function sellableBalances(
  {
    productIds,
    warehouseIds,
    lotId,
    includeInbound = false,
    includeStaging = false,
    includeHeld = false,
  },
  session,
) {
  if (!productIds.length || !warehouseIds.length) return [];

  const storage = { locationType: "STORAGE", isPickable: true };
  const locationQuery = WarehouseLocation.find({
    warehouseId: { $in: warehouseIds },
    isActive: true,
    ...(includeInbound
      ? { locationType: { $in: ["STORAGE", "STAGING"] } }
      : includeStaging
        ? { $or: [storage, { locationType: "STAGING" }] }
        : storage),
  })
    .select("warehouseId code name locationType isPickable")
    .session(session)
    .lean();
  const batchQuery = ProductBatch.find({
    productId: { $in: productIds },
    identificationStatus: "VERIFIED",
    ...(lotId && { _id: lotId }),
  })
    .select("productId createdAt manufacturerLot piecesPerCarton")
    .session(session)
    .lean();
  const [locations, batches] = session
    ? [await locationQuery, await batchQuery]
    : await Promise.all([locationQuery, batchQuery]);
  if (!locations.length || !batches.length) return [];

  const locationIds = locations.map((location) => location._id);
  const pointQuery = StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: locationIds },
  })
    .select("locationId")
    .session(session)
    .lean();
  const [locked, points] = session
    ? [await stocktakeLockedLocations(locationIds, session), await pointQuery]
    : await Promise.all([stocktakeLockedLocations(locationIds), pointQuery]);
  const eligiblePoints = includeInbound
    ? points
    : points.filter((point) => !locked.has(String(point.locationId)));
  if (!eligiblePoints.length) return [];

  const balances = await InventoryBalance.find({
    holdingPointId: { $in: eligiblePoints.map((point) => point._id) },
    batchId: { $in: batches.map((batch) => batch._id) },
    qualityStatus: "GOOD",
    ownerType: "STORE",
    quantityBase: { $gt: 0 },
  })
    .select("holdingPointId batchId quantityBase packagingPortions")
    .session(session)
    .lean();
  const stock = await stockQuantities(balances, session, {
    salesSupply: includeInbound,
  });
  const batchById = new Map(batches.map((batch) => [String(batch._id), batch]));
  const pointById = new Map(
    eligiblePoints.map((point) => [String(point._id), point]),
  );
  const locationById = new Map(
    locations.map((location) => [String(location._id), location]),
  );
  return balances.flatMap((balance) => {
    const { free, salesHolds } = stock.get(String(balance._id));
    if (!includeInbound && !includeHeld && !free.gt(0)) return [];
    const batch = batchById.get(String(balance.batchId));
    const { locationId } = pointById.get(String(balance.holdingPointId));
    const {
      warehouseId,
      code: locationCode,
      name,
      locationType,
      isPickable,
    } = locationById.get(String(locationId));
    const locationName = name || locationCode;
    // Count locked stock physically, but never use it for an allocation or replenishment credit.
    const staging = locationType === "STAGING";
    const blocked = locked.has(String(locationId)) || (!staging && !isPickable);
    return [
      {
        balance,
        batch,
        locationId,
        warehouseId,
        locationCode,
        locationName,
        locationType,
        staging,
        blocked,
        salesHolds,
        productId: String(batch.productId),
        free: blocked ? free.times(0) : free,
        // Usable again once the stocktake releases the location.
        stocktakeLockedFree: locked.has(String(locationId)) && (staging || isPickable) ? free : free.times(0),
      },
    ];
  });
}

export async function sortByWarehouseLotAge(candidates, session) {
  if (!candidates.length) return candidates;
  const warehouses = [
    ...new Set(candidates.map((row) => String(row.warehouseId))),
  ];
  const locations = await WarehouseLocation.find({
    warehouseId: { $in: warehouses },
  })
    .select("warehouseId")
    .session(session)
    .lean();
  const locationWarehouses = new Map(
    locations.map((location) => [
      String(location._id),
      String(location.warehouseId),
    ]),
  );
  const points = await StockHoldingPoint.find({
    type: "LOCATION",
    locationId: { $in: locations.map((row) => row._id) },
  })
    .select("locationId")
    .session(session)
    .lean();
  const pointWarehouses = new Map(
    points.map((point) => [
      String(point._id),
      locationWarehouses.get(String(point.locationId)),
    ]),
  );
  const balances = await InventoryBalance.find({
    batchId: {
      $in: [...new Set(candidates.map((row) => String(row.batch._id)))],
    },
    holdingPointId: { $in: points.map((point) => point._id) },
  })
    .select("batchId holdingPointId")
    .session(session)
    .lean();
  const balanceById = new Map(balances.map((row) => [String(row._id), row]));
  const targetFilter = {
    "movements.toBalanceId": { $in: balances.map((row) => row._id) },
  };
  const entries = await StockTransaction.aggregate([
    { $match: targetFilter },
    { $unwind: "$movements" },
    { $match: targetFilter },
    {
      $group: {
        _id: "$movements.toBalanceId",
        firstEntry: { $min: "$occurredAt" },
      },
    },
  ]).session(session);
  const firstByBalance = new Map(
    entries.map((row) => [String(row._id), +row.firstEntry]),
  );
  const firstByLot = new Map();
  const key = (warehouseId, batchId) => `${warehouseId}:${batchId}`;
  for (const entry of entries) {
    const balance = balanceById.get(String(entry._id));
    const lot = key(
      pointWarehouses.get(String(balance.holdingPointId)),
      balance.batchId,
    );
    firstByLot.set(
      lot,
      Math.min(firstByLot.get(lot) ?? Infinity, +entry.firstEntry),
    );
  }
  const lotAge = (row) =>
    firstByLot.get(key(row.warehouseId, row.batch._id)) ?? Infinity;
  const balanceAge = (row) =>
    firstByBalance.get(String(row.balance._id)) ?? Infinity;
  return candidates.sort(
    (a, b) =>
      lotAge(a) - lotAge(b) ||
      (lotAge(a) === Infinity &&
        +(a.batch.createdAt ?? Infinity) - +(b.batch.createdAt ?? Infinity)) ||
      String(a.batch._id).localeCompare(String(b.batch._id)) ||
      balanceAge(a) - balanceAge(b) ||
      String(a.balance._id).localeCompare(String(b.balance._id)),
  );
}
