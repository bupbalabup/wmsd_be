import { exact } from "./model-utils.js";

export function rackGeometry(location) {
  return [location._id, location.usableLengthMm, location.usableWidthMm, location.rack.heightMm, location.rack.liftMm].join('/');
}

export function availableHeight(location, warehouse) {
  return location.rack
    ? exact(location.rack.heightMm).minus(String(location.rack.liftMm))
    : exact(warehouse.clearHeightMm);
}

export function rackLoadSize(batch, quantityBase, measured) {
  if (measured && [measured.lengthMm,measured.widthMm,measured.heightMm].some(n=>n==null || !exact(n).isFinite() || !exact(n).gt(0)))
    throw new Error('Kích thước thực đo phải đủ ba chiều dương');
  const spec = batch.stacking;
  if (!spec && !measured) throw new Error("Lô chưa có quy cách xếp, cần kích thước thực đo gồm đế");
  if (!spec) return measured;
  const cartons = exact(quantityBase).div(String(batch.piecesPerCarton)).ceil();
  const layers = cartons.div(spec.cartonsPerLayer).ceil();
  if (layers.gt(spec.maxLayers)) throw new Error("Số hộp vượt quy cách một pallet");
  return measured ?? { lengthMm: String(spec.lengthMm), widthMm: String(spec.widthMm),
    heightMm: layers.mul(String(spec.layerHeightMm)).plus(String(spec.baseHeightMm)).toFixed() };
}

// Upright cartons may turn horizontally; do not assume the goods can be tipped.
export function estimateCartonCapacity(
  location,
  warehouse,
  batch,
  occupiedVolumeMm3 = "0",
) {
  const L = exact(location.usableLengthMm),
    W = exact(location.usableWidthMm),
    H = availableHeight(location, warehouse);
  const l = exact(batch.cartonLengthMm),
    w = exact(batch.cartonWidthMm),
    h = exact(batch.cartonHeightMm);
  if ([L, W, H, l, w, h].some((value) => !value.isFinite() || value.lte(0)))
    throw new Error("Positive bin/carton dimensions required");
  const used = exact(occupiedVolumeMm3);
  if (!used.isFinite() || used.lt(0))
    throw new Error("Invalid occupied volume");
  const a = L.div(l).floor().mul(W.div(w).floor()).mul(H.div(h).floor());
  const b = L.div(w).floor().mul(W.div(l).floor()).mul(H.div(h).floor());
  const grid = a.gte(b) ? a : b,
    spare = L.mul(W).mul(H).minus(used);
  const byVolume = spare.gt(0) ? spare.div(l.mul(w).mul(h)).floor() : exact(0);
  return {
    fits: grid.gt(0),
    cartonsInEmptyBinByGrid: grid.toFixed(0),
    additionalCartonsUpperBound: (byVolume.lte(grid) ? byVolume : grid).toFixed(
      0,
    ),
  };
}

export function assertBatchPackaging(batch, packaging) {
  const pairs = [
    ["piecesPerCarton", "baseUnitsPerPackage"],
    ["cartonLengthMm", "outerLengthMm"],
    ["cartonWidthMm", "outerWidthMm"],
    ["cartonHeightMm", "outerHeightMm"],
  ];
  for (const [a, b] of pairs)
    if (
      batch[a] == null ||
      packaging?.[b] == null ||
      !exact(batch[a]).eq(String(packaging[b]))
    ) {
      throw new Error(
        "Carton packaging differs from fixed batch specification",
      );
    }
}

