import { resolveConversion } from '../../shared/utils/conversions.js';
import { findUnit } from '../../shared/utils/units.js';
import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { command, checkVersion, saveVersion, same, newId } from '../../shared/utils/document-command.js';
import { requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { validationError, notFoundError, versionConflict } from '../../shared/utils/ApiError.js';
import { nextDocumentFields } from '../../shared/utils/document-number.js';
import { dto } from '../../shared/utils/persistence.js';
import { remainingReservation, pendingTaskLines } from '../../shared/utils/stock.js';

// Counting and reconciliation occur while frozen. A new count invalidates the selected
// set; UC-127 close checks the latest count and exact approval content.
// Stock found but absent from the book gets a DISCOVERED snapshot (book 0) backed by a
// zero-quantity balance, so plan/review/close treat it like any other snapshot.
export async function stocktakeOptions(user) {
    requirePermission(user, 'stocktake:create');
    const warehouses = await m.Warehouse.find({ isActive: true }).select('_id code name').lean();
    const locations = await m.WarehouseLocation.find({ warehouseId: { $in: warehouses.map(w => w._id) }, isActive: true }).select('_id warehouseId code name areaCode locationType').lean();
    // Locations already frozen by another session cannot be activated again; the planner sees them up front.
    const [locked, products] = await Promise.all([
        m.StocktakeLocationLock.find({ locationId: { $in: locations.map(l => l._id) }, status: 'LOCKED' }).select('locationId').lean(),
        // Optional product filter of the scope (cycle count of selected tiles).
        m.Product.find({ isActive: true }).select('_id sku name').sort({ sku: 1 }).lean(),
    ]);
    const stockByLocation = await stocktakeLocationOptions(locations.map(l => l._id));
    return { ...stockByLocation, warehouses: warehouses.map(dto), locations: locations.map(dto), lockedLocationIds: locked.map(l => String(l.locationId)), products: products.map(p => ({ id: String(p._id), sku: p.sku, name: p.name })) };
}
// Quick picks need positive stock. Keep all balance rows for the separate blocker checks.
async function stocktakeLocationOptions(locationIds) {
    const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locationIds } }).select('_id locationId').lean();
    const pointLocation = new Map(points.map(point => [String(point._id), String(point.locationId)]));
    const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) } }).select('holdingPointId batchId quantityBase').lean();
    const batches = await m.ProductBatch.find({ _id: { $in: [...new Set(balances.map(balance => String(balance.batchId)))] } }).select('_id productId').lean();
    const batchProduct = new Map(batches.map(batch => [String(batch._id), String(batch.productId)]));
    const byLocation = {};
    for (const balance of balances) {
        const locationId = pointLocation.get(String(balance.holdingPointId)), productId = batchProduct.get(String(balance.batchId));
        if (locationId && productId && exact(balance.quantityBase).gt(0))
            (byLocation[locationId] ??= new Set()).add(productId);
    }
    const blockers = await stocktakeBlockers(balances, pointLocation);
    return {
        stockedProductIdsByLocation: Object.fromEntries(Object.entries(byLocation).map(([locationId, ids]) => [locationId, [...ids]])),
        blockersByLocation: Object.fromEntries(Object.entries(blockers).map(([locationId, rows]) => [
            locationId, rows.map(({ batchId, ...details }) => ({ productId: batchProduct.get(String(batchId)), ...details })),
        ])),
    };
}
async function stocktakeBlockers(balances, pointLocation, session) {
    if (!balances.length) return {};
    const balanceIds = balances.map(balance => balance._id);
    const byId = new Map(balances.map(balance => [String(balance._id), balance]));
    const blockers = {};
    const add = (balanceId, reason, moveId) => {
        const balance = byId.get(String(balanceId));
        if (!balance) return;
        const locationId = pointLocation.get(String(balance.holdingPointId));
        if (locationId) (blockers[String(locationId)] ??= []).push({ batchId: balance.batchId, reason, ...(moveId && { moveId: String(moveId) }) });
    };
    const reservations = (await m.StockReservation.find({ balanceId: { $in: balanceIds } }).session(session).lean())
        .filter(row => remainingReservation(row).gt(0));
    const pending = (await pendingTaskLines(balanceIds, session)).filter(line => line.remaining.gt(0));
    if (!pending.length && !reservations.length) return blockers;

    const affected = [...reservations, ...pending].map(row => byId.get(String(row.balanceId)).batchId);
    const batches = await m.ProductBatch.find({ _id: { $in: affected } }).select('productId').session(session).lean();
    const products = await m.Product.find({ _id: { $in: batches.map(b => b.productId) } }).select('sku baseUnit').session(session).lean();
    const byProduct = new Map(products.map(p => [String(p._id), p]));
    const byBatch = new Map(batches.map(b => [String(b._id), byProduct.get(String(b.productId))]));
    const quantity = (balanceId, qty) => {
        const product = byBatch.get(String(byId.get(String(balanceId)).batchId));
        return [qty.toFixed().replace('.', ','), product?.baseUnit, product?.sku].filter(Boolean).join(' ');
    };
    const destinationIds = pending.map(line => line.item.details.toLocationId).filter(Boolean);
    const destinations = destinationIds.length
        ? await m.WarehouseLocation.find({ _id: { $in: destinationIds } }).select('code').session(session).lean() : [];
    const codes = new Map(destinations.map(l => [String(l._id), l.code]));
    const taskNames = { RELOCATE: 'Lệnh chuyển vị trí', PUTAWAY: 'Lệnh cất hàng', PICK: 'Lệnh soạn hàng', UNPICK: 'Lệnh hoàn soạn', QUARANTINE: 'Lệnh cách ly' };
    const statuses = { OPEN: 'đang mở', DRAFT: 'nháp', PARTIAL: 'đã thực hiện một phần' };
    const taskKey = (balanceId, taskId) => JSON.stringify([String(balanceId), String(taskId)]);
    const reported = new Set();
    for (const { task, item, balanceId, remaining } of pending) {
        const kind = task.header?.taskKind;
        const destination = codes.get(String(item.details.toLocationId));
        const title = (taskNames[kind] ?? 'Lệnh kho') + ' ' + (task.documentNo || task._id);
        const reason = title + ' (' + statuses[task.workflowStatus] + ') còn phải chuyển ' + quantity(balanceId, remaining)
            + (destination ? ' đến ' + destination : '');
        add(balanceId, reason, kind === 'RELOCATE' ? task._id : undefined);
        reported.add(taskKey(balanceId, task._id));
    }
    const documentNames = { supplier_returns: 'Phiếu trả nhà cung cấp', supplier_return_issues: 'Phiếu xuất trả nhà cung cấp',
        customer_requests: 'Yêu cầu khách hàng', sales_goods_issues: 'Phiếu xuất bán', transfer_orders: 'Lệnh kho' };
    const supplierReturns = reservations.filter(row => row.demandRef.documentType === m.SupplierReturn.collection.name);
    const returns = supplierReturns.length ? await m.SupplierReturn.find({ _id: { $in: supplierReturns.map(row => row.demandRef.documentId) } })
        .select('documentNo').session(session).lean() : [];
    const returnCodes = new Map(returns.map(row => [String(row._id), row.documentNo]));
    for (const row of reservations) {
        const { documentType, documentId } = row.demandRef;
        // The transfer itself may be both the demand and the execution of the same hold.
        if (documentType === 'transfer_orders' && reported.has(taskKey(row.balanceId, documentId))) continue;
        const code = returnCodes.get(String(documentId)) || String(documentId);
        add(row.balanceId, (documentNames[documentType] ?? 'Chứng từ') + ' ' + code + ' đang giữ ' + quantity(row.balanceId, remainingReservation(row)));
    }
    return blockers;
}
export async function scoped(user, id, session) { const document = await m.Stocktake.findById(id).session(session); if (!document)
    throw notFoundError(); requireWarehouseAccess(user, document.header.warehouseId); return document; }
