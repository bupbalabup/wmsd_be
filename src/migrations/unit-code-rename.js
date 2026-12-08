// Plan "Đơn vị tính lấy từ danh mục", Phần 4: rename a unit code that left the catalogue (e.g. "Thùng")
// to the current code of the same unit on old purchase-flow documents and stock balances.
// Pure logic only; the CLI is scripts/rename-unit-code-snapshots.mjs.

// Decision 06/12/2026 (option A): purchase flow + stock. Other modules' documents keep the old code.
export const MIGRATION_COLLECTIONS = Object.freeze([
  'replenishment_requests', 'purchase_orders', 'goods_arrivals', 'goods_inspections', 'goods_receipts', 'inventory_balances',
]);
// History that is never rewritten.
export const APPEND_ONLY_COLLECTIONS = Object.freeze(['stock_transactions', 'audit_logs']);
// Array field holding the lines of each collection.
export const LINE_FIELD = Object.freeze(Object.fromEntries(
  MIGRATION_COLLECTIONS.map(name => [name, name === 'inventory_balances' ? 'packagingPortions' : 'items']),
));

function renameLines(lines, from, to, known, codeFields) {
  const manualCheck = [];
  let changedLines = 0;
  const items = (lines ?? []).map((line) => {
    const next = { ...line };
    let changed = false;
    for (const field of codeFields) {
      if (next[field] === from) { next[field] = to; changed = true; }
    }
    const packageUnit = line.packagingSnapshot?.packageUnit;
    if (packageUnit === from) {
      next.packagingSnapshot = { ...line.packagingSnapshot, packageUnit: to };
      changed = true;
    } else if (packageUnit != null && !known.has(packageUnit)) {
      // Neither the old code nor a catalogue code: a person decides, the script does not guess.
      manualCheck.push({ itemId: line._id, packageUnit });
    }
    if (changed) changedLines += 1;
    return changed ? next : line;
  });
  return { items, changedLines, manualCheck };
}

export const renameItemUnits = (items, from, to, known) =>
  renameLines(items, from, to, known, ['enteredUnit', 'priceUnit']);

export const renamePortionUnits = (portions, from, to, known) =>
  renameLines(portions, from, to, known, []);

// Dotted paths that differ between the original and renamed lines, for a targeted $set.
export function changedPaths(field, before, after) {
  const paths = {};
  after.forEach((line, index) => {
    if (line === before[index]) return;
    for (const key of ['enteredUnit', 'priceUnit']) {
      if (line[key] !== before[index][key]) paths[`${field}.${index}.${key}`] = line[key];
    }
    if (line.packagingSnapshot?.packageUnit !== before[index].packagingSnapshot?.packageUnit) {
      paths[`${field}.${index}.packagingSnapshot.packageUnit`] = line.packagingSnapshot.packageUnit;
    }
  });
  return paths;
}