// Pure validation. A write service must call this with the post-operation balances
// inside its stock transaction and conditionally update the location version.
// onLiftWarning (BF04 putaway only, 07/12/2026): a pallet whose footprint fits but whose height eats into the
// forklift lift clearance of a destination rack slot is reported instead of rejected, so the user can accept it.
export function checkBinCapacity(data, destinations = new Set(), onLiftWarning) {
  const used = new Map();
  const rackLoads = new Map();
  const cartonCounts = new Map();
  const find = (name, id) =>
    data[name].find((row) => String(row._id) === String(id));
  for (const balance of data.inventory_balances) {
    const point = find("stock_holding_points", balance.holdingPointId);
    if (!point) throw new Error("Missing holding point");
    if (point.type !== "LOCATION") continue;
    const location = find("warehouse_locations", point.locationId);
    const warehouse = location && find("warehouses", location.warehouseId);
    if (
      exact(balance.quantityBase).gt(0) &&
      (!location?.usableLengthMm ||
        !location.usableWidthMm ||
        !warehouse?.clearHeightMm)
    )
      throw new Error("Bin capacity dimensions required");
    const batch = find("product_batches", balance.batchId);
    if (!batch) throw new Error("Missing product batch");
    const reportFit = message => {
      // Historical oversized stock may leave its old slot. New placements must fit.
      if (location?.rack && !destinations.has(String(location._id)) &&
          balance.fitAcceptedFor === rackGeometry(location)) return;
      throw new Error(message);
    };
    if (location?.rack && exact(balance.quantityBase).gt(0)) {
      const key = String(location._id);
      const prior = rackLoads.get(key);
      if (prior && prior.batchId !== String(batch._id)) throw new Error("Ô đã chứa lô khác");
      const quantity = exact(balance.quantityBase).plus(prior?.quantity ?? 0);
      rackLoads.set(key, { batchId: String(batch._id), quantity });
      const load = rackLoadSize(batch, quantity, balance.measuredLoad);
      const length = exact(location.usableLengthMm), width = exact(location.usableWidthMm);
      const fits = (length.gte(String(load.lengthMm)) && width.gte(String(load.widthMm))) ||
        (length.gte(String(load.widthMm)) && width.gte(String(load.lengthMm)));
      const available = availableHeight(location, warehouse);
      if (fits && available.lt(String(load.heightMm)) && onLiftWarning && destinations.has(key))
        onLiftWarning({ location, balance, load, availableMm: available.toFixed(),
          deficitMm: exact(String(load.heightMm)).minus(available).toFixed() });
      else if (!fits || available.lt(String(load.heightMm)))
        reportFit(`Ô ${location.code}: pallet ${load.lengthMm} × ${load.widthMm} × ${load.heightMm} mm; ô ${length} × ${width} mm, cao khả dụng ${availableHeight(location, warehouse)} mm sau khi trừ khoảng nâng.`);
    }
    let qty = exact(0),
      volume = exact(0);
    for (const portion of balance.packagingPortions || []) {
      qty = qty.plus(String(portion.quantityBase));
      if (portion.packagingState === "SEALED") {
        assertBatchPackaging(batch, portion.packagingSnapshot);
        const capacity = estimateCartonCapacity(location, warehouse, batch);
        if (!location.rack && location.locationType === 'STORAGE') {
          const key = [location._id, batch.cartonLengthMm, batch.cartonWidthMm, batch.cartonHeightMm].join('/');
          const count = (cartonCounts.get(key) ?? exact(0)).plus(portion.sealedPackCount);
          cartonCounts.set(key, count);
          if (count.gt(capacity.cartonsInEmptyBinByGrid))
            throw new Error(`Ô ${location.code} xếp được ${capacity.cartonsInEmptyBinByGrid} thùng theo lưới, yêu cầu ${count} thùng`);
        }
        if (!capacity.fits)
          reportFit(location?.rack ? `Ô ${location.code}: kích thước hộp vượt kích thước ô.` : "Carton dimensions do not fit bin");
      }
      if (portion.packagingState === "SEALED") {
        // Intact cartons occupy at least their outer size; a smaller declared volume must not free space.
        const p = portion.packagingSnapshot;
        if (!p?.outerLengthMm || !p.outerWidthMm || !p.outerHeightMm)
          throw new Error("Packaging volume measurement required");
        if (
          !exact(portion.quantityBase).eq(
            exact(p.baseUnitsPerPackage).mul(portion.sealedPackCount),
          )
        )
          throw new Error("Sealed carton quantity mismatch");
        const cartons = exact(p.outerLengthMm)
          .mul(String(p.outerWidthMm))
          .mul(String(p.outerHeightMm))
          .mul(portion.sealedPackCount);
        const measured =
          portion.measuredVolumeMm3 != null
            ? exact(String(portion.measuredVolumeMm3))
            : cartons;
        volume = volume.plus(measured.gt(cartons) ? measured : cartons);
      } else {
        const knownVolume =
          portion.measuredVolumeMm3 ?? portion.volumeUpperBoundMm3;
        if (knownVolume == null)
          throw new Error("Packaging volume measurement required");
        volume = volume.plus(String(knownVolume));
      }
      volume = volume.plus(String(portion.extraOccupiedVolumeMm3 || 0));
    }
    if (!qty.eq(String(balance.quantityBase)))
      throw new Error("Packaging quantity differs from physical balance");
    if (volume.lt(0)) throw new Error("Invalid occupied volume");
    if (
      qty.gt(0) &&
      (!location?.usableLengthMm ||
        !location.usableWidthMm ||
        !warehouse?.clearHeightMm)
    )
      throw new Error("Bin capacity dimensions required");
    const key = String(location._id);
    used.set(key, (used.get(key) || exact(0)).plus(volume));
    if (
      qty.gt(0) &&
      used
        .get(key)
        .gt(
          exact(location.usableLengthMm)
            .mul(location.usableWidthMm)
            .mul(availableHeight(location, warehouse)),
        )
    )
      reportFit(location?.rack ? `Ô ${location.code}: tổng thể tích hàng vượt thể tích sử dụng.` : "Bin capacity exceeded");
  }
  return used;
}