export const dedupe = ids => [...new Set(ids.map(id => String(id)))];
export async function validateScope(session, warehouseId, scope) {
    const locations = await m.WarehouseLocation.find({ _id: { $in: scope.locationIds }, warehouseId, isActive: true }).session(session);
    if (new Set(locations.map(row => String(row._id))).size !== new Set(scope.locationIds.map(String)).size)
        throw validationError('Vị trí không thuộc kho hoặc đã ngừng hoạt động');
    if (scope.batchIds?.length) {
        const batches = await m.ProductBatch.find({ _id: { $in: scope.batchIds } }).select('_id').session(session);
        if (new Set(batches.map(row => String(row._id))).size !== new Set(scope.batchIds.map(String)).size)
            throw validationError('Lô trong bộ lọc không tồn tại');
    }
    if (scope.productIds?.length) {
        const products = await m.Product.find({ _id: { $in: scope.productIds } }).select('_id').session(session);
        if (new Set(products.map(row => String(row._id))).size !== new Set(scope.productIds.map(String)).size)
            throw validationError('Sản phẩm trong bộ lọc không tồn tại');
    }
}
export const scopeRows = scope => ({
    locationIds: dedupe(scope.locationIds),
    batchIds: scope.batchIds ? dedupe(scope.batchIds) : [],
    productIds: scope.productIds ? dedupe(scope.productIds) : [],
    areaCodes: scope.areaCodes ? [...new Set(scope.areaCodes)] : [],
});
const scopeChanged = (next, current) => next.locationIds.join('|') !== current.locationIds.map(String).join('|')
    || next.batchIds.join('|') !== (current.batchIds || []).map(String).join('|')
    || next.productIds.join('|') !== (current.productIds || []).map(String).join('|');

