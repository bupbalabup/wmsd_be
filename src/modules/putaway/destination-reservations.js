import { GoodsReceipt, InternalTransferRequirement, Product, TransferOrder, Warehouse } from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { locationVolume } from '../../models/capacity.js';
import { command, checkVersion, saveVersion, same } from '../../shared/utils/document-command.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { ApiError, notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { guardLocations, locationAt } from '../../shared/utils/stock.js';
import { assertLocationLoad, assertStorageDimensions, locationContents, rowsVolume } from '../../shared/utils/location-space.js';
import { putawayRows, taskPostings } from './putaway-progress.js';
import { stagingProgress } from './staging-supply.js';

/**
 * Destination capacity reservations shared by PUTAWAY and RELOCATE orders.
 * The receiver confirms a plan (receipt line -> location -> quantity); the server checks it against what the
 * location holds and what other tasks reserved, then stores it on the TO (transfer_orders.destinationReservations).
 * Other tasks' suggestions, reservations and stock increases treat that room as taken until the reservation is
 * CONSUMED by the confirmation, RELEASED (new plan, empty plan, TO finished) or EXPIRED (TTL job).
 * Source stock reservations (stock_reservations) are not involved.
 */
export const RESERVATION_TTL_MS = Number(process.env.DESTINATION_RESERVATION_TTL_MINUTES || 30) * 60_000;
/** The TTL job leaves a reservation alone this long after expiresAt, longer than a transaction may run (60 s). */
export const EXPIRY_GRACE_MS = 2 * 60_000;

async function taskReplay(id, user, session) {
  const task = await TransferOrder.findById(id).session(session);
  if (!task) throw notFoundError();
  requireWarehouseAccess(user, task.header.warehouseId);
  requirePermission(user, 'stock_transfer:receive');
  return task;
}

const close = (row, status, reason, now) => Object.assign(row, { status, closeReason: reason, closedAt: now });

export async function putawaySourceForWrite(task, actor, session) {
  const requirement = await InternalTransferRequirement.findById(task.header.requirementId).session(session);
  const receipt = requirement && await GoodsReceipt.findById(requirement.header.sourceDocumentId).session(session);
  if (!receipt || !same(receipt.header.warehouseId, task.header.warehouseId)) throw notFoundError();
  if (receipt.documentKind === 'CUSTOMER_RETURN') requirePermission(actor, 'customer_return:post');
  return { requirement, receipt };
}

/** Volume check of a planned reservation; the same occupied/reserved rows as the load check. */
function assertVolume(location, warehouse, { occupied, reserved }, requested) {
  for (const row of requested) assertStorageDimensions(row.product, location, warehouse);
  let capacity;
  try { capacity = locationVolume(location, warehouse); } catch (error) { throw validationError(error.message); }
  const [held, others, wanted] = [rowsVolume(occupied), rowsVolume(reserved), rowsVolume(requested)];
  if (held == null || others == null || wanted == null) throw validationError(`Ô ${location.code}: có mã hàng thiếu kích thước, không giữ chỗ được`);
  const projected = held.plus(others).plus(wanted);
  if (projected.gt(capacity)) throw new ApiError(400,
    `Ô ${location.code}: không đủ chỗ để giữ (sức chứa ${capacity.div(1e9).toDecimalPlaces(3).toFixed()} m³, đang dùng ${held.div(1e9).toDecimalPlaces(3).toFixed()} m³, lệnh khác giữ ${others.div(1e9).toDecimalPlaces(3).toFixed()} m³).`,
    { code: 'DESTINATION_SPACE_INSUFFICIENT', details: { locationId: String(location._id), locationCode: location.code, capacityVolumeMm3: capacity.toFixed(),
      occupiedVolumeMm3: held.toFixed(), reservedVolumeMm3: others.toFixed(), requestedVolumeMm3: wanted.toFixed(), projectedVolumeMm3: projected.toFixed() } });
}

/**
 * Replace the TO's active reservations with `input.destinations` ([{receiptLineId, locationId, qtyBase}]).
 * An empty list only releases. Locations are serialized with guardLocations, so two tasks reserving the same
 * location run one after the other and the second sees the first one's reservation.
 */
