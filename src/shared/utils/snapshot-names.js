import { Product, ProductBatch, Supplier, Warehouse } from '../../models/runtime.js';

/** Adds SKU, lot, warehouse and supplier names to stored document snapshots (audits keep only the ids). */
export async function withSnapshotNames(snapshots) {
  const present = snapshots.filter(Boolean);
  const lines = present.flatMap(row => row.lines ?? []);
  const load = async (Model, ids, fields) => {
    const wanted = [...new Set(ids.filter(Boolean).map(String))];
    const rows = wanted.length ? await Model.find({ _id: { $in: wanted } }).select(fields).lean() : [];
    return new Map(rows.map(row => [String(row._id), row]));
  };
  const [products, lots, warehouses, suppliers] = await Promise.all([
    load(Product, lines.map(row => row.productId), 'sku'),
    load(ProductBatch, lines.map(row => row.lotId), 'manufacturerLot'),
    load(Warehouse, present.map(row => row.warehouseId), 'name code'),
    load(Supplier, present.map(row => row.supplierId), 'name'),
  ]);
  return snapshots.map(row => row && {
    ...row,
    ...(row.warehouseId && { warehouseName: warehouses.get(row.warehouseId)?.name ?? warehouses.get(row.warehouseId)?.code ?? null }),
    ...(row.supplierId && { supplierName: suppliers.get(row.supplierId)?.name ?? null }),
    lines: (row.lines ?? []).map(line => ({ ...line,
      ...(line.productId && { sku: products.get(line.productId)?.sku ?? null }),
      ...(line.lotId && { lot: lots.get(line.lotId)?.manufacturerLot ?? null }) })),
  });
}