// Shared by POST /stocktakes (ad-hoc slip) and POST /stocktake-plans/:id/generate. Both run the same
// warehouse and scope validation inside the caller's transaction; `plan` only stamps the header.
export async function createStocktakeSlip(session, actor, input, plan) {
    const warehouse = await m.Warehouse.findOne({ _id: input.warehouseId, isActive: true }).session(session);
    if (!warehouse)
        throw validationError('Kho không hoạt động hoặc không tồn tại');
    requireWarehouseAccess(actor, warehouse._id);
    await validateScope(session, warehouse._id, input.scope);
    const scope = scopeRows(input.scope);
    if (!scope.locationIds.length)
        throw validationError('Phạm vi phải có ít nhất một vị trí');
    const fields = await nextDocumentFields(m.Stocktake, 'ST', warehouse._id, session);
    return new m.Stocktake({
        ...fields,
        workflowStatus: 'PLANNED',
        version: 1,
        createdBy: actor._id,
        occurredAt: new Date(),
        ...(input.note != null && { note: input.note }),
        header: {
            warehouseId: warehouse._id,
            reason: input.reason,
            ...(input.plannedAt && { plannedAt: input.plannedAt }),
            ...(input.cutoffAt && { cutoffAt: input.cutoffAt }),
            mode: 'FROZEN',
            scopeVersion: 1,
            scope,
            scopeLocationIds: scope.locationIds,
            ...(plan && { planId: plan.planId, planPeriodNo: plan.periodNo, planPeriodDueAt: plan.dueAt }),
        },
    }).save({ session });
}

export function createStocktake(user, input) {
    return command(user, 'CREATE_STOCKTAKE', 'stocktake:create', null, input, (id, actor, session) => scoped(actor, id, session), async (session, actor) => {
        const document = await createStocktakeSlip(session, actor, input);
        return { document, reason: input.reason };
    });
}

export function updateStocktake(user, id, input) {
    return command(user, 'UPDATE_STOCKTAKE', 'stocktake:create', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        checkVersion(document, input.expectedVersion);
        if (document.workflowStatus !== 'PLANNED')
            throw validationError('Đợt đã kích hoạt hoặc hoàn tất; không thể sửa kế hoạch');
        const header = document.header;
        if (input.reason != null)
            header.reason = input.reason;
        if (input.plannedAt != null)
            header.plannedAt = input.plannedAt;
        if (input.cutoffAt != null)
            header.cutoffAt = input.cutoffAt;
        if (input.note != null)
            document.note = input.note;
        if (input.scope) {
            await validateScope(session, header.warehouseId, input.scope);
            const next = scopeRows(input.scope);
            if (scopeChanged(next, header.scope))
                header.scopeVersion += 1;
            header.scope = next;
            header.scopeLocationIds = next.locationIds;
        }
        return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion, reason: input.reason };
    });
}

