import { exact } from "../../models/model-utils.js";
import { isCartonLine } from "./conversions.js";

/**
 * Counting unit of a purchase-order line (user decision 10/12/2026).
 *
 * A line ordered in a carton unit is counted in cartons. The PO converts cartons with the product's
 * default pieces per carton because the lot is unknown when ordering, while each received lot has its
 * own carton size. Comparing base units would report 10,000 cartons of a 6-piece lot as 15,000 cartons
 * against a 4-piece default. A line ordered in the base unit keeps counting base units.
 *
 * PO-side amounts (qtyBase, cancelledRemainderQtyBase) are stored in base units at the PO factor
 * (baseUnitsPerUnit). Receipt rows are counted with their own lot carton size (packagingSnapshot).
 */
export const countsInCartons = (poItem, cartonCodes) =>
  isCartonLine(poItem, cartonCodes);

/** The unit the line is counted in: the carton unit, or the base unit. */
export const countUnitOf = (poItem, cartonCodes) =>
  countsInCartons(poItem, cartonCodes)
    ? poItem.enteredUnit
    : poItem.baseUnitSnapshot;

const SCALE = 6;
const factorOf = (poItem) => exact(String(poItem.baseUnitsPerUnit));

/** A PO-side base amount (ordered or short-closed) in the line's counting unit. */
export function orderSideCount(poItem, qtyBase, cartonCodes) {
  const value = exact(String(qtyBase ?? "0"));
  return countsInCartons(poItem, cartonCodes)
    ? value.div(factorOf(poItem)).toDecimalPlaces(SCALE)
    : value;
}

/** A counting-unit amount as a PO-side base amount, the form cancelledRemainderQtyBase is stored in. */
export function orderSideBase(poItem, count, cartonCodes) {
  const value = exact(String(count ?? "0"));
  // Rounded to the stored scale; with a factor of 1 or more, orderSideCount reads the same count back.
  return countsInCartons(poItem, cartonCodes)
    ? value.mul(factorOf(poItem)).toDecimalPlaces(SCALE)
    : value;
}

/**
 * Receipt rows ({ qtyBase, packagingSnapshot }) in the line's counting unit.
 * Cartons: rows are summed per carton size first, so loose pieces that make up whole cartons count exactly.
 * A row without a lot carton size falls back to the PO factor.
 */
export function receivedCount(poItem, rows, cartonCodes) {
  if (!countsInCartons(poItem, cartonCodes))
    return rows.reduce((sum, row) => sum.plus(String(row.qtyBase)), exact("0"));
  let total = exact("0");
  for (const [size, base] of baseByCartonSize(poItem, rows))
    total = total.plus(base.div(size).toDecimalPlaces(SCALE));
  return total;
}

/** Display parts use each receipt's carton size, independent of the PO conversion. */
export function receivedParts(poItem, rows, cartonCodes) {
  if (!countsInCartons(poItem, cartonCodes)) return null;
  let cartons = exact("0");
  let looseBase = exact("0");
  for (const [size, base] of baseByCartonSize(poItem, rows)) {
    const whole = base.divToInt(size);
    cartons = cartons.plus(whole);
    looseBase = looseBase.plus(base.minus(whole.mul(size)));
  }
  return { cartons: cartons.toFixed(), looseBase: looseBase.toFixed() };
}

function baseByCartonSize(poItem, rows) {
  const bySize = new Map();
  for (const row of rows) {
    const size = exact(
      String(
        row.packagingSnapshot?.baseUnitsPerPackage ?? poItem.baseUnitsPerUnit,
      ),
    ).toFixed();
    bySize.set(
      size,
      (bySize.get(size) ?? exact("0")).plus(String(row.qtyBase)),
    );
  }
  return bySize;
}
