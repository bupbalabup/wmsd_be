/**
 * Putaway (cất hàng): moves received good stock from the staging (tập kết) area into storage bins.
 * UC-70–74. Eligible posted purchases, customer returns and Other Goods Receipts share put-away tasks.
 * 12/12/2026: split out of the removed inter-warehouse transfer module (BF04, backup branch
 * backup/warehouse-transfer-bf04). Command names and the TO/ITR collections are unchanged.
 */
import { consumeDestinationReservations, putawaySourceForWrite, reservationDto } from './destination-reservations.js';
import { assertStorageDimensions } from '../../shared/utils/location-space.js';
import { putawayRows, taskPostings, postedItemIds, putawayConfirmationSummary } from './putaway-progress.js';
import { closeDrainedPutaways, putawayFinished, stagingProgress } from './staging-supply.js';
import { exact } from '../../models/model-utils.js';
import {
  stocktakeLocks, guardLocations, beginStock, balanceAt, moveStock, verifyCapacity, sourceContext, locationAt, INBOUND_LOCATION_TYPES,
} from '../../shared/utils/stock.js';
import { escapeRegex } from '../../shared/utils/movement-list.js';
import { optionFields } from '../../shared/utils/movement-read-fields.js';
import { rackContents } from '../../shared/utils/rack-contents.js';
import {
  GoodsReceipt, StockTransaction, InternalTransferRequirement, TransferOrder, Warehouse, WarehouseLocation, ProductBatch, Product,
} from '../../models/runtime.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { dto } from '../../shared/utils/persistence.js';
import { notFoundError, validationError } from '../../shared/utils/ApiError.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { command, checkVersion, saveVersion, same } from '../../shared/utils/document-command.js';
import { copyItem, sourceLink } from '../../shared/utils/document-copy.js';

const putawayKinds = ['PURCHASE', 'CUSTOMER_RETURN', 'OTHER'];
const receivingBin = item => item.destinationLocationId ?? item.details?.receivingLocationId;
const find = async (Model, id, session) => { const row = await Model.findById(id).session(session); if (!row) throw notFoundError(); return row; };
async function taskReplay(id, user, session) {
  const task = await find(TransferOrder, id, session);
  requireWarehouseAccess(user, task.header.warehouseId);
  requirePermission(user, 'stock_transfer:receive');
  return task;
}
const document = async (Model, prefix, user, header, session, items = [], status = 'OPEN') =>
  new Model({ ...await nextDocumentFields(Model, prefix, header.warehouseId, session), workflowStatus: status, version: 1, createdBy: user._id, header, items });
const receiptLineOfItem = (item, receipt) => item.sources?.find(link => same(link.documentId, receipt._id))?.itemId;