export function activateStocktake(user, id, input) {
    return command(user, 'ACTIVATE_STOCKTAKE', 'stocktake:update', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        checkVersion(document, input.expectedVersion);
        if (document.workflowStatus !== 'PLANNED')
            throw validationError('Đợt không ở trạng thái kế hoạch');
        const header = document.header;
        const locations = header.scopeLocationIds;
        if (!locations.length)
            throw validationError('Chưa chọn vị trí kiểm kê');
        if (await m.StocktakeLocationLock.exists({ locationId: { $in: locations }, status: 'LOCKED' }).session(session))
            throw validationError('Có vị trí đang bị khóa bởi đợt kiểm kê khác');
        // Serialize against every physical-stock writer: bump each scoped location
        // before reading balances so frozen snapshots share the guardLocations boundary.
        const locationCodes = new Map();
        for (const locationId of locations) {
            const location = await m.WarehouseLocation.findOneAndUpdate({ _id: locationId, warehouseId: header.warehouseId, isActive: true }, { $inc: { operationVersion: 1 } }, { session });
            if (!location)
                throw validationError('Vị trí không hoạt động hoặc sai kho');
            locationCodes.set(String(locationId), location.code);
        }
        const cutoffAt = new Date();
        const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations } }).session(session);
        const pointLocation = new Map(points.map(point => [String(point._id), point.locationId]));
        const batchFilter = {};
        if (header.scope.batchIds.length)
            batchFilter.batchId = { $in: header.scope.batchIds };
        if (header.scope.productIds.length) {
            const productBatches = await m.ProductBatch.find({ productId: { $in: header.scope.productIds } }).select('_id').session(session);
            const allowed = new Set(productBatches.map(row => String(row._id)));
            const ids = header.scope.batchIds.length ? header.scope.batchIds.map(String).filter(id => allowed.has(id)) : [...allowed];
            batchFilter.batchId = { $in: ids.length ? ids : [newId()] };
        }
        const balances = await m.InventoryBalance.find({ holdingPointId: { $in: points.map(point => point._id) }, ...batchFilter }).session(session);
        const blockers = await stocktakeBlockers(balances, pointLocation, session);
        const affected = Object.entries(blockers).map(([id, rows]) =>
            'Vị trí ' + locationCodes.get(id) + ': ' + rows.map(row => row.reason).join('; '));
        if (affected.length)
            throw validationError('Chưa thể kích hoạt phiếu kiểm kho. ' + affected.join('. ') +
                '. Xử lý các vướng mắc hoặc sửa phạm vi phiếu rồi thử lại.');
        const products = new Map();
        for (const balance of balances) {
            let product = products.get(String(balance.batchId));
            if (!product) {
                const batch = await m.ProductBatch.findById(balance.batchId).session(session);
                product = batch && await m.Product.findById(batch.productId).session(session);
                if (!product)
                    throw validationError('Mốc kiểm kê thiếu sản phẩm');
                products.set(String(balance.batchId), product);
            }
            await new m.StocktakeSnapshot({
                stocktakeId: document._id,
                scopeVersion: header.scopeVersion,
                cutoffAt,
                capturedAt: new Date(),
                sourceBalanceId: balance._id,
                sourceBalanceVersion: balance.version,
                locationId: pointLocation.get(String(balance.holdingPointId)),
                batchId: balance.batchId,
                ownerType: balance.ownerType,
                ownerId: balance.ownerId ?? null,
                qualityStatus: balance.qualityStatus,
                bookQtyBase: String(balance.quantityBase),
                baseUnitSnapshot: product.baseUnit,
                origin: 'BOOK',
            }).save({ session });
        }
        // The unique partial index on {locationId} with status LOCKED arbitrates
        // concurrent activations; a loser fails and its transaction rolls back.
        for (const locationId of locations)
            await new m.StocktakeLocationLock({
                stocktakeId: document._id,
                locationId,
                scopeVersion: header.scopeVersion,
                lockedAt: new Date(),
                lockedBy: actor._id,
                status: 'LOCKED',
                version: 1,
            }).save({ session });
        header.activatedBy = actor._id;
        header.activatedByName = actor.fullName || actor.username;
        header.activatedAt = new Date();
        header.cutoffAt = cutoffAt;
        document.workflowStatus = 'COUNTING';
        return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion, reason: 'Kích hoạt phạm vi kiểm kê' };
    });
}

