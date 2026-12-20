import * as m from '../../models/runtime.js';
import { exact } from '../../models/model-utils.js';
import { ApiError } from '../../shared/utils/ApiError.js';
import { productCartonFactors } from '../../shared/utils/conversions.js';

const LEDGER_LIMIT = 20_000;

function checkLedgerLimit(count) {
  if (count > LEDGER_LIMIT) throw new ApiError(422, 'Hãy chọn sản phẩm hoặc thu hẹp kỳ');
}

async function resolveDocumentNumbers(totals, session) {
  const sources = new Map();
  for (const row of totals) {
    for (const { sourceType, sourceId } of row.entries.values()) {
      if (!sources.has(sourceType)) sources.set(sourceType, new Map());
      sources.get(sourceType).set(String(sourceId), sourceId);
    }
  }
  for (const [type, ids] of sources) {
    const model = m.models.get(type);
    if (!model?.schema.path('documentNo')) continue;
    const docs = await model.find({ _id: { $in: [...ids.values()] } }).select('documentNo').session(session).lean();
    for (const doc of docs) {
      if (doc.documentNo) ids.set(String(doc._id), doc.documentNo);
    }
  }
  return sources;
}

async function ledgerRows(totals, start, end, session) {
  const documentNumbers = await resolveDocumentNumbers(totals, session);
  const rows = [];
  for (const { product, opening, closing, entries } of totals) {
    const common = { ...product, productId: product.id };
    const boundary = (operation, occurredAt, quantity) => ({
      ...common,
      id: `${product.id}:${operation}`,
      operation, occurredAt,
      documentNo: null, warehouseCode: null, manufacturerLot: null,
      incomingQtyBase: '0', outgoingQtyBase: '0', balanceQtyBase: quantity.toFixed(),
    });

    let balance = opening;
    rows.push(boundary('OPENING', start, balance));
    const movements = [...entries.values()].sort((a, b) =>
      a.occurredAt - b.occurredAt || a.id.localeCompare(b.id),
    );
    for (const { sourceType, sourceId, incoming, outgoing, ...movement } of movements) {
      balance = balance.plus(incoming).minus(outgoing);
      rows.push({
        ...common,
        ...movement,
        documentNo: String(documentNumbers.get(sourceType).get(String(sourceId))),
        incomingQtyBase: incoming.toFixed(),
        outgoingQtyBase: outgoing.toFixed(),
        balanceQtyBase: balance.toFixed(),
      });
    }
    if (!balance.eq(closing)) throw new ApiError(500, 'Số dư sổ chi tiết không khớp tồn cuối kỳ');
    rows.push(boundary('CLOSING', end, closing));
  }
  return rows;
}

