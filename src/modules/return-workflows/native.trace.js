import { shareRead } from './share-read.js';
import * as s from './native.shared.js';
import { currentRole } from '../../shared/utils/userRole.js';
const { m, same, serialize } = s;
const itemIdsFor = (lot, field = '$$item._id') => ({
  $map: { input: { $filter: { input: '$items', as: 'item', cond: { $eq: ['$$item.lotId', lot] } } }, as: 'item', in: field },
});
async function paginate(Model, stages, query) {
  const [result] = await Model.aggregate([...stages, { $sort: { occurredAt: -1, createdAt: -1, _id: -1 } }, { $facet: { items: [{ $skip: (query.page - 1) * query.limit }, { $limit: query.limit }], count: [{ $count: 'total' }] } }]);
  return { items: result?.items || [], total: result?.count[0]?.total || 0, page: query.page, limit: query.limit };
}
export async function traceRecords(user, id, query) {
  s.requirePermission(user, 'stock_movement:read');
  const role = currentRole(user)?.code;
  const warehouses = (user.warehouseIds || []).map(String).sort();
  return shareRead(['trace', role, warehouses, id, query], () => loadTrace(user, id, query));
}

async function loadTrace(user, id, query) {
  const lot = await m.ProductBatch.findById(id).select('manufacturerLot productId');
  if (!lot) throw s.notFoundError();
  const purchasingOnly = currentRole(user)?.code === 'ACCOUNTANT';
  const models = purchasingOnly ? [m.PurchaseOrder, m.GoodsArrival, m.GoodsInspection, m.PurchaseReceipt, m.SupplierReturn, m.SupplierReturnIssue, m.CustodyReceipt, m.CustodyRelease]
    : [m.PurchaseOrder, m.GoodsArrival, m.GoodsInspection, m.PurchaseReceipt, m.OtherGoodsReceipt, m.SupplierReturn, m.SupplierReturnIssue, m.CustodyReceipt, m.CustodyRelease, m.DefectReport, m.CustomerReturn, m.CustomerReturnReceipt, m.FailedDelivery, m.FailedDeliveryReceipt, m.SalesGoodsIssue, m.TransferOrder, m.StockQualityChange, m.StockScrapRecord];
  const scope = currentRole(user)?.code === 'OWNER' ? {} : { 'header.warehouseId': { $in: user.warehouseIds || [] } };
  // Union branches do not inherit Mongoose discriminator filters.
  const branch = (Model, index) => {
    const mapping = Model.schema.discriminatorMapping;
    const match = { ...scope, 'items.lotId': lot._id };
    if (mapping && !mapping.isRoot) match[mapping.key] = mapping.value;
    const projection = { modelIndex: { $literal: index }, itemIds: itemIdsFor(lot._id) };
    if (Model === m.SalesGoodsIssue) {
      projection.orderId = '$header.salesOrderId';
      projection.outboundItemIds = itemIdsFor(lot._id, '$$item.details.outboundDeliveryLineId');
    }
    return [{ $match: match }, { $project: projection }];
  };
  const rows = await models[0].aggregate([
    ...branch(models[0], 0),
    ...models.slice(1).map((model, i) => ({ $unionWith: { coll: model.collection.name, pipeline: branch(model, i + 1) } })),
  ]);
  const graph = new Map();
  for (const row of rows) {
    const model = models[row.modelIndex];
    if (!graph.has(model)) graph.set(model, []);
    graph.get(model).push(row);
  }
  // Follow only source identities here; full document histories stay out of the graph scan.
  if (!purchasingOnly) {
    const outboundIds = (graph.get(m.SalesGoodsIssue) || []).flatMap(row => row.outboundItemIds || []).filter(Boolean);
    const directOrders = (graph.get(m.SalesGoodsIssue) || []).map(row => row.orderId).filter(Boolean);
    if (outboundIds.length || directOrders.length) {
      const deliveries = outboundIds.length ? await m.DeliveryOrder.find({ 'items._id': { $in: outboundIds } }).select('_id header.issueRequestId items._id items.lotId') : [];
      const requests = deliveries.length ? await m.WarehouseIssueRequest.find({ _id: { $in: deliveries.map(row => row.header.issueRequestId) } }).select('_id header.salesOrderId items._id items.lotId') : [];
      const orders = await m.SalesOrder.find({ _id: { $in: [...directOrders, ...requests.map(row => row.header.salesOrderId)] } }).select('_id items._id items.lotId');
      for (const [Model, rows] of [[m.DeliveryOrder, deliveries], [m.WarehouseIssueRequest, requests], [m.SalesOrder, orders]]) {
        if (rows.length) graph.set(Model, rows.map(row => ({ _id: row._id, itemIds: row.items.filter(item => same(item.lotId, lot._id)).map(item => item._id) })));
      }
    }
  }
  const ids = [...graph.values()].flatMap(rows => rows.map(row => row._id));
  const itemIds = [...graph.values()].flatMap(rows => rows.flatMap(row => row.itemIds));
  let result;
  if (query.section === 'documents') {
    const entries = [...graph];
    if (!entries.length) result = { items: [], total: 0, page: query.page, limit: query.limit };
    else {
      const projection = { documentNo: 1, documentKind: 1, workflowStatus: 1, createdAt: 1, occurredAt: 1 };
      const projectionFor = model => {
        const recordType = model === m.CustomerReturn ? 'CUSTOMER_RETURN_REQUEST'
          : model === m.CustomerReturnReceipt ? 'CUSTOMER_RETURN_RECEIPT' : undefined;
        return { ...projection, ...(recordType && { recordType: { $literal: recordType } }),
          ...(model === m.TransferOrder && { taskKind: '$header.taskKind' }) };
      };
      const [Model, rows] = entries[0];
      result = await paginate(Model, [{ $match: { _id: { $in: rows.map(row => row._id) } } }, { $project: projectionFor(Model) }, ...entries.slice(1).map(([model, docs]) => ({ $unionWith: { coll: model.collection.name, pipeline: [{ $match: { _id: { $in: docs.map(row => row._id) } } }, { $project: projectionFor(model) }] } }))], query);
    }
  } else if (query.section === 'movements') {
    result = await paginate(m.StockTransaction, [{ $match: { sourceId: { $in: ids } } }, { $unwind: '$movements' }, { $match: { 'movements.sourceLineId': { $in: itemIds } } },
      { $project: { _id: { $concat: [{ $toString: '$_id' }, ':', { $toString: '$movements.lineNo' }] }, occurredAt: 1, quantityBase: '$movements.quantityBase', fromBefore: '$movements.fromBefore', fromAfter: '$movements.fromAfter', toBefore: '$movements.toBefore', toAfter: '$movements.toAfter', fromBalanceId: '$movements.fromBalanceId', toBalanceId: '$movements.toBalanceId' } }], query);
    result.items = result.items.map(row => { const { fromBalanceId, toBalanceId, ...rest } = row; return rest; });
  } else if (query.section === 'reservations') {
    result = await paginate(m.StockReservation, [{ $match: { 'demandRef.documentId': { $in: ids }, 'demandRef.itemId': { $in: itemIds } } }, { $project: { reservedQty: 1, consumedQty: 1, releasedQty: 1, movedQty: 1, createdAt: 1 } }], query);
  } else if (query.section === 'evidence') {
    result = await paginate(m.Attachment, [{ $match: { ownerDocumentId: { $in: ids }, status: 'ATTACHED', accessCategory: 'BUSINESS' } }, { $project: { originalName: 1, mediaType: 1, uploadedAt: 1, ownerDocumentId: 1, createdAt: 1 } }], query);
  } else {
    result = await paginate(m.AuditLog, [{ $match: { subjectId: { $in: ids } } }, { $project: { action: 1, occurredAt: 1, createdAt: 1, reason: 1, actorName: '$actorSnapshot.username' } }], query);
  }
  return serialize({ ...result, lot });
}