// Finds or creates the DISCOVERED snapshot for stock physically found in a frozen location
// without a book balance. Only COUNTING sessions reach here (checked by recordCount).
async function discoverSnapshot(session, document, actor, input) {
    const header = document.header, found = input.discovered;
    const ownerId = found.ownerType === 'STORE' ? null : found.ownerId;
    if (found.ownerType !== 'STORE' && !ownerId)
        throw validationError('Hàng của nhà cung cấp/khách hàng cần mã chủ hàng');
    if (!header.scopeLocationIds.some(row => same(row, found.locationId)))
        throw validationError('Vị trí không thuộc phạm vi đợt');
    const location = await m.WarehouseLocation.findOne({ _id: found.locationId, warehouseId: header.warehouseId, isActive: true }).session(session);
    if (!location)
        throw validationError('Vị trí không thuộc phạm vi đợt');
    const key = { stocktakeId: document._id, locationId: found.locationId, batchId: found.batchId, qualityStatus: found.qualityStatus, ownerType: found.ownerType, ownerId };
    const existing = await m.StocktakeSnapshot.findOne(key).session(session);
    if (existing && existing.origin !== 'DISCOVERED')
        throw validationError('Hàng đã có trong sổ; hãy đếm theo mốc tồn');
    if (existing && input.correctsEmptyCountId)
        throw validationError('Nhóm hàng đã có mốc; hãy đếm theo mốc tồn');
    if (existing && !input.previousCountId)
        throw validationError('Lô này đã có trong bảng đếm tại vị trí này. Hãy cập nhật tổng số lượng thực tế ở dòng đã có.');
    if (existing) return existing;
    if (input.countedQtyBase != null && !exact(input.countedQtyBase).gt(0))
        throw validationError('Hàng phát hiện ngoài sổ phải có số lượng lớn hơn 0');
    const evidenceIds = input.evidenceIds ?? [];
    if (evidenceIds.length) {
        const evidenceCount = await m.Attachment.countDocuments({ _id: { $in: evidenceIds }, status: 'ATTACHED', ownerDocumentType: 'stocktakes', ownerDocumentId: document._id, uploadedBy: actor._id }).session(session);
        if (evidenceCount !== evidenceIds.length)
            throw validationError('Bằng chứng không thuộc đợt kiểm kê hoặc không phải do bạn tải');
    }
    const scope = { stocktakeId: document._id, scopeVersion: header.scopeVersion, locationId: location._id };
    const emptyCount = await m.StocktakeCount.findOne({ ...scope, targetType: 'EMPTY_LOCATION' }).sort({ attemptNo: -1 }).session(session);
    if (input.correctsEmptyCountId && (!same(emptyCount?._id, input.correctsEmptyCountId) || !exact(emptyCount.countedQtyBase).isZero()))
        throw validationError('Chỉ sửa được lần xác nhận trống mới nhất của vị trí');
    if (emptyCount) {
        if (input.correctsEmptyCountId) {
            if (await m.StocktakeCount.exists({ ...scope, correctsEmptyCountId: emptyCount._id }).session(session)
                || await m.StocktakeSnapshot.exists({ ...scope, correctsEmptyCountId: emptyCount._id }).session(session))
                throw validationError('Lần xác nhận trống này đã được sửa');
            if (!(await m.StocktakeLocationLock.exists({ ...scope, status: 'LOCKED' }).session(session)))
                throw validationError('Vị trí không còn khóa kiểm kê của đợt');
        } else if (!(await m.StocktakeCount.exists({ ...scope, correctsEmptyCountId: emptyCount._id }).session(session))) {
            throw validationError('Vị trí đã xác nhận trống; hãy dùng thao tác sửa xác nhận trống');
        }
    } else if (input.correctsEmptyCountId) {
        throw validationError('Không có lần xác nhận trống để sửa');
    }
    const batch = await m.ProductBatch.findById(found.batchId).session(session);
    const product = batch && await m.Product.findById(batch.productId).session(session);
    if (!product || !product.isActive || batch.identificationStatus !== 'VERIFIED')
        throw validationError('Lô hoặc sản phẩm không hợp lệ để ghi nhận hàng phát hiện');
    if (header.scope.batchIds.length && !header.scope.batchIds.some(row => same(row, batch._id)))
        throw validationError('Lô nằm ngoài bộ lọc của đợt');
    if (header.scope.productIds.length && !header.scope.productIds.some(row => same(row, product._id)))
        throw validationError('Sản phẩm nằm ngoài bộ lọc của đợt');
    if (input.countedQtyBase != null && product.wholeBaseUnits && !exact(input.countedQtyBase).isInteger())
        throw validationError('Sản phẩm nguyên hộp/viên phải đếm nguyên theo đơn vị gốc');
    // Serialize with physical-stock writers like activation does, then make sure no
    // positive balance exists for this identity (it would belong in the book snapshot).
    await m.WarehouseLocation.updateOne({ _id: location._id }, { $inc: { operationVersion: 1 } }, { session });
    const pointFields = { type: 'LOCATION', locationId: location._id };
    const point = await m.StockHoldingPoint.findOne(pointFields).session(session) ?? await new m.StockHoldingPoint(pointFields).save({ session });
    const identity = { holdingPointId: point._id, batchId: batch._id, qualityStatus: found.qualityStatus, ownerType: found.ownerType, ownerId };
    let balance = await m.InventoryBalance.findOne(identity).session(session);
    if (balance && exact(balance.quantityBase).gt(0))
        throw validationError('Nhóm tồn đã có số dư; không thể ghi nhận như hàng ngoài sổ');
    balance ??= await new m.InventoryBalance({ ...identity, quantityBase: '0', version: 0, packagingPortions: [] }).save({ session });
    return await new m.StocktakeSnapshot({
        ...key,
        scopeVersion: header.scopeVersion,
        cutoffAt: header.cutoffAt,
        capturedAt: new Date(),
        sourceBalanceId: balance._id,
        sourceBalanceVersion: balance.version,
        bookQtyBase: '0',
        baseUnitSnapshot: product.baseUnit,
        origin: 'DISCOVERED',
        discoveredAt: new Date(),
        discoveredBy: actor._id,
        evidenceIds,
        ...(input.countedQtyBase == null && {
            conditionNote: input.conditionNote,
            correctsEmptyCountId: input.correctsEmptyCountId,
            correctionReason: input.correctionReason,
        }),
    }).save({ session });
}

export function registerDiscovery(user, id, input) {
    return command(user, 'REGISTER_STOCKTAKE_DISCOVERY', 'stocktake:update', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        checkVersion(document, input.expectedVersion);
        if (document.workflowStatus !== 'COUNTING')
            throw validationError('Đợt không còn ở bước đếm; không nhận thêm hàng phát hiện');
        const snapshot = await discoverSnapshot(session, document, actor, {
            ...input, correctsEmptyCountId: input.emptyCountId,
        });
        return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion,
            resultRefs: [{ documentType: 'stocktakes', documentId: document._id, itemId: snapshot._id }], reason: input.correctionReason ?? 'Thêm hàng phát hiện ngoài sổ' };
    });
}

