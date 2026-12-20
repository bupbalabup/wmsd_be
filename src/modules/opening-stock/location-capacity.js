import { exact, ExactDecimal } from '../../models/model-utils.js';
import { fitsDimensions, locationLoadCheck, locationVolume, productVolume, productWeight, putawayPriority } from '../../models/capacity.js';
import { binOrder, PRIORITY_CODES } from '../putaway/bin-candidates.js';
import { locationContents, rowsVolume } from '../../shared/utils/location-space.js';

export function locationProblem(slot, locked) {
  if (!slot.isActive) return `Ô ${slot.code} đã ngừng hoạt động.`;
  if (slot.locationType !== 'STORAGE') return `Ô ${slot.code} không phải khu lưu trữ.`;
  if (slot.rackSetupPending) return `Ô ${slot.code}: hãy cấu hình kệ và tầng cho vị trí.`;
  if (locked.has(String(slot._id))) return `Ô ${slot.code} đang khóa kiểm kê.`;
  return null;
}

export function dimensionProblem(product, location, warehouse) {
  const fits = fitsDimensions(product, location, warehouse);
  if (fits === false) return `Kích thước một ${product.baseUnit} của ${product.sku} không vừa ô ${location.code}, kể cả khi xoay. Kiểm tra lại hàng và ô thực đếm.`;
  if (fits == null) return `Ô ${location.code} hoặc sản phẩm ${product?.sku ?? ''} thiếu kích thước để tính sức chứa.`;
  return null;
}

export function locationSizeProblem(location, warehouse) {
  try { locationVolume(location, warehouse); }
  catch (error) { return error.message; }
  return null;
}

function weightProblem(location, check) {
  if (check.reason === 'LOCATION_MAX_LOAD_MISSING') return `Ô ${location.code} chưa khai báo tải trọng tối đa.`;
  if (check.reason === 'PRODUCT_WEIGHT_MISSING' || check.status === 'WEIGHT_NOT_CONFIGURED') {
    return `Ô ${location.code} có mã hàng chưa khai báo khối lượng đơn vị.`;
  }
  if (check.status === 'EXCEEDED') return `Ô ${location.code}: vượt tải trọng tối đa, dự kiến ${check.projectedKg}/${check.maxLoadKg} kg.`;
  return null;
}

function groupByLocation(rows) {
  const grouped = new Map();
  for (const row of rows) {
    if (!row.slot) continue;
    const key = String(row.slot._id);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(row);
  }
  return grouped;
}

function remainingVolume(slot, warehouse, occupied, reserved) {
  let capacity;
  try { capacity = locationVolume(slot, warehouse); }
  catch (error) { return { reason: error.message }; }
  const used = rowsVolume([...occupied, ...reserved]);
  if (used == null) return { reason: `Ô ${slot.code}: hàng đang có, đang giữ chỗ hoặc trong bảng thiếu kích thước.` };
  return { free: capacity.minus(used), capacity };
}

// Evaluate each assigned location once. The same inputs and rules are used by the picker and before posting.
export async function checkOpeningCapacity(warehouse, rows, session) {
  const grouped = groupByLocation(rows.filter(row => row.demand && !row.locationError));
  const locations = [...grouped.values()].map(([row]) => row.slot);
  const contents = await locationContents([...grouped.keys()], session, { locations });
  for (const [id, group] of grouped) {
    const { location, occupied, reserved } = contents.get(id);
    const requested = group.map(row => row.demand);
    const space = remainingVolume(location, warehouse, occupied, reserved);
    const volume = rowsVolume(requested);
    const load = locationLoadCheck({ maxLoadKg: location.maxLoadKg, occupied, reserved, requested });
    const loadMessage = weightProblem(location, load);
    let capacityError = space.reason;
    if (!capacityError && volume != null && volume.gt(space.free)) {
      const cubicMetres = value => value.div(1e9).toDecimalPlaces(6).toFixed().replace('.', ',');
      const projected = cubicMetres(space.capacity.minus(space.free).plus(volume));
      capacityError = `Ô ${location.code}: vượt sức chứa, dự kiến ${projected}/${cubicMetres(space.capacity)} m³. Kiểm tra số đếm, quy cách và ô thực tế.`;
    }
    if (!capacityError && warehouse.weightEnforcement === 'ENFORCED') capacityError = loadMessage;
    for (const row of group) {
      const reason = dimensionProblem(row.demand.product, location, warehouse) || capacityError;
      if (reason) row.errors.push({ field: 'locationCode', message: reason });
      else if (loadMessage) row.warnings.push({ field: 'locationCode', message: loadMessage, code: 'LOCATION_LOAD' });
    }
  }
}