export async function listPutaways(user, { status, page, limit, q }) {
  requirePermission(user, 'stock_transfer:read');
  requirePermission(user, 'stock_transfer:receive');
  const warehouseScope = { 'header.warehouseId': { $in: user.warehouseIds ?? [] } };
  // 20/12/2026: ALL lists every status, so a code typed into search is found whatever its status.
  const filter = {
    'header.taskKind': 'PUTAWAY', 'header.requirementId': { $ne: null },
    ...(status !== 'ALL' && { workflowStatus: status }),
    ...warehouseScope,
  };
  if (q) {
    const code = { $regex: escapeRegex(q), $options: 'i' };
    const productIds = await Product.distinct('_id', { sku: code });
    const receiptIds = await GoodsReceipt.distinct('_id', {
      ...warehouseScope, documentKind: { $in: putawayKinds },
      $or: [
        { documentNo: code },
        { items: { $elemMatch: { productId: { $in: productIds }, 'details.qualityCode': { $ne: 'DAMAGED' } } } },
      ],
    });
    // Search also matches the putaway order (LCV) and its requirement (YCNB) codes (20/12/2026).
    const requirementIds = await InternalTransferRequirement.distinct('_id', {
      ...warehouseScope, 'header.taskKind': 'PUTAWAY',
      $or: [{ 'header.sourceDocumentId': { $in: receiptIds } }, { documentNo: code }],
    });
    filter.$or = [{ 'header.requirementId': { $in: requirementIds } }, { documentNo: code }];
  }
  const [tasks, total] = await Promise.all([
    TransferOrder.find(filter).select('documentNo workflowStatus header.requirementId header.warehouseId')
      .sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    TransferOrder.countDocuments(filter),
  ]);
  const [requirements, warehouses] = await Promise.all([
    InternalTransferRequirement.find({ _id: { $in: tasks.map(t => t.header.requirementId) } }).select('documentNo header.sourceDocumentId').lean(),
    Warehouse.find({ _id: { $in: tasks.map(t => t.header.warehouseId) } }).select('name').lean(),
  ]);
  const receipts = await GoodsReceipt.find({ _id: { $in: requirements.map(r => r.header.sourceDocumentId) } })
    .select('documentNo documentKind header.warehouseId').lean();
  return { total, items: tasks.map(task => {
    const requirement = requirements.find(r => same(r._id, task.header.requirementId));
    const receipt = receipts.find(r => same(r._id, requirement?.header.sourceDocumentId) && same(r.header.warehouseId, task.header.warehouseId));
    return { id: String(task._id), documentNo: task.documentNo, status: task.workflowStatus,
      warehouse: warehouses.find(w => same(w._id, task.header.warehouseId))?.name,
      requirementNo: requirement?.documentNo, receiptNo: receipt?.documentNo, sourceKind: receipt?.documentKind };
  }) };
}

