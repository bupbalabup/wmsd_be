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

// Đổi số lượng lưu phía PO (qtyBase/cancelledRemainderQtyBase) sang đơn vị đếm của dòng (thùng nếu đặt theo thùng, ngược lại là đơn vị gốc).
export function orderSideCount(poItem, qtyBase, cartonCodes) {
  const value = exact(String(qtyBase ?? "0"));
  return countsInCartons(poItem, cartonCodes)
    ? value.div(factorOf(poItem)).toDecimalPlaces(SCALE)
    : value;
}

// Đổi lượng theo đơn vị đếm của dòng ngược về đơn vị gốc theo hệ số PO để lưu vào cancelledRemainderQtyBase.
export function orderSideBase(poItem, count, cartonCodes) {
  const value = exact(String(count ?? "0"));
  // Rounded to the stored scale; with a factor of 1 or more, orderSideCount reads the same count back.
  return countsInCartons(poItem, cartonCodes)
    ? value.mul(factorOf(poItem)).toDecimalPlaces(SCALE)
    : value;
}

// Cộng lượng đã nhận từ các dòng phiếu nhập theo đơn vị đếm của dòng PO; nếu đếm theo thùng thì gom theo quy cách thùng từng lô để khỏi lệch hệ số.
export function receivedCount(poItem, rows, cartonCodes) {
  if (!countsInCartons(poItem, cartonCodes))
    return rows.reduce((sum, row) => sum.plus(String(row.qtyBase)), exact("0"));
  let total = exact("0");
  for (const [size, base] of baseByCartonSize(poItem, rows))
    total = total.plus(base.div(size).toDecimalPlaces(SCALE));
  return total;
}

// Tách lượng đã nhận của dòng đặt theo thùng thành số thùng nguyên và phần lẻ theo đúng quy cách từng lô để hiển thị.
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
