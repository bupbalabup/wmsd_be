import { Schema, embeddedOptions, decimal, text } from './model-utils.js';

export function createSupplierInspectionPartSchema() {
  return new Schema({
    qtyBase: decimal({ positive: true }),
    condition: text(2000),
  }, embeddedOptions);
}