export function reserveDestinations(user, id, input) {
  return command(user, 'RESERVE_PUTAWAY_DESTINATIONS', 'stock_transfer:receive', id, input, taskReplay, async (session, actor) => {
    const task = await taskReplay(id, actor, session);
    if (task.header.taskKind !== 'PUTAWAY' || !task.header.requirementId) throw notFoundError();
    checkVersion(task, input.expectedVersion);
    if (!['OPEN', 'PARTIAL'].includes(task.workflowStatus)) throw validationError('Lệnh cất hàng không còn mở');
    const { receipt } = await putawaySourceForWrite(task, actor, session);
    const rows = putawayRows(receipt);
    const remaining = new Map((await stagingProgress(task, receipt, await taskPostings(task._id, session), session)).map(row => [row.receiptLineId, exact(row.remainingQtyBase)]));
    const products = await Product.find({ _id: { $in: rows.map(row => row.productId) } })
      .select('_id name sku baseUnit wholeBaseUnits lengthMm widthMm heightMm unitWeightKg').session(session).lean();

    const totals = new Map(), planned = [];
    for (const destination of input.destinations) {
      const row = rows.find(item => same(item._id, destination.receiptLineId));
      if (!row) throw validationError('Dòng cất hàng không khớp phiếu nhận');
      const product = products.find(item => same(item._id, row.productId)), qty = exact(destination.qtyBase);
      if (product?.wholeBaseUnits && !qty.isInteger()) throw validationError(`${row.productNameSnapshot || 'Dòng hàng'}: số lượng phải là số nguyên ${row.baseUnitSnapshot || ''}`.trim());
      totals.set(String(row._id), (totals.get(String(row._id)) ?? exact(0)).plus(qty));
      planned.push({ row, product, qty, locationId: String(destination.locationId) });
    }
    for (const [line, total] of totals) if (total.gt(remaining.get(line) ?? exact(0))) throw validationError('Lượng giữ chỗ vượt lượng còn chờ cất');

    const now = new Date(), active = (task.destinationReservations ?? []).filter(row => row.status === 'ACTIVE');
    await guardLocations([...active.map(row => row.locationId), ...planned.map(row => row.locationId)], session);
    await replaceDestinationPlan(task, planned, actor, session, now);
    return { document: await saveVersion(task, input.expectedVersion, session), versionBefore: input.expectedVersion };
  });
}

/** The caller locks the planned locations and saves the order in the same transaction. */
export async function replaceDestinationPlan(task, planned, actor, session, now = new Date()) {
  releaseDestinationHolds(task, planned.length ? 'REPLANNED' : 'CANCELLED', now);
  if (!planned.length) return;
  const warehouse = await Warehouse.findById(task.header.warehouseId).session(session).lean();
  const targets = [...new Set(planned.map(row => row.locationId))];
  const contents = await locationContents(targets, session, { excludeTaskId: task._id, now });
  for (const locationId of targets) {
    const location = await locationAt(locationId, task.header.warehouseId, ['STORAGE'], session);
    const requested = planned.filter(row => row.locationId === locationId).map(row => ({ product: row.product, quantityBase: row.qty.toFixed() }));
    assertVolume(location, warehouse, contents.get(locationId), requested);
    await assertLocationLoad(locationId, requested, session, { excludeTaskId: task._id });
  }
  for (const { row, locationId, qty } of planned) addDestinationHold(task, row, locationId, qty, actor, now);
}

export function addDestinationHold(task, row, locationId, qty, actor, now) {
  task.destinationReservations ??= [];
  task.destinationReservations.push({
    locationId, receiptLineId: row._id, productId: row.productId, batchId: row.lotId,
    reservedQty: qty.toFixed(), consumedQty: '0', status: 'ACTIVE',
    expiresAt: new Date(now.getTime() + RESERVATION_TTL_MS), createdBy: actor._id, createdAt: now,
  });
}

export function releaseDestinationHolds(task, reason, now = new Date(), lineId) {
  for (const row of task.destinationReservations ?? []) {
    if (row.status !== 'ACTIVE' || (lineId && !same(row.receiptLineId, lineId))) continue;
    if (row.expiresAt <= now) close(row, 'EXPIRED', 'TTL', now);
    else close(row, 'RELEASED', reason, now);
  }
}

/**
 * Inside a confirmation: each moved line consumes the matching active reservation (same source line
 * and location), whatever its expiresAt says, so a confirmation never loses its reservation to the clock. When the
 * TO is finished the rest is released. Mutates `task`; the caller saves it.
 */
export function consumeDestinationReservations(task, moved, { complete, now = new Date() }) {
  for (const { receiptLineId, locationId, qtyBase } of moved) {
    let left = exact(String(qtyBase));
    for (const row of task.destinationReservations ?? []) {
      if (!left.gt(0)) break;
      if (row.status !== 'ACTIVE' || !same(row.receiptLineId, receiptLineId) || !same(row.locationId, locationId)) continue;
      const open = exact(String(row.reservedQty)).minus(String(row.consumedQty ?? 0)), part = open.lt(left) ? open : left;
      row.consumedQty = exact(String(row.consumedQty ?? 0)).plus(part).toFixed();
      left = left.minus(part);
      if (exact(row.consumedQty).gte(String(row.reservedQty))) close(row, 'CONSUMED', 'CONFIRMED', now);
    }
  }
  if (complete) for (const row of task.destinationReservations ?? []) if (row.status === 'ACTIVE') close(row, 'RELEASED', 'TASK_FINISHED', now);
}

