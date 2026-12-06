import { Schema, decimal, embeddedOptions } from './model-utils.js';

export function createMeasuredLoadSchema() {
  return new Schema({
    lengthMm: decimal({positive:true,scale:3}),
    widthMm: decimal({positive:true,scale:3}),
    heightMm: decimal({positive:true,scale:3}),
  }, embeddedOptions);
}
