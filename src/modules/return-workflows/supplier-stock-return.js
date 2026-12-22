import { notifyStockLoss } from '../../shared/utils/sales-commitment-notifications.js';
import { returnSnapshot, voucherResult } from './return-activity.js';
import { UNIT } from '../../shared/utils/units.js';
import { effectiveQuantities } from '../../shared/utils/stock-ledger-read.js';
import { defaultStagingLocation, freeQuantity, freeQuantities, moveStock, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import * as s from './native.shared.js';

const { m, exact, same, sum, newId, source, ref, envelope, validationError, guardLocations,
  sourceContext, balanceAt, beginStock, verifyCapacity, takeStock, savePosted, saveVersion } = s;

export async function purchasedProducts(supplierId, productIds, session, referenceWarehouseId) {
  const receipts = await m.PurchaseReceipt.find({
    'header.supplierId': supplierId, workflowStatus: 'POSTED',
    ...(productIds && { 'items.productId': { $in: productIds } }),
  }).session(session);
  const totals = new Map();
  const quantities = await effectiveQuantities(receipts, session, { direction: 'toBalanceId' });
  for (const receipt of receipts) {
    for (const item of receipt.items) {
      if (productIds && !productIds.some(id => same(id, item.productId))) continue;
      const quantity = quantities.get(String(item._id)) ?? exact(0);
      if (!quantity.gt(0)) continue;
      const id = String(item.productId);
      const history = totals.get(id) ?? { quantity: exact(0), lots: new Set() };
      history.quantity = history.quantity.plus(quantity);
      if (item.lotId) history.lots.add(String(item.lotId));
      if (referenceWarehouseId && same(receipt.header?.warehouseId, referenceWarehouseId)) {
        const receivedAt = receipt.header.receivedAt ?? receipt.postedAt ?? receipt.occurredAt;
        const time = new Date(receivedAt).getTime();
        const key = String(receipt.documentNo ?? receipt._id) + '/' + String(item.lineNo ?? 0).padStart(10, '0');
        const last = history.latest;
        if (Number.isFinite(time) && (!last || time > last.time || (time === last.time && key > last.key))) {
          history.latest = { time, key, receipt, item };
        }
      }
      totals.set(id, history);
    }
  }
  return totals;
}

async function purchaseReferences(supplierId, products, purchased, session, includePrice = true) {
  const latest = products.map(product => purchased.get(String(product._id))?.latest).filter(Boolean);
  const orderIds = latest.map(({ receipt }) => receipt.header.purchaseOrderId).filter(Boolean);
  const orders = includePrice && orderIds.length ? await m.PurchaseOrder.find({
    _id: { $in: orderIds }, 'header.supplierId': supplierId,
  }).select('items').session(session) : [];
  const byId = new Map(orders.map(order => [String(order._id), order]));
  const lotIds = latest.filter(({ item }) => !item.packagingSnapshot?.baseUnitsPerPackage)
    .map(({ item }) => item.lotId).filter(Boolean);
  const lots = lotIds.length ? await m.ProductBatch.find({ _id: { $in: lotIds }, identificationStatus: 'VERIFIED' })
    .select('piecesPerCarton').session(session) : [];
  const sizes = new Map(lots.map(lot => [String(lot._id), lot.piecesPerCarton]));
  const result = new Map();
  for (const { receipt, item, time } of latest) {
    const order = byId.get(String(receipt.header.purchaseOrderId));
    const line = item.purchaseOrderItemId && order?.items.find(row =>
      same(row._id, item.purchaseOrderItemId) && same(row.productId, item.productId));
    const factor = line?.priceUnitsPerBase ?? (line?.priceUnit === item.baseUnitSnapshot ? 1 : undefined);
    const size = item.packagingSnapshot?.baseUnitsPerPackage ?? sizes.get(String(item.lotId));
    result.set(String(item.productId), {
      ...(size != null && exact(size).gt(0) && { baseUnitsPerPackage: exact(size).toFixed(),
        packageUnit: item.packagingSnapshot?.packageUnit ?? UNIT.CARTON }),
      purchaseReference: { documentNo: receipt.documentNo ?? String(receipt._id), receivedAt: new Date(time).toISOString(),
        unitPrice: line?.unitPurchasePrice != null && factor != null
          ? exact(line.unitPurchasePrice).mul(String(factor)).toDecimalPlaces(6).toFixed() : undefined },
    });
  }
  return result;
}

async function returnedAndCommitted(supplierId, productIds, session, excludeId) {
  const rows = await m.SupplierReturn.find({
    ...(excludeId && { _id: { $ne: excludeId } }),
    'header.supplierId': supplierId,
    'items.productId': { $in: productIds },
    workflowStatus: { $nin: ['DRAFT', 'REJECTED', 'CANCELLED', 'REFUSED'] },
  }).session(session);
  const issues = await m.SupplierReturnIssue.find({
    'header.supplierReturnId': { $in: rows.map(row => row._id) }, workflowStatus: 'POSTED',
    'items.productId': { $in: productIds },
  }).session(session);
  const result = new Map();
  function add(productId, quantity) {
    const key = String(productId);
    result.set(key, (result.get(key) ?? exact(0)).plus(quantity));
  }
  const active = rows.filter(row => row.header.stockOrder && row.workflowStatus !== 'COMPLETED');
  for (const row of active) for (const line of row.items) add(line.productId, String(line.qtyBase));
  const quantities = await effectiveQuantities(issues, session, {
    direction: 'fromBalanceId', excludeOperations: ['PACK_SR', 'UNPACK_SR'],
  });
  for (const issue of issues) for (const line of issue.items) add(line.productId, quantities.get(String(line._id)) ?? exact(0));
  return result;
}

async function availableStock(warehouseId, productIds, purchased, session) {
  const slots = await m.WarehouseLocation.find({ warehouseId, locationType: 'STORAGE', isActive: true, isPickable: true })
    .select('_id').session(session).lean();
  const blocked = await stocktakeLockedLocations(slots.map(row => row._id), session);
  const points = await m.StockHoldingPoint.find({ locationId: { $in: slots.filter(row => !blocked.has(String(row._id))).map(row => row._id) } })
    .select('_id').session(session).lean();
  const batches = await m.ProductBatch.find({ productId: { $in: productIds }, identificationStatus: 'VERIFIED' })
    .select('_id productId').session(session).lean();
  const eligible = batches.filter(row => purchased.get(String(row.productId))?.lots.has(String(row._id)));
  const productByBatch = new Map(eligible.map(row => [String(row._id), String(row.productId)]));
  const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map(row => row._id) },
    batchId: { $in: eligible.map(row => row._id) }, ownerType: 'STORE', qualityStatus: 'GOOD', quantityBase: { $gt: 0 } })
    .session(session);
  const quantities = await freeQuantities(balances, session);
  const result = new Map();
  for (const balance of balances) {
    const id = productByBatch.get(String(balance.batchId));
    result.set(id, (result.get(id) ?? exact(0)).plus(quantities.get(String(balance._id)) ?? 0));
  }
  return result;
}

