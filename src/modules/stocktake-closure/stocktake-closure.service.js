import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { dto, page, serialize } from '../../shared/utils/persistence.js';
import { isOwner, requirePermission, requireWarehouseAccess } from '../../shared/utils/access.js';
import { notFoundError } from '../../shared/utils/ApiError.js';
import { buildStocktakeListFilter } from './stocktake-list.query.js';
import { listLots } from '../lots/lot.service.js';
import { UNITS, findUnit } from '../../shared/utils/units.js';
async function scoped(user, id, session) { const document = await m.Stocktake.findById(id).session(session); if (!document)
    throw notFoundError(); requireWarehouseAccess(user, document.header.warehouseId); return document; }

// Verified lots of active products a counter may record as found stock, limited to the session's
// optional product/lot filter: the lot/product checks of the discovery guard in recordCount, so the
// picker does not offer a lot that guard would reject. With no filter every such lot is allowed.
export async function listStocktakeLots(user, id, query) {
    requirePermission(user, 'stocktake:read');
    const { header } = await scoped(user, id);
    const scopeFilter = { productId: { $nin: await m.Product.find({ isActive: false }).distinct('_id') } };
    if (header.scope?.batchIds?.length) scopeFilter._id = { $in: header.scope.batchIds };
    if (header.scope?.productIds?.length) scopeFilter.productId.$in = header.scope.productIds;
    const result = await listLots(user, { ...query, identificationStatus: 'VERIFIED' }, scopeFilter);
    const productIds = [...new Set(result.items.map(row => row.productId))];
    const [products, conversions] = await Promise.all([
        m.Product.find({ _id: { $in: productIds } }).select('wholeBaseUnits').lean(),
        m.Conversion.find({
            productId: { $in: productIds },
            $or: [{ productBatchId: null }, { productBatchId: { $in: result.items.map(row => row.id) } }],
            validFrom: { $lte: new Date() },
        }).sort({ validFrom: -1, _id: -1 }).lean(),
    ]);
    const wholeBaseByProduct = new Map(products.map(product => [String(product._id), product.wholeBaseUnits !== false]));
    return {
        ...result,
        items: result.items.map(lot => ({
            ...lot,
            wholeBaseUnits: wholeBaseByProduct.get(lot.productId),
            conversions: conversions.flatMap(row => {
                const unit = findUnit(row.uomId);
                const productBatchId = row.productBatchId ? String(row.productBatchId) : null;
                if (!unit || String(row.productId) !== lot.productId || (productBatchId && productBatchId !== lot.id)) return [];
                return [{
                    productId: lot.productId,
                    productBatchId,
                    unit: { code: unit.code, name: unit.name, areaMm2: unit.areaMm2 == null ? null : String(unit.areaMm2) },
                    basePerUnit: String(row.basePerUnit),
                }];
            }),
        })),
    };
}

// Blind count was removed on 22 Nov 2026 (user decision following lecturer feedback): every authorized reader
// receives the frozen book quantity as soon as the session is COUNTING. Slips and their lines are returned as stored.
export async function listStocktakes(user, query) {
    requirePermission(user, 'stocktake:read');
    const result = await page(m.Stocktake, buildStocktakeListFilter(user, query), query);
    const planIds = [...new Set(result.items.map(slip => slip.header?.planId).filter(Boolean))];
    if (!planIds.length) return result;

    const plans = await m.StocktakePlan.find({ _id: { $in: planIds } }).select('header.title header.warehouseId').lean();
    const byId = new Map(plans.map(plan => [String(plan._id), plan.header]));
    return {
        ...result,
        items: result.items.map(slip => {
            const plan = byId.get(slip.header?.planId);
            return plan && String(plan.warehouseId) === slip.header?.warehouseId
                ? { ...slip, planTitle: plan.title }
                : slip;
        }),
    };
}

const unitOf = (units, code) => ({ uomCode: code ?? null, uomName: (code && units.get(code)?.name) ?? null });