export async function getPutawayTask(user, id) {
  requirePermission(user, 'stock_transfer:read'); requirePermission(user, 'stock_transfer:receive');
  const task = await TransferOrder.findById(id).select('_id documentNo workflowStatus version header.warehouseId header.taskKind header.requirementId items._id items.qtyBase items.details.cartonQtyBase items.details.toLocationId items.sources.documentId items.sources.itemId destinationReservations').lean();
  if (!task || task.header.taskKind !== 'PUTAWAY' || !task.header.requirementId) throw notFoundError();
  requireWarehouseAccess(user, task.header.warehouseId);
  const requirement = await InternalTransferRequirement.findById(task.header.requirementId).select('_id header.sourceDocumentId header.taskKind header.warehouseId').lean();
  const receipt = requirement && await GoodsReceipt.findById(requirement.header.sourceDocumentId).select('_id documentNo documentKind workflowStatus stockTransactionId items.details.destinationBalanceId items.destinationLocationId header.warehouseId items._id items.productId items.productNameSnapshot items.lotId items.lotLabelSnapshot items.qtyBase items.baseUnitSnapshot items.qualityCode items.details.qualityCode items.details.receivingLocationId').lean();
  if (!receipt || !putawayKinds.includes(receipt.documentKind) || String(receipt.header.warehouseId) !== String(task.header.warehouseId) || String(requirement.header.warehouseId) !== String(task.header.warehouseId)) throw notFoundError();
  const locationIds = [...task.items.map(item => item.details?.toLocationId), ...receipt.items.map(receivingBin)].filter(Boolean);
  // 30/11/2026: every lot is loaded so the putaway dialog can show cartons (piecesPerCarton).
  const missingLots = receipt.items.filter(item => item.lotId).map(item => item.lotId);
  // 09/12/2026: confirmed and remaining quantities come from the task's own stock transactions.
  // 19/12/2026: remaining is capped at what is still free in staging (a sale may have taken part of it).
  const postings = await taskPostings(task._id), posted = postedItemIds(postings);
  const progress = new Map((await stagingProgress(task, receipt, postings)).map(row => [row.receiptLineId, row]));
  const [locations, warehouse, batches, products] = await Promise.all([
    locationIds.length ? WarehouseLocation.find({ _id: { $in: locationIds }, warehouseId: task.header.warehouseId }).select('_id code name').lean() : [],
    Warehouse.findById(task.header.warehouseId).select('code name').lean(),
    missingLots.length ? ProductBatch.find({ _id: { $in: missingLots } }).select('_id manufacturerLot piecesPerCarton').lean() : [],
    Product.find({ _id: { $in: receipt.items.map(row => row.productId) } }).select('lengthMm widthMm heightMm baseUnit').lean(),
  ]);
  return { id: String(task._id), documentNo: task.documentNo, status: task.workflowStatus, version: task.version, warehouseId: String(task.header.warehouseId), warehouseLabel: warehouse?.name || warehouse?.code || null, sourceKind: receipt.documentKind, requestId: null, requestStatus: receipt.workflowStatus, receiptId: String(receipt._id), receiptNo: receipt.documentNo, destinationReservations: reservationDto(task),
    lines: putawayRows(receipt).map(item => {
      const linked = task.items.filter(row => row.sources?.some(link => String(link.documentId) === String(receipt._id) && String(link.itemId) === String(item._id)));
      const placedRows = linked.filter(row => posted.has(String(row._id))), planned = linked.find(row => !posted.has(String(row._id)));
      const state = progress.get(String(item._id));
      const target = locations.find(row => String(row._id) === String(planned?.details.toLocationId));
      const source = locations.find(row => String(row._id) === String(receivingBin(item)));
      const batch = batches.find(row => String(row._id) === String(item.lotId));
      return { receiptLineId: String(item._id), productId: String(item.productId), lotId: item.lotId ? String(item.lotId) : null, receivingLocationId: receivingBin(item) ? String(receivingBin(item)) : null, productName: item.productNameSnapshot, lotLabel: item.lotLabelSnapshot || batch?.manufacturerLot || null, fromLocationLabel: source?.name || source?.code || null, qtyBase: String(item.qtyBase), baseUnit: item.baseUnitSnapshot, productDimensions: dto(products.find(row => String(row._id) === String(item.productId)) ?? {}), piecesPerCarton: batch?.piecesPerCarton != null ? String(batch.piecesPerCarton) : null, toLocationId: planned?.details.toLocationId ? String(planned.details.toLocationId) : null, toLocationLabel: target?.name || target?.code || null,
        requestedQtyBase: state.requestedQtyBase, confirmedQtyBase: state.previouslyConfirmedQtyBase, remainingQtyBase: state.remainingQtyBase, leftStagingQtyBase: state.leftStagingQtyBase,
        // 30/11/2026: every bin of a split putaway with its quantity. 09/12/2026: only bins really put away (posted).
        placements: placedRows.map(row => { const bin = locations.find(loc => String(loc._id) === String(row.details.toLocationId)); return { locationId: String(row.details.toLocationId), locationLabel: bin?.name || bin?.code || null, qtyBase: String(row.qtyBase), ...(row.details.cartonQtyBase != null && { cartonQtyBase: String(row.details.cartonQtyBase) }) }; }) };
    }) };
}

/** Storage locations of one warehouse for the putaway picker, with rack occupancy and stocktake locks. */
export async function putawayLocations(user, warehouseId) {
  requirePermission(user, 'stock_transfer:read');
  requirePermission(user, 'stock_transfer:receive');
  requireWarehouseAccess(user, warehouseId);
  const [warehouse, locations] = await Promise.all([
    Warehouse.findOne({ _id: warehouseId, isActive: true }).select('_id clearHeightMm').lean(),
    WarehouseLocation.find({ warehouseId, isActive: true }).select(optionFields.location).lean(),
  ]);
  if (!warehouse) throw notFoundError();
  const [occupiedRacks, frozen] = await Promise.all([rackContents(locations), stocktakeLocks(locations.map(row => row._id))]);
  return { locations: locations.map(row => ({ ...dto(row), clearHeightMm: String(warehouse.clearHeightMm ?? 0),
    rackOccupied: occupiedRacks.has(String(row._id)), occupiedBatchId: occupiedRacks.get(String(row._id))?.batchId,
    occupiedBatchIds: occupiedRacks.get(String(row._id))?.batchIds, occupiedProductIds: occupiedRacks.get(String(row._id))?.productIds,
    occupiedVolumeMm3: occupiedRacks.get(String(row._id))?.occupiedVolumeMm3, lockedByStocktake: frozen.has(String(row._id)), stocktakeLock: frozen.get(String(row._id)) })) };
}

