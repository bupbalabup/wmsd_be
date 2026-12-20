import { Schema, embeddedOptions, ref } from "./model-utils.js";

// Embedded schema; no standalone collection. The count chosen for each snapshot when the counter reconciles.
export function createStocktakeSelectedCountsSchema() {
  const schema = new Schema(
    { snapshotId: ref("StocktakeSnapshot"), countId: ref("StocktakeCount") },
    embeddedOptions,
  );
  return schema;
}
