import { shareRead } from './share-read.js';
import { databaseId } from '../../models/document-identity.js';
import mongoose from 'mongoose';
import * as s from './native.shared.js';
import { currentRole } from '../../shared/utils/userRole.js';
import { freeQuantities, stocktakeLockedLocations } from '../../shared/utils/stock.js';
import { parent } from './native.read.js';
import { phoneMatch } from '../../shared/utils/customer-phone.js';
import { cartonUnitCode } from '../../shared/utils/conversions.js';
import { listSupplierProducts, purchasedProducts } from './supplier-stock-return.js';

const { m, exact, same, serialize, requirePermission, requireWarehouseAccess, hasPermission } = s;
const oid = value => databaseId(String(value));
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const join = (Model, localField, as, foreignField = '_id') => ({ $lookup: { from: Model.collection.name, localField, foreignField, as } });
const first = path => ({ $arrayElemAt: [`$${path}`, 0] });
const flattenSources = { $setUnion: [{ $ifNull: ['$sources.documentId', []] }, { $ifNull: ['$items.sources.documentId', []] }] };
function scope(user, query, field = 'header.warehouseId') {
  if (query.warehouseId) { requireWarehouseAccess(user, query.warehouseId); return { [field]: oid(query.warehouseId) }; }
  return currentRole(user)?.code === 'OWNER' ? {} : { [field]: { $in: (user.warehouseIds || []).map(oid) } };
}
function authorize(user, query) {
  if (query.kind === 'stocktakes' && query.purpose === 'supplier-returns') {
    requirePermission(user, 'supplier_return:create');
    requirePermission(user, 'stocktake:read');
    return;
  }
  const permissions = query.kind === 'suppliers' ? ['supplier_return:read', 'external_reference:create']
    : ['documents','document-lines','evidence'].includes(query.kind) ? ['external_reference:create', 'goods_issue:read']
    : query.kind === 'stocktakes' ? ['defect:create']
    : query.kind === 'holds' ? ['supplier_return:create']
    : ['defect:read', 'customer_return:read', 'failed_delivery:read', 'failed_delivery:inspect', 'supplier_return:read', 'external_reference:create'];
  if (!permissions.some(permission => hasPermission(user, permission))) requirePermission(user, permissions[0]);
  if (query.kind === 'return-orders') requirePermission(user, 'customer_return:create');
  if (query.stockOrderPick) requirePermission(user, 'supplier_return:dispatch');
  if (query.kind === 'sources') requirePermission(user, query.purpose === 'customer-returns' ? 'customer_return:create' : query.purpose === 'failed-deliveries' ? 'failed_delivery:inspect' : query.purpose === 'supplier-returns' ? 'supplier_return:create' : 'defect:create');
}
async function page(Model, stages, query, searchFields = ['code', 'name']) {
  if (query.search) stages.push({ $match: { $or: searchFields.map(field => ({ [field]: { $regex: escape(query.search), $options: 'i' } })) } });
  const [result] = await Model.aggregate([...stages, { $sort: { code: 1, documentNo: 1, _id: 1 } }, { $facet: {
    items: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }], count: [{ $count: 'total' }],
  } }]);
  return { items: result?.items || [], total: result?.count[0]?.total || 0, page: query.page, limit: query.limit };
}
const productContext = [join(m.ProductBatch, 'lotId', 'batch'), { $set: { manufacturerLot: first('batch.manufacturerLot') } }, join(m.Product, 'productId', 'product'), { $set: { productName: first('product.name'), productCode: first('product.sku'), productImageUrl: { $arrayElemAt: [first('product.imageUrls'), 0] }, unit: first('product.baseUnit'), wholeBaseUnits: first('product.wholeBaseUnits') } }];
const sourceProjection = { _id: '$items._id', documentId: '$_id', documentNo: 1, documentKind: 1, warehouseId: '$header.warehouseId', referenceNo: '$header.referenceNo', customerRequestId: 1, customerName: { $ifNull: ['$header.customerName', '$customerName'] }, customerPhone: { $ifNull: ['$header.customerPhone', '$customerPhone'] }, supplierId: 1, lotId: '$items.lotId', productId: '$items.productId', name: '$items.productNameSnapshot', qtyBase: '$items.qtyBase', unit: '$items.baseUnitSnapshot', packageUnit: '$items.packagingSnapshot.packageUnit', version: 1, sourceKind: 1, baseUnitsPerPackage: '$items.packagingSnapshot.baseUnitsPerPackage', enteredUnit: '$items.enteredUnit', baseUnitsPerUnit: '$items.baseUnitsPerUnit', baseUnitSnapshot: '$items.baseUnitSnapshot' };
async function sourceLookup(user, query) {
  const purpose = query.purpose;
  const stages = [{ $match: { ...scope(user, query), workflowStatus: 'POSTED', ...(purpose === 'customer-returns' && { documentKind: 'GI_SALE' }), ...(query.documentId && { _id: oid(query.documentId) }) } }, { $unwind: '$items' }];
  let Model = m.SalesGoodsIssue;
  if (purpose === 'supplier-returns' || query.sourceKind === 'RECEIPT') {
    Model = m.PurchaseReceipt;
    stages.push({ $set: { sourceIds: flattenSources } }, join(m.GoodsInspection, 'sourceIds', 'inspection'),
      { $set: { arrivalIds: { $setUnion: [{ $ifNull: ['$inspection.header.arrivalId', []] }, { $reduce: { input: '$inspection', initialValue: [], in: { $setUnion: ['$$value', { $ifNull: ['$$this.sources.documentId', []] }] } } }] } } },
      join(m.GoodsArrival, 'arrivalIds', 'arrival'),
      { $set: { orderIds: { $setUnion: [{ $ifNull: ['$arrival.header.purchaseOrderId', []] }, { $reduce: { input: '$arrival', initialValue: [], in: { $setUnion: ['$$value', { $ifNull: ['$$this.sources.documentId', []] }] } } }, [{ $ifNull: ['$header.purchaseOrderId', null] }], '$sourceIds'] } } },
      join(m.PurchaseOrder, 'orderIds', 'purchaseOrder'),
      { $set: { supplierId: { $ifNull: ['$header.supplierId', first('purchaseOrder.header.supplierId')] } } });
    if (purpose === 'supplier-returns') stages.push({ $unionWith: { coll: m.CustodyReceipt.collection.name, pipeline: [
      { $match: { ...scope(user, query), workflowStatus: 'POSTED', 'header.ownerType': 'SUPPLIER', ...(query.documentId && { _id: oid(query.documentId) }) } },
      { $unwind: '$items' }, { $set: { supplierId: '$header.ownerId' } },
    ] } });
  } else if (purpose === 'defects' && query.sourceKind !== 'ISSUE') {
    Model = m.CustomerReturnReceipt;
  } else {
    stages.push(join(m.DeliveryOrder, 'items.details.outboundDeliveryLineId', 'delivery', 'items._id'),
      join(m.WarehouseIssueRequest, 'delivery.header.issueRequestId', 'request'), join(m.CustomerRequest, 'request.header.customerRequestId', 'sale'),
      join(m.CustomerRequest, 'header.customerRequestId', 'directSale'),
      { $set: { customerRequestId: { $ifNull: [first('directSale._id'), first('sale._id')] }, orderNo: { $ifNull: [first('directSale.documentNo'), first('sale.documentNo')] }, customerName: { $ifNull: ['$header.customerName', first('directSale.header.customerName'), first('sale.header.customerName')] }, customerPhone: { $ifNull: ['$header.customerPhone', first('directSale.header.customerPhone'), first('sale.header.customerPhone')] }, salesCreatedBy: { $ifNull: [first('directSale.createdBy'), first('sale.createdBy'), '$createdBy'] } } });
    if (hasPermission(user, 'customer_return:create') && !hasPermission(user, 'customer_return:inspect')) stages.push({ $match: { $or: [
      { salesCreatedBy: oid(user._id) },
      { documentKind: 'GI_SALE', 'header.issueKind': 'SALE', 'header.referenceNo': { $exists: true, $ne: '' }, 'header.customerRequestId': null, 'header.fulfillmentMode': null },
    ] } });
    const customerPhone = phoneMatch(query.customerPhone);
    if (purpose === 'customer-returns') {
      stages.push({ $set: {
        customerName: { $ifNull: [first('directSale.header.customerName'), first('sale.header.customerName'), '$customerName'] },
        customerPhone: { $ifNull: [first('directSale.header.customerPhone'), first('sale.header.customerPhone'), '$customerPhone'] },
        customerAddress: { $ifNull: [first('directSale.header.deliveryAddressSnapshot'), first('sale.header.deliveryAddressSnapshot')] },
        orderStatus: { $ifNull: [first('directSale.workflowStatus'), first('sale.workflowStatus')] },
      } });
      if (customerPhone) stages.push({ $match: { $or: [
        { customerPhone },
      ] } });
    }
    if (query.customerRequestId) stages.push({ $match: { customerRequestId: oid(query.customerRequestId) } });
    if (query.kind === 'return-orders') {
      if (customerPhone) stages.push({ $match: { orderStatus: 'COMPLETED' } });
      stages.push({ $match: { customerRequestId: { $ne: null } } },
        { $group: { _id: '$customerRequestId', documentNo: { $first: '$orderNo' }, name: { $first: '$customerName' },
          customerName: { $first: { $ifNull: ['$customerName', first('customer.name')] } },
          customerPhone: { $first: { $ifNull: ['$customerPhone', first('customer.phone')] } },
          customerAddress: { $first: { $ifNull: ['$customerAddress', first('customer.address')] } },
          warehouseIds: { $addToSet: '$header.warehouseId' },
        } });
      return page(Model, stages, query, ['documentNo', 'name']);
    }
    if (query.withoutCustomerRequest) stages.push({ $match: { customerRequestId: null, 'header.issueKind': 'SALE', 'header.referenceNo': { $exists: true, $ne: '' }, 'header.customerRequestId': null, 'header.fulfillmentMode': null } });
    if (purpose === 'customer-returns' && !query.customerRequestId) stages.push({ $unionWith: { coll: m.ExternalReference.collection.name, pipeline: [
      { $match: { ...scope(user, query, 'warehouseId'), referenceKind: 'HISTORICAL_DELIVERY', status: 'VERIFIED', 'evidenceIds.0': { $exists: true },
        ...(customerPhone && { customerPhone }), ...(query.documentId && { _id: oid(query.documentId) }) } },
      { $unwind: '$items' }, { $set: { documentNo: '$referenceNo', documentKind: 'HISTORICAL_DELIVERY', header: { warehouseId: '$warehouseId' }, 'items.qtyBase': '$items.eligibleQty', 'items.baseUnitSnapshot': '$items.baseUnitSnapshot', sourceKind: 'HISTORICAL' } },
    ] } });
  }
  if (query.supplierId) stages.push({ $match: { supplierId: oid(query.supplierId) } });
  if (query.lotId) stages.push({ $match: { 'items.lotId': oid(query.lotId) } });
  stages.push({ $project: sourceProjection }, ...productContext);
  const result = await page(Model, stages, query, ['documentNo', 'referenceNo', 'name', 'productName', 'productCode', 'manufacturerLot']);
  const models = new Map([m.SalesGoodsIssue, m.PurchaseReceipt, m.CustodyReceipt, m.CustomerReturnReceipt].map(model => [model.schema.path('documentKind').defaultValue, model]));
  async function loadQuantities(row) {
    let issueLots;
    let available = exact('0');
    if (['customer-returns', 'supplier-returns'].includes(purpose) && row.batch?.[0]?.piecesPerCarton != null) {
      row.baseUnitsPerPackage ??= String(row.batch[0].piecesPerCarton);
    }
    if (row.documentKind === 'HISTORICAL_DELIVERY') {
      const external = await m.ExternalReference.findById(row.documentId), item = external.items.id(row._id);
      const eligible = exact(item.eligibleQty);
      const claimed = (await s.claimTotal(item._id, 'CR')).plus(String(item.previouslyReturnedQty || '0'));
      const received = (await s.customerReceivedQuantity(item._id)).plus(String(item.previouslyReturnedQty || '0'));
      row.returnAllowance = { basis: 'HISTORICAL', basisQty: eligible.toFixed(), claimedQty: claimed.toFixed(), receivedQty: received.toFixed() };
      available = eligible.minus(claimed);
    } else {
      const Source = models.get(row.documentKind) || Model, doc = await Source.findById(row.documentId);
      if (purpose === 'customer-returns' && row.documentKind === 'GI_SALE') {
        const quantities = await s.issueQuantities(doc, row._id);
        available = quantities.posted;
        issueLots = quantities.lots;
      } else {
        available = purpose === 'supplier-returns'
          ? await s.supplierSourceAvailable(doc, row._id)
          : await s.effectivePosted(doc, row._id);
      }
      const standaloneSale = purpose === 'customer-returns' && row.documentKind === 'GI_SALE' && doc.header.issueKind === 'SALE' && doc.header.referenceNo && !doc.header.customerRequestId && !doc.header.fulfillmentMode;
      if (standaloneSale) {
        const [returned, failed, claimed, received] = await Promise.all([
          s.undeliveredReturnedQuantity(row._id), s.claimTotal(row._id, 'FD'),
          s.claimTotal(row._id, 'CR'), s.customerReceivedQuantity(row._id),
        ]);
        const eligible = s.standaloneSaleReturnAllowance(available, returned, failed);
        row.returnAllowance = { basis: 'ISSUE', basisQty: eligible.toFixed(), claimedQty: claimed.toFixed(), receivedQty: received.toFixed() };
        available = eligible.minus(claimed);
      } else if (purpose === 'customer-returns' || purpose === 'failed-deliveries') {
        const deliveries = await m.DeliveryOrder.find({ 'items._id': doc.items.id(row._id).details.outboundDeliveryLineId });
        const requests = await m.WarehouseIssueRequest.find({ _id: { $in: deliveries.map(d => d.header.issueRequestId) } });
        const orders = await m.CustomerRequest.find({ _id: { $in: requests.map(r => r.header.customerRequestId) } });
        const delivered = doc.header.fulfillmentMode === 'DIRECT' ? s.sum((doc.customerReceipts || []).filter(r => same(r.issueLineId, row._id)), 'quantityBase') : s.sum(orders.flatMap(order => order.deliveryConfirmations.filter(c => c.workflowStatus === 'CONFIRMED').flatMap(c => c.items)).filter(i => same(i.details.salesIssueLineId, row._id)));
        if (purpose === 'customer-returns') {
          const claimed = await s.claimTotal(row._id, 'CR');
          const eligible = delivered.lt(available) ? delivered : available;
          row.returnAllowance = { basis: doc.header.fulfillmentMode === 'DIRECT' ? 'ISSUE' : 'RECEIVED',
            basisQty: eligible.toFixed(), claimedQty: claimed.toFixed(), receivedQty: (await s.customerReceivedQuantity(row._id)).toFixed() };
          available = eligible.minus(claimed);
          const order = doc.header.customerRequestId ? await m.CustomerRequest.findById(doc.header.customerRequestId).select('currencyCode') : orders[0];
          row.salePrice = s.customerReturnPrice(doc.items.id(row._id), order);
        } else {
          available = available.minus(delivered).minus(await s.claimTotal(row._id, 'FD'));
        }
      } else if (purpose === 'supplier-returns') {
        const returns = await m.SupplierReturn.find({ 'items.details.originLineId': row._id, workflowStatus: { $nin: ['CANCELLED', 'REJECTED', 'REFUSED', 'DRAFT', 'REVISION_REQUIRED'] } });
        available = available.minus(s.sum(returns.flatMap(d => d.items.filter(i => same(i.details.originLineId, row._id)).map(i => ({ qtyBase: d.workflowStatus === 'COMPLETED' ? exact(i.details.agreedQty || '0').minus(String(i.details.shortClosedQty ?? '0')).toFixed() : i.qtyBase })))));
      }
    }
    row.availableQty = available.gt(0) ? available.toFixed() : '0';
    if (issueLots) {
      row.sourceLots = await Promise.all(issueLots.map(async lot => {
        const committed = await s.committedCustomerReturnLot(row._id, lot.lotId);
        const remaining = exact(lot.quantityBase).minus(committed);
        return { ...lot, claimedQty: committed.toFixed(), availableQty: remaining.gt(0) ? remaining.toFixed() : '0' };
      }));
      const packaging = s.commonLotPackaging(row.sourceLots);
      row.baseUnitsPerPackage = packaging.baseUnitsPerPackage;
      row.packageUnit = packaging.packageUnit;
    }
    return row;
  }
  for (const row of result.items) {
    if (purpose === 'customer-returns' && row.documentKind === 'GI_SALE') {
      // Only share quantities for a line already selected by this caller's scoped query.
      const facts = await shareRead(['issue-line', row.documentId, row._id, row.version],
        () => loadQuantities({ documentId: row.documentId, documentKind: row.documentKind, _id: row._id }));
      Object.assign(row, facts);
    } else {
      await loadQuantities(row);
    }
    row.name = row.name || row.productName;
    delete row.batch; delete row.product;
  }
  return result;
}
export async function lookup(user, query) {
  authorize(user, query);
  if (query.warehouseId) requireWarehouseAccess(user, query.warehouseId);
  if (query.kind === 'return-orders') {
    if (!query.customerRequestId && !query.customerPhone) return { items: [], total: 0, page: query.page, limit: query.limit };
    return serialize(await sourceLookup(user, { ...query, purpose: 'customer-returns', sourceKind: undefined }));
  }
  if (query.kind === 'sources') return serialize(await sourceLookup(user, query));
  if (query.kind === 'supplier-stock-products') return serialize(await listSupplierProducts(user, query));
  if (query.kind === 'document-lines') {
    if (!query.documentId) throw s.validationError('Chọn chứng từ nguồn trước');
    const doc = await parent(user, query.documentId);
    return serialize(await page(doc.constructor, [{ $match: { _id: doc._id } }, { $unwind: '$items' }, { $project: sourceProjection }, ...productContext,
      { $unset: ['batch', 'product'] }], query, ['name', 'documentNo']));
  }
  if(query.kind==='evidence'){
    if(!query.documentId)throw s.validationError('Chọn chứng từ nguồn trước');
    const doc=await parent(user,query.documentId);
    return serialize(await page(m.Attachment,[{$match:{ownerDocumentId:doc._id,status:'ATTACHED',accessCategory:'BUSINESS'}},{$project:{name:'$originalName',code:{$cond:[{$eq:['$mediaType','application/pdf']},'Tài liệu PDF','Ảnh chứng cứ']},uploadedAt:1}}],query));
  }
  let Model, stages;
  if (query.kind === 'suppliers') {
    Model = m.Supplier;
    stages = [{ $match: { status: 'ACTIVE' } }, { $project: { code: 1, name: 1 } }];
  } else if (query.kind === 'locations') {
    Model = m.WarehouseLocation;
    stages = [{ $match: { ...scope(user, query, 'warehouseId'), isActive: true, ...(query.locationKinds && { locationType: { $in: query.locationKinds.split(',') } }) } }, { $project: { code: 1, name: 1, warehouseId: 1, locationType: 1 } }];
  } else if (query.kind === 'lots') {
    Model = m.ProductBatch;
    stages = [{ $match: { identificationStatus: 'VERIFIED' } }, { $set: { lotId: '$_id' } }, ...productContext,
      { $project: { code: '$manufacturerLot', name: '$productName', productId: 1, unit: 1, productCode: 1, manufacturerLot: 1 } }];
  } else if (query.kind === 'balances') {
    Model = m.InventoryBalance;
    const history = query.stockOrderPick
      ? await purchasedProducts(query.supplierId, [query.productId], null) : null;
    stages = [{ $match: { quantityBase: { $gt: 0 }, ...(query.stockOrderPick && { ownerType: 'STORE', qualityStatus: 'GOOD' }), ...(query.lotId && { batchId: oid(query.lotId) }), ...(query.purpose === 'supplier-returns' && { $or: [{ ownerType: 'STORE' }, { ownerType: 'SUPPLIER', ...(query.supplierId && { ownerId: oid(query.supplierId) }) }] }) } },
      ...(history ? [{ $match: { batchId: { $in: Array.from(history.get(query.productId)?.lots ?? [], oid) } } }] : []),
      join(m.StockHoldingPoint, 'holdingPointId', 'point'), { $set: { locationId: first('point.locationId'), lotId: '$batchId' } }, join(m.WarehouseLocation, 'locationId', 'location'),
      { $set: { warehouseId: first('location.warehouseId'), locationCode: first('location.code'), locationActive: first('location.isActive'), locationType: first('location.locationType'), pickable: first('location.isPickable') } },
      { $match: { ...scope(user, query, 'warehouseId'), locationActive: true,
        ...(query.stockOrderPick && { locationType: 'STORAGE', pickable: true }) } },
      join(m.ProductBatch, 'batchId', 'batch'), { $set: { manufacturerLot: first('batch.manufacturerLot'), productId: first('batch.productId') } }, join(m.Product, 'productId', 'product'),
      ...(query.stockOrderPick ? [{ $match: { 'batch.identificationStatus': 'VERIFIED', 'product.isActive': true,
        ...(query.productId && { productId: oid(query.productId) }) } }] : []),
      { $project: { code: '$manufacturerLot', name: first('product.name'), unit: first('product.baseUnit'), wholeBaseUnits: first('product.wholeBaseUnits'), productCode: first('product.sku'), lotId: 1, warehouseId: 1, locationId: 1, locationCode: 1, ownerType: 1, ownerId: 1, qualityCode: '$qualityStatus', qtyBase: '$quantityBase', baseUnitsPerPackage: { $arrayElemAt: ['$packagingPortions.packagingSnapshot.baseUnitsPerPackage', 0] },
        ...(query.stockOrderPick && { productId: 1, packageUnit: { $arrayElemAt: ['$packagingPortions.packagingSnapshot.packageUnit', 0] } }),
        ...((query.purpose === 'supplier-returns' || query.stockOrderPick) && { lotCartonSize: first('batch.piecesPerCarton') }) } }];
  } else if (query.kind === 'stocktakes') {
    Model = m.Stocktake;
    if (query.purpose === 'supplier-returns') {
      if (!query.warehouseId) throw s.validationError('Chọn kho trước khi tìm chứng từ kiểm kê');
      return serialize(await page(Model, [
        { $match: { ...scope(user, query), workflowStatus: { $ne: 'CANCELLED' } } },
        { $project: { documentNo: 1, warehouseId: '$header.warehouseId', workflowStatus: 1 } },
      ], query, ['documentNo']));
    }
    let locationId;
    if(query.balanceId){const context=await s.sourceContext(query.balanceId);if(!context.location)throw s.validationError('Tồn nguồn không nằm trong kho');requireWarehouseAccess(user,context.location.warehouseId);locationId=context.location._id;}
    const closed = ['CLOSED', 'POSTED'];
    stages = [{ $match: { ...scope(user, query), workflowStatus: { $nin: closed } } },join(m.StocktakeLocationLock,'_id','locks','stocktakeId'),{$match:{locks:{$elemMatch:{status:'LOCKED',...(locationId&&{locationId})}}}}, { $project: { documentNo: 1, warehouseId: '$header.warehouseId', workflowStatus: 1 } }];
  } else if (query.kind === 'holds') {
    Model = m.DefectReport;
    stages = [{ $match: scope(user, query) }, { $unwind: '$holds' }, { $match: { 'holds.status': 'ACTIVE', 'holds.stocktakeId': { $exists: false } } }, { $unwind: '$holds.allocations' },
      ...(query.balanceId ? [{ $match: { 'holds.allocations.balanceId': oid(query.balanceId) } }] : []),
      { $project: { _id: '$holds._id', documentNo: 1, qtyBase: '$holds.allocations.quantityBase' } }];
  } else {
    Model = m.PurchaseOrder;
    const models = [m.PurchaseOrder, m.PurchaseReceipt, m.CustomerRequest, m.DefectReport, m.CustomerReturn, m.FailedDelivery, m.SupplierReturn, m.SupplierReturnIssue, m.CustodyRelease];
    stages = [{ $match: scope(user, query) }, ...models.slice(1).map(model => ({ $unionWith: { coll: model.collection.name, pipeline: [{ $match: scope(user, query) }] } })),
      { $project: { documentNo: 1, documentKind: 1, warehouseId: '$header.warehouseId', version: 1, workflowStatus: 1 } }];
  }
  if (query.stockOrderPick === 'lots') {
    stages.push({ $group: { _id: '$lotId', code: { $first: '$code' } } });
    return serialize(await page(Model, stages, query, ['code']));
  }
  const result = await page(Model, stages, query, query.kind === 'balances' ? ['code', 'name', 'productCode', 'locationCode'] : ['code', 'name', 'documentNo']);
  if (query.kind === 'balances') {
    const [frozen, quantities] = await Promise.all([
      stocktakeLockedLocations(result.items.map(row => row.locationId)),
      freeQuantities(result.items.map(row => ({ _id: row._id, quantityBase: row.qtyBase })), null),
    ]);
    for (const row of result.items) {
      if (row.lotCartonSize != null) row.baseUnitsPerPackage ??= String(row.lotCartonSize);
      if (query.stockOrderPick && !row.packageUnit && row.baseUnitsPerPackage != null)
        row.packageUnit = await cartonUnitCode({ _id: row.productId }, { _id: row.lotId }, null, null, { required: false });
      delete row.lotCartonSize;
      row.lockedByStocktake = frozen.has(String(row.locationId));
      const free = quantities.get(String(row._id));
      row.availableQty = !row.lockedByStocktake && free.gt(0) ? free.toFixed() : '0';
    }
  }
  return serialize(result);
}
