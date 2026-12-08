import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';

async function resolveDocumentNumbers(rows, session) {
  const sources = new Map();
  for (const row of rows) {
    if (!sources.has(row.sourceType)) sources.set(row.sourceType, new Map());
    sources.get(row.sourceType).set(String(row.sourceId), row.sourceId);
  }
  for (const [type, ids] of sources) {
    const model = m.models.get(type);
    if (!model?.schema.path('documentNo')) continue;
    const docs = await model.find({ _id: { $in: [...ids.values()] } }).select('documentNo').session(session).lean();
    for (const doc of docs) ids.set(String(doc._id), doc.documentNo);
  }
  return rows.map(({ sourceType, sourceId, ...row }) => ({
    ...row, documentNo: String(sources.get(sourceType).get(String(sourceId))),
    incomingQtyBase: row.incomingQtyBase.toFixed(), outgoingQtyBase: row.outgoingQtyBase.toFixed(),
  })).sort((a,b) => b.occurredAt - a.occurredAt || a.id.localeCompare(b.id));
}

export async function periodStockBalance(warehouses, query, session) {
  const start = new Date(query.from), end = new Date(query.to);
  const warehouseIds = warehouses.map(w => w._id);
  const warehouseNames = new Map(warehouses.map(w => [String(w._id), w.name]));
  const details = new Map();
  const locations = await m.WarehouseLocation.find({ warehouseId: { $in: warehouseIds } })
    .select('warehouseId').session(session).lean();
  const locationWarehouse = new Map(locations.map(l => [String(l._id), String(l.warehouseId)]));
  const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } })
    .select('locationId').session(session).lean();
  const pointWarehouse = new Map(points.map(p => [String(p._id), locationWarehouse.get(String(p.locationId))]));
  const productBatchIds = query.productId ? await m.ProductBatch.distinct('_id', { productId: query.productId }).session(session) : null;
  const balances = await m.InventoryBalance.find({ ...(productBatchIds && { batchId: { $in: productBatchIds } }), holdingPointId: { $in: points.map(p => p._id) } })
    .select('holdingPointId batchId quantityBase').session(session).lean();
  const batches = await m.ProductBatch.find({ _id: { $in: balances.map(b => b.batchId) } }).select('productId').session(session).lean();
  const batchProduct = new Map(batches.map(b => [String(b._id), String(b.productId)]));
  const products = await m.Product.find({ _id: { $in: [...new Set(batchProduct.values())] } })
    .select('sku name baseUnit').sort({ sku: 1 }).session(session).lean();
  const totals = new Map(products.map(p => [String(p._id), {
    id: String(p._id), sku: p.sku, product: p.name, unit: p.baseUnit,
    closing: exact(0), incoming: exact(0), outgoing: exact(0),
  }]));
  const endpoints = new Map();
  for (const balance of balances) {
    const row = totals.get(batchProduct.get(String(balance.batchId)));
    if (!row) continue;
    row.closing = row.closing.plus(String(balance.quantityBase));
    endpoints.set(String(balance._id), { row, warehouse: pointWarehouse.get(String(balance.holdingPointId)) });
  }
  const ids = balances.map(b => b._id);
  const postings = m.StockTransaction.find({ occurredAt: { $gte: start, ...(query.productId && { $lte: end }) }, $or: [
    { 'movements.fromBalanceId': { $in: ids } }, { 'movements.toBalanceId': { $in: ids } },
  ] }).select('sourceId sourceType operation occurredAt movements.fromBalanceId movements.toBalanceId movements.quantityBase').session(session).lean().cursor();
  // Roll today's physical balance back to period end, including stocks predating the ledger.
  for await (const tx of postings) {
    for (const move of tx.movements) {
      const from = endpoints.get(String(move.fromBalanceId)), to = endpoints.get(String(move.toBalanceId));
      if (from && to && from.warehouse === to.warehouse && from.row === to.row) continue;
      const qty = String(move.quantityBase);
      if (tx.occurredAt > end) {
        if (from) from.row.closing = from.row.closing.plus(qty);
        if (to) to.row.closing = to.row.closing.minus(qty);
      } else if (!(tx.operation === 'OPENING' && +tx.occurredAt === +start)) {
        for (const [endpoint, direction] of [[from, 'outgoing'], [to, 'incoming']]) {
          if (!endpoint) continue;
          endpoint.row[direction] = endpoint.row[direction].plus(qty);
          if (!query.productId) continue;
          const id = String(tx._id) + ':' + endpoint.warehouse;
          if (!details.has(id)) details.set(id, {
            id, sourceType: tx.sourceType, sourceId: tx.sourceId, occurredAt: tx.occurredAt,
            warehouse: warehouseNames.get(endpoint.warehouse), unit: endpoint.row.unit,
            incomingQtyBase: exact(0), outgoingQtyBase: exact(0),
          });
          const line = details.get(id), column = direction + 'QtyBase';
          line[column] = line[column].plus(qty);
        }
      }
    }
  }
  if (query.productId) return { group: query.group, capturedAt: new Date().toISOString(), rows: await resolveDocumentNumbers([...details.values()], session) };
  const rows = [...totals.values()].filter(r => !r.closing.isZero() || !r.incoming.isZero() || !r.outgoing.isZero())
    .map(({ closing, incoming, outgoing, ...product }) => ({ ...product,
      openingQtyBase: closing.minus(incoming).plus(outgoing).toFixed(), incomingQtyBase: incoming.toFixed(),
      outgoingQtyBase: outgoing.toFixed(), closingQtyBase: closing.toFixed(),
    }));
  return { group: query.group, capturedAt: new Date().toISOString(), rows };
}