// Reconciliation view of one snapshot line: book quantity, every attempt, the newest result, its difference
// and the settlement or recount state, all with the base unit of measure so a client can always show "number + unit".
function reconciliationLine(snapshot, attempts, header, context) {
    const latest = attempts.at(-1) ?? null;
    const settled = header.settledLines?.find(row => String(row.snapshotId) === String(snapshot._id)) ?? null;
    const recount = header.recountLines?.find(row => String(row.snapshotId) === String(snapshot._id)) ?? null;
    // Counter's reason, only while it belongs to the newest attempt (a recount needs a new one).
    const reason = latest && header.countReasons?.find(row => String(row.snapshotId) === String(snapshot._id) && String(row.countId) === String(latest._id)) || null;
    const difference = latest ? exact(String(latest.countedQtyBase)).minus(String(snapshot.bookQtyBase)) : null;
    const batch = context.batches.get(String(snapshot.batchId)), product = batch && context.products.get(String(batch.productId));
    let status = 'NOT_COUNTED';
    if (settled) status = 'SETTLED';
    else if (recount) status = 'RECOUNT_REQUESTED';
    else if (latest) status = difference.isZero() ? 'MATCHED' : 'DIFFERENCE';
    const unit = unitOf(context.units, snapshot.baseUnitSnapshot);
    return {
        snapshotId: String(snapshot._id), origin: snapshot.origin, locationId: String(snapshot.locationId), batchId: String(snapshot.batchId),
        productId: batch ? String(batch.productId) : null, sku: product?.sku ?? null, productName: product?.name ?? null, manufacturerLot: batch?.manufacturerLot ?? null,
        qualityStatus: snapshot.qualityStatus, ownerType: snapshot.ownerType, ownerId: snapshot.ownerId ? String(snapshot.ownerId) : null,
        ...unit,
        bookQtyBase: String(snapshot.bookQtyBase),
        countedQtyBase: latest ? String(latest.countedQtyBase) : null,
        differenceBase: difference ? difference.toFixed() : null,
        latestCountId: latest ? String(latest._id) : null,
        countedByName: latest ? context.counterNames.get(String(latest.countedBy)) ?? null : null,
        attemptCount: attempts.length,
        status,
        attempts: attempts.map(row => ({
            countId: String(row._id), attemptNo: row.attemptNo, countedQtyBase: String(row.countedQtyBase), ...unit,
            quantityEntries: serialize(row.quantityEntries), countedBy: String(row.countedBy), countedAt: row.countedAt.toISOString(), recountReason: row.recountReason ?? null,
        })),
        settlement: settled && { outcome: settled.outcome, deltaQtyBase: String(settled.deltaQtyBase), ...unit, reasonCode: settled.reasonCode ?? null, reasonNote: settled.reasonNote ?? null, adjustmentId: settled.adjustmentId ? String(settled.adjustmentId) : null, settledBy: String(settled.settledBy), settledAt: settled.settledAt.toISOString() },
        countReason: reason && { reasonCode: reason.reasonCode, reasonNote: reason.reasonNote ?? null, setBy: String(reason.setBy), setAt: reason.setAt.toISOString() },
        recount: recount && { afterAttemptNo: recount.afterAttemptNo, requestedBy: String(recount.requestedBy), requestedAt: recount.requestedAt.toISOString(), note: recount.note ?? null },
    };
}

