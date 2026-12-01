import { PACKAGING_CONDITIONS } from './constants.js';
import { Schema, embeddedOptions, decimal, text, code } from './model-utils.js';

export function createSupplierInspectionPartSchema() {
  return new Schema({
    qtyBase: decimal({ positive: true }),
    condition: text(2000),
    qualityCode: code(['GOOD', 'DAMAGED'], { required: false }),
    packagingCondition: code(PACKAGING_CONDITIONS, { required: false }),
  }, embeddedOptions);
}