/**
 * TTL job (background loop and Cloudflare cron): ACTIVE reservations past expiresAt + grace become EXPIRED.
 * One conditional update per TO, without changing its version, so a receiver's open screen stays valid. A
 * confirmation that writes the same TO meanwhile makes one of the two writes conflict and the transaction retry.
 * Readers already ignore reservations past expiresAt, so the status change only records what happened.
 */
export async function expireDestinationReservations({ now = new Date(), limit = 100 } = {}) {
  const cutoff = new Date(now.getTime() - EXPIRY_GRACE_MS);
  let expired = 0;
  const tasks = await TransferOrder.find({ destinationReservations: { $elemMatch: { status: 'ACTIVE', expiresAt: { $lte: cutoff } } } })
    .select('_id').limit(limit).lean();
  for (const { _id } of tasks) {
    const result = await TransferOrder.updateOne({ _id }, {
      $set: { 'destinationReservations.$[row].status': 'EXPIRED', 'destinationReservations.$[row].closeReason': 'TTL', 'destinationReservations.$[row].closedAt': now },
    }, { arrayFilters: [{ 'row.status': 'ACTIVE', 'row.expiresAt': { $lte: cutoff } }] });
    expired += result.modifiedCount;
  }
  return { expired };
}

export const RELEASE_REASON_CODES = ['PLAN_CHANGED', 'LOCATION_UNAVAILABLE', 'GOODS_NOT_READY', 'OTHER'];

/**
 * 09/12/2026: release one ACTIVE reservation by id, with a reason code (note required for OTHER). Idempotent through
 * command() (same key and body return the first result); expectedVersion protects against stale screens. A
 * reservation that is CONSUMED, RELEASED or EXPIRED (also ACTIVE past expiresAt) is refused with 409
 * RESERVATION_NOT_ACTIVE. Partly consumed reservations keep consumedQty; no stock is moved. The empty-list form of
 * reserveDestinations still releases every active reservation of the TO (closeReason CANCELLED).
 */
export function releaseDestinationReservation(user, id, reservationId, input) {
  return command(user, 'RELEASE_PUTAWAY_RESERVATION', 'stock_transfer:receive', id, { ...input, reservationId }, taskReplay, async (session, actor) => {
    const task = await taskReplay(id, actor, session);
    if (task.header.taskKind !== 'PUTAWAY' || !task.header.requirementId) throw notFoundError();
    checkVersion(task, input.expectedVersion);
    await putawaySourceForWrite(task, actor, session);
    const row = (task.destinationReservations ?? []).find(item => same(item._id, reservationId));
    if (!row) throw notFoundError();
    const now = new Date(), status = row.status === 'ACTIVE' && row.expiresAt <= now ? 'EXPIRED' : row.status;
    if (status !== 'ACTIVE') throw new ApiError(409, `Giữ chỗ này đã ${{ CONSUMED: 'được dùng khi cất hàng', RELEASED: 'được bỏ', EXPIRED: 'hết hạn' }[status] ?? 'đóng'}, không bỏ được nữa.`,
      { code: 'RESERVATION_NOT_ACTIVE', details: { reservationId: String(row._id), status } });
    await guardLocations([row.locationId], session);
    close(row, 'RELEASED', 'RELEASED_BY_USER', now);
    Object.assign(row, { releaseReasonCode: input.reasonCode, releaseNote: input.note || undefined, releasedBy: actor._id });
    return { document: await saveVersion(task, input.expectedVersion, session), versionBefore: input.expectedVersion,
      reason: input.reasonCode + (input.note ? ': ' + input.note : ''),
      auditChanges: [{ field: `destinationReservations.${row._id}.status`, before: 'ACTIVE', after: 'RELEASED' }] };
  });
}

/** Reservations of one TO for its detail screen. */
export function reservationDto(task, now = new Date()) {
  return (task.destinationReservations ?? []).map(row => ({ id: String(row._id), locationId: String(row.locationId), receiptLineId: String(row.receiptLineId),
    productId: String(row.productId), batchId: row.batchId ? String(row.batchId) : null, reservedQtyBase: String(row.reservedQty),
    consumedQtyBase: String(row.consumedQty ?? 0), status: row.status === 'ACTIVE' && row.expiresAt <= now ? 'EXPIRED' : row.status,
    expiresAt: row.expiresAt, closeReason: row.closeReason ?? null, releaseReasonCode: row.releaseReasonCode ?? null, releaseNote: row.releaseNote ?? null }));
}