export function recordCount(user, id, input) {
    return recordCountCommand(user, id, input, 'RECORD_STOCKTAKE_COUNT');
}

export function correctEmptyLocation(user, id, input) {
    const { emptyCountId, ...discovery } = input;
    return recordCountCommand(user, id, {
        ...discovery,
        targetType: 'STOCK',
        correctsEmptyCountId: emptyCountId,
    }, 'CORRECT_EMPTY_LOCATION');
}

// Counter's reason for a line whose newest count differs from the book (user decision 23 Nov 2026). It is tied to
// that attempt: a later count of the line needs a new reason. The Owner only approves or sends the line back.
export function setCountReason(user, id, input) {
    return command(user, 'SET_STOCKTAKE_COUNT_REASON', 'stocktake:update', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        if (document.workflowStatus !== 'COUNTING')
            throw validationError('Đợt không còn ở bước đếm; không đổi được lý do chênh lệch');
        checkVersion(document, input.expectedVersion);
        const header = document.header;
        const snapshot = await m.StocktakeSnapshot.findOne({ _id: input.snapshotId, stocktakeId: document._id, scopeVersion: header.scopeVersion }).session(session);
        if (!snapshot)
            throw validationError('Dòng không thuộc đợt hoặc phiên bản phạm vi hiện tại');
        if (header.settledLines.some(row => same(row.snapshotId, snapshot._id)))
            throw validationError('Dòng đã được duyệt xử lý chênh lệch');
        const latest = await m.StocktakeCount.findOne({ stocktakeId: document._id, scopeVersion: header.scopeVersion, snapshotId: snapshot._id }).sort({ attemptNo: -1 }).session(session);
        if (!latest || !same(latest._id, input.countId))
            throw validationError('Lần đếm không còn là kết quả mới nhất của dòng');
        if (exact(String(latest.countedQtyBase)).eq(String(snapshot.bookQtyBase)))
            throw validationError('Dòng khớp sổ không cần lý do chênh lệch');
        const row = { snapshotId: snapshot._id, countId: latest._id, reasonCode: input.reasonCode, ...(input.reasonNote && { reasonNote: input.reasonNote }), setBy: actor._id, setAt: new Date() };
        header.countReasons = [...header.countReasons.filter(item => !same(item.snapshotId, snapshot._id)), row];
        return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion, resultRefs: [{ documentType: 'stocktakes', documentId: document._id, itemId: latest._id }], reason: 'Chọn lý do chênh lệch' };
    });
}