/** Opens the ITR + putaway TO of a receipt that has good lines. Idempotent: an existing pair is returned. */
export async function automaticPutaway(receipt, actor, session) {
  if (!putawayRows(receipt).length) return null;
  const existing = await InternalTransferRequirement.findOne({ 'header.sourceDocumentId': receipt._id }).session(session);
  if (existing) return { requirement: existing, task: await TransferOrder.findOne({ 'header.requirementId': existing._id }).session(session) };
  const requirement = await document(InternalTransferRequirement, 'ITR', actor, { warehouseId: receipt.header.warehouseId, sourceDocumentId: receipt._id, sourceType: receipt.constructor.collection.name, taskKind: 'PUTAWAY' }, session);
  const task = await document(TransferOrder, 'TO', actor, { warehouseId: receipt.header.warehouseId, taskKind: 'PUTAWAY', requirementId: requirement._id }, session);
  // No physical target is invented: task lines are planned when the receiver selects destinations.
  requirement.sources = [sourceLink(receipt)]; task.sources = [sourceLink(requirement)];
  await requirement.save({ session }); await task.save({ session }); return { requirement, task };
}
/**
 * 30/11/2026: a good receipt line goes to one bin (no qtyBase) or is split across bins (qtyBase on every row).
 * 09/12/2026 (partial putaway): destinations name only the lines confirmed by this request. A single row
 * without qtyBase takes the line's whole remaining quantity. A line's total may be lower than what remains,
 * never higher; `remaining` (receipt line id -> Decimal) comes from the ledger, not from the client.
 */
export function putawayParts(rows, destinations, remaining = new Map(rows.map(row => [String(row._id), exact(String(row.qtyBase))]))) {
  if (!destinations.length) throw validationError('Chọn vị trí đích cho ít nhất một dòng hàng tốt');
  if (destinations.some(row => !rows.some(item => same(item._id, row.receiptLineId)))) throw validationError('Dòng cất hàng không khớp phiếu nhận');
  return rows.flatMap(row => {
    const chosen = destinations.filter(value => same(value.receiptLineId, row._id));
    if (!chosen.length) return [];
    const left = remaining.get(String(row._id)) ?? exact('0'), label = row.productNameSnapshot || 'Dòng hàng', unit = row.baseUnitSnapshot || '';
    if (!left.gt(0)) throw validationError(`${label}: không còn hàng chờ cất ở ô tập kết`);
    if (chosen.some(part => part.cartonQtyBase != null && !part.qtyBase)) throw validationError('Thiếu tổng số lượng cất');
    if (chosen.length === 1 && !chosen[0].qtyBase) return [{ row, parts: [{ locationId: chosen[0].locationId, qtyBase: left.toFixed() }] }];
    if (chosen.some(value => !value.qtyBase)) throw validationError('Nhập số lượng cho từng vị trí khi chia một dòng ra nhiều ô');
    const total = chosen.reduce((sum, value) => sum.plus(value.qtyBase), exact('0'));
    if (total.gt(left)) throw validationError(`${label}: số lượng cất ${total.toFixed()} vượt lượng còn chờ cất ${left.toFixed()} ${unit}`.trim());
    return [{ row, parts: chosen.map(value => ({ locationId: value.locationId, qtyBase: exact(value.qtyBase).toFixed(), ...(value.cartonQtyBase != null && { cartonQtyBase: value.cartonQtyBase }) })) }];
  });
}
/**
 * Builds the task lines this confirmation posts and returns them. Lines that already moved stock stay as they
 * are. Lines without a movement are only an earlier plan: this request replaces them, except that a line's
 * one-bin plan keeps its item ID when the request puts the same quantity into one bin (stable item IDs).
 */
