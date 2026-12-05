import { Schema, embeddedOptions, decimal, integer } from './model-utils.js';

const dimension = () => decimal({positive:true,scale:3});
export function createStackingSchema() {
  return new Schema({
    cartonsPerLayer:integer(1), maxLayers:integer(1),
    lengthMm:dimension(), widthMm:dimension(), baseHeightMm:dimension(), layerHeightMm:dimension()
  },embeddedOptions);
}