function evaluateSlot(warehouse, slot, locked, contents, otherRows, demand) {
  const bin = {
    id: String(slot._id), code: slot.code, name: slot.name ?? null,
    rackCode: slot.rack?.code, level: slot.rack?.level, bay: slot.rack?.bay,
    remainingQuantityBase: null, fitsWholeRemaining: null, excessQuantityBase: null, load: null,
  };
  const unavailable = reason => ({ ...bin, group: 'UNSUITABLE', reason, note: null });
  const locationError = locationProblem(slot, locked) || locationSizeProblem(slot, warehouse);
  if (locationError) return unavailable(locationError);
  if (!demand) return { ...bin, group: 'UNCHECKED', reason: null, note: 'Chưa tính được sức chứa. Hãy sửa dữ liệu của dòng này.' };
  const dimensionError = dimensionProblem(demand.product, slot, warehouse);
  if (dimensionError) return unavailable(dimensionError);
  const incomplete = otherRows.filter(row => !row.demand || rowsVolume([row.demand]) == null);
  if (incomplete.length) {
    const labels = incomplete.slice(0, 5).map(row => row.rowNo).join(', ');
    const extra = incomplete.length > 5 ? ` và ${incomplete.length - 5} dòng khác` : '';
    return unavailable(`Ô ${slot.code}: chưa tính được sức chứa. Kiểm tra dòng ${labels}${extra} đang gán vào ô.`);
  }
  const occupied = [...contents.occupied, ...otherRows.map(row => row.demand)];
  const reserved = contents.reserved;
  const space = remainingVolume(slot, warehouse, occupied, reserved);
  if (space.reason) return unavailable(space.reason);
  const load = locationLoadCheck({ maxLoadKg: slot.maxLoadKg, occupied, reserved, requested: [demand] });
  bin.load = { projectedKg: load.projectedKg, maxLoadKg: load.maxLoadKg };
  const byVolume = ExactDecimal.max(0, space.free).div(productVolume(demand.product));
  const enforced = warehouse.weightEnforcement === 'ENFORCED';
  const loadMessage = weightProblem(slot, load);
  if (enforced && load.remainingKg == null) return unavailable(loadMessage);
  const byLoad = enforced ? exact(load.remainingKg).div(productWeight(demand.product, '1')) : byVolume;
  const capacity = ExactDecimal.min(byVolume, byLoad).toDecimalPlaces(demand.product.wholeBaseUnits ? 0 : 6, ExactDecimal.ROUND_DOWN);
  bin.remainingQuantityBase = capacity.toFixed();
  if (!capacity.gt(0)) return unavailable(byVolume.lt(byLoad) || !loadMessage
    ? `Ô ${slot.code} không còn đủ chỗ cho một đơn vị hợp lệ.` : loadMessage);
  const qty = exact(demand.quantityBase);
  bin.fitsWholeRemaining = capacity.gte(qty);
  bin.excessQuantityBase = ExactDecimal.max(0, qty.minus(capacity)).toFixed();
  const group = PRIORITY_CODES[putawayPriority({
    batchIds: new Set(occupied.map(row => String(row.batchId))),
    productIds: new Set(occupied.map(row => String(row.product?._id))),
  }, { batchId: demand.batchId, productId: demand.product._id })];
  return { ...bin, group, reason: null, note: loadMessage };
}

export async function suggestOpeningLocations(warehouse, locations, locked, rows, targetIndex) {
  const target = rows[targetIndex];
  const demand = target.demand;
  const grouped = groupByLocation(rows.filter((_, index) => index !== targetIndex));
  const eligible = demand ? locations.filter(slot => !locationProblem(slot, locked)) : [];
  const contents = await locationContents(eligible.map(slot => slot._id), null, { locations: eligible });
  const bins = locations.map(slot => evaluateSlot(warehouse, slot, locked, contents.get(String(slot._id)),
    grouped.get(String(slot._id)) ?? [], demand));
  const groups = [...Object.values(PRIORITY_CODES), 'UNCHECKED', 'UNSUITABLE'];
  bins.sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) ||
    Number(b.fitsWholeRemaining) - Number(a.fitsWholeRemaining) ||
    (a.reason || b.reason || !demand ? 0 : exact(a.remainingQuantityBase).cmp(b.remainingQuantityBase) * (a.fitsWholeRemaining ? 1 : -1)) ||
    binOrder(a, b));
  const { index, rowNo, errors } = target;
  return { target: { index, rowNo, errors, unit: demand?.product.baseUnit ?? null, quantityBase: demand?.quantityBase ?? null,
    piecesPerCarton: demand?.piecesPerCarton ?? null, packageUnit: demand?.packageUnit ?? null }, bins };
}