export async function getStocktake(user, id) {
    requirePermission(user, 'stocktake:read');
    const document = await scoped(user, id);
    const scope = { stocktakeId: document._id, scopeVersion: document.header.scopeVersion };
    const hideDraftCounts = isOwner(user) && document.workflowStatus === 'COUNTING';
    const [snapshots, counts, locks] = await Promise.all([
        m.StocktakeSnapshot.find(hideDraftCounts ? { ...scope, origin: { $ne: 'DISCOVERED' } } : scope),
        hideDraftCounts ? [] : m.StocktakeCount.find(scope).sort({ attemptNo: -1 }),
        m.StocktakeLocationLock.find(scope),
    ]);
    // Catalogue labels are current metadata, never a replacement for frozen quantities/units.
    const batchIds = [...new Set(snapshots.map(row => String(row.batchId)))];
    const legacyActivator = document.header.activatedBy && !document.header.activatedByName
        ? await m.User.findById(document.header.activatedBy).select('fullName username').lean()
        : null;
    const header = dto(document).header;
    if (legacyActivator)
        header.activatedByName = legacyActivator.fullName || legacyActivator.username;
    if (hideDraftCounts) {
        header.countReasons = [];
        header.selectedCounts = [];
    }
    const [warehouses, locations, batches] = await Promise.all([
        m.Warehouse.find({ _id: document.header.warehouseId }).select('_id code name').lean(),
        m.WarehouseLocation.find({ _id: { $in: document.header.scopeLocationIds }, warehouseId: document.header.warehouseId }).select('_id warehouseId code name').lean(),
        m.ProductBatch.find({ _id: { $in: batchIds } }).select('_id productId manufacturerLot').lean(),
    ]);
    const productIds = [...new Set(batches.map(row => String(row.productId)))];
    const counterIds = [...new Set(counts.map(row => String(row.countedBy)))];
    const [products, conversionRows, counters] = await Promise.all([
        // Look up names in one query, without exposing draft counts to the owner.
        m.Product.find({ _id: { $in: productIds } }).select('_id sku name baseUnit wholeBaseUnits').lean(),
        m.Conversion.find({ productId: { $in: productIds }, validFrom: { $lte: new Date() } }).select('productId productBatchId uomId basePerUnit validFrom').sort({ validFrom: -1 }).lean(),
        counterIds.length ? m.User.find({ _id: { $in: counterIds } }).select('_id fullName username').lean() : [],
    ]);
    // Current factors only (latest validFrom per product/batch/unit): counters convert what they count now.
    const seen = new Set();
    const conversions = conversionRows.filter(row => {
        const key = `${row.productId}|${row.productBatchId ?? ''}|${row.uomId}`;
        if (seen.has(key))
            return false;
        seen.add(key);
        return true;
    });
    const baseUnits = new Map(UNITS.map(unit => [unit.code, unit]));
    const attemptsBySnapshot = new Map();
    for (const count of [...counts].reverse())
        if (count.snapshotId)
            attemptsBySnapshot.set(String(count.snapshotId), [...(attemptsBySnapshot.get(String(count.snapshotId)) ?? []), count]);
    const counterNames = new Map(counters.map(row => [String(row._id), row.fullName || row.username]));
    const context = { counterNames, units: baseUnits, batches: new Map(batches.map(row => [String(row._id), row])), products: new Map(products.map(row => [String(row._id), row])) };
    return {
        ...dto(document),
        header,
        snapshots: snapshots.map(row => ({ ...dto(row), ...unitOf(baseUnits, row.baseUnitSnapshot) })),
        counts: counts.map(row => ({ ...dto(row), ...unitOf(baseUnits, row.baseUnitSnapshot) })),
        locks: locks.map(dto),
        lines: snapshots.map(row => reconciliationLine(row, attemptsBySnapshot.get(String(row._id)) ?? [], document.header, context)),
        lookups: {
            warehouses: warehouses.map(row => ({ id: String(row._id), code: row.code, name: row.name })),
            locations: locations.map(row => ({ id: String(row._id), warehouseId: String(row.warehouseId), code: row.code, name: row.name })),
            batches: batches.map(row => ({ id: String(row._id), productId: String(row.productId), manufacturerLot: row.manufacturerLot })),
            products: products.map(row => ({ id: String(row._id), sku: row.sku, name: row.name, wholeBaseUnits: row.wholeBaseUnits !== false, ...unitOf(baseUnits, row.baseUnit) })),
            units: UNITS.map(({ id, code, name }) => ({ id, code, name })),
            conversions: conversions.filter(row => findUnit(row.uomId)).map(row => {
                const unit = findUnit(row.uomId);
                return {
                    productId: String(row.productId),
                    productBatchId: row.productBatchId ? String(row.productBatchId) : null,
                    unit: { code: unit.code, name: unit.name, areaMm2: unit.areaMm2 != null ? String(unit.areaMm2) : null },
                    basePerUnit: String(row.basePerUnit),
                };
            }),
        },
    };
}
