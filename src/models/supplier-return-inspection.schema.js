import { PACKAGING_CONDITIONS } from './constants.js';
import { createSupplierInspectionPartSchema } from './supplier-inspection-part.schema.js';
import { objectId } from './schema-helpers.js';
import { Schema, embeddedOptions, text, ref, date, decimal, code } from './model-utils.js';

export function createSupplierReturnInspectionSchema() {
  return new Schema({
    _id: { type: objectId, required: true },
    status: code(['DRAFT', 'CONFIRMED', 'DISPATCHED', 'CANCELLED']),
    inspectedBy: ref('User'),
    inspectedAt: date(),
    note: text(2000),
    draftDispatchIds: { type: [String], default: undefined },
    dispatchIds: {type:[String],default:undefined},
    reversedDispatchIds: {type:[String],default:undefined},
    evidenceIds: [ref('Attachment')],
    lines: [{
      itemId: ref('DocumentLine'),
      qtyBase: decimal(),
      condition: text(2000),
      qualityCode: code(['GOOD', 'DAMAGED'], { required: false }),
      packagingCondition: code(PACKAGING_CONDITIONS, { required: false }),
      parts: { type: [createSupplierInspectionPartSchema()], default: undefined },
    }],
  }, embeddedOptions);
}