async function planPutaway(task, requirement, receipt, destinations, session, { remaining, posted }) {
  const rows = putawayRows(receipt);
  const posting = await StockTransaction.findById(receipt.stockTransactionId).select('movements').session(session);
  const plan = putawayParts(rows, destinations, remaining);
  const planned = task.items.filter(item => !posted.has(String(item._id)));
  const current = [], fresh = [];
  for (const entry of plan) {
    const prior = planned.filter(item => same(receiptLineOfItem(item, receipt), entry.row._id));
    const { row, parts } = entry;
    if (parts.some(part => part.cartonQtyBase != null)) {
      if (receipt.documentKind !== 'CUSTOMER_RETURN' || row.cartonQtyBase == null || parts.some(part => part.cartonQtyBase == null))
        throw validationError('Quy cách cất hàng không khớp phiếu khách trả');
      const placed = task.items.filter(item => posted.has(String(item._id)) && same(receiptLineOfItem(item, receipt), row._id));
      if (placed.some(item => item.details.cartonQtyBase == null)) throw validationError('Thiếu quy cách của lượt cất trước');
      const left = remaining.get(String(row._id));
      const boxes = placed.reduce((n, item) => n.minus(String(item.details.cartonQtyBase)), exact(String(row.cartonQtyBase)));
      const now = parts.reduce((n, part) => n.plus(part.cartonQtyBase), exact(0));
      const pieces = parts.reduce((n, part) => n.plus(part.qtyBase).minus(part.cartonQtyBase), exact(0));
      if (parts.some(part => exact(part.cartonQtyBase).gt(part.qtyBase)) || now.gt(boxes) || pieces.gt(left.minus(boxes)))
        throw validationError('Số hộp hoặc hàng lẻ vượt lượng còn chờ cất');
    }
    if (entry.parts.length === 1 && entry.parts[0].cartonQtyBase == null && prior.length === 1 && exact(String(prior[0].qtyBase)).eq(entry.parts[0].qtyBase)) {
      const target = await locationAt(entry.parts[0].locationId, task.header.warehouseId, ['STORAGE'], session);
      if (same(prior[0].details.fromLocationId, target._id)) throw validationError('Vị trí nguồn hoặc đích không hợp lệ');
      prior[0].details.toLocationId = target._id;
      const mirror = requirement.items.find(row => row.lineNo === prior[0].lineNo);
      if (mirror) mirror.details.toLocationId = target._id;
      current.push(prior[0]);
    } else fresh.push(entry);
  }
  for (const item of planned) {
    if (current.includes(item)) continue;
    requirement.items.find(row => row.lineNo === item.lineNo)?.deleteOne();
    item.deleteOne();
  }
  let lineNo = Math.max(0, ...task.items.map(row => row.lineNo), ...requirement.items.map(row => row.lineNo));
  for (const { row, parts } of fresh) {
    // 09/12/2026 (user decision): putaway takes good stock only from the staging (tập kết) area.
    const balanceId = posting?.movements.find(move => same(move.sourceLineId, row._id))?.toBalanceId ?? row.details?.destinationBalanceId;
    if (!balanceId) throw validationError('Thiếu giao dịch nhập của dòng hàng');
    const ctx = await sourceContext(balanceId, session);
    if (ctx.balance.qualityStatus !== 'GOOD' || ctx.balance.ownerType !== 'STORE' || !same(ctx.batch._id, row.lotId) || !same(ctx.product._id, row.productId) || !INBOUND_LOCATION_TYPES.includes(ctx.location?.locationType)) throw validationError('Tồn cất hàng không khớp phiếu nhận hàng tốt');
    for (const part of parts) {
      const target = await locationAt(part.locationId, task.header.warehouseId, ['STORAGE'], session);
      if (!ctx.location || !same(ctx.location.warehouseId, task.header.warehouseId) || same(ctx.location._id, target._id)) throw validationError('Vị trí nguồn hoặc đích không hợp lệ');
      if (ctx.product.wholeBaseUnits && !exact(part.qtyBase).isInteger()) throw validationError(`${row.productNameSnapshot || 'Dòng hàng'}: số lượng phải là số nguyên ${row.baseUnitSnapshot || ''}`.trim());
      lineNo += 1;
      if (part.cartonQtyBase != null && exact(part.cartonQtyBase).gt(0)) {
        const size = row.packagingSnapshot?.baseUnitsPerPackage ?? ctx.batch.piecesPerCarton;
        if (!size || !exact(part.cartonQtyBase).mod(String(size)).isZero()) throw validationError('Số hộp cất phải là số nguyên');
      }
      const fields = { lineNo, lineKind: 'WAREHOUSE_TASK', sources: [sourceLink(receipt, row, part.qtyBase)], details: { ...(part.cartonQtyBase != null && { cartonQtyBase: part.cartonQtyBase }), sourceBalanceId: ctx.balance._id, sourceBalanceVersion: ctx.balance.version, fromLocationId: ctx.location._id, toLocationId: target._id, qualityCode: ctx.balance.qualityStatus } };
      requirement.items.push(copyItem(row, part.qtyBase, fields)); task.items.push(copyItem(row, part.qtyBase, fields));
      current.push(task.items[task.items.length - 1]);
    }
  }
  return current;
}