function recordCountCommand(user, id, input, operationCode) {
    return command(user, operationCode, 'stocktake:update', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        if (document.workflowStatus !== 'COUNTING')
            throw validationError('Đợt không còn ở bước đếm; không nhận thêm kết quả');
        // A snapshot identifies one frozen line. Other lines may have advanced the slip.
        // Discoveries and changes to the scope still require the exact slip version.
        const versionBefore = document.version;
        if (!input.snapshotId || input.expectedVersion > versionBefore)
            checkVersion(document, input.expectedVersion);
        if (operationCode === 'CORRECT_EMPTY_LOCATION' && (!input.correctsEmptyCountId || !input.discovered || !input.correctionReason?.trim()))
            throw validationError('Sửa xác nhận trống cần chọn lần xác nhận, ghi hàng phát hiện và lý do');
        const header = document.header;
        let snapshot = null, locationId;
        if (input.targetType === 'STOCK') {
            snapshot = input.snapshotId
                ? await m.StocktakeSnapshot.findOne({ _id: input.snapshotId, stocktakeId: document._id, scopeVersion: header.scopeVersion }).session(session)
                : await discoverSnapshot(session, document, actor, input);
            if (!snapshot)
                throw validationError('Mốc không thuộc đợt hoặc phiên bản phạm vi hiện tại');
            locationId = snapshot.locationId;
        }
        else {
            const inScope = header.scopeLocationIds.some(row => same(row, input.locationId));
            const location = inScope && await m.WarehouseLocation.findOne({ _id: input.locationId, warehouseId: header.warehouseId, isActive: true }).session(session);
            if (!location)
                throw validationError('Vị trí không thuộc phạm vi đợt');
            locationId = input.locationId;
            if (await m.StocktakeSnapshot.exists({ stocktakeId: document._id, scopeVersion: header.scopeVersion, locationId }).session(session))
                throw validationError('Vị trí đã có mốc tồn; hãy đếm từng mốc');
        }
        const latest = await m.StocktakeCount.findOne({
            stocktakeId: document._id,
            ...(snapshot ? { snapshotId: snapshot._id } : { locationId, targetType: 'EMPTY_LOCATION' }),
        }).sort({ attemptNo: -1 }).session(session);
        const attemptNo = (latest?.attemptNo ?? 0) + 1;
        if (input.snapshotId && String(input.previousCountId ?? '') !== String(latest?._id ?? ''))
            throw versionConflict('Dòng này vừa được người khác cập nhật. Số bạn nhập chưa được lưu. Hãy kiểm tra kết quả mới nhất.', versionBefore);
        if (snapshot && header.settledLines.some(row => same(row.snapshotId, snapshot._id)))
            throw validationError('Dòng đã được duyệt xử lý chênh lệch; không thể đếm lại');
        // After "recount" only the lines the Owner sent back accept new attempts; a line first seen now (found stock) is new.
        const recount = snapshot && header.recountLines.find(row => same(row.snapshotId, snapshot._id));
        if (input.snapshotId && input.recountAfterAttemptNo !== undefined && input.recountAfterAttemptNo !== (recount?.afterAttemptNo ?? null))
            throw versionConflict('Yêu cầu đếm lại đã thay đổi. Hãy kiểm tra lại dòng này trước khi nhập.', versionBefore);
        if (snapshot && latest && header.recountLines.length && !recount)
            throw validationError('Đợt đang đếm lại: chỉ nhận kết quả cho các dòng được yêu cầu đếm lại');
        if (attemptNo > 1) {
            if (!input.previousCountId || !input.recountReason)
                throw validationError('Đếm lại cần chọn lần đếm trước và ghi lý do');
            if (!same(latest._id, input.previousCountId))
                throw validationError('Lần đếm trước không còn là kết quả mới nhất');
        }
        const countedQtyBase = input.targetType === 'EMPTY_LOCATION' ? '0' : input.countedQtyBase;
        if (snapshot) {
            const batch = await m.ProductBatch.findById(snapshot.batchId).session(session);
            const product = batch && await m.Product.findById(batch.productId).session(session);
            if (!product || product.baseUnit !== snapshot.baseUnitSnapshot)
                throw validationError('Không xác định được sản phẩm hoặc đơn vị gốc của mốc kiểm kê');
            const factors = new Map();
            for (const row of input.quantityEntries ?? []) {
                const unit = findUnit(row.enteredUnit);
                if (!unit || (product.wholeBaseUnits && unit.areaMm2 && unit.code !== product.baseUnit))
                    throw validationError('Đơn vị đếm không hợp lệ');
                if (!factors.has(unit.code))
                    factors.set(unit.code, await resolveConversion(product, batch, unit.code, session));
                const factor = factors.get(unit.code);
                if (!factor.eq(row.baseUnitsPerUnit) || !factor.mul(row.enteredQty).eq(row.quantityBase))
                    throw validationError('Quy đổi kiểm kê không khớp với lô. Hãy tải lại đơn vị đếm.');
            }
            if (product.wholeBaseUnits && !exact(countedQtyBase).isInteger())
                throw validationError('Sản phẩm nguyên hộp/viên phải đếm nguyên theo đơn vị gốc');
        }
        if (!snapshot && input.quantityEntries?.length) throw validationError('Vị trí trống không có dòng đếm');
        const quantityEntries = input.quantityEntries ?? (snapshot && exact(countedQtyBase).gt(0)
            ? [{ enteredQty: countedQtyBase, enteredUnit: snapshot.baseUnitSnapshot, baseUnitsPerUnit: '1', quantityBase: countedQtyBase }]
            : []);
        const sum = quantityEntries.reduce((total, row) => total.plus(row.quantityBase), exact('0'));
        if (!sum.eq(countedQtyBase))
            throw validationError('Các lượng nhập phải cộng đúng kết quả đếm');
        const discovery = attemptNo === 1 ? snapshot : null;
        const correctsEmptyCountId = input.correctsEmptyCountId ?? discovery?.correctsEmptyCountId;
        const correctionReason = input.correctionReason ?? discovery?.correctionReason;
        const conditionNote = input.conditionNote ?? discovery?.conditionNote;
        // Write the slip before inserting the unique attempt. Concurrent transactions
        // retry against fresh state, including the line check and submission status.
        header.selectedCounts = [];
        header.lastReconciledAt = null;
        const updated = await saveVersion(document, versionBefore, session);
        const count = await new m.StocktakeCount({
            stocktakeId: document._id,
            scopeVersion: header.scopeVersion,
            locationId,
            targetType: input.targetType,
            snapshotId: snapshot?._id ?? null,
            attemptNo,
            ...(attemptNo > 1 && { previousCountId: input.previousCountId }),
            ...(input.recountReason && { recountReason: input.recountReason }),
            quantityEntries,
            countedQtyBase,
            ...(snapshot && { baseUnitSnapshot: snapshot.baseUnitSnapshot }),
            ...(correctsEmptyCountId && { correctsEmptyCountId, correctionReason: correctionReason.trim() }),
            ...(conditionNote != null && { conditionNote }),
            evidenceIds: input.evidenceIds ?? discovery?.evidenceIds ?? [],
            countedBy: actor._id,
            countedAt: new Date(),
            recordedAt: new Date(),
        }).save({ session });
        return { document: updated, versionBefore, resultRefs: [{ documentType: 'stocktakes', documentId: document._id, itemId: count._id, revision: attemptNo }], reason: input.correctionReason ?? (attemptNo > 1 ? input.recountReason : 'Ghi kết quả đếm') };
    });
}