export async function periodStockBalance(warehouses, query, session) {
  const { group, productId } = query;
  const report = { group, capturedAt: new Date().toISOString(), rows: [] };
  if (!warehouses.length) return report;

  const start = new Date(query.from);
  const end = new Date(query.to);
  const warehouseIds = warehouses.map(w => w._id);
  // 20/12/2026: the ledger's Kho column shows the warehouse name; the field keeps its name.
  const warehouseCodes = new Map(warehouses.map(w => [String(w._id), w.name || w.code]));
  const isLedger = group === 'stockLedger';

  const locations = await m.WarehouseLocation.find({ warehouseId: { $in: warehouseIds } })
    .select('warehouseId').session(session).lean();
  const locationWarehouse = new Map(locations.map(l => [String(l._id), String(l.warehouseId)]));
  const points = await m.StockHoldingPoint.find({ type: 'LOCATION', locationId: { $in: locations.map(l => l._id) } })
    .select('locationId').session(session).lean();
  const pointWarehouse = new Map(points.map(p => [String(p._id), locationWarehouse.get(String(p.locationId))]));
  const productBatchIds = productId ? await m.ProductBatch.distinct('_id', { productId }).session(session) : null;
  const balances = await m.InventoryBalance.find({
    holdingPointId: { $in: points.map(p => p._id) },
    ...(productBatchIds && { batchId: { $in: productBatchIds } }),
  }).select('holdingPointId batchId quantityBase').session(session).lean();
  if (!balances.length) return report;

  const batches = await m.ProductBatch.find({ _id: { $in: balances.map(b => b.batchId) } })
    .select('productId manufacturerLot').session(session).lean();
  const batchById = new Map(batches.map(b => [String(b._id), b]));
  const productIds = [...new Set(batches.map(b => String(b.productId)))];
  const products = await m.Product.find({ _id: { $in: productIds } })
    .select('sku name baseUnit').sort({ sku: 1 }).session(session).lean();
  const factors = await productCartonFactors(products.map(p => p._id), session);
  const totals = new Map(products.map(p => [String(p._id), {
    product: {
      id: String(p._id), sku: p.sku, product: p.name, unit: p.baseUnit,
      ...(factors.get(String(p._id)) ?? { displayUnit: p.baseUnit, displayFactor: '1' }),
    },
    closing: exact(0), incoming: exact(0), outgoing: exact(0),
    entries: isLedger ? new Map() : null,
  }]));

  const endpoints = new Map();
  for (const balance of balances) {
    const batch = batchById.get(String(balance.batchId));
    const row = totals.get(String(batch?.productId));
    if (!row) continue;
    row.closing = row.closing.plus(String(balance.quantityBase));
    const warehouseId = pointWarehouse.get(String(balance.holdingPointId));
    endpoints.set(String(balance._id), { row, batch, warehouseId });
  }

  const ids = balances.map(b => b._id);
  const postings = m.StockTransaction.find({
    occurredAt: { $gte: start },
    $or: [
      { 'movements.fromBalanceId': { $in: ids } },
      { 'movements.toBalanceId': { $in: ids } },
    ],
  }).select('sourceId sourceType operation occurredAt movements.fromBalanceId movements.toBalanceId movements.quantityBase')
    .session(session).lean().cursor();
  let movementCount = 0;
  const startTime = start.getTime();
  try {
    for await (const tx of postings) {
      // Opening stock posted at the first instant belongs to the initial balance.
      if (tx.operation === 'OPENING' && tx.occurredAt.getTime() === startTime) continue;
      const afterPeriod = tx.occurredAt > end;
      for (const move of tx.movements) {
        const from = endpoints.get(String(move.fromBalanceId));
        const to = endpoints.get(String(move.toBalanceId));
        if (from && to && from.warehouseId === to.warehouseId && from.row === to.row) continue;

        const qty = String(move.quantityBase);
        for (const [endpoint, direction] of [[from, 'outgoing'], [to, 'incoming']]) {
          if (!endpoint) continue;
          const { row, batch, warehouseId } = endpoint;
          if (afterPeriod) {
            row.closing = direction === 'outgoing' ? row.closing.plus(qty) : row.closing.minus(qty);
            continue;
          }
          row[direction] = row[direction].plus(qty);
          if (!isLedger) continue;

          const id = `${tx._id}:${warehouseId}:${batch._id}`;
          if (!row.entries.has(id)) {
            checkLedgerLimit(++movementCount);
            row.entries.set(id, {
              id, sourceType: tx.sourceType, sourceId: tx.sourceId, operation: tx.operation,
              occurredAt: tx.occurredAt, warehouseCode: warehouseCodes.get(warehouseId),
              manufacturerLot: batch.manufacturerLot,
              incoming: exact(0), outgoing: exact(0),
            });
          }
          const entry = row.entries.get(id);
          entry[direction] = entry[direction].plus(qty);
        }
      }
    }
  } finally {
    await postings.close();
  }

  const activeTotals = [...totals.values()]
    .filter(r => !r.closing.isZero() || !r.incoming.isZero() || !r.outgoing.isZero())
    .map(r => ({ ...r, opening: r.closing.minus(r.incoming).plus(r.outgoing) }));
  if (isLedger) {
    checkLedgerLimit(movementCount + activeTotals.length * 2);
    report.rows = await ledgerRows(activeTotals, start, end, session);
  } else {
    report.rows = activeTotals.map(({ product, opening, incoming, outgoing, closing }) => ({
      ...product,
      openingQtyBase: opening.toFixed(), incomingQtyBase: incoming.toFixed(),
      outgoingQtyBase: outgoing.toFixed(), closingQtyBase: closing.toFixed(),
    }));
  }
  return report;
}