/** UC-72. Manual creation is limited to PURCHASE and OTHER. Customer returns reuse the task created at posting. */
export function createRequirement(user, id, input) {
  return command(user, 'CREATE_TRANSFER_REQUIREMENT', 'stock_transfer:receive', id, input, taskReplay, async (session, actor) => {
    const source = await find(GoodsReceipt, id, session);
    if (!['PURCHASE', 'OTHER'].includes(source.documentKind)) throw notFoundError();
    const warehouseId = source.header.warehouseId; requireWarehouseAccess(actor, warehouseId);
    if (source.workflowStatus !== 'POSTED' || !source.stockTransactionId ||
      await StockTransaction.exists({ reversedTransactionId: source.stockTransactionId }).session(session)) throw validationError('Phiếu nhập chưa đủ điều kiện lập phiếu cất');
    const existing = await InternalTransferRequirement.findOne({ 'header.sourceDocumentId': source._id }).session(session);
    if (existing) {
      const task = await TransferOrder.findOne({ 'header.requirementId': existing._id }).session(session);
      if (!task) throw validationError('Yêu cầu nội bộ thiếu TO');
      return { document: task, versionBefore: task.version };
    }
    checkVersion(source, input.expectedVersion);
    await saveVersion(source, source.version, session);
    const created = await automaticPutaway(source, actor, session);
    if (!created) throw validationError('Phiếu nhận toàn hàng lỗi không cần lệnh xếp hàng');
    return { document: created.task, resultRefs: [{ documentType: 'internal_transfer_requirements', documentId: created.requirement._id, revision: created.requirement.version }] };
  });
}

/**
 * Confirms one putaway of a PUTAWAY task. 09/12/2026: a task may be confirmed several times (OPEN -> PARTIAL -> CONFIRMED).
 * Each request posts only its own lines; what remains is read from the task's stock transactions. The response adds `putaway`
 * quantities (same numbers on an idempotent replay).
 */
