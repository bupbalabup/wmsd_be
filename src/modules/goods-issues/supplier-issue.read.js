import * as m from '../../models/runtime.js';
import { requireWarehouseAccess, hasPermission, isOwner, canAccessWarehouse } from '../../shared/utils/access.js';
import { dto } from '../../shared/utils/persistence.js';
import { addFallbackPiecesPerCarton, enrichLineItems } from '../../shared/utils/document-items.js';
import { escapeRegex } from '../../shared/utils/domain.js';
import { redactPrices } from '../../shared/utils/redact-prices.js';
import { findUnit } from '../../shared/utils/units.js';

const supplierCollection = m.SupplierReturn.collection.name;
const supplierSource = { subjectCollection: supplierCollection };
const custodyFilter = { 'header.ownerType': 'SUPPLIER', sources: { $elemMatch: supplierSource } };
export const supplierSourceId = issue => issue.header.supplierReturnId ??
  issue.sources?.find(link => link.subjectCollection === supplierCollection)?.documentId;

async function supplierReferences(number, session) {
  const ids = await m.SupplierReturn.find({ documentNo: number }).session(session).distinct('_id');
  const sources = { $elemMatch: { ...supplierSource, documentId: { $in: ids } } };
  return {
    issue: { $or: [
      { 'header.supplierReturnId': { $in: ids } },
      { 'header.supplierReturnId': { $exists: false }, sources },
    ] },
    custody: { sources },
  };
}

export async function supplierIssueQueries(user, query, common, session, search) {
  if (!hasPermission(user, 'supplier_return:read') || query.deliveryOrderId || query.customerRequestId || query.issueRequestId) return [];
  if (query.warehouseId && !canAccessWarehouse(user, query.warehouseId)) return [];
  const scope = !isOwner(user) && !query.warehouseId ? { 'header.warehouseId': { $in: user.warehouseIds || [] } } : {};
  const source = query.sourceRequest && await supplierReferences(new RegExp(escapeRegex(query.sourceRequest), 'i'), session);
  const references = search && await supplierReferences(search.number, session);
  const criteria = kind => ({
    ...common, ...scope,
    ...(kind === 'custody' && custodyFilter),
    ...source?.[kind],
    ...(search && { $and: [{ $or: [...search.fields, references[kind]] }] }),
  });
  return [
    [m.SupplierReturnIssue, criteria('issue')],
    [m.CustodyRelease, criteria('custody')],
  ];
}

export async function presentSupplierIssue(issue, session, detail = false, page) {
  const warehouse = page ? page.warehouses.get(String(issue.header.warehouseId)) ?? null
    : await m.Warehouse.findById(issue.header.warehouseId).select('code name').session(session);
  const parent = page ? page.parents.get(String(supplierSourceId(issue))) ?? null
    : await m.SupplierReturn.findById(supplierSourceId(issue))
      .select(detail ? 'documentNo header.supplierId items' : 'documentNo').session(session);
  const supplierReturn = parent && { id: String(parent._id), documentNo: parent.documentNo };
  const { header, ...document } = redactPrices(dto(issue));
  const custody = issue.documentKind === 'CUSTODY_RELEASE';
  const result = {
    ...document, warehouse: dto(warehouse), supplierReturn,
    header: { issueKind: custody ? 'SUPPLIER_CUSTODY_RELEASE' : 'SUPPLIER_RETURN', referenceNo: parent?.documentNo,
      recipientName: custody ? header.recipientName : header.receivedByName },
  };
  if (!detail) return result;
  await enrichLineItems(document.items);
  await addFallbackPiecesPerCarton(document.items, issue.header.warehouseId, session);
  const supplier = parent?.header.supplierId && await m.Supplier.findById(parent.header.supplierId).select('name').session(session);
  const lotIds = issue.items.map(item => item.lotId).filter(Boolean);
  const lots = await m.ProductBatch.find({ _id: { $in: lotIds } }).select('manufacturerLot').session(session);
  const sourceBalanceIds = [...issue.items.map(item => item.sourceBalanceId),
    ...(parent?.items.map(item => item.details?.sourceBalanceId) ?? [])].filter(Boolean);
  const balances = await m.InventoryBalance.find({ _id: { $in: sourceBalanceIds } })
    .select('holdingPointId').session(session);
  const points = await m.StockHoldingPoint.find({ _id: { $in: balances.map(balance => balance.holdingPointId) } }).select('locationId').session(session);
  const locations = await m.WarehouseLocation.find({ _id: { $in: points.map(point => point.locationId).filter(Boolean) },
    warehouseId: issue.header.warehouseId }).select('code name').session(session);
  const sourceLocation = item => {
    const link = item.sources?.find(source => source.subjectCollection === supplierCollection && source.itemId);
    const sourceLine = link && parent?.items.id(link.itemId);
    const balance = balances.find(row => String(row._id) === String(item.sourceBalanceId ?? sourceLine?.details?.sourceBalanceId));
    const point = balance && points.find(row => String(row._id) === String(balance.holdingPointId));
    const location = point && locations.find(row => String(row._id) === String(point.locationId));
    return location?.name || location?.code;
  };
  return { ...result, supplierName: supplier?.name, items: document.items.map(item => ({
    ...item,
    baseUnitsPerPackage: item.packagingSnapshot?.baseUnitsPerPackage ?? item.fallbackPiecesPerCarton ?? undefined,
    packageUnit: item.packagingSnapshot?.packageUnit ?? item.fallbackPackageUnit ?? undefined,
    lotLabel: lots.find(lot => String(lot._id) === item.lotId)?.manufacturerLot,
    baseUnitName: findUnit(item.baseUnitSnapshot)?.name,
    sourceLocations: [sourceLocation(item)].filter(Boolean),
  })) };
}

export async function findSupplierIssue(user, id, session) {
  if (!hasPermission(user, 'supplier_return:read')) return null;
  const issue = await m.SupplierReturnIssue.findById(id).session(session) ??
    await m.CustodyRelease.findOne({ ...custodyFilter, _id: id }).session(session);
  if (!issue) return null;
  requireWarehouseAccess(user, issue.header.warehouseId);
  return presentSupplierIssue(issue, session, true);
}