export function reconcileStocktake(user, id, input) {
    return command(user, 'RECONCILE_STOCKTAKE', 'stocktake:reconcile', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor) => {
        const document = await scoped(actor, id, session);
        checkVersion(document, input.expectedVersion);
        if (document.workflowStatus !== 'COUNTING')
            throw validationError('Đợt không ở bước đếm/đối chiếu');
        const header = document.header;
        const scope = { stocktakeId: document._id, scopeVersion: header.scopeVersion };
        const snapshots = await m.StocktakeSnapshot.find(scope).session(session);
        const counts = await m.StocktakeCount.find(scope).sort({ attemptNo: 1 }).session(session);
        const latest = new Map();
        for (const count of counts) {
            const key = count.snapshotId ? String(count.snapshotId) : `EMPTY:${count.locationId}`;
            const current = latest.get(key);
            if (!current || count.attemptNo > current.attemptNo)
                latest.set(key, count);
        }
        for (const snapshot of snapshots)
            if (!latest.has(String(snapshot._id)))
                throw validationError('Còn mốc chưa có kết quả đếm');
        for (const locationId of header.scopeLocationIds)
            if (!snapshots.some(snapshot => same(snapshot.locationId, locationId))
                && !counts.some(count => same(count.locationId, locationId) && count.targetType === 'EMPTY_LOCATION' && exact(count.countedQtyBase).isZero()))
                throw validationError('Vị trí trống trong phạm vi chưa được xác nhận đã kiểm');
        // Every line sent back by "recount" needs a newer attempt before the session can be reconciled again.
        for (const row of header.recountLines) {
            const newest = latest.get(String(row.snapshotId));
            if (!newest || newest.attemptNo <= row.afterAttemptNo)
                throw validationError('Còn dòng được yêu cầu đếm lại chưa có kết quả mới');
        }
        // Preserve the request size for the notification worker before clearing the pending lines.
        const recountCount = header.recountLines.length;
        header.recountLines = [];
        const selectedCounts = snapshots.map(snapshot => ({ snapshotId: snapshot._id, countId: latest.get(String(snapshot._id))._id }));
        // Differences are derived by readers from snapshots, selected counts and book quantities.
        header.selectedCounts = selectedCounts;
        header.lastReconciledBy = actor._id;
        header.lastReconciledAt = new Date();
        document.workflowStatus = 'RECONCILING';
        return {
            document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion,
            notificationContext: { recountCount, counterName: actor.fullName || actor.username },
            reason: 'Đối chiếu kiểm kê',
        };
    });
}

// Owner cancellation (decision 17/11/2026): allowed only before differences are approved.
// Locks are released, snapshots/counts stay as history and no stock is posted.
const CANCELLABLE = ['PLANNED', 'COUNTING', 'RECONCILING'];
export function cancelStocktake(user, id, input) {
    return command(user, 'CANCEL_STOCKTAKE', 'stocktake:create', id, input, (sid, actor, session) => scoped(actor, sid, session), async (session, actor, operationId) => {
        const document = await scoped(actor, id, session);
        checkVersion(document, input.expectedVersion);
        if (!CANCELLABLE.includes(document.workflowStatus))
            throw validationError('Chỉ hủy được đợt đang lập, đang đếm hoặc đang đối chiếu');
        // Adjustments already posted for approved lines cannot be undone by cancelling the session.
        if (document.header.settledLines?.length)
            throw validationError('Đợt đã duyệt xử lý chênh lệch một phần; hãy duyệt hoặc đếm lại các dòng còn lại thay vì hủy');
        const now = new Date();
        const locks = await m.StocktakeLocationLock.find({ stocktakeId: document._id, status: 'LOCKED' }).session(session);
        if (locks.length) {
            // Serialize with any stock command that still sees the lock.
            await m.WarehouseLocation.updateMany({ _id: { $in: locks.map(lock => lock.locationId) } }, { $inc: { operationVersion: 1 } }, { session });
        }
        for (const lock of locks) {
            lock.status = 'RELEASED';
            lock.releasedBy = actor._id;
            lock.releasedAt = now;
            lock.closureReferenceId = operationId;
            await saveVersion(lock, lock.version, session);
        }
        document.workflowStatus = 'CANCELLED';
        document.cancelledBy = actor._id;
        document.cancelledAt = now;
        document.cancelReason = input.reason;
        return { document: await saveVersion(document, input.expectedVersion, session), versionBefore: input.expectedVersion, reason: input.reason };
    });
}