export async function confirmTask(user, id, input) {
  const result = await confirmTaskCommand(user, id, input);
  // Read after commit: a failure here must not turn a committed confirmation into an error response.
  const putaway = await putawayConfirmationSummary(result).catch(() => undefined);
  return putaway ? { ...result, putaway } : result;
}
function confirmTaskCommand(user, id, input) {
  return command(user, 'CONFIRM_TRANSFER_TASK', 'stock_transfer:receive', id, input, taskReplay, async (session, actor) => {
    const task = await taskReplay(id, actor, session); checkVersion(task, input.expectedVersion);
    const confirmable = task.workflowStatus === 'OPEN' || (task.header.taskKind === 'PUTAWAY' && task.workflowStatus === 'PARTIAL');
    if (!confirmable || !task.header.requirementId || task.header.taskKind !== 'PUTAWAY') throw validationError('Lệnh không còn mở hoặc không phải lệnh cất hàng');
    const { requirement, receipt: source } = await putawaySourceForWrite(task, actor, session);
    if (!putawayKinds.includes(source.documentKind)) throw notFoundError();
    if (source.workflowStatus !== 'POSTED' || requirement.workflowStatus !== 'OPEN') throw validationError('Nguồn không còn hiệu lực');
    // 09/12/2026: lines this request moves; what remains is read from the ledger.
    const postings = await taskPostings(task._id, session), posted = postedItemIds(postings);
    // 19/12/2026: capped at what is still free in staging, since sales goods issues may take staging stock.
    const remaining = new Map((await stagingProgress(task, source, postings, session)).map(row => [row.receiptLineId, exact(row.remainingQtyBase)]));
    if (!input.destinations?.length) throw validationError('Chọn vị trí đích cho ít nhất một dòng hàng tốt');
    const moving = await planPutaway(task, requirement, source, input.destinations, session, { remaining, posted });
    const locations = moving.flatMap(item => [item.details.fromLocationId, item.details.toLocationId]); await guardLocations(locations, session);
    const posting = beginStock(task, actor, source.documentKind === 'CUSTOMER_RETURN' ? 'CUSTOMER_RETURN_PUTAWAY' : 'PURCHASE_PUTAWAY', input);
    const warehouse = await Warehouse.findById(task.header.warehouseId).select('clearHeightMm').session(session).lean();
    for (const item of moving) {
      const ctx = await sourceContext(item.details.sourceBalanceId, session), origin = source.items.id(item.sources.find(link => same(link.documentId, source._id))?.itemId);
      if (!origin || !same(ctx.batch._id, item.lotId) || ctx.balance.qualityStatus !== item.details.qualityCode || !ctx.product.isActive) throw validationError('Nguồn không khớp lệnh');
      const target = await locationAt(item.details.toLocationId, task.header.warehouseId, ['STORAGE'], session);
      assertStorageDimensions(ctx.product, target, warehouse);
      const destination = await balanceAt({ type: 'LOCATION', locationId: item.details.toLocationId }, ctx.balance, ctx.balance.qualityStatus, session);
      await moveStock(ctx.balance._id, destination._id, item.qtyBase, item._id, posting, actor, session, {
        excludeTaskId: id, allowOpening: false, cartonQtyBase: item.details.cartonQtyBase,
        measuredLoad: input.destinations?.find(row => same(row.receiptLineId, origin._id) && same(row.locationId, item.details.toLocationId))?.measuredLoad,
      });
    }
    // 09/12/2026: the TO completes only when no receipt line has a quantity left; otherwise PARTIAL (the ITR stays OPEN).
    const moved = new Map();
    for (const item of moving) { const line = String(receiptLineOfItem(item, source)); moved.set(line, (moved.get(line) ?? exact('0')).plus(String(item.qtyBase))); }
    // 19/12/2026: a line also counts as done when its staging balance is empty (the rest was sold from staging).
    const complete = await putawayFinished(task, source, postings, session, moved);
    // 09/12/2026 (Phase 5E): what was put away consumes the TO's destination reservations; a finished TO releases the rest.
    consumeDestinationReservations(task, moving.map(item => ({ receiptLineId: receiptLineOfItem(item, source), locationId: item.details.toLocationId, qtyBase: item.qtyBase })), { complete });
    if (complete) requirement.workflowStatus = 'COMPLETED';
    await saveVersion(requirement, requirement.version, session);
    task.workflowStatus = complete ? 'CONFIRMED' : 'PARTIAL'; task.stockTransactionId = posting._id;
    if (complete) { task.header.confirmedBy = actor._id; task.header.confirmedAt = new Date(); }
    const saved = await saveVersion(task, input.expectedVersion, session);
    // Check the resulting balances and remaining holds together. A failure rolls back all changes.
    await verifyCapacity(locations, session, moving.map(item => item.details.toLocationId));
    await posting.save({ session });
    // 22/12/2026: another receipt of the same lot may have nothing left in the shared staging balance.
    await closeDrainedPutaways(moving.map(item => item.details.sourceBalanceId), actor, session);
    return { document: saved, versionBefore: input.expectedVersion, stockTransactionId: posting._id };
  });
}
