import { Product } from '../../models/runtime.js';
import { normalizeCode } from './domain.js';

const collation = { locale: 'vi', strength: 2 };

// Chuẩn hóa chuỗi Unicode NFC và chữ thường để so khớp tương đương collation vi/strength-2 (kể cả text NFD từ macOS/Excel).
export const fold = value => String(value ?? '').trim().normalize('NFC').toLowerCase();

// Ghép cặp hãng sản xuất và màu sắc để hiển thị thông báo phân biệt các sản phẩm trùng SKU.
const label = product => `${product.manufacturerCode}/${product.color}`;

// Chọn đúng một sản phẩm khớp hãng/màu trong nhóm cùng SKU; trả về { product } hoặc { error } nếu thiếu thông tin phân biệt.
export function pickProduct(candidates, { manufacturerCode, color }) {
  const matches = candidates.filter(product =>
    (!manufacturerCode || fold(product.manufacturerCode) === fold(manufacturerCode)) &&
    (!color || fold(product.color) === fold(color)));
  if (matches.length === 1) return { product: matches[0] };
  if (!candidates.length) return { error: { field: 'sku', message: 'SKU chưa có trong danh mục' } };
  if (!matches.length) {
    return { error: { field: 'sku', message: `Không có sản phẩm khớp hãng/màu đã điền (SKU này có: ${candidates.map(label).join(', ')})` } };
  }
  return { error: { field: 'sku', message: `SKU này có ${matches.length} sản phẩm (hãng/màu: ${matches.map(label).join(', ')}), hãy điền Hãng và Màu` } };
}

// Loads every product of the given SKUs in one query (the products index leads with manufacturerCode).
export async function preloadProductsBySkus(skus, session, cache = new Map()) {
  const missing = [...new Set(skus.filter(Boolean).map(normalizeCode))].filter(sku => !cache.has(sku));
  if (!missing.length) return cache;
  for (const sku of missing) cache.set(sku, []);
  const rows = await Product.find({ sku: { $in: missing } }).collation(collation).session(session ?? null);
  for (const row of rows) {
    const sku = normalizeCode(row.sku);
    if (!cache.has(sku)) cache.set(sku, []);
    cache.get(sku).push(row);
  }
  return cache;
}

export async function findProductBySku(sku, manufacturerCode, color, session, cache = new Map()) {
  await preloadProductsBySkus([sku], session, cache);
  return pickProduct(cache.get(normalizeCode(sku)) ?? [], { manufacturerCode, color });
}
