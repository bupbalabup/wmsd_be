import { UNIT_CODES } from '../shared/utils/units.js';
import { Schema, options, text, decimal, ref, integer } from "./model-utils.js";
import { optionalText, active, embedRecordArray } from "./schema-helpers.js";

import { createStockThresholdSchema } from "./stock-threshold.schema.js";

// Collection: products
export function createProductSchema() {
  const products = new Schema(
    {
      sku: text(60),
      manufacturerCode: text(100),
      name: text(200),
      categoryId: ref("Category"),
      material: optionalText(160),
      surface: optionalText(100),
      origin: optionalText(100),
      description: optionalText(2000),
      imageUrls: { type: [String], default: [] },
      baseUnit: { ...text(60), enum: UNIT_CODES, immutable: true },
      wholeBaseUnits: { type: Boolean, required: true, default: true },
      lengthMm: decimal({ positive: true, scale: 3 }),
      widthMm: decimal({ positive: true, scale: 3 }),
      heightMm: decimal({ positive: true, scale: 3 }),
      // 09/12/2026 (Phase 5D): weight of one base unit in kg, required for catalog writes.
      unitWeightKg: decimal({ positive: true, scale: 3 }),
      color: text(160),
      isActive: active(),
      stockLockSeq: integer(0, { default: 0, select: false }),
    },
    options("products"),
  );
  products.index(
    { manufacturerCode: 1, sku: 1, color: 1 },
    { unique: true, collation: { locale: "vi", strength: 2 } },
  );
  products.index({ categoryId: 1 });
  embedRecordArray(
    products,
    "stock_thresholds",
    "stockThresholds",
    createStockThresholdSchema(),
  );
  return products;
}
