import { Schema, embeddedOptions, text, integer } from './model-utils.js';

export function createRackSlotSchema() {
  return new Schema({
    code:text(50), level:integer(1), bay:integer(1), heightMm:integer(1), liftMm:integer(0,{default:0})
  },embeddedOptions);
}