async function limits(supplierId, warehouseId, products, purchased, session, excludeId) {
  const ids = products.map(row => row._id);
  const committed = await returnedAndCommitted(supplierId, ids, session, excludeId);
  const stock = await availableStock(warehouseId, ids, purchased, session);
  return new Map(products.map(row => {
    const id = String(row._id);
    const origin = exact(purchased.get(id)?.quantity ?? 0).minus(committed.get(id) ?? 0);
    const free = stock.get(id) ?? exact(0);
    return [id, origin.lt(0) ? exact(0) : origin.lt(free) ? origin : free];
  }));
}

export async function listSupplierProducts(user, query) {
  s.requirePermission(user, 'supplier_return:create');
  if (!query.supplierId || !query.warehouseId) throw validationError('Chọn kho và nhà cung cấp trước');
  s.requireWarehouseAccess(user, query.warehouseId);
  const purchased = await purchasedProducts(query.supplierId, undefined, null, query.warehouseId);
  const search = query.search && new RegExp(escapeRegex(query.search), 'i');
  const filter = { _id: { $in: [...purchased.keys()] }, isActive: true, ...(search && { $or: [{ sku: search }, { name: search }] }) };
  const products = await m.Product.find(filter).select('name sku baseUnit wholeBaseUnits imageUrls')
    .sort({ sku: 1, _id: 1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean();
  const available = await limits(query.supplierId, query.warehouseId, products, purchased, null);
  const references = await purchaseReferences(query.supplierId, products, purchased, null);
  return { items: products.map(row => ({ _id: row._id, name: row.name, code: row.sku, productCode: row.sku,
    ...references.get(String(row._id)),
    unit: row.baseUnit, baseUnitSnapshot: row.baseUnit, wholeBaseUnits: row.wholeBaseUnits,
    productImageUrl: row.imageUrls?.[0], availableQty: available.get(String(row._id)).toFixed() })),
    total: await m.Product.countDocuments(filter), page: query.page, limit: query.limit };
}

export async function stockDraftReview(doc, session) {
  const ids = doc.items.map(item => item.productId);
  const bought = await purchasedProducts(doc.header.supplierId, ids, session, doc.header.warehouseId);
  const products = ids.map(_id => ({ _id }));
  const available = await limits(doc.header.supplierId, doc.header.warehouseId, products, bought, session, doc._id);
  const references = await purchaseReferences(doc.header.supplierId, products, bought, session);
  return doc.items.map(item => ({ lineId: String(item._id), available: available.get(String(item.productId)).toFixed(),
    ...references.get(String(item.productId)) }));
}

export async function buildSupplierStockOrder(input, doc, actor, session) {
  s.requirePermission(actor, 'supplier_return:create');
  const { warehouseId, supplierId } = input;
  s.requireWarehouseAccess(actor, warehouseId);
  if (!await m.Supplier.exists({ _id: supplierId, status: 'ACTIVE' }).session(session)) throw validationError('Nhà cung cấp không hoạt động');
  const productIds = input.lines.map(line => line.productId).sort();
  if (new Set(productIds).size !== productIds.length) throw validationError('Mỗi sản phẩm chỉ nhập một dòng');
  for (const id of productIds) {
    const sourceKey = 'supplier-stock:' + supplierId + ':' + id;
    await m.ReturnSourceLock.updateOne({ sourceKey }, {
      $setOnInsert: { sourceKey, sourceKind: 'SUPPLIER_STOCK', sourceDocumentId: supplierId, sourceItemId: id },
      $inc: { version: 1 },
    }, { session, upsert: true });
  }
  const purchased = await purchasedProducts(supplierId, productIds, session, warehouseId);
  const products = await m.Product.find({ _id: { $in: productIds }, isActive: true }).session(session);
  const references = await purchaseReferences(supplierId, products, purchased, session, false);
  const available = await limits(supplierId, warehouseId, products, purchased, session, doc?._id);
  const order = doc ?? await envelope(m.SupplierReturn, actor, { warehouseId, supplierId, stockOrder: true },
    [], input.saveDraft ? 'DRAFT' : 'PENDING_APPROVAL', input.note);
  if (!same(order.header.warehouseId, warehouseId)) throw validationError('Không thể đổi kho của đơn trả hàng');
  s.applyPlannedDate(order, input.plannedDate);
  if (!input.saveDraft) order.header.wasSubmitted = true;
  order.header.supplierId = supplierId;
  order.note = input.note;
  order.items = [];
  for (const row of input.lines) {
    const product = products.find(item => same(item._id, row.productId));
    if (!product || !purchased.has(row.productId)) throw validationError('Sản phẩm chưa có phiếu nhập hiệu lực của nhà cung cấp');
    await s.assertWholeQuantity(product._id, row.qtyBase, session);
    if (exact(row.qtyBase).gt(available.get(row.productId))) throw validationError('Số lượng trả vượt hạn mức mua hoặc tồn khả dụng của ' + product.name);
    const { packageUnit, baseUnitsPerPackage } = references.get(row.productId) ?? {};
    order.items.push({ _id: newId(), lineNo: order.items.length + 1, lineKind: 'SUPPLIER_RETURN',
      ...(baseUnitsPerPackage && { packagingSnapshot: { packageUnit, baseUnitsPerPackage } }),
      productId: product._id, productNameSnapshot: product.name, enteredUnit: product.baseUnit,
      baseUnitSnapshot: product.baseUnit, baseUnitsPerUnit: '1', enteredQty: row.qtyBase, qtyBase: row.qtyBase,
      details: { phase: 'STOCK_ORDER', ownerType: 'STORE', unitReturnPrice: row.unitReturnPrice } });
  }
  if (!doc) await order.save({ session });
  return { document: order, auditChanges: [{ field: 'returnRequest', after: returnSnapshot(order) }] };
}

async function draftIssue(doc, session) {
  const issue = await m.SupplierReturnIssue.findOne({ 'header.supplierReturnId': doc._id, workflowStatus: 'DRAFT' }).session(session);
  if (!issue) throw validationError('Chưa có phiếu xuất trả đang mở');
  return issue;
}

async function cancelStockIssue(doc, issue, actor, session, input) {
  const packed = doc.workflowStatus === 'PACKED';
  const bins = [];
  for (const item of issue.items) {
    const { location, balance } = await sourceContext(item.sourceBalanceId, session);
    if (!same(location?.warehouseId, doc.header.warehouseId) || location.locationType !== 'STORAGE'
        || !same(balance.batchId, item.lotId) || balance.ownerType !== 'STORE' || balance.qualityStatus !== 'GOOD')
      throw validationError('Không thể hoàn hàng về vị trí lấy ban đầu');
    bins.push(location._id);
  }
  if (bins.length) await guardLocations(packed ? [...bins, issue.header.stagingLocationId] : bins, session);
  const posting = packed ? beginStock(issue, actor, 'UNPACK_SR', input) : null;
  for (const item of issue.items) {
    const key = reservationKey(issue, item, packed ? 'PACK' : 'PICK');
    const hold = await m.StockReservation.findOne({ creationKey: key }).session(session);
    if (!hold || !same(hold.balanceId, packed ? item.stagedBalanceId : item.sourceBalanceId)
        || !s.remainingReservation(hold).eq(String(item.qtyBase)))
      throw validationError('Lượng giữ cho phiếu đã thay đổi, vui lòng kiểm tra lại');
    hold.releasedQty = item.qtyBase;
    await saveVersion(hold, hold.version, session);
    if (packed) {
      await moveStock(item.stagedBalanceId, item.sourceBalanceId, item.qtyBase, item._id, posting, actor, session, { allowOpening: true });
    }
  }
  if (packed) {
    await verifyCapacity(bins, session, bins);
    await posting.save({ session });
  }
  issue.workflowStatus = 'CANCELLED';
  issue.cancelledAt = new Date();
  issue.cancelledBy = actor._id;
  issue.cancelReason = packed ? 'Hoàn hàng từ khu tập kết về vị trí lấy ban đầu' : 'Hủy phiếu trước khi tập kết';
  await saveVersion(issue, issue.version, session);
  doc.workflowStatus = 'READY';
  return { ...voucherResult([issue]), stockTransactionId: posting?._id };
}

export async function executeStockOrder(step, doc, actor, session, input) {
  if (!doc.header.stockOrder) throw validationError('Thao tác này dành cho đơn trả hàng tồn kho');
  if (step === 'cancel') {
    if (!['ISSUE_DRAFT', 'PICKED', 'PACKED'].includes(doc.workflowStatus))
      throw validationError('Trạng thái không cho phép hủy phiếu xuất trả');
    return cancelStockIssue(doc, await draftIssue(doc, session), actor, session, input);
  }
  const expectedState = { issue: 'READY', pick: 'ISSUE_DRAFT', pack: 'PICKED', post: 'PACKED' }[step];
  const direct = step === 'post' && doc.workflowStatus === 'ISSUE_DRAFT' && input.lines?.length;
  const pickedPost = step === 'post' && doc.workflowStatus === 'PICKED' && !input.lines;
  if (step === 'post' && input.lines && !direct) throw validationError('Trạng thái không cho phép chọn lại vị trí xuất');
  if (!direct && !pickedPost && doc.workflowStatus !== expectedState) throw validationError('Trạng thái không cho phép thao tác này');
  const warehouseId = doc.header.warehouseId;

  if (step === 'issue') {
    s.requirePermission(actor, 'goods_issue:create');
    const issue = await envelope(m.SupplierReturnIssue, actor, { warehouseId, supplierReturnId: doc._id }, [], 'DRAFT');
    issue.sources = [source(doc, null, 'SUPPLIER_RETURN')];
    await issue.save({ session });
    doc.workflowStatus = 'ISSUE_DRAFT';
    return voucherResult([issue]);
  }

  const issue = await draftIssue(doc, session);
  if (step === 'pick' || direct) {
    const purchased = await purchasedProducts(doc.header.supplierId, doc.items.map(item => item.productId), session);
    const allocations = new Set();
    const totals = new Map();
    const contexts = [];
    for (const row of input.lines) {
      const item = doc.items.id(row.lineId);
      if (!item) throw validationError('Dòng không thuộc đơn trả hàng');
      const key = row.lineId + ':' + row.balanceId;
      if (allocations.has(key)) throw validationError('Không lặp sản phẩm tại cùng lô và ô');
      allocations.add(key);
      const quantity = (totals.get(row.lineId) ?? exact(0)).plus(row.qtyBase);
      if (quantity.gt(String(item.qtyBase))) throw validationError('Lượng chọn vượt đơn đã duyệt');
      totals.set(row.lineId, quantity);
      const ctx = await sourceContext(row.balanceId, session);
      if (!same(ctx.product?._id, item.productId) || ctx.batch?.identificationStatus !== 'VERIFIED'
          || !same(ctx.location?.warehouseId, warehouseId) || ctx.location.locationType !== 'STORAGE'
          || !ctx.location.isPickable || !ctx.location.isActive || ctx.balance.ownerType !== 'STORE' || ctx.balance.qualityStatus !== 'GOOD')
        throw validationError('Chọn đúng lô hàng tốt tại ô lưu trữ của kho xuất');
      if (!purchased.get(String(item.productId))?.lots.has(String(ctx.batch._id)))
        throw validationError('Lô hàng không có phiếu nhập mua còn hiệu lực từ nhà cung cấp của đơn trả.');
      s.validateCartonQuantity(row.cartonQtyBase, row.qtyBase, ctx.batch.piecesPerCarton);
      contexts.push({ ...ctx, item, qtyBase: row.qtyBase, cartonQtyBase: row.cartonQtyBase });
    }
    await guardLocations(contexts.map(ctx => ctx.location._id), session);
    for (const { item, balance, qtyBase, cartonQtyBase } of contexts) {
      if (exact(qtyBase).gt(await freeQuantity(balance, session))) throw validationError('Tồn khả dụng tại ô đã thay đổi');
      const issueLine = await s.fromBalance(balance, qtyBase, session, {
        lineNo: issue.items.length + 1, sourceBalanceId: balance._id, cartonQtyBase, sources: [source(doc, item, 'SUPPLIER_DISPATCH', qtyBase)],
      });
      issue.items.push(issueLine);
      if (!direct) await reserve(issue, issueLine, balance._id, actor, session, 'PICK');
    }
    if (!direct) {
      doc.workflowStatus = 'PICKED';
      await saveVersion(issue, issue.version, session);
      return voucherResult([issue]);
    }
  }

  if (step === 'pack') {
    const staging = await defaultStagingLocation(warehouseId, session);
    const contexts = [];
    for (const item of issue.items) contexts.push(await sourceContext(item.sourceBalanceId, session));
    await guardLocations([staging._id, ...contexts.map(ctx => ctx.location?._id)], session);
    const posting = beginStock(issue, actor, 'PACK_SR', input);
    for (const item of issue.items) {
      const picked = await m.StockReservation.findOne({ creationKey: reservationKey(issue, item, 'PICK') }).session(session);
      if (!picked || !s.remainingReservation(picked).eq(String(item.qtyBase))) throw validationError('Lượng đã giữ để lấy hàng đã thay đổi');
      const destination = await balanceAt({ type: 'LOCATION', locationId: staging._id }, { batchId: item.lotId, ownerType: 'STORE' }, 'GOOD', session);
      picked.movedQty = item.qtyBase;
      await saveVersion(picked, picked.version, session);
      await moveStock(item.sourceBalanceId, destination._id, item.qtyBase, item._id, posting, actor, session, { allowOpening: true });
      item.stagedBalanceId = destination._id;
      await reserve(issue, item, destination._id, actor, session, 'PACK');
    }
    await verifyCapacity([staging._id], session, [staging._id]);
    await posting.save({ session });
    doc.workflowStatus = 'PACKED';
    issue.header.stagingLocationId = staging._id;
    await saveVersion(issue, issue.version, session);
    return { ...voucherResult([issue]), stockTransactionId: posting._id };
  }

  const posting = beginStock(issue, actor, 'GI_SR', input);
  for (const item of issue.items) {
    const balanceId = direct || pickedPost ? item.sourceBalanceId : item.stagedBalanceId;
    if (!direct) {
      const hold = await m.StockReservation.findOne({ creationKey: reservationKey(issue, item, pickedPost ? 'PICK' : 'PACK') }).session(session);
      if (!hold || !same(hold.balanceId, balanceId) || !s.remainingReservation(hold).eq(String(item.qtyBase)))
        throw validationError('Lượng hàng đã giữ đã thay đổi');
    }
    const { portions } = await takeStock(balanceId, item.qtyBase, item._id, posting, actor, session, {
      reservationDocumentId: issue._id, allowOpening: true, captureReversal: true,
    });
    const sealed = portions.filter(portion => portion.packagingState === 'SEALED');
    item.cartonQtyBase = sum(sealed, 'quantityBase').toFixed();
    if (sealed[0]?.packagingSnapshot) item.packagingSnapshot = sealed[0].packagingSnapshot;
  }
  const now = new Date();
  issue.header.issuedAt = now;
  issue.header.issuedBy = actor._id;
  await savePosted(issue, posting, actor, session);
  await notifyStockLoss(posting, `Trả nhà cung cấp ${issue.documentNo}`, session);
  doc.workflowStatus = 'COMPLETED';
  doc.closure = { closedBy: actor._id, closedAt: now, reason: 'Đã xuất trả nhà cung cấp' };
  return { ...voucherResult([issue]), stockTransactionId: posting._id };
}

const reservationKey = (issue, line, phase) => 'SR-' + phase + ':' + issue._id + ':' + line._id;
function reserve(issue, line, balanceId, actor, session, phase) {
  return new m.StockReservation({ demandRef: ref(issue, line), balanceId, reservedQty: line.qtyBase, version: 1,
    creationKey: reservationKey(issue, line, phase), createdBy: actor._id }).save({ session });
}
